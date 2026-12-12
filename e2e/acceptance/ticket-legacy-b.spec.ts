import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { parse, stringify } from "yaml";
import { test as base, expect, cliPath } from "../fixtures.js";

const apiVersion = "vellym.tasclub.com/v1";
const tracker = (statuses = ["open", "done"]) => ({ apiVersion, kind: "TicketTracker",
  metadata: { name: "tracker", title: "受入の作業" },
  spec: { statuses: statuses.map(id => ({ id, label: id, category: id === "done" ? "closed" : "open" })),
    fields: [
      { id: "priority", label: "優先度", type: "select", required: true, listColumn: true, options: [{ value: "high", label: "高" }, { value: "low", label: "低" }] },
      { id: "owner", label: "担当", type: "text", required: true },
      { id: "flag", label: "重要", type: "boolean" },
      { id: "due", label: "期限", type: "date", listColumn: true },
      { id: "points", label: "点数", type: "number", listColumn: true }
    ] } });
const ticket = (name: string, title: string, status: string | undefined, fields: Record<string, unknown>) => ({
  apiVersion, kind: "Ticket", metadata: { name, title },
  spec: { ...(status === undefined ? {} : { status }), fields,
    blocks: [{ id: "body", type: "rich-text", content: `${title}の本文。` }] }
});
function git(root: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}
const test = base.extend({
  project: async ({ project }, use) => {
    await writeFile(path.join(project.root, ".gitignore"), "node_modules\ndist\n");
    await writeFile(project.config, stringify({ schemaVersion: "1.0", contentRoot: "content", outputDir: "dist",
      ui: { language: "ja" }, i18n: { defaultLocale: "ja" }, plugins: ["@vellym/tickets"] }));
    await mkdir(path.join(project.content, "work/+tickets"), { recursive: true });
    await writeFile(path.join(project.content, "work/tracker.yaml"), stringify(tracker()));
    for (const [name, title, status, fields] of [
      ["first", "通知を見直す", "open", { priority: "high", owner: "受入" }],
      ["closed", "検索を速くする", "done", { priority: "low", owner: "受入" }],
      ["missing", "必須が空", "open", { priority: "low" }],
      ["unset", "状態なし", undefined, { priority: "low", owner: "受入" }],
      ["unknown", "状態unknown", "unknown", { priority: "low", owner: "受入" }],
      ["nine", "点数9", "open", { priority: "high", owner: "受入", points: 9, due: "2026-10-01" }],
      ["ten", "点数10", "open", { priority: "low", owner: "受入", points: 10, due: "2026-09-01" }]
    ] as const) await writeFile(path.join(project.content, `work/+tickets/${name}.yaml`), stringify(ticket(name, title, status, fields)));
    await mkdir(path.join(project.content, "empty"));
    await writeFile(path.join(project.content, "empty/tracker.yaml"), stringify({ apiVersion, kind: "TicketTracker",
      metadata: { name: "empty", title: "空の定義" }, spec: {} }));
    await writeFile(project.pageFile, stringify({ apiVersion, kind: "Page", metadata: { name: "topic", title: "案内" },
      spec: { locale: "ja", blocks: [{ id: "body", type: "rich-text", content: "関係する[[first]]を見る。" }] } }));
    const closed = path.join(project.content, "work/+tickets/closed.yaml");
    await writeFile(closed, (await readFile(closed, "utf8")).replace("spec:\n", "spec:\n  # 受入: 手で書いたコメント\n  extraKey: 残る値\n"));
    git(project.root, "init", "-q");
    git(project.root, "config", "user.name", "Acceptance");
    git(project.root, "config", "user.email", "acceptance@example.invalid");
    git(project.root, "config", "commit.gpgSign", "false");
    git(project.root, "add", ".");
    git(project.root, "commit", "-qm", "baseline");
    await use(project);
  }
});
test.use({ plugins: ["tickets"], viewport: { width: 1400, height: 1000 } });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const file = (content: string, name: string) => path.join(content, `work/+tickets/${name}.yaml`);
const read = (content: string, name: string) => readFile(file(content, name), "utf8");
const headers = async (page: Page) => (await page.locator("table thead th").allInnerTexts()).map(t => t.replace(/[↑↓]/g, "").trim()).filter(Boolean);
const doneToggle = (page: Page) => page.locator("xpath=//button[starts-with(normalize-space(.), '絞り込み')]/preceding-sibling::button[1]");
async function list(page: Page, origin: string) {
  await page.goto(`${origin}/ja/pages/tracker/`, { waitUntil: "networkidle" });
  await button(page, "チケット一覧").click();
  await expect(page.getByRole("table").first()).toBeVisible();
}
async function save(page: Page) {
  await button(page, "保存").first().click();
  await expect(button(page, "編集")).toBeVisible();
}
async function append(page: Page, text: string) {
  const editor = page.locator('[contenteditable="true"]').first();
  await editor.click(); await page.keyboard.press("Control+End"); await page.keyboard.insertText(text);
  await expect(page.getByText("未保存", { exact: true }).first()).toBeVisible();
  // Milkdown publishes markdown on a debounce; fields may already be dirty.
  // Retain the old B02/B03 400ms settle before saving the combined draft.
  await page.waitForTimeout(400);
}

