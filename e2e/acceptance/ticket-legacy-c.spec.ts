import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { parse, stringify } from "yaml";
import { test as base, expect, cliPath } from "../fixtures.js";

const apiVersion = "vellym.tasclub.com/v1";
const tracker = (name: string, title: string, statuses = ["open", "done"], field = "priority") => ({
  apiVersion, kind: "TicketTracker", metadata: { name, title }, spec: {
    statuses: statuses.map(id => ({ id, label: id, category: id === "done" || id === "closed" ? "closed" : "open" })),
    fields: [{ id: field, label: field === "priority" ? "優先度" : "重大度", type: "select", required: true,
      listColumn: true, options: [{ value: "high", label: "高" }, { value: "low", label: "低" }] }]
  }
});
const ticket = (name: string, status = "open", fields: Record<string, unknown> = { priority: "high" }) => ({
  apiVersion, kind: "Ticket", metadata: { name, title: name }, spec: { status, fields,
    blocks: [{ id: "body", type: "rich-text", content: `${name}の本文` }] }
});
const test = base.extend({
  project: async ({ project }, use) => {
    await writeFile(project.config, stringify({ schemaVersion: "1.0", contentRoot: "content", outputDir: "dist",
      ui: { language: "ja" }, i18n: { defaultLocale: "ja" }, plugins: ["@vellym/tickets"] }));
    const files: Record<string, unknown> = {
      "dev/tracker.yaml": tracker("dev", "開発の作業"),
      "dev/ui/tracker.yaml": tracker("ui", "画面の作業", ["open", "review", "done"]),
      "qa/tracker.yaml": tracker("qa", "品質の作業", ["triage", "closed"], "severity"),
      "dev/+tickets/normal.yaml": ticket("normal"),
      "dev/+tickets/invalid.yaml": ticket("invalid", "mystery"),
      "dev/+tickets/unknown.yaml": ticket("unknown", "open", { unknownField: { nested: ["残す値", 42] } }),
      "dev/ui/+tickets/child.yaml": ticket("child", "review"),
      "dev/by-area/api/api.yaml": ticket("api"),
      "dev/by-area/web/web.yaml": ticket("web"),
      "qa/+tickets/quality.yaml": ticket("quality", "triage", { severity: "high" }),
      "notes/orphan.yaml": ticket("orphan"),
      "_hidden/hidden.yaml": ticket("hidden"),
      "dev/_drafts/draft.yaml": ticket("draft")
    };
    for (const [file, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(project.content, file)), { recursive: true });
      await writeFile(path.join(project.content, file), stringify(body));
    }
    await writeFile(project.pageFile, stringify({ apiVersion, kind: "Page", metadata: { name: "topic", title: "案内" },
      spec: { locale: "ja", blocks: [{ id: "body", type: "rich-text", content: "[[orphan]]と[[hidden]]を見る。" }] } }));
    const unknown = path.join(project.content, "dev/+tickets/unknown.yaml");
    await writeFile(unknown, (await readFile(unknown, "utf8")).replace("spec:\n", "spec:\n  # keep comment\n  extra: keep\n"));
    await use(project);
  }
});
test.use({ plugins: ["tickets"] });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function open(page: Page, server: string, name: string) {
  await page.goto(`${server}/ja/pages/${name}/`, { waitUntil: "networkidle" });
}
async function list(page: Page, server: string, name: string) {
  await open(page, server, name);
  await button(page, "チケット一覧").click();
  const table = page.getByRole("table").first();
  await expect(table).toBeVisible();
  const toggle = page.locator("xpath=//button[starts-with(normalize-space(.), '絞り込み')]/preceding-sibling::button[1]");
  if (await toggle.getAttribute("aria-pressed") !== "false") await toggle.click();
  return table;
}
function validate(root: string) {
  const result = spawnSync(process.execPath, [cliPath, "validate", "--json"], { cwd: root, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout).diagnostics as Array<{ file?: string; code: string; severity: string }>;
}
async function bytes(content: string) {
  const files = await readdir(content, { recursive: true });
  return Object.fromEntries(await Promise.all(files.filter(f => f.endsWith(".yaml")).map(async f => [f, await readFile(path.join(content, f), "utf8")])));
}

test("invalid values stay visible, editable and warning-only; saving preserves unknown YAML @TICKET-MANUAL-C01 @TICKET-MANUAL-C02", async ({ project, server, page }) => {
  const table = await list(page, server, "dev");
  await expect(table.getByRole("row").filter({ hasText: "invalid" })).toContainText("定義外");
  const diagnostics = validate(project.root).filter(d => d.file?.includes("invalid.yaml"));
  expect(diagnostics.length).toBeGreaterThan(0);
  expect(diagnostics.every(d => d.severity === "warning")).toBe(true);
  await open(page, server, "invalid");
  await button(page, "編集").click();
  await expect(page.locator("#plugin-field-status")).toBeEditable();
  await button(page, "キャンセル").first().click();
  await open(page, server, "unknown");
  await expect(page.locator("main")).toContainText("残す値");
  await button(page, "編集").click();
  await expect(page.locator("#plugin-field-priority")).toBeEditable();
  await page.locator("#plugin-field-priority").selectOption("low");
  const editor = page.locator('[contenteditable="true"]').first();
  await editor.click(); await page.keyboard.press("Control+End"); await page.keyboard.insertText(" C02");
  await page.waitForTimeout(400); // Milkdown markdown publication debounce.
  await button(page, "保存").first().click();
  await expect(button(page, "編集")).toBeVisible();
  const saved = await readFile(path.join(project.content, "dev/+tickets/unknown.yaml"), "utf8");
  expect(parse(saved).spec).toMatchObject({ extra: "keep", fields: { priority: "low", unknownField: { nested: ["残す値", 42] } } });
  expect(saved).toContain("# keep comment");
  expect(saved).toContain("C02");
  await page.reload();
  await expect(page.locator("main")).toContainText("残す値");
  await expect(page.locator("main")).toContainText("C02");
});

test("definition removal previews impact and writes only the tracker @TICKET-MANUAL-C03", async ({ project, server, page }) => {
  const before = await bytes(project.content);
  await open(page, server, "dev");
  await page.locator('button[class*="_segment_"]').getByText("設定", { exact: true }).click();
  const row = page.locator('main [data-row="status"]').filter({ has: page.locator('input[value="open"]') });
  await row.getByRole("button", { name: "削除" }).click();
  await expect(page.locator("main")).toContainText(/(使って|使用|影響)[^\n]*[0-9]+件|[0-9]+件[^\n]*(使って|使用|影響)/);
  await row.getByRole("button", { name: "削除する", exact: true }).click();
  await button(page, "保存").last().click();
  await expect(page.locator("main")).toContainText("保存しました");
  const after = await bytes(project.content);
  expect(Object.keys(after).filter(f => after[f] !== before[f])).toEqual(["dev/tracker.yaml"]);
});

test("separate definitions, exclusive owner lists and per-owner controls @TICKET-MANUAL-C05 @TICKET-MANUAL-C06 @TICKET-MANUAL-C06b", async ({ project, server, page }) => {
  const dev = await list(page, server, "dev");
  await expect(dev).toContainText("normal");
  await expect(dev).not.toContainText("quality");
  await expect(dev.locator("thead")).toContainText("優先度");
  await expect(dev.locator("thead")).not.toContainText("重大度");
  await expect(dev).toContainText("api");
  await expect(dev).toContainText("web");
  const child = dev.getByRole("row").filter({ hasText: "child" });
   await expect(child).toHaveCount(0);
   const ui = await list(page, server, "ui");
   await expect(ui.getByRole("row").filter({ hasText: "child" })).toBeVisible();
   await expect(ui).not.toContainText("normal");
  const qa = await list(page, server, "qa");
  await expect(qa).toContainText("quality");
  await expect(qa).not.toContainText("normal");
  await expect(qa.locator("thead")).toContainText("重大度");
  await expect(qa.locator("thead")).not.toContainText("優先度");
  const tree = page.getByRole("treegrid").first();
  for (const title of ["開発の作業", "品質の作業"]) await expect(tree.getByText(title, { exact: true })).toBeVisible();
  await open(page, server, "quality");
  await button(page, "編集").click();
  await expect(page.locator("#plugin-field-severity")).toBeVisible();
  await expect(page.locator("#plugin-field-priority")).toHaveCount(0);
  await expect(page.locator("#plugin-field-status")).toContainText("triage");
  await button(page, "キャンセル").first().click();
  await open(page, server, "child");
  await expect(page.locator("main")).toContainText("review");
  expect(validate(project.root).filter(d => d.file?.endsWith("child.yaml"))).toEqual([]);
  await open(page, server, "api");
  await expect(page.locator("main")).toContainText("開発の作業");
});

test("folder move/rename retain lists; moving one ticket changes ownership without rewriting @TICKET-MANUAL-C07", async ({ project, server, page }) => {
  const before = await (await list(page, server, "qa")).innerText();
  await mkdir(path.join(project.content, "moved"));
  await rename(path.join(project.content, "qa"), path.join(project.content, "moved/qa"));
  await expect.poll(async () => {
    const response = await fetch(`${server}/api/v1/pages/qa?locale=ja`);
    return response.ok ? response.text() : "";
  }).toContain("moved/qa/tracker.yaml");
  await expect.poll(async () => (await list(page, server, "qa")).innerText()).toBe(before);
  await rename(path.join(project.content, "moved/qa"), path.join(project.content, "moved/quality"));
  await expect.poll(async () => {
    const response = await fetch(`${server}/api/v1/pages/qa?locale=ja`);
    return response.ok ? response.text() : "";
  }).toContain("moved/quality/tracker.yaml");
  await expect.poll(async () => (await list(page, server, "qa")).innerText()).toBe(before);
  const source = path.join(project.content, "dev/+tickets/normal.yaml");
  const original = await readFile(source, "utf8");
  const target = path.join(project.content, "moved/quality/+tickets/normal.yaml");
  await rename(source, target);
  await expect.poll(async () => (await list(page, server, "qa")).innerText()).toContain("normal");
  await expect(await list(page, server, "dev")).not.toContainText("normal");
  const diagnostics = validate(project.root).filter(d => d.file?.includes("normal.yaml"));
  expect(diagnostics.map(d => d.code)).toContain("TICKET_STATUS_UNDEFINED");
  expect(diagnostics.every(d => d.severity === "warning")).toBe(true);
  expect(await readFile(target, "utf8")).toBe(original);
  // C07 check 4 is NOT a successful move-preview test: no such UI exists.
  // The unprovided C07 check 4 is tracked separately in
  // ticket-01m88ticketmovepreview001; it is not counted as a passing check here.
});

test("unowned tickets remain searchable/linkable and on disk @TICKET-MANUAL-C08", async ({ project, server, page }) => {
  const before = await readFile(path.join(project.content, "notes/orphan.yaml"), "utf8");
  validate(project.root);
  for (const name of ["dev", "qa", "ui"]) await expect(await list(page, server, name)).not.toContainText("orphan");
  const response = await page.request.get(`${server}/api/v1/search?q=${encodeURIComponent("orphanの本文")}`);
  expect(response.ok()).toBe(true);
  expect(await response.text()).toContain("orphan");
  await open(page, server, "topic");
  await page.getByRole("link", { name: /orphan/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "orphan" })).toBeVisible();
  expect(await readFile(path.join(project.content, "notes/orphan.yaml"), "utf8")).toBe(before);
});

