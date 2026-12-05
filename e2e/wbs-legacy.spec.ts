import { cp, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { test as base, expect, repositoryRoot } from "./fixtures.js";

// Keep the old demo tracker, templates and keyboard conditions, but allocate
// isolated repositories/ports and manage errors and teardown with standard fixtures.
const test = base.extend({
  project: async ({ project }, use, testInfo) => {
    await cp(path.join(repositoryRoot, "how-to-use/content/demo-tickets"),
      path.join(project.content, "demo-tickets"), { recursive: true });
    const config = await readFile(project.config, "utf8");
    await writeFile(project.config, config.replace("defaultLocale: en", "defaultLocale: ja"));
    if (testInfo.title.startsWith("celledit:")) {
      const dir = path.join(project.content, "demo-tickets/+tickets");
      await Promise.all(Array.from({ length: 310 }, (_, i) => {
        const name = `ticket-${String(i).padStart(26, "0")}`;
        return writeFile(path.join(dir, `${name}.yaml`),
          `apiVersion: vellym.tasclub.com/v1\nkind: Ticket\nmetadata:\n  name: ${name}\n  title: "AAA ${String(i).padStart(3, "0")}"\nspec:\n  status: todo\n  fields:\n    assignee: original\n`);
      }));
    }
    await use(project);
  }
});
test.use({ plugins: ["tickets", "wbs"], viewport: { width: 1440, height: 900 } });

async function tickets(content: string) {
  const dir = path.join(content, "demo-tickets/+tickets");
  return Promise.all((await readdir(dir)).filter(f => f.endsWith(".yaml"))
    .map(async f => parse(await readFile(path.join(dir, f), "utf8"))));
}

test.beforeEach(async ({ page, server }) => {
  await page.goto(`${server}/ja/pages/demo-tickets/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "WBS", exact: true }).click();
});

test("celledit: save date, cancel value and retain virtualized draft", async ({ page, project }) => {
  const dir = path.join(project.content, "demo-tickets/+tickets");
  await page.getByText("WBS settings", { exact: true }).click();
  await page.getByRole("checkbox", { name: "担当" }).click();
  await expect(page.getByRole("columnheader", { name: "担当" })).toBeVisible();
  const name = `ticket-${"0".repeat(26)}`;
  const row = page.locator(`[data-ticket-name="${name}"]`);
  const saved = async () => parse(await readFile(path.join(dir, `${name}.yaml`), "utf8"));
  await row.locator('[data-cell="start"] button').click();
  await row.locator('[data-cell="start"] input').fill("2026-11-23");
  await expect.poll(async () => (await saved()).spec.fields.start).toBe("2026-11-23");
  await row.locator('[data-cell="assignee"] button').click();
  await row.locator('[data-cell="assignee"] input').fill("cancelled");
  await row.locator('[data-cell="assignee"] input').press("Escape");
  await expect(row.locator('[data-cell="assignee"]')).toContainText("original");
  expect((await saved()).spec.fields.assignee).toBe("original");
  await row.locator('[data-cell="assignee"] button').click();
  await row.locator('[data-cell="assignee"] input').fill("draft");
  const scroll = page.locator(".wbs-scroll");
  await scroll.evaluate(el => { el.scrollTop = 10000; el.dispatchEvent(new Event("scroll")); });
  await expect(row).toHaveCount(0);
  await scroll.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
  await expect(row.locator('[data-cell="assignee"] input')).toHaveValue("draft");
});

test("columns: persist selection and keep title fixed while scrolling", async ({ page, project }) => {
  await page.getByText("WBS settings", { exact: true }).click();
  await page.getByRole("checkbox", { name: "優先度" }).click();
  await expect(page.getByRole("columnheader", { name: "優先度" })).toBeVisible();
  await expect.poll(async () => parse(await readFile(
    path.join(project.content, "demo-tickets/demo-tickets.yaml"), "utf8")).spec.wbs.columns).toContain("priority");
  const cell = page.locator(".wbs-row[data-ticket-name] .wbs-left").first();
  const before = await cell.evaluate(el => el.getBoundingClientRect().left);
  await page.locator(".wbs-scroll").evaluate(el => { el.scrollLeft = 400; });
  expect(Math.abs(before - await cell.evaluate(el => el.getBoundingClientRect().left))).toBeLessThanOrEqual(1);
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("button", { name: "WBS", exact: true }).click();
  await expect(page.getByRole("columnheader", { name: "優先度" })).toBeVisible();
});

test("indent: keyboard actions round-trip parent and adjacent sibling order", async ({ page, project }) => {
  const url = page.url();
  const titles = ["A Indent parent", "B Indent child", "C Indent next sibling"] as const;
  await page.getByRole("button", { name: "＋ Add", exact: true }).click();
  const input = page.getByRole("textbox", { name: "New task title", exact: true });
  const form = page.locator(".wbs-quick-add");
  for (const title of titles) {
    await input.fill(title);
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await expect(input).toHaveValue("");
    await expect(page.locator("[data-ticket-name]").filter({ hasText: title })).toHaveCount(1);
    expect(page.url()).toBe(url);
  }
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  const byTitle = async (title: string) => {
    const ticket = (await tickets(project.content)).find(t => t.metadata.title === title);
    expect(ticket, `ticket ${title} exists in YAML`).toBeTruthy();
    return ticket;
  };
  const parent = await byTitle(titles[0]), child = await byTitle(titles[1]);
  const row = page.locator(`[data-ticket-name="${child.metadata.name}"]`);
  const actions = row.getByRole("button", { name: `${titles[1]}: Row actions` });
  for (const [action, level] of [["Indent", "2"], ["Outdent", "1"]] as const) {
    await actions.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("group", { name: "Row actions" }).getByRole("button", { name: action, exact: true }).click();
    await expect(row).toHaveAttribute("aria-level", level);
    await expect.poll(async () => (await byTitle(titles[1])).spec.fields.parent ?? null)
      .toBe(action === "Indent" ? parent.metadata.name : null);
  }
  const rows = await page.locator("[data-ticket-name]").evaluateAll(els => els.map(el => el.getAttribute("data-ticket-name")));
  const index = rows.indexOf(parent.metadata.name);
  expect(rows[index + 1]).toBe(child.metadata.name);
  expect(rows[index + 2]).toBe((await byTitle(titles[2])).metadata.name);
});

test("panes: persist hidden schedule, no overflow and aligned cells", async ({ page }) => {
  const schedule = page.getByRole("button", { name: "Schedule", exact: true });
  await schedule.click();
  for (const name of ["Range", "Scale"]) await expect(page.getByRole("combobox", { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Today", exact: true })).toHaveCount(0);
  const dimensions = await page.locator(".wbs-scroll").evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client);
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("button", { name: "WBS", exact: true }).click();
  await expect(schedule).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".wbs-date-header")).toHaveCount(0);
  for (const name of ["Title", "Details", "Schedule"]) {
    const button = page.getByRole("button", { name, exact: true });
    if (await button.isEnabled()) await button.click();
    const geometry = await page.locator(".wbs-row[data-ticket-name]").first().evaluate(row =>
      [...row.children].map(cell => ({ top: cell.getBoundingClientRect().top, height: cell.getBoundingClientRect().height })));
    expect(geometry.length).toBeGreaterThan(0);
    expect(geometry.every(cell => cell.top === geometry[0]!.top && cell.height === geometry[0]!.height)).toBe(true);
  }
});

test("quickadd: roots and child preserve defaults, date, focus and compact layout", async ({ page, project }) => {
  const url = page.url();
  await page.getByRole("button", { name: "＋ Add", exact: true }).click();
  const title = page.getByRole("textbox", { name: "New task title", exact: true });
  const form = page.locator(".wbs-quick-add");
  await expect(form.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
  for (let i = 0; i < 3; i++) {
    await title.fill(`Quick root ${i}`);
    if (i === 1) await form.locator("#wbs-add-start").fill("2026-11-25");
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await expect(title).toHaveValue("");
    await expect(title).toBeFocused();
    expect(page.url()).toBe(url);
    await expect(page.locator("[data-ticket-name]").filter({ hasText: `Quick root ${i}` })).toHaveCount(1);
  }
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  const parent = page.locator("[data-ticket-name]").filter({ hasText: "Quick root 0" });
  const parentName = await parent.getAttribute("data-ticket-name");
  await parent.getByRole("button", { name: /: Row actions$/ }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add child task", exact: true }).click();
  await title.fill("Quick child");
  await title.press("Enter");
  await expect(title).toHaveValue("");
  await expect(title).toBeFocused();
  const created = (await tickets(project.content)).filter(t => t.metadata.title.startsWith("Quick "));
  expect(created).toHaveLength(4);
  expect(created.find(t => t.metadata.title === "Quick root 1").spec.fields.start).toBe("2026-11-25");
  expect(created.find(t => t.metadata.title === "Quick child").spec.fields.parent).toBe(parentName);
  for (const ticket of created) {
    expect(ticket.spec.status).toBe("todo");
    expect(ticket.spec.fields.priority).toBe("high");
    expect(ticket.spec.blocks[0].content).toContain("目的");
  }
  const dimensions = await form.evaluate(element => ({
    height: element.getBoundingClientRect().height,
    controls: [...element.querySelectorAll("input, select, button")].map(el => {
      const rect = el.getBoundingClientRect(); return { height: rect.height, width: rect.width };
    })
  }));
  expect(dimensions.height).toBe(36);
  expect(dimensions.controls.every(c => c.height <= 36 && c.width > 0)).toBe(true);
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("button", { name: "WBS", exact: true }).click();
  await expect(page.getByRole("button", { name: "＋ Add", exact: true })).toBeVisible();
  for (const ticket of created) await expect(page.locator(`[data-ticket-name="${ticket.metadata.name}"]`)).toBeVisible();
});

test("range: custom start survives blur and reaches timeline", async ({ page }) => {
  await page.getByRole("combobox", { name: "Range", exact: true }).selectOption("custom");
  const start = page.getByRole("textbox", { name: "Range start", exact: true });
  await start.fill("2026-12-17");
  await start.press("Tab");
  await expect(start).toHaveValue("2026-12-17");
  await expect(page.getByTitle("2026-12-17", { exact: true })).toBeVisible();
});

test("title: link styling, hover, focus and Enter navigation", async ({ page }) => {
  const title = page.locator(".wbs-title").first();
  await expect(title).toBeVisible();
  const styles = await title.evaluate(element => {
    const s = getComputedStyle(element);
    return { borderStyle: s.borderStyle, borderWidth: s.borderWidth, background: s.backgroundColor,
      color: s.color, parentColor: getComputedStyle(element.parentElement!).color,
      overflow: s.textOverflow, whitespace: s.whiteSpace };
  });
  expect(styles.borderStyle === "none" || styles.borderWidth === "0px").toBe(true);
  expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(styles.background);
  expect(styles.overflow).toBe("ellipsis");
  expect(styles.whitespace).toBe("nowrap");
  expect(styles.color).toBe(styles.parentColor);
  await title.hover();
  await expect.poll(() => title.evaluate(el => getComputedStyle(el).textDecorationLine)).toContain("underline");
  await title.focus();
  await expect(title).toBeFocused();
  const before = page.url();
  await title.press("Enter");
  await expect(page).not.toHaveURL(before);
});