test("creation validates before writing and persists typed defaults @TICKET-MANUAL-B01 @TICKET-MANUAL-B01b", async ({ project, server, page }) => {
  await page.goto(`${server}/ja/pages/topic/`);
  await page.getByRole("treegrid").first().getByText("受入の作業", { exact: true }).click();
  await expect(page.getByRole("table").first()).toBeVisible();
  const before = await readdir(path.dirname(file(project.content, "first")));
  await button(page, "チケットを作成").click();
  await expect(page).toHaveURL(/\/pages\/ticket-[0-9a-z]+\/$/);
  const name = page.url().match(/(ticket-[0-9a-z]+)\/$/)![1]!;
  expect(name).toMatch(/^ticket-[0-9a-hjkmnp-tv-z]{26}$/);
  await expect(button(page, "保存").first()).toBeVisible();
  expect(await readdir(path.dirname(file(project.content, name)))).toEqual(before);
  await expect(page.locator('dl[class*="plugin-detail-fields"] dt').filter({ hasText: /担当\*\s*必須/ })).toBeVisible();
  await button(page, "保存").first().click();
  await expect(page.locator("#plugin-field-owner")).toBeFocused();
  expect(await readdir(path.dirname(file(project.content, name)))).toEqual(before);
  expect(await page.locator("#plugin-field-priority").evaluate(el => el.tagName)).toBe("SELECT");
  for (const [id, type] of [["due", "date"], ["flag", "checkbox"], ["points", "number"]] as const) {
    await expect(page.locator(`#plugin-field-${id}`)).toHaveAttribute("type", type);
  }
  await page.locator("#plugin-field-owner").fill("作成者");
  await save(page);
  const saved = await read(project.content, name);
  expect((await readdir(path.dirname(file(project.content, name)))).filter(f => !before.includes(f))).toEqual([`${name}.yaml`]);
  expect(parse(saved)).toMatchObject({ kind: "Ticket", metadata: { name }, spec: { status: "open", fields: { priority: "high", flag: false, owner: "作成者" } } });
  expect(parse(saved).spec.fields).toEqual({ priority: "high", flag: false, owner: "作成者" });
  expect(parse(saved).spec.ticket).toBeUndefined();
  await page.reload();
  await expect(page.locator('dl[class*="plugin-detail-fields"]')).toContainText("作成者");
  await writeFile(path.join(project.content, "work/tracker.yaml"), stringify(tracker(["done", "open"])));
  // A full navigation waits for the real watcher; retrying creation would leak drafts.
  await expect.poll(async () => {
    const response = await fetch(`${server}/api/v1/pages/tracker?locale=ja`);
    const json = JSON.stringify(await response.json());
    return json.indexOf('"id":"done"') < json.indexOf('"id":"open"');
  }).toBe(true);
  await list(page, server);
  await button(page, "チケットを作成").click();
  await expect(page.locator("#plugin-field-status")).toHaveValue("done");
  const second = page.url().match(/(ticket-[0-9a-z]+)\/$/)![1]!;
  await page.locator("#plugin-field-owner").fill("並べ替え後");
  await save(page);
  expect(parse(await read(project.content, second)).spec.status).toBe("done");
  expect(await read(project.content, name)).toBe(saved);
});

