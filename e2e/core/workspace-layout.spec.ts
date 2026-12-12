import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { stringify } from "yaml";
import { test, expect } from "../fixtures.js";

function pageYaml(content: string) {
  return stringify({
    apiVersion: "vellym.tasclub.com/v1",
    kind: "Page",
    metadata: { name: "topic", title: "Fixture topic", slug: "topic" },
    spec: { locale: "en", blocks: [{ id: "body", type: "rich-text", format: "commonmark", content }] }
  });
}

test("desktop content reclaims the outline column when there are no headings", async ({ page, project, server }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await writeFile(project.pageFile, pageYaml("Plain content."));
  await page.goto(`${server}/en/pages/topic/`);
  const edit = page.getByTestId("document-edit");
  await expect(edit).toBeVisible();
  const without = await edit.boundingBox();
  await expect(page.getByRole("navigation", { name: "Headings on this page" })).toHaveCount(0);
  await writeFile(project.pageFile, pageYaml("## Heading\n\nContent."));
  await page.reload();
  const outline = page.getByRole("navigation", { name: "Headings on this page" });
  await expect(outline).toBeVisible();
  const withOutline = await edit.boundingBox();
  expect(without!.x).toBeGreaterThan(withOutline!.x);
  for (const content of ["Plain content.", "## Heading\n\nContent."]) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const main = page.getByRole("main");
    const before = await main.boundingBox();
    await writeFile(project.pageFile, pageYaml(content));
    await page.reload();
    // Area is session state, not part of the page URL.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toHaveAttribute("aria-pressed", "true");
    const after = await main.boundingBox();
    expect(after).toEqual(before);
    expect(after!.x + after!.width).toBe(1440);
    await page.getByRole("button", { name: "Documents", exact: true }).click();
  }
});

// The whole rendered label must fit its hit target, not merely have a nonzero box.
async function fits(control: Locator, container: Locator) {
  await expect(control).toBeVisible();
  const outer = await container.boundingBox();
  const box = await control.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(outer!.x - 1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(outer!.x + outer!.width + 1);
  const textFits = await control.evaluate(element => {
    const range = window.document.createRange();
    range.selectNodeContents(element);
    const box = element.getBoundingClientRect();
    return Array.from(range.getClientRects()).every(line =>
      line.left >= box.left - 1 && line.right <= box.right + 1 &&
      line.top >= box.top - 1 && line.bottom <= box.bottom + 1);
  });
  expect(textFits).toBe(true);
}

const treeTest = test.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "collection/nested"), { recursive: true });
    for (let i = 0; i < 60; i++) {
      await writeFile(path.join(project.content, `collection/nested/item-${i}.yaml`),
        pageYaml(`Item ${i}`).replace("name: topic", `name: item-${i}`).replace("slug: topic", `slug: item-${i}`));
    }
    await writeFile(project.pageFile, pageYaml(Array.from({ length: 70 }, (_, i) =>
      `## Heading ${i}\n\n${"Long body paragraph. ".repeat(30)}`).join("\n\n")));
    await use(project);
  }
});

