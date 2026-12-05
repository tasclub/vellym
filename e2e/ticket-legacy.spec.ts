import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import type { Locator } from "@playwright/test";
import { test, expect, cliPath, repositoryRoot } from "./fixtures";

test.use({ plugins: ["tickets", "kanban", "wbs"], viewport: { width: 1400, height: 900 } });

async function write(directory: string, relative: string, value: unknown) {
  const file = path.join(directory, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, stringify(value));
}
async function indexed(server: string, name: string) {
  // Tests that add root documents after startup must wait for the watcher to index them.
  await expect.poll(async () => (await fetch(`${server}/api/v1/pages/${name}?locale=en`)).status).toBe(200);
}
function ticket(name: string, title: string, fields = {}, status = "open") {
  return { apiVersion: "vellym.tasclub.com/v1", kind: "Ticket",
    metadata: { name, title }, spec: { status, fields,
      blocks: [{ id: "body", type: "rich-text", content: "Body" }] } };
}
async function referenceFixture(content: string) {
  await write(content, "tracker.yaml", {
    apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
    metadata: { name: "tracker", title: "Tracker" },
    spec: { statuses: [{ id: "open", label: "Open", category: "open" }], fields: [
      { id: "parent", label: "Parent", type: "reference" },
      { id: "dependsOn", label: "Depends on", type: "reference", multiple: true }
    ] }
  });
  await write(content, "+tickets/parent.yaml", ticket("parent", "親チケットのとても長い題名"));
  await write(content, "+tickets/dependency.yaml", ticket("dependency", "Dependency by title"));
}

// Migrates every kanban-card-title check; adds a real keyboard move and disk/reload checks.
test("card titles wrap, drag affordances and keyboard status changes persist", async ({ project, server, page }) => {
  const tickets: [string, string][] = [
    ["ticket-title-short", "API設計"],
    ["ticket-title-long-ja", "業務ヒアリング項目を整理し関係者と共有するための詳細な準備作業"],
    ["ticket-title-long-ascii", "AnExtremelyLongUnbrokenTicketTitleThatMustWrapWithoutBeingClipped"]
  ];
  await write(project.content, "demo-tickets.yaml", {
    apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
    metadata: { name: "demo-tickets", title: "Kanban title fixture" },
    spec: { statuses: [
      { id: "todo", label: "Todo", category: "open" },
      { id: "done", label: "Done", category: "closed" }
    ], fields: [{ id: "priority", label: "Priority", type: "select",
      options: [{ value: "high", label: "High" }] }],
    kanban: { card: ["priority"], summary: [{ field: "priority", method: "count" }] } }
  });
  for (const [name, title] of tickets) {
    await write(project.content, `+tickets/${name}.yaml`, ticket(name, title, { priority: "high" }, "todo"));
  }
  await indexed(server, "demo-tickets");
  await page.goto(`${server}/en/pages/demo-tickets/`);
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  const cards = page.locator(".kanban-board article[data-ticket-name]");
  await expect(cards).toHaveCount(tickets.length);
  const summary = page.getByRole("region", { name: "Whole board summary" }).locator("p");
  await expect(summary).toHaveText("All 3 tickets");
  await expect(summary).toHaveAttribute("title", "Including hidden columns and cards past the first 20");
  const instructions = page.locator("#kanban-keyboard-instructions");
  await expect(instructions).toHaveClass("visually-hidden");
  await expect(instructions).toHaveText("To move this card, focus its title and press Alt + Left/Right.");
  await expect(page.locator("p").filter({ hasText: "To move this card" })).toHaveCount(0);
  await expect(cards.first().locator("button[aria-keyshortcuts]"))
    .toHaveAttribute("aria-describedby", "kanban-keyboard-instructions");
  const first = cards.first();
  await expect(first).toHaveAttribute("draggable", "true");
  for (const target of [first, first.locator(".kanban-card-title")]) {
    expect(await target.evaluate(node => getComputedStyle(node).cursor)).toBe("grab");
  }
  await first.evaluate(node => node.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: new DataTransfer() })));
  await expect(first).toHaveClass(/kanban-card--dragging/);
  for (const target of [first, first.locator(".kanban-card-title")]) {
    expect(await target.evaluate(node => getComputedStyle(node).cursor)).toBe("grabbing");
  }
  await first.evaluate(node => node.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: new DataTransfer() })));
  await expect(first).not.toHaveClass(/kanban-card--dragging/);
  const measurements = await cards.evaluateAll(elements => elements.map(card => {
    const title = card.querySelector<HTMLElement>("button[aria-keyshortcuts]")!;
    const field = card.querySelector("dt")!;
    return { name: card.getAttribute("data-ticket-name"), delta: Math.abs(title.getBoundingClientRect().left - field.getBoundingClientRect().left),
      scroll: title.scrollWidth, client: title.clientWidth };
  }));
  expect(measurements.map(row => row.name).sort()).toEqual(tickets.map(([name]) => name).sort());
  for (const row of measurements) {
    expect(row.delta, row.name!).toBeLessThanOrEqual(2);
    expect(row.scroll, row.name!).toBeLessThanOrEqual(row.client);
  }
  const moving = cards.filter({ has: page.getByRole("button", { name: "API設計", exact: true }) });
  await moving.getByRole("button", { name: "API設計", exact: true }).focus();
  await page.keyboard.press("Alt+ArrowRight");
  const file = path.join(project.content, "+tickets/ticket-title-short.yaml");
  await expect.poll(async () => parse(await readFile(file, "utf8")).spec.status).toBe("done");
  await page.reload();
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await expect(page.getByRole("region", { name: "Done (1)", exact: true })
    .locator('[data-ticket-name="ticket-title-short"]')).toBeVisible();
  await page.locator('[data-ticket-name="ticket-title-short"]').dragTo(
    page.getByRole("region", { name: "Todo (2)", exact: true })
  );
  await expect.poll(async () => parse(await readFile(file, "utf8")).spec.status).toBe("todo");
  await page.reload();
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await expect(page.getByRole("region", { name: "Todo (3)", exact: true })
    .locator('[data-ticket-name="ticket-title-short"]')).toBeVisible();
});