test("unowned ticket location is reported in settings (legacy C08 check 3) @TICKET-MANUAL-C08", async ({ server, page }) => {
  await open(page, server, "topic");
  await page.getByRole("button", { name: /^設定/ }).first().click();
  await expect(page.locator("main")).toContainText("notes/orphan.yaml");
});

test("unowned diagnostic survives an unrelated watcher update @TICKET-MANUAL-C08", async ({ project, server, page }) => {
  await open(page, server, "topic");
  await page.getByRole("button", { name: /^設定/ }).first().click();
  await expect(page.locator("main")).toContainText("notes/orphan.yaml");
  await writeFile(path.join(project.content, "dev/+tickets/normal.yaml"), stringify(ticket("normal", "mystery")));
  await expect.poll(async () => {
    const response = await fetch(`${server}/api/v1/pages/normal?locale=ja`);
    return response.ok ? response.text() : "";
  }).toContain("mystery");
  await open(page, server, "topic");
  await page.getByRole("button", { name: /^設定/ }).first().click();
  await expect(page.locator("main")).toContainText("notes/orphan.yaml");
});

test("hidden folders do not list or warn, but remain readable without mutation @TICKET-MANUAL-C08b", async ({ project, server, page }) => {
  const before = await bytes(project.content);
  const diagnostics = validate(project.root);
  expect(diagnostics.filter(d => /_hidden\/|_drafts\//.test(d.file ?? ""))).toEqual([]);
  await writeFile(path.join(project.content, "_hidden/another.yaml"), stringify(ticket("another", "mystery")));
  expect(validate(project.root)).toEqual(diagnostics);
  await expect(await list(page, server, "dev")).not.toContainText(/hidden|draft/);
  const tree = page.getByRole("treegrid").first();
  for (const name of ["_hidden", "_drafts"]) await expect(tree.getByText(name, { exact: true })).toHaveCount(0);
  const response = await page.request.get(`${server}/api/v1/search?q=${encodeURIComponent("hiddenの本文")}`);
  expect(response.ok()).toBe(true);
  expect(await response.text()).toContain("hidden");
  await open(page, server, "topic");
  await page.getByRole("link", { name: /hidden/ }).first().click();
  await expect(page.getByText("hiddenの本文", { exact: true })).toBeVisible();
  const after = await bytes(project.content);
  delete after["_hidden/another.yaml"];
  expect(after).toEqual(before);
});

test("archive excludes warnings and lists, restore returns the same YAML @TICKET-MANUAL-C09", async ({ project, server, page }) => {
  const file = path.join(project.content, "dev/+tickets/invalid.yaml");
  const before = await readFile(file, "utf8");
  expect(validate(project.root).some(d => d.file?.endsWith("invalid.yaml"))).toBe(true);
  await list(page, server, "dev");
  await page.getByRole("checkbox", { name: "invalid", exact: true }).check();
  await button(page, "アーカイブへ移動").click();
  await expect.poll(async () => (await readdir(project.content, { recursive: true })).filter(f => f.includes("_archive") && f.endsWith("invalid.yaml")).length).toBe(1);
  await expect(await list(page, server, "dev")).not.toContainText("invalid");
  expect(validate(project.root).filter(d => d.file?.endsWith("invalid.yaml"))).toEqual([]);
  await open(page, server, "topic");
  await page.getByRole("button", { name: /^設定/ }).first().click();
  const section = page.locator("section").filter({ has: page.getByRole("heading", { name: "アーカイブ済み" }) });
  await section.getByRole("button", { name: /復元|元に戻す/ }).first().click();
  const dialog = page.getByRole("dialog");
  if (await dialog.count()) await dialog.getByRole("button", { name: /復元|適用|実行|戻す/ }).last().click();
  await expect.poll(() => readFile(file, "utf8").catch(() => "")).toBe(before);
  await expect(await list(page, server, "dev")).toContainText("invalid");
  expect(validate(project.root).some(d => d.file?.endsWith("invalid.yaml"))).toBe(true);
});

test("no tracker is safe, shared-folder trackers choose metadata.name order and warn @TICKET-MANUAL-C04", async ({ project, server, page }) => {
  // Move definitions outside content; retain ticket bytes unchanged.
  for (const file of ["dev/tracker.yaml", "dev/ui/tracker.yaml", "qa/tracker.yaml"]) {
    await rename(path.join(project.content, file), path.join(project.root, file.replaceAll("/", "-")));
  }
  await open(page, server, "topic");
  await expect(page.getByRole("heading", { level: 1, name: "案内" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await button(page, "新規作成").click();
  await expect(page.getByRole("menuitem", { name: /チケット管理/ })).toBeVisible();
  await page.keyboard.press("Escape");
  const before = validate(project.root);
  // Same definition for both: only metadata.name differs.
  await mkdir(path.join(project.content, "work"));
  await writeFile(path.join(project.content, "work/z.yaml"), stringify(tracker("z", "後のTracker")));
  await writeFile(path.join(project.content, "work/a.yaml"), stringify(tracker("a", "先のTracker")));
  await writeFile(path.join(project.content, "work/two.yaml"), stringify(ticket("two")));
  await expect.poll(async () => (await fetch(`${server}/api/v1/pages/two?locale=ja`)).ok).toBe(true);
  await expect.poll(async () => {
    await open(page, server, "two");
    return page.locator("main").innerText();
  }).toContain("先のTracker");
  const diagnostics = validate(project.root);
  expect(diagnostics.filter(d => d.code !== "TICKET_TRACKER_FOLDER_SHARED")).toEqual(before);
  expect(diagnostics.filter(d => d.code === "TICKET_TRACKER_FOLDER_SHARED").map(d => d.file)).toEqual(["work/a.yaml", "work/z.yaml"]);
});
