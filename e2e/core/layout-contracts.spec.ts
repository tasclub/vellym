import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { stringify } from "yaml";
import { test, expect } from "../fixtures.js";

const heading = "A long heading with enough words to wrap naturally within a narrow outline panel";

const document = (content: string, title = "Fixture topic") => stringify({
    apiVersion: "vellym.tasclub.com/v1", kind: "Page",
    metadata: { name: "topic", title, slug: "topic" },
    spec: { locale: "en", blocks: [{ id: "body", type: "rich-text", format: "commonmark", content }] }
  });

// Measure rendered text, not CSS declarations. Every line must fit inside the
// clickable surface, including the last line (fixed-height clipping regression).
async function expectTextInside(control: Locator, wraps = false) {
  const metrics = await control.evaluate(element => {
    const range = window.document.createRange();
    range.selectNodeContents(element);
    const box = element.getBoundingClientRect();
    return {
      box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
      lines: Array.from(range.getClientRects(), rect => ({
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom
      })),
      fits: element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight
    };
  });
  expect(metrics.lines.length).toBeGreaterThan(0);
  if (wraps) expect(new Set(metrics.lines.map(line => Math.round(line.top))).size).toBeGreaterThan(1);
  expect(metrics.fits).toBe(true);
  for (const line of metrics.lines) {
    expect(line.left).toBeGreaterThanOrEqual(metrics.box.left - 1);
    expect(line.right).toBeLessThanOrEqual(metrics.box.right + 1);
    expect(line.top).toBeGreaterThanOrEqual(metrics.box.top - 1);
    expect(line.bottom).toBeLessThanOrEqual(metrics.box.bottom + 1);
  }
}

for (const width of [1440, 390]) {
test(`outline follows headings and supports pointer and keyboard at ${width}px`, async ({ page, context, project, server }) => {
  await page.setViewportSize({ width, height: 1000 });
  await writeFile(project.pageFile, document("No headings here."));
  await page.goto(`${server}/en/pages/topic/`);
  await expect(page.getByRole("navigation", { name: "Headings on this page" })).toHaveCount(0);
  await expect(page.locator("summary").filter({ hasText: "Headings on this page" })).toHaveCount(0);
  await writeFile(project.pageFile, document(`## ${heading}\n\nText.`));
  await page.reload();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  const outline = width === 1440
    ? page.getByRole("navigation", { name: "Headings on this page" })
    : page.locator("details").filter({ has: page.locator("summary").filter({ hasText: "Headings on this page" }) });
  await expect(outline).toBeVisible();
  if (width === 1440) {
    await expect(page.locator("summary").filter({ hasText: "Headings on this page" })).toBeHidden();
  } else {
    await expect(page.getByRole("navigation", { name: "Headings on this page" })).toHaveCount(0);
  }
  if (width !== 1440) {
    const summary = outline.locator("summary");
    await summary.focus();
    await summary.press("Enter");
    await expect(outline).toHaveAttribute("open", "");
  }
  const link = outline.getByRole("link", { name: heading });
  await expectTextInside(link, true);
  const box = await link.boundingBox();
  const row = await link.locator("..").boundingBox();
  // The link owns the available row, rather than reserving an unused action column.
  expect(Math.abs(box!.x + box!.width - row!.x - row!.width)).toBeLessThanOrEqual(2);
  await link.click();
  await expect(page.getByRole("heading", { name: heading, level: 2 })).toBeFocused();
  await link.focus();
  await link.press("Enter");
  await expect(page.getByRole("heading", { name: heading, level: 2 })).toBeFocused();
  const copy = outline.getByRole("button", { name: "Copy link to current heading" });
  await copy.click();
  await expect(outline.getByRole("status")).toHaveText("Link copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  await page.evaluate(() => navigator.clipboard.writeText("Before keyboard copy"));
  await copy.focus();
  await copy.press("Enter");
  await expect(outline.getByRole("status")).toHaveText("Link copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  const copyBox = await copy.boundingBox();
  expect(copyBox!.x).toBeGreaterThanOrEqual(0);
  expect(copyBox!.x + copyBox!.width).toBeLessThanOrEqual(width);
});
}

test("shared text and icon buttons align while the editor keeps its compact controls usable", async ({ page, project, server }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await writeFile(project.pageFile, document("## Heading\n\nText."));
  await page.goto(`${server}/en/pages/topic/`);
  const edit = page.getByTestId("document-edit");
  const copy = page.getByRole("navigation", { name: "Headings on this page" })
    .getByRole("button", { name: "Copy link to current heading" });
  await expect(edit).toBeVisible();
  await expect(copy).toBeVisible();
  const textBox = await edit.boundingBox();
  const iconBox = await copy.boundingBox();
  // Same shared component, different inherited typography contexts.
  expect(Math.abs(textBox!.height - iconBox!.height)).toBeLessThanOrEqual(1);
  expect(iconBox!.width).toBeGreaterThanOrEqual(iconBox!.height);
  await expectTextInside(edit);
  await edit.click();
  const toolbar = page.getByRole("toolbar", { name: "Page editor" });
  const bold = toolbar.getByRole("button", { name: "Bold", exact: true });
  const link = toolbar.getByRole("button", { name: "Link", exact: true });
  const undo = toolbar.getByRole("button", { name: "Undo", exact: true });
  const save = page.getByTestId("document-save");
  await expect(bold).toBeVisible();
  const controls = await Promise.all([bold, link, undo].map(control => control.boundingBox()));
  for (const box of controls) {
    expect(Math.abs(box!.height - controls[0]!.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(box!.y - controls[0]!.y)).toBeLessThanOrEqual(1);
  }
  expect(controls[0]!.height).toBeLessThan((await save.boundingBox())!.height);
  expect(controls[1]!.width).toBeGreaterThanOrEqual(controls[1]!.height);
  await expectTextInside(bold);
  await expectTextInside(link);
  const body = page.getByRole("textbox").nth(1);
  await body.fill("Button round trip");
  await body.press("ControlOrMeta+a");
  await bold.click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  await expect(body.locator("strong")).toHaveText("Button round trip");
  await undo.click();
  await expect(body.locator("strong")).toHaveCount(0);
  await link.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await save.click();
  await expect(page.getByTestId("document-edit")).toBeVisible();
  await expect.poll(() => readFile(project.pageFile, "utf8"))
    .toContain("Button round trip");
});

const title = "A detailed document title describing the project decisions and their rationale ".repeat(4).trim();
const folderTest = test.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "collection"));
    const longDocument = {
      apiVersion: "vellym.tasclub.com/v1", kind: "Page",
      metadata: { name: "long-topic", title, slug: "long-topic" },
      spec: { locale: "en", blocks: [{ id: "body", type: "rich-text", format: "commonmark", content: "Long title body" }] }
    };
    await writeFile(path.join(project.content, "collection/topic.yaml"), stringify(longDocument));
    await use(project);
  }
});

folderTest("a long document title wraps inside its shared folder button and still opens", async ({ page, server }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /collection/ }).click();
  const button = page.getByRole("region", { name: "collection", exact: true })
    .getByRole("button", { name: `${title} Document`, exact: true });
  await expect(button).toBeVisible();
  await expectTextInside(button, true);
  await button.focus();
  await button.press("Enter");
  await expect(page.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
});