// Migrates ticket-detail-reference, including its static build/navigation contract.
test("references resolve titles and missing IDs without overflow in live and static views", async ({ project, server, page, staticServer }) => {
  await referenceFixture(project.content);
  const missing = "missing-ticket-with-a-very-long-name-that-must-wrap-inside-the-detail-column";
  await write(project.content, "+tickets/source.yaml", ticket("source", "Source", { parent: "parent", dependsOn: ["dependency", missing] }));
  await indexed(server, "source");
  await page.goto(`${server}/en/pages/source/`);
  for (const width of [1400, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole("button", { name: "親チケットのとても長い題名", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Dependency by title", exact: true })).toBeVisible();
    await expect(page.getByText(`${missing}（見つかりません）`)).toBeVisible();
    const values = page.locator('[class*="plugin-detail-field"] dd');
    await expect(values).toHaveCount(3);
    expect(await values.evaluateAll(items => {
      const right = document.querySelector('[class*="plugin-detail-fields"]')!.getBoundingClientRect().right;
      return items.filter(item => item.getBoundingClientRect().right > right + 0.5).length;
    })).toBe(0);
  }
  await page.getByRole("button", { name: "親チケットのとても長い題名", exact: true }).click();
  await expect(page).toHaveURL(/\/pages\/parent\/$/);
  const build = JSON.parse(execFileSync(process.execPath, [cliPath, "build", "--config", project.config, "--json"], {
    cwd: project.root, encoding: "utf8"
  }));
  const origin = await staticServer(build.data.outputDir, "");
  await page.goto(`${origin}/pages/source/`);
  await expect(page.getByRole("button", { name: "親チケットのとても長い題名", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "親チケットのとても長い題名", exact: true }).click();
  await expect(page).toHaveURL(/\/pages\/parent\/$/);
});

test("reference picker keyboard, chips, missing values and saved names survive reload", async ({ project, server, page }) => {
  await referenceFixture(project.content);
  await write(project.content, "+tickets/parent.yaml", ticket("parent", "Parent by title"));
  await write(project.content, "+tickets/source.yaml", ticket("source", "Source ticket", { parent: "missing-parent", dependsOn: ["dependency"] }));
  await write(project.content, "+tickets/unresolved.yaml", ticket("unresolved", "Unresolved ticket", { parent: "missing-parent" }));
  await indexed(server, "source");
  await page.goto(`${server}/en/pages/source/`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const parent = page.locator("#plugin-field-parent");
  await parent.fill("Parent by");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Parent by title", { exact: true })).toBeVisible();
  const depends = page.locator("#plugin-field-dependsOn");
  await depends.fill("dependency");
  await page.getByRole("option", { name: /Dependency by title dependency/ }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Remove Dependency by title" })).toBeVisible();
  await depends.fill("parent");
  await page.getByRole("option", { name: /Parent by title parent/ }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Remove Parent by title" })).toBeVisible();
  await page.getByRole("button", { name: "Remove Dependency by title" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  const saved = parse(await readFile(path.join(project.content, "+tickets/source.yaml"), "utf8"));
  expect(saved.spec.fields).toEqual({ parent: "parent", dependsOn: ["parent"] });
  await page.reload();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByText("Parent by title", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Parent by title" })).toBeVisible();
  await page.goto(`${server}/en/pages/unresolved/`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByText("missing-parent (not found)", { exact: true })).toBeVisible();
  await parent.fill("does-not-exist");
  await expect(page.getByText("No candidates", { exact: true })).toBeVisible();
  await parent.fill("Unresolved ticket");
  await expect(page.getByRole("option", { name: /Unresolved ticket unresolved/ })).toHaveCount(0);
  expect(parse(await readFile(path.join(project.content, "+tickets/unresolved.yaml"), "utf8")).spec.fields.parent).toBe("missing-parent");
});

async function copyDemo(content: string) {
  await cp(path.join(repositoryRoot, "how-to-use/content/demo-tickets"), path.join(content, "demo-tickets"), { recursive: true });
}
// Seed nested folders before starting the watcher/server (no transient page 404s).
const demoTest = test.extend({
  project: async ({ project }, use) => {
    await copyDemo(project.content);
    await use(project);
  }
});
demoTest("ticket list short columns, title width and scroll containment", async ({ project, server, page }) => {
  await write(project.content, "demo-tickets/+tickets/long.yaml", ticket("long", "これは題名の列が十分な幅を持つことを確認するための長いチケット",
    { priority: "high", assignee: "高橋", due: "2026-11-20" }, "todo"));
  await page.goto(`${server}/ja/pages/demo-tickets/`);
  await page.getByRole("button", { name: "Ticket list", exact: true }).click();
  await expect(page.locator("table tbody tr")).not.toHaveCount(0);
  const rects = await page.locator("table tbody tr").first().locator("td").evaluateAll(cells => cells.map(cell => cell.getClientRects().length));
  for (const count of rects.slice(1)) expect(count).toBe(1);
  expect(await page.locator('[class*="plugin-list-title-column"]').last().evaluate(node => node.getBoundingClientRect().width))
    .toBeGreaterThanOrEqual(await page.evaluate(() => 12 * parseFloat(getComputedStyle(document.body).fontSize)));
  const dimensions = await page.locator('[class*="scroll"]').first().evaluate(node => ({
    client: node.clientWidth, scroll: node.scrollWidth, body: document.body.scrollWidth, viewport: innerWidth
  }));
  expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.scroll).toBeGreaterThanOrEqual(dimensions.client);
});

demoTest("settings drag, keyboard focus, deletion warnings and explicit save/reload", async ({ project, server, page }) => {
  const tracker = path.join(project.content, "demo-tickets/demo-tickets.yaml");
  const original = await readFile(tracker, "utf8");
  await page.goto(`${server}/ja/pages/demo-tickets/`);
  await page.getByRole("button", { name: "Tracker settings", exact: true }).click();
  const statuses = page.locator('[data-row="status"]');
  const fields = page.locator('[data-row="field"]');
  const options = page.locator('[data-options-for="priority"] [data-row="option"]');
  await expect(page.locator(".tickets-settings-header.tickets-settings-status-grid span").first())
    .toHaveAttribute("title", "Do not change this ID after saving. Changing it makes tickets using this value undefined.");
  await expect(statuses.nth(0).locator('[data-marker="default"]')).toHaveText("Default");
  await expect(statuses.nth(1).locator('[data-marker="default"]')).toHaveCount(0);
  await expect(statuses.nth(0).locator('[data-marker="usage"]')).toHaveText(/\d+ in use/);
  await expect(statuses.nth(0).locator('[role="status"]')).toHaveCount(0);
  await expect(options.nth(0).locator('[data-marker="default"]')).toHaveText("Default");
  async function drag(source: Locator, target: Locator, below: boolean) {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    await source.locator('[draggable="true"]').dragTo(target, {
      targetPosition: { x: box.width - 10, y: below ? box.height - 5 : 5 }
    });
  }
  await drag(statuses.nth(0), statuses.nth(2), true);
  await drag(fields.nth(1), fields.nth(0), false);
  await drag(options.nth(0), options.nth(1), true);
  await drag(statuses.nth(0), options.nth(0), true);
  await expect(statuses.nth(0).locator("input").first()).toHaveValue("doing");
  await expect(statuses.nth(0).locator('[data-marker="default"]')).toHaveText("Default");
  await expect(statuses.nth(2).locator('[data-marker="default"]')).toHaveCount(0);
  await expect(options.nth(0).locator("input").first()).toHaveValue("mid");
  await expect(options.nth(0).locator('[data-marker="default"]')).toHaveText("Default");
  await expect(options.nth(1).locator('[data-marker="default"]')).toHaveCount(0);
  const handle = page.getByRole("button", { name: "Reorder: finish" });
  await handle.focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(handle).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(handle).toBeFocused();
  expect(await readFile(tracker, "utf8")).toBe(original);
  await expect(statuses.nth(2).locator("input").first()).toHaveValue("todo");
  await expect(fields.nth(0).locator("input").first()).toHaveValue("assignee");
  await expect(options.nth(1).locator("input").first()).toHaveValue("high");
  const todo = statuses.filter({ has: page.locator('input[value="todo"]') });
  await todo.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(todo.getByRole("status")).toContainText("6 tickets are using this value. Removing it leaves them undefined.");
  await expect(todo.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
  await expect(todo.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await todo.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(todo.getByRole("status")).toHaveCount(0);
  await todo.getByRole("button", { name: "Remove", exact: true }).click();
  await todo.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(statuses).toHaveCount(3);
  await expect(options.nth(0).locator('[data-marker="usage"]')).toHaveText(/\d+ in use/);
  await options.nth(0).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(options.nth(0).getByRole("status")).toContainText("tickets are using this value.");
  await options.nth(0).getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await readFile(tracker, "utf8")).toBe(original);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const saved = parse(await readFile(tracker, "utf8"));
  expect(saved.spec.statuses.map((row: { id: string }) => row.id)).toEqual(["doing", "done", "finish"]);
  expect(saved.spec.fields.slice(0, 2).map((row: { id: string }) => row.id)).toEqual(["assignee", "priority"]);
  expect(saved.spec.fields[1].options.map((row: { value: string }) => row.value)).toEqual(["mid", "high", "low"]);
  expect(saved.spec.fields[1].options.every((row: object) => !("key" in row))).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: "Tracker settings", exact: true }).click();
  await expect(statuses.nth(0).locator("input").first()).toHaveValue("doing");
  await expect(statuses.nth(1).locator("input").first()).toHaveValue("done");
  await expect(statuses.nth(2).locator("input").first()).toHaveValue("finish");
  await expect(fields.nth(0).locator("input").first()).toHaveValue("assignee");
  await expect(options.nth(0).locator("input").first()).toHaveValue("mid");
  await expect(options.nth(1).locator("input").first()).toHaveValue("high");
});
