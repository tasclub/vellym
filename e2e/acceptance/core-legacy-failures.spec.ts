import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import type { Page, Locator } from "@playwright/test";
import { parse, stringify } from "yaml";
import { test as base, expect, cliPath } from "../fixtures.js";

const parent = "manual-acceptance/level-2/level-3/level-4";
const editPage = { name: "failure-edit", title: "Core受入・編集対象", relativePath: `${parent}/edit.yaml` };
const archivePages = [1, 2].map(i => ({ name: `archive-${i}`, title: `削除確認${i}`, relativePath: `manual-archive-target/page-${i}.yaml` }));
const pages = [editPage, ...archivePages];
const document = (item: typeof editPage) => ({
  apiVersion: "vellym.tasclub.com/v1", kind: "Page", metadata: { name: item.name, title: item.title },
  spec: { locale: "ja", blocks: [{ id: "body", type: "rich-text", format: "commonmark", content: "受入確認の本文\n" }] }
});
function cli(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [cliPath, ...args], { cwd: root, encoding: "utf8" });
}
function git(root: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}
const test = base.extend<{ watchServer: { origin: string; stop: () => Promise<void>; start: () => Promise<void> } }>({
  project: async ({ project }, use) => {
    await fs.unlink(project.pageFile);
    await fs.writeFile(project.config, stringify({
      schemaVersion: "1.0", contentRoot: "content", outputDir: "dist",
      ui: { language: "ja" }, i18n: { defaultLocale: "ja" }, plugins: []
    }));
    await fs.writeFile(path.join(project.content, "_index.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Folder", metadata: { title: "文書" }, spec: { locale: "ja", order: [] }
    }));
    for (const dir of [parent, "manual-destination", "manual-archive-target"]) await fs.mkdir(path.join(project.content, dir), { recursive: true });
    for (const item of pages) await fs.writeFile(path.join(project.content, item.relativePath), stringify(document(item)));
    git(project.root, "init", "-q");
    git(project.root, "config", "user.name", "Acceptance");
    git(project.root, "config", "user.email", "acceptance@example.invalid");
    git(project.root, "config", "commit.gpgSign", "false");
    git(project.root, "add", ".");
    git(project.root, "commit", "-qm", "baseline");
    await use(project);
  },
  watchServer: async ({ project, resources }, use) => {
    const socket = createServer();
    await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
    const port = (socket.address() as { port: number }).port;
    await new Promise<void>(resolve => socket.close(() => resolve()));
    const origin = `http://127.0.0.1:${port}`;
    let child: ChildProcess | undefined;
    const stop = async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise<void>(resolve => child!.once("exit", () => resolve()));
      child.kill("SIGTERM");
      const timer = setTimeout(() => child?.kill("SIGKILL"), 5000);
      try { await exited; } finally { clearTimeout(timer); }
    };
    const start = async () => {
      child = spawn(process.execPath, [cliPath, "dev", "--config", project.config, "--port", String(port)], { cwd: project.root, stdio: "ignore" });
      await expect.poll(async () => {
        if (child?.exitCode !== null) throw new Error("watch fixture server exited");
        try { return (await fetch(`${origin}/api/v1/bootstrap`)).status; } catch { return 0; }
      }, { timeout: 30000 }).toBe(200);
    };
    resources.push(stop);
    await start();
    await use({ origin, start, stop });
  }
});
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const tree = (page: Page) => page.getByRole("treegrid", { name: "文書", exact: true });
async function open(page: Page, origin: string) {
  await page.goto(`${origin}/ja/pages/${editPage.name}/`, { waitUntil: "networkidle" });
  await expect(page.locator("#document-content")).toContainText("受入確認の本文");
}
async function edit(page: Page, origin: string) {
  await open(page, origin); await button(page, "編集").click();
  const editor = page.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible(); return editor;
}
async function append(page: Page, editor: Locator, text: string) {
  await editor.click(); await page.keyboard.press("Control+End"); await page.keyboard.insertText(text);
  await expect(page.getByText("未保存", { exact: true }).first()).toBeVisible();
}
async function search(page: Page, query: string, title: string, present = true) {
  await button(page, "全文検索を開く").click();
  const dialog = page.getByRole("dialog");
  await page.getByPlaceholder("タイトルと本文を検索").fill(query);
  if (present) await expect(dialog.getByText(title, { exact: true }).first()).toBeVisible();
  else {
    await expect(dialog.getByText(/0件/).first()).toBeVisible();
    await expect(dialog.getByText(title, { exact: true })).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
}
async function sources(content: string) {
  const result: Record<string, string> = {};
  for (const entry of await fs.readdir(content, { recursive: true, withFileTypes: true })) if (entry.isFile() && /\.ya?ml$/.test(entry.name)) {
    const file = path.join(entry.parentPath, entry.name);
    result[path.relative(content, file)] = await fs.readFile(file, "utf8");
  }
  return result;
}
async function saveOther(page: Page, origin: string, content: string, marker: string) {
  const editor = await edit(page, origin); await append(page, editor, marker);
  await button(page, "保存").first().click(); await expect(button(page, "編集")).toBeVisible();
  expect(await fs.readFile(path.join(content, editPage.relativePath), "utf8")).toContain(marker);
}
test.use({ locale: "ja-JP", viewport: { width: 1440, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] });

test("CORE-MANUAL-A09: conflict keeps both versions, clipboard, either resolution and retry", async ({ page, server, project, allowedErrors }) => {
  allowedErrors.push(/status of 409 \(Conflict\).*\/api\/v1\/pages\/failure-edit\)/);
  const file = path.join(project.content, editPage.relativePath);
  for (const choice of ["YAML", "編集中"]) await test.step(`${choice}の版を採用`, async () => {
    const editor = await edit(page, server);
    const marker = `画面側の競合入力${choice}`;
    const externalMarker = `外部側の競合入力${choice}`;
    await append(page, editor, marker);
    const external = parse(await fs.readFile(file, "utf8"));
    external.spec.blocks[0].content += `${externalMarker}\n`;
    await fs.writeFile(file, stringify(external));
    await expect(page.getByText("YAMLが外部で変更されました。")).toBeVisible({ timeout: 15000 });
    await expect(editor).toContainText(marker);
    await button(page, "保存").first().click();
    await expect(page.getByText("外部の変更と競合しました。")).toBeVisible();
    await page.getByText("版の違いを確認", { exact: true }).click();
    const comparison = page.locator("details").filter({ hasText: "版の違いを確認" });
    await expect(comparison).toContainText(marker); await expect(comparison).toContainText(externalMarker);
    await button(page, "編集中の内容をコピー").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(marker);
    // Neither failed save nor copying may replace the external file.
    expect(await fs.readFile(file, "utf8")).toBe(stringify(external));
    await button(page, `${choice}の版を採用`).click();
    if (choice === "YAML") {
      await expect(page.locator("#document-content")).toContainText(externalMarker);
      await expect(page.locator("#document-content")).not.toContainText(marker);
    } else {
      await expect(page.getByText("未保存", { exact: true }).first()).toBeVisible();
      await expect(editor).toContainText(marker);
      await button(page, "保存").first().click(); await expect(button(page, "編集")).toBeVisible();
      expect(await fs.readFile(file, "utf8")).toContain(marker);
      await page.reload(); await expect(page.locator("#document-content")).toContainText(marker);
    }
  });
  expect(cli(project.root, "validate").status).toBe(0);
});