for (const language of ["en", "ja"]) {
  const localizedTest = treeTest.extend({
    project: async ({ project }, use) => {
      await writeFile(project.config, stringify({
        schemaVersion: "1.0", contentRoot: "content", outputDir: "dist",
        ui: { language }, i18n: { defaultLocale: "en" }, plugins: []
      }));
      await use(project);
    }
  });
  for (const width of [1440, 390]) {
    localizedTest(`tree bulk actions fit and work with pointer and keyboard in ${language} at ${width}px`, async ({ page, server }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${server}/en/pages/topic/`);
      if (width === 390) {
        await page.getByRole("button", { name: language === "en" ? "Open document navigation" : "文書ナビゲーションを開く", exact: true }).click();
      }
      const nav = width === 390 ? page.getByRole("dialog") : page.getByRole("complementary", { name: language === "en" ? "Document navigation" : "文書ナビゲーション" });
      const expand = nav.getByRole("button", { name: language === "en" ? "Expand all" : "すべて展開", exact: true });
      const collapse = nav.getByRole("button", { name: language === "en" ? "Collapse all" : "すべて折りたたむ", exact: true });
      await fits(expand, nav);
      await fits(collapse, nav);
      for (const button of [expand, collapse]) {
        expect(await button.evaluate(element => {
          const range = window.document.createRange();
          range.selectNodeContents(element);
          return new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top))).size;
        })).toBe(1);
      }
      // A compact, quiet toolbar: no prominent filled surface or border.
      expect(await expand.evaluate(element => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, border: style.borderTopWidth, color: style.color };
      })).toMatchObject({ background: "rgba(0, 0, 0, 0)", border: "0px" });
      expect(await expand.evaluate(element => getComputedStyle(element).color))
        .not.toBe(await nav.getByRole("heading").first().evaluate(element => getComputedStyle(element).color));
      const nested = nav.getByRole("row", { name: /nested/ });
      await collapse.click();
      await expect(nested).toHaveCount(0);
      await expand.click();
      await expect(nested).toBeVisible();
      await collapse.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(collapse).toBeFocused();
      expect(await collapse.evaluate(element => {
        const style = getComputedStyle(element);
        return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
      })).toBe(true);
      await collapse.press("Enter");
      await expect(nested).toHaveCount(0);
      await page.keyboard.press("Shift+Tab");
      await expect(expand).toBeFocused();
      await expand.press("Enter");
      await expect(nested).toBeVisible();
    });
  }
}

treeTest("tall document, tree and outline scroll independently without a shell scroll chain", async ({ page, server }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto(`${server}/en/pages/topic/`);
  await page.getByRole("button", { name: "Expand all", exact: true }).click();
  const main = page.getByRole("main");
  const navigation = page.getByRole("complementary", { name: "Document navigation" });
  const outline = page.getByRole("navigation", { name: "Headings on this page" }).locator("..");
  const treeScroll = navigation.locator(":scope > div").first();
  const shell = main.locator("../..");
  const header = page.locator("header").first();
  const headerBefore = await header.boundingBox();
  for (const target of [treeScroll, main, outline]) {
    const before = await Promise.all([treeScroll, main, outline].map(region => region.evaluate(element => element.scrollTop)));
    await target.hover();
    await page.mouse.wheel(0, 450);
    await expect.poll(() => target.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    const after = await Promise.all([treeScroll, main, outline].map(region => region.evaluate(element => element.scrollTop)));
    for (const [index, region] of [treeScroll, main, outline].entries()) {
      if (region !== target) expect(after[index]).toBe(before[index]);
    }
    expect(await header.boundingBox()).toEqual(headerBefore);
  }
  await main.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await main.hover();
  await page.mouse.wheel(0, 450);
  expect(await page.evaluate(() => ({
    x: window.scrollX, y: window.scrollY,
    overflowX: document.documentElement.scrollWidth > innerWidth,
    overflowY: document.documentElement.scrollHeight > innerHeight
  }))).toEqual({ x: 0, y: 0, overflowX: false, overflowY: false });
  expect(await shell.evaluate(element => ({ top: element.scrollTop, height: element.getBoundingClientRect().height })))
    .toEqual({ top: 0, height: 700 });
  // The navigation wrapper must not clip its interactive resize handle.
  const separator = page.getByRole("separator", { name: "Document navigation width" });
  const previous = Number(await separator.getAttribute("aria-valuenow"));
  await separator.focus();
  await separator.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", String(previous + 12));
});

const pluginTest = test.extend({
  project: async ({ project }, use) => {
    await writeFile(path.join(project.content, "tracker.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
      metadata: { name: "tracker", title: "Fixture tracker with a long descriptive title" },
      spec: { statuses: [{ id: "todo", label: "Todo", category: "open" }],
        fields: [{ id: "parent", label: "Parent", type: "reference" }], hierarchy: { parentField: "parent" } }
    }));
    await mkdir(path.join(project.content, "+tickets"));
    await writeFile(path.join(project.content, "+tickets/one.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Ticket",
      metadata: { name: "one", title: "Fixture ticket" }, spec: { status: "todo", fields: {}, blocks: [] }
    }));
    await use(project);
  }
});

pluginTest.use({ plugins: ["tickets", "kanban", "wbs"] });

for (const width of [1440, 800, 390]) {
  pluginTest(`document header actions and segmented choices remain reachable at ${width}px`, async ({ page, server }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`${server}/en/pages/tracker/`);
    const choices = page.getByRole("group", { name: "View", exact: true });
    const header = choices.locator("../..");
    await expect(choices.getByRole("button")).toHaveCount(4);
    const headerBox = await header.boundingBox();
    expect(headerBox!.x).toBeGreaterThanOrEqual(0);
    expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(width);
    for (const button of await choices.getByRole("button").all()) {
      await fits(button, choices);
      await fits(button, header);
    }
    const buttons = choices.getByRole("button");
    await buttons.nth(1).click();
    await expect(page.getByTestId("kanban-board")).toBeVisible();
    await buttons.first().focus();
    await buttons.first().press("Enter");
    await expect(page.getByTestId("plugin-list")).toBeVisible();
    await expect(buttons.first()).toHaveAttribute("aria-pressed", "true");
    for (const index of [2, 0]) {
      await buttons.nth(index).click();
      await expect(buttons.nth(index)).toHaveAttribute("aria-pressed", "true");
    }
    await buttons.nth(3).click();
    await expect(page.getByRole("heading", { name: "Statuses", exact: true })).toBeVisible();
    await page.goto(`${server}/en/pages/topic/`);
    const edit = page.getByTestId("document-edit");
    // Mobile is intentionally read-only; use the narrow editable 800px
    // viewport above to exercise Edit and the editor's accessible title label.
    if (width < 768) {
      await expect(edit).toBeHidden();
      return;
    }
    await fits(edit, edit.locator("../.."));
    await edit.focus();
    await edit.press("Enter");
    await expect(page.getByTestId("document-save")).toBeVisible();
    // Real visually-hidden title label stays in the accessibility tree. It must
    // neither enlarge the document nor leak painted text outside its tiny box.
    const title = page.getByRole("textbox", { name: "Page title", exact: true });
    await expect(title).toBeVisible();
    const label = page.locator("label").filter({ has: title }).locator(".visually-hidden");
    await expect(label).toHaveCount(1);
    expect(await title.getAttribute("aria-label")).toBeNull();
    expect(await label.evaluate(element => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { width: box.width, height: box.height, display: style.display, visibility: style.visibility,
        clipped: style.clipPath !== "none" || style.clip !== "auto" };
    })).toMatchObject({ width: 1, height: 1, visibility: "visible", clipped: true });
    const labelBox = await label.boundingBox();
    expect(labelBox!.x).toBeGreaterThanOrEqual(0);
    expect(labelBox!.y).toBeGreaterThanOrEqual(0);
    expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(width);
    expect(labelBox!.y + labelBox!.height).toBeLessThanOrEqual(1000);
    await expect(label).not.toHaveCSS("display", "none");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