test("missing required values remain readable, cancelable and CLI-valid @TICKET-MANUAL-B01d", async ({ project, server, page }) => {
  const original = await read(project.content, "missing");
  await page.goto(`${server}/ja/pages/missing/`);
  await button(page, "編集").click();
  await expect(page.locator("#plugin-field-owner")).toBeEditable();
  const detail = page.locator('dl[class*="plugin-detail-fields"]');
  await expect(detail).toContainText("必須");
  await expect(detail).toContainText("入力してください");
  await page.locator("#plugin-field-priority").selectOption("high");
  page.once("dialog", dialog => dialog.accept());
  await button(page, "キャンセル").first().click();
  const confirm = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  if (await confirm.count()) await confirm.getByRole("button", { name: /破棄|やめる|閉じる|キャンセル/ }).first().click();
  await expect(button(page, "編集")).toBeVisible();
  expect(await read(project.content, "missing")).toBe(original);
  await button(page, "編集").click();
  await page.locator("#plugin-field-priority").selectOption("high");
  await button(page, "保存").first().click();
  await expect(page.locator("#plugin-field-owner")).toBeFocused();
  expect(await read(project.content, "missing")).toBe(original);
  await page.locator("#plugin-field-owner").fill("埋めた");
  await save(page);
  expect(parse(await read(project.content, "missing")).spec.fields.owner).toBe("埋めた");
  await page.reload();
  await expect(detail).toContainText("埋めた");
  await writeFile(file(project.content, "missing"), original);
  const result = spawnSync(process.execPath, [cliPath, "validate", "--config", project.config], { cwd: project.root, encoding: "utf8" });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("editor saves a local diff and retains unknown YAML, tree/search/backlinks @TICKET-MANUAL-B02 @TICKET-MANUAL-B03 @TICKET-MANUAL-B04", async ({ project, server, page }) => {
  await list(page, server);
  await page.getByRole("table").getByRole("button", { name: "通知を見直す", exact: true }).click();
  await button(page, "編集").click();
  await expect(page.locator('[contenteditable="true"]').first()).toBeVisible();
  await expect(button(page, "太字")).toBeVisible();
  await page.locator("#plugin-field-status").selectOption("done");
  await page.locator("#plugin-field-priority").selectOption("low");
  let asked = false;
  page.once("dialog", async dialog => { asked = true; await dialog.dismiss(); });
  // Chromium cancels the navigation after dismissing beforeunload; don't spend
  // the test's entire timeout waiting for the deliberately prevented load.
  await page.reload({ timeout: 2000 }).catch(() => {});
  expect(asked).toBe(true);
  await expect(page.locator("#plugin-field-status")).toHaveValue("done");
  await append(page, " B02で追記"); await save(page);
  const changed = git(project.root, "diff", "-U0", "--", "content/work/+tickets/first.yaml").split("\n").filter(l => /^[+-](?![+-])/.test(l));
  expect(changed.length).toBeGreaterThan(0);
  expect(changed.every(l => /status:|priority:|content:|B02で追記|通知を見直すの本文/.test(l)), changed.join("\n")).toBe(true);
  expect(git(project.root, "diff", "--name-only")).toBe("content/work/+tickets/first.yaml");
  expect(git(project.root, "status", "--short").split("\n")).toHaveLength(1);
  expect(parse(await read(project.content, "first")).spec).toMatchObject({ status: "done", fields: { priority: "low" } });
  await page.reload();
  await expect(page.locator("#document-content")).toContainText("B02で追記");
  const original = await read(project.content, "closed");
  await page.goto(`${server}/ja/pages/closed/`);
  await button(page, "編集").click(); await append(page, " B03"); await save(page);
  const saved = await read(project.content, "closed");
  expect(saved).toContain("extraKey: 残る値");
  expect(saved).toContain("# 受入: 手で書いたコメント");
  const keys = (text: string) => text.split("\n").filter(l => /^\s{0,4}[a-zA-Z]+:/.test(l)).map(l => l.trim().split(":")[0]);
  expect(keys(saved)).toEqual(keys(original));
  await page.reload();
  await expect(page.locator("#document-content")).toContainText("B03");
  await page.goto(`${server}/ja/pages/topic/`);
  const tree = page.getByRole("treegrid").first();
  await expect(tree.getByText("受入の作業", { exact: true })).toBeVisible();
  await expect(tree.getByText("検索を速くする")).toHaveCount(0);
  const search = await fetch(`${server}/api/v1/search?q=${encodeURIComponent("検索を速くするの本文")}`);
  expect(JSON.stringify(await search.json())).toContain("closed");
  await page.getByRole("link", { name: /通知を見直す/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "通知を見直す" })).toBeVisible();
  await expect(page.getByText("案内", { exact: true }).last()).toBeVisible();
  await expect(page.getByRole("heading", { name: /参照しているPage|このページを参照している/ }).first()).toBeVisible();
});

test("list columns, typed ordering and local filters persist without YAML writes @TICKET-MANUAL-B01c @TICKET-MANUAL-B06", async ({ project, server, page }) => {
  await list(page, server);
  expect(await headers(page)).toEqual(["タイトル", "ステータス", "優先度", "期限", "点数"]);
  const body = page.locator("table tbody");
  await expect(body).toContainText("状態なし");
  await expect(body).toContainText("状態unknown");
  await expect(body).not.toContainText("検索を速くする");
  await doneToggle(page).click();
  await expect(body).toContainText("検索を速くする");
  await doneToggle(page).click();
  const order = async () => (await body.locator("tr").allInnerTexts()).flatMap(t => t.match(/点数(?:9|10)/g) ?? []);
  await page.locator("table thead").getByRole("button", { name: /^点数/ }).click();
  expect(await order()).toEqual(["点数9", "点数10"]);
  await page.locator("table thead").getByRole("button", { name: /^期限/ }).click();
  expect(await order()).toEqual(["点数10", "点数9"]);
  await page.getByRole("button", { name: /^絞り込み/ }).click();
  const controls = page.locator("#plugin-list-filter-controls");
  const labels = await controls.locator("label").allInnerTexts();
  expect(labels.join(" ")).toMatch(/ステータス/);
  expect(labels.join(" ")).toMatch(/優先度/);
  expect(labels.join(" ")).toMatch(/ラベル|labels/i);
  expect(labels.join(" ")).not.toMatch(/本文|全文/);
  await doneToggle(page).click();
  await page.locator("table thead").getByRole("button", { name: /^優先度/ }).click();
  const sorted = () => page.locator('table thead th[aria-sort]:not([aria-sort="none"])').allInnerTexts();
  const before = await sorted();
  await page.goto(`${server}/ja/pages/topic/`);
  await list(page, server);
  expect(await sorted()).toEqual(before);
  await expect(body).toContainText("検索を速くする");
  expect(git(project.root, "diff", "--name-only")).toBe("");
  expect(git(project.root, "status", "--short")).toBe("");
  await page.goto(`${server}/ja/pages/first/`);
  await button(page, "編集").click();
  await expect(page.locator("#plugin-field-owner")).toBeEditable();
});

test("bulk changes only selected files, merges external edits, archives and restores @TICKET-MANUAL-B05 @TICKET-MANUAL-B07", async ({ project, server, page }) => {
  await list(page, server);
  for (const title of ["通知を見直す", "点数9"]) await page.getByRole("checkbox", { name: title, exact: true }).check();
  await expect(page.locator("main")).toContainText("2件を選択中");
  await expect(button(page, "選択を解除")).toBeVisible();
  expect(await page.locator("#plugin-bulk-column option").allInnerTexts()).not.toContain("担当");
  await doneToggle(page).click();
  await expect(page.locator("main")).toContainText("2件を選択中");
  await page.locator("#plugin-bulk-column").selectOption("field:priority");
  await page.locator("#plugin-bulk-value").selectOption("low");
  await button(page, "選んだ行へ反映").click();
  await expect(page.locator("main")).toContainText("2件を変更しました");
  expect(git(project.root, "diff", "--name-only").split("\n")).toEqual(["content/work/+tickets/first.yaml", "content/work/+tickets/nine.yaml"]);
  expect(git(project.root, "status", "--short").split("\n")).toHaveLength(2);
  expect(parse(await read(project.content, "first")).spec.fields.priority).toBe("low");
  expect(parse(await read(project.content, "nine")).spec.fields.priority).toBe("low");
  const outside = (await read(project.content, "ten")).replace("owner: 受入", "owner: 外部で変更");
  await writeFile(file(project.content, "ten"), outside);
  await list(page, server);
  await page.getByRole("checkbox", { name: "点数10", exact: true }).check();
  await page.locator("#plugin-bulk-column").selectOption("status");
  await page.locator("#plugin-bulk-value").selectOption("done");
  await button(page, "選んだ行へ反映").click();
  await expect(page.locator("main")).toContainText(/変更しました/);
  expect(parse(await read(project.content, "ten")).spec).toMatchObject({ status: "done", fields: { owner: "外部で変更" } });
  await page.reload(); await list(page, server);
  await page.getByRole("checkbox", { name: "通知を見直す", exact: true }).check();
  const original = await read(project.content, "first");
  await button(page, "アーカイブへ移動").click();
  await expect.poll(async () => (await readdir(path.dirname(file(project.content, "first")))).includes("first.yaml")).toBe(false);
  const archived = (await readdir(project.content, { recursive: true })).find(f => f.includes("_archive") && f.endsWith("/first.yaml"));
  expect(archived).toBeTruthy();
  expect(await readFile(path.join(project.content, archived!), "utf8")).toBe(original);
  await page.goto(`${server}/ja/pages/topic/`);
  await page.getByRole("button", { name: /^設定/ }).first().click();
  const section = page.locator("section").filter({ has: page.getByRole("heading", { name: "アーカイブ済み" }) });
  await section.getByRole("button", { name: /復元|元に戻す/ }).first().click();
  const dialog = page.getByRole("dialog");
  if (await dialog.count()) await dialog.getByRole("button", { name: /復元|適用|実行|戻す/ }).last().click();
  await expect.poll(() => read(project.content, "first").catch(() => "")).toBe(original);
  await list(page, server); await expect(page.locator("table tbody")).toContainText("通知を見直す");
});

test("definition editing persists column flags/order and empty definitions open @TICKET-MANUAL-B08 @TICKET-MANUAL-B01c", async ({ project, server, page }) => {
  await list(page, server);
  await page.locator('button[class*="_segment_"]').getByText("設定", { exact: true }).click();
  const row = (id: string) => page.locator('main [data-row="field"]').filter({ has: page.locator(`input[value="${id}"]`) });
  await expect(row("due").getByRole("checkbox", { name: "一覧に出す" })).toBeVisible();
  await expect(row("due").getByRole("button", { name: "項目を削除" })).toBeVisible();
  await expect(button(page, "項目を追加")).toBeVisible();
  await expect(button(page, "ステータスを追加")).toBeVisible();
  await expect(page.locator('main [data-row="status"]').first().getByRole("button", { name: /^並び替え: / })).toBeVisible();
  await expect(row("due").getByRole("button", { name: "並び替え: due" })).toBeVisible();
  await expect(button(page, "上へ")).toHaveCount(0);
  await expect(button(page, "下へ")).toHaveCount(0);
  await row("owner").getByRole("checkbox", { name: "一覧に出す" }).check();
  const target = row("flag");
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await row("due").locator('[draggable="true"]').first().dragTo(target, { targetPosition: { x: box.width - 10, y: 5 } });
  await button(page, "保存").last().click();
  const source = path.join(project.content, "work/tracker.yaml");
  await expect.poll(async () => parse(await readFile(source, "utf8")).spec.fields.map((f: { id: string }) => f.id)).toEqual(["priority", "owner", "due", "flag", "points"]);
  expect(git(project.root, "diff", "--name-only")).toBe("content/work/tracker.yaml");
  await page.reload(); await list(page, server);
  expect(await headers(page)).toEqual(["タイトル", "ステータス", "優先度", "担当", "期限", "点数"]);
  await page.goto(`${server}/ja/pages/first/`);
  await button(page, "編集").click();
  // The host groups checkboxes last; the definition's non-boolean order persists.
  await expect(page.locator('dl[class*="plugin-detail-fields"] dt')).toHaveText([/ステータス/, /優先度.*必須/, /担当.*必須/, /期限/, /点数/, /重要/]);
  await button(page, "キャンセル").first().click();
  await list(page, server); await page.locator('button[class*="_segment_"]').getByText("設定", { exact: true }).click();
  await button(page, "項目を追加").click();
  await expect(page.locator('main [data-row="field"]').last().getByRole("checkbox", { name: "一覧に出す" })).not.toBeChecked();
  await page.goto(`${server}/ja/pages/empty/`);
  await expect(page.getByRole("heading", { level: 1, name: "空の定義" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test.describe("deterministic concurrent write at the real HTTP boundary", () => {
  test.use({ allowedErrors: [/409 \(Conflict\).*\/api\/v1\/pages\/nine/] });
  test("partial bulk failure preserves successes and leaves only the failure selected @TICKET-MANUAL-B07", async ({ project, server, page }) => {
    await list(page, server);
    for (const title of ["通知を見直す", "点数9"]) await page.getByRole("checkbox", { name: title, exact: true }).check();
    const before = await read(project.content, "nine");
    let raced = false;
    // The legacy UI-only procedure could not hit this race. Pause only the PATCH
    // after its real GET/hash, write externally, then let the real server reject it.
    // No response or success is fabricated and no product code is instrumented.
    await page.route("**/api/v1/pages/nine", async route => {
      if (route.request().method() === "PATCH" && !raced) {
        raced = true;
        await writeFile(file(project.content, "nine"), before.replace("owner: 受入", "owner: 競合する外部変更"));
      }
      await route.continue();
    });
    const rejected = page.waitForResponse(r => r.url() === `${server}/api/v1/pages/nine` && r.request().method() === "PATCH");
    await page.locator("#plugin-bulk-column").selectOption("field:priority");
    await page.locator("#plugin-bulk-value").selectOption("low");
    await button(page, "選んだ行へ反映").click();
    expect((await rejected).status()).toBe(409);
    expect(raced).toBe(true);
    await expect(page.locator("main")).toContainText("1件を変更しました。1件は変更できませんでした。");
    await expect(page.locator("main")).toContainText("1件を選択中");
    await expect(page.getByRole("checkbox", { name: "通知を見直す", exact: true })).not.toBeChecked();
    await expect(page.getByRole("checkbox", { name: "点数9", exact: true })).toBeChecked();
    expect(parse(await read(project.content, "first")).spec.fields.priority).toBe("low");
    expect(await read(project.content, "nine")).toBe(before.replace("owner: 受入", "owner: 競合する外部変更"));
    await page.reload(); await list(page, server);
    await page.getByRole("table").getByRole("button", { name: "点数9", exact: true }).click();
    await expect(page.locator('dl[class*="plugin-detail-fields"]')).toContainText("競合する外部変更");
  });
});