test("CORE-MANUAL-A10: real filesystem save failure retains input, copy and navigation guard, retry persists", async ({ page, project, server, allowedErrors }) => {
  allowedErrors.push(/status of 500 \(Internal Server Error\).*\/api\/v1\/pages\/failure-edit\)/);
  const file = path.join(project.content, editPage.relativePath);
  const dir = path.dirname(file);
  const before = await fs.readFile(file, "utf8");
  const mode = (await fs.stat(dir)).mode & 0o777;
  const editor = await edit(page, server);
  await append(page, editor, "保存失敗後も残る入力");
  try {
    await fs.chmod(dir, mode & ~0o222);
    // Do not silently pass when the real failure injection is unavailable.
    await assert.rejects(fs.access(dir, 2), { code: "EACCES" });
    await button(page, "保存").first().click();
    await expect(page.getByRole("alert").getByText("保存できませんでした。")).toBeVisible();
    await expect(editor).toContainText("保存失敗後も残る入力");
    await expect(button(page, "もう一度保存")).toBeVisible();
    await button(page, "編集中の内容をコピー").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("保存失敗後も残る入力");
    expect(await fs.readFile(file, "utf8")).toBe(before);
    await button(page, "すべて展開").click();
    await tree(page).getByText(archivePages[0]!.title, { exact: true }).click();
    await expect(page.getByRole("heading", { name: "未保存の変更があります" })).toBeVisible();
    await button(page, "編集を続ける").click(); await expect(editor).toContainText("保存失敗後も残る入力");
  } finally { await fs.chmod(dir, mode); }
  await button(page, "もう一度保存").click(); await expect(button(page, "編集")).toBeVisible();
  expect(await fs.readFile(file, "utf8")).toContain("保存失敗後も残る入力");
  await page.reload(); await expect(page.locator("#document-content")).toContainText("保存失敗後も残る入力");
  expect(cli(project.root, "validate").status).toBe(0);
});

test("CORE-MANUAL-A11: Folder metadata, move/undo, ordering/undo, stable ID/search and archive cancellation", async ({ page, server, project }) => {
  await page.goto(server, { waitUntil: "networkidle" });
  const row = (name: string) => tree(page).getByRole("row").filter({ has: button(page, `${name}の操作`) });
  const menu = async (name: string, action: string) => {
    await button(row(name), `${name}の操作`).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  const dialog = page.getByRole("dialog");
  const indexes = async () => Object.keys(await sources(project.content)).filter(file => file.endsWith("_index.yaml")).sort();
  const initialIndexes = await indexes();
  await menu("manual-archive-target", "表示情報を編集");
  await dialog.getByRole("textbox", { name: "表示名", exact: true }).fill("削除対象Folder");
  await dialog.getByRole("textbox", { name: "説明（任意）", exact: true }).fill("配下をまとめてアーカイブ");
  await button(dialog, "保存").click(); await expect(dialog).toBeHidden();
  await button(page, "すべて展開").click();
  const moved = path.join(project.content, "manual-destination/edit.yaml");
  const original = path.join(project.content, editPage.relativePath);
  const originalText = await fs.readFile(original, "utf8");
  const move = async () => {
    await menu(editPage.title, "移動"); await dialog.getByRole("combobox").selectOption("manual-destination");
    await button(dialog, "保存").click(); await expect(dialog).toBeHidden();
    expect(await fs.readFile(moved, "utf8")).toBe(originalText); await assert.rejects(fs.access(original));
  };
  await move(); await button(page, "元に戻す").click();
  await expect.poll(() => fs.readFile(original, "utf8").catch(() => null)).toBe(originalText);
  await move();
  await row("manual-acceptance").locator('button[aria-label="manual-acceptanceフォルダを閉じる"]').click();
  const orderFile = path.join(project.content, "_index.yaml");
  const before = await fs.readFile(orderFile, "utf8");
  const reorder = () => row("削除対象Folder").dragTo(row("manual-destination"), { targetPosition: { x: 20, y: 2 } });
  await reorder(); await expect(button(page, "元に戻す")).toBeVisible();
  await expect.poll(() => fs.readFile(orderFile, "utf8")).not.toBe(before);
  const reordered = await fs.readFile(orderFile, "utf8");
  await button(page, "元に戻す").click(); await expect.poll(() => fs.readFile(orderFile, "utf8")).toBe(before);
  await reorder(); await expect.poll(() => fs.readFile(orderFile, "utf8")).toBe(reordered);
  const order: string[] = parse(reordered).spec.order;
  expect(order.every(item => !item.includes("/"))).toBe(true);
  expect(order.indexOf("manual-archive-target")).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("manual-archive-target")).toBeLessThan(order.indexOf("manual-destination"));
  const keys = await tree(page).locator('[role="row"][data-level="1"]').evaluateAll(rows => rows.map(item => item.getAttribute("data-key")!));
  const displayed = keys.map(key => key.startsWith("folder:") ? key.slice(7) : pages.find(item => item.name === key.slice(5))?.relativePath);
  const positions = order.map(item => displayed.indexOf(item));
  expect(positions.every(position => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(parse(await fs.readFile(moved, "utf8")).metadata.name).toBe(editPage.name);
  await open(page, server); await search(page, editPage.title, editPage.title);
  await button(page, "全文検索を開く").click(); await page.getByPlaceholder("タイトルと本文を検索").fill(editPage.title);
  await page.getByRole("dialog").getByText(editPage.title, { exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/pages/${editPage.name}/`));
  expect((await indexes()).filter(item => !initialIndexes.includes(item))).toEqual([
    `${parent}/_index.yaml`, "manual-archive-target/_index.yaml", "manual-destination/_index.yaml"
  ]);
  const folder = parse(await fs.readFile(path.join(project.content, "manual-archive-target/_index.yaml"), "utf8"));
  expect(folder.metadata.title).toBe("削除対象Folder"); expect(folder.spec.description).toBe("配下をまとめてアーカイブ");
  await menu("削除対象Folder", "アーカイブ");
  await expect(dialog).toContainText("削除対象Folder"); await expect(dialog).toContainText("影響するページ: 2件");
  await button(dialog, "キャンセル").click(); await expect(dialog).toBeHidden();
  for (const item of archivePages) await fs.access(path.join(project.content, item.relativePath));
  await expect(row("削除対象Folder")).toBeVisible();
});

test("CORE-MANUAL-A12: archive preview, intact files, isolation, CLI/Git and restore", async ({ page, project, server }) => {
  await page.goto(server, { waitUntil: "networkidle" });
  const dialog = page.getByRole("dialog");
  await button(tree(page), "manual-archive-targetの操作").click();
  await page.getByRole("menuitem", { name: "表示情報を編集", exact: true }).click();
  await dialog.getByRole("textbox", { name: "表示名", exact: true }).fill("削除対象Folder");
  await button(dialog, "保存").click(); await expect(dialog).toBeHidden();
  const before = await sources(project.content);
  git(project.root, "add", "."); git(project.root, "commit", "-qm", "pre-archive");
  const head = git(project.root, "rev-parse", "HEAD");
  const initial = JSON.parse(cli(project.root, "validate", "--json").stdout).data;
  await button(tree(page), "削除対象Folderの操作").click(); await page.getByRole("menuitem", { name: "アーカイブ", exact: true }).click();
  for (const text of ["manual-archive-target", "_archive/manual-archive-target", "影響するページ: 2件",
    "空でないフォルダです。配下の内容も一緒にアーカイブします", "アーカイブ後は設定画面の「アーカイブ済み」から復元できます。"]) await expect(dialog).toContainText(text);
  await button(dialog, "アーカイブ").click(); await expect(dialog).toBeHidden();
  await expect(button(tree(page), "削除対象Folderの操作")).toHaveCount(0);
  for (const item of archivePages) await expect(tree(page).getByText(item.title, { exact: true })).toHaveCount(0);
  await open(page, server);
  await page.getByRole("navigation", { name: "パンくず" }).getByRole("button", { name: "すべての文書", exact: true }).click();
  for (const text of ["削除対象Folder", ...archivePages.map(item => item.title)]) await expect(page.locator("#document-content")).not.toContainText(text);
  for (const item of archivePages) await search(page, "削除確認", item.title, false);
  await search(page, editPage.title, editPage.title);
  await saveOther(page, server, project.content, "アーカイブ後の編集");
  await button(page, "設定").click();
  await expect(page.getByRole("region", { name: "読み込みの問題" })).toContainText("読み込めない文書はありません。");
  await assert.rejects(fs.access(path.join(project.content, "manual-archive-target")));
  expect((await fs.stat(path.join(project.content, "_archive/manual-archive-target"))).isDirectory()).toBe(true);
  for (const relative of [...archivePages.map(item => item.relativePath), "manual-archive-target/_index.yaml"]) {
    expect(await fs.readFile(path.join(project.content, "_archive", relative), "utf8")).toBe(before[relative]);
  }
  const validation = cli(project.root, "validate", "--json");
  expect(validation.status).toBe(0);
  const result = JSON.parse(validation.stdout);
  expect(result.diagnostics).toHaveLength(0); expect(result.data.pages).toHaveLength(initial.pages.length - 2);
  for (const item of archivePages) expect(result.data.pages.some((p: { name: string }) => p.name === item.name)).toBe(false);
  const status = git(project.root, "status", "--short");
  expect(status).toMatch(/ D .*manual-archive-target/); expect(status).toMatch(/\?\? .*_archive\//);
  expect(git(project.root, "rev-parse", "HEAD")).toBe(head);
  // Restore is an additional acceptance requirement, absent from old A12.
  const archived = page.getByRole("region", { name: "アーカイブ済み" });
  await expect(archived).toContainText("削除対象Folder");
  await archived.getByRole("button", { name: "復元", exact: true }).click();
  await expect(archived).not.toContainText("削除対象Folder");
  for (const relative of [...archivePages.map(item => item.relativePath), "manual-archive-target/_index.yaml"]) {
    expect(await fs.readFile(path.join(project.content, relative), "utf8")).toBe(before[relative]);
  }
  await assert.rejects(fs.access(path.join(project.content, "_archive/manual-archive-target")));
  expect(JSON.parse(cli(project.root, "validate", "--json").stdout).data.pages).toHaveLength(initial.pages.length);
  await open(page, server); await search(page, "削除確認", archivePages[0]!.title);
  expect(git(project.root, "rev-parse", "HEAD")).toBe(head);
});

test("CORE-MANUAL-A13: malformed YAML isolated, matching CLI diagnostics, automatic recovery without writes", async ({ page, project, server }) => {
  await open(page, server);
  const before = await sources(project.content);
  const file = path.join(project.content, "manual-broken.yaml");
  await fs.writeFile(file, "apiVersion: vellym.tasclub.com/v1alpha1\nkind: Page\nmetadata: [\n");
  const result = cli(project.root, "validate", "--json"); expect(result.status).toBe(1);
  const diagnostic = JSON.parse(result.stdout).diagnostics.find((item: { file: string }) => item.file.endsWith("manual-broken.yaml"));
  expect(diagnostic.code).toBeTruthy(); expect(diagnostic.message).toBeTruthy();
  await open(page, server); await search(page, editPage.title, editPage.title);
  await expect(page.getByRole("button", { name: /設定.*読み込みの問題1件/ })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole("region", { name: "読み込みの問題" })).toHaveCount(0);
  await expect(page.getByText("manual-broken.yaml", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: /^設定/ }).click();
  const problems = page.getByRole("region", { name: "読み込みの問題" });
  for (const text of ["manual-broken.yaml", diagnostic.code, typeof diagnostic.message === "string" ? diagnostic.message : diagnostic.message.ja, diagnostic.path].filter(Boolean)) await expect(problems).toContainText(text);
  await fs.unlink(file);
  await expect(problems).toContainText("読み込めない文書はありません。", { timeout: 15000 });
  expect(cli(project.root, "validate").status).toBe(0); expect(await sources(project.content)).toEqual(before);
  await open(page, server);
});

test("CORE-MANUAL-A14: unknown block and comments survive known-block save, reload and other-page save", async ({ page, project, server }) => {
  const unknown = "    # この未対応blockのコメントも保持する\n    - id: future\n      type: future-widget\n      value: keep-this-exact-value # この値のコメントも保持する\n";
  const source = "apiVersion: vellym.tasclub.com/v1alpha1\nkind: Page\nmetadata:\n  name: manual-unsupported\n  title: 未対応block保持確認\nspec:\n  blocks:\n    - id: body\n      type: rich-text\n      format: commonmark\n      content: |\n        ## 表示できる本文\n\n        この本文は閲覧できる。\n" + unknown;
  const file = path.join(project.content, "manual-unsupported.yaml"); await fs.writeFile(file, source);
  // Wait for the repository watcher, rather than racing a new Page's first GET.
  await expect.poll(async () => {
    const response = await page.request.get(`${server}/api/v1/pages/manual-unsupported?locale=ja`);
    return response.status();
  }).toBe(200);
  const url = `${server}/ja/pages/manual-unsupported/`;
  await page.goto(url, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "未対応block保持確認", exact: true })).toBeVisible();
  await expect(page.locator("#document-content")).toContainText("この本文は閲覧できる。");
  await expect(page.getByText("この文書には、この版で表示できない内容があります。")).toBeVisible();
  await button(page, "編集").click();
  await expect(page.locator('[contenteditable="true"]')).toHaveCount(1);
  await append(page, page.locator('[contenteditable="true"]').first(), "A14既知本文の保存");
  await button(page, "保存").first().click(); await expect(button(page, "編集")).toBeVisible();
  expect(await fs.readFile(file, "utf8")).toContain("A14既知本文の保存");
  expect(await fs.readFile(file, "utf8")).toContain(unknown);
  await page.reload(); await expect(page.locator("#document-content")).toContainText("A14既知本文の保存");
  await saveOther(page, server, project.content, "未対応block存在時の編集");
  await page.goto(url, { waitUntil: "networkidle" });
  await expect(page.locator("#document-content")).toContainText("A14既知本文の保存");
  expect(await fs.readFile(file, "utf8")).toContain(unknown);
});

test.describe("CORE-MANUAL-A15: real watch disconnect/reconnect", () => {
  test.use({ allowedErrors: [/ERR_CONNECTION_REFUSED|ERR_EMPTY_RESPONSE|net::ERR_FAILED/] });
  test("retains body, actual confirmation time, automatic recovery notice and subsequent external changes", async ({ page, project, watchServer }) => {
    test.setTimeout(90000);
    const { origin, stop, start } = watchServer;
    await open(page, origin);
    const file = path.join(project.content, editPage.relativePath);
    const external = async (marker: string) => {
      const data = parse(await fs.readFile(file, "utf8")); data.spec.blocks[0].content += `${marker}\n`;
      await fs.writeFile(file, stringify(data));
      await expect(page.locator("#document-content")).toContainText(marker, { timeout: 30000 });
    };
    await external("接続確認");
    await stop();
    await expect(page.locator("#document-content")).toContainText("受入確認の本文");
    await expect(page.getByText(/ファイル監視との接続が切れました。|ファイル監視でエラーが発生しました。/)).toBeVisible({ timeout: 30000 });
    const confirmation = page.getByText(/^最終確認 /);
    await expect(confirmation).toHaveText(/^最終確認 (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d。自動で再接続しています。$/);
    await expect(confirmation).toBeVisible();
    await start();
    await expect(page.getByText("ファイル監視へ再接続しました")).toBeVisible({ timeout: 30000 });
    await external("復旧後の外部変更");
  });
});
