import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { parse, stringify } from "yaml";
import { cliPath, test as base, expect } from "../fixtures.js";

const config = { schemaVersion: "1.0", contentRoot: "content", outputDir: "dist", ui: { language: "ja" }, i18n: { defaultLocale: "ja" }, plugins: [] };
const pageData = (name: string, title: string) => ({
  apiVersion: "vellym.tasclub.com/v1", kind: "Page", metadata: { name, title },
  spec: { locale: "ja", blocks: [{ id: "body", type: "rich-text", format: "commonmark", content: "## 目的\n\n受入確認の本文\n\n## 見出し\n\n続きの本文" }] }
});
const folderData = (title: string) => ({ apiVersion: "vellym.tasclub.com/v1", kind: "Folder", metadata: { title }, spec: { locale: "ja", order: [] } });
const test = base.extend<{ startMode: "hierarchy" | "editing" | "malformed" | "empty" }>({
  startMode: ["hierarchy", { option: true }],
  project: async ({ project, startMode }, use) => {
    await writeFile(project.config, stringify(config));
    await unlink(project.pageFile);
    if (startMode === "malformed" || startMode === "empty") {
      if (startMode === "malformed") {
        await rmdir(project.content);
        await writeFile(project.config, "schemaVersion: [\n");
      }
      await use(project);
      return;
    }
    await mkdir(path.join(project.content, "acceptance/section"), { recursive: true });
    await writeFile(path.join(project.content, "acceptance/_index.yaml"), stringify(folderData("受入")));
    await writeFile(path.join(project.content, "acceptance/section/_index.yaml"), stringify(folderData("受入の節")));
    const guide = pageData("acceptance-guide", "受入ガイド");
    if (startMode === "editing") guide.spec.blocks[0]!.content = "";
    await writeFile(path.join(project.content, "acceptance/guide.yaml"), stringify(guide));
    await writeFile(path.join(project.content, "acceptance/section/detail.yaml"), stringify(pageData("acceptance-detail", "受入詳細")));
    await use(project);
  }
});
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const tree = (page: Page) => page.getByRole("treegrid", { name: "文書", exact: true });
async function files(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const file = path.join(entry.parentPath, entry.name);
      result[path.relative(root, file)] = await readFile(file, "utf8");
    }
  }
  return result;
}
function cli(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [cliPath, ...args], { cwd: root, encoding: "utf8" });
}
async function repository(page: Page, server: string) {
  const response = await page.request.get(`${server}/api/v1/repository`);
  expect(response.ok()).toBe(true);
  return (await response.json()).data;
}
async function open(page: Page, server: string, name = "acceptance-guide") {
  await page.goto(`${server}/ja/pages/${name}/`, { waitUntil: "networkidle" });
  await expect(button(page, "編集")).toBeVisible();
}
async function create(page: Page, content: string, kind: "folder" | "page", title: string, parent = "", fileName?: string) {
  const before = await files(content);
  await button(page, "新規作成").click();
  await page.getByRole("menuitem", { name: kind === "folder" ? "フォルダ" : "ページ", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: kind === "folder" ? "フォルダ名" : "名前 必須", exact: true }).fill(title);
  const destination = dialog.getByRole("combobox").and(dialog.locator(":not([data-testid=create-language])"));
  if (await destination.count()) await destination.selectOption(parent);
  await expect(dialog.getByRole("textbox")).toHaveCount(kind === "folder" ? 1 : 2);
  expect(await files(content)).toEqual(before);
  if (kind === "folder") {
    await button(dialog, "内容を確認").click();
    await expect(button(dialog, "この内容で作成")).toBeVisible();
  } else if (fileName) {
    await expect(dialog.getByRole("alert")).toHaveText("同じ名前のファイルがあります");
    await expect(button(dialog, "作成")).toBeDisabled();
    await dialog.getByRole("textbox", { name: "ファイル名", exact: true }).fill(fileName);
  }
  const preview = await dialog.innerText();
  expect(await files(content)).toEqual(before);
  await button(dialog, kind === "folder" ? "この内容で作成" : "作成").click();
  await expect(dialog).toBeHidden();
  if (kind === "page") {
    const after = await files(content);
    expect(Object.keys(after).some(file => !(file in before) && parse(after[file]!)?.kind === "Page"),
      "Page exists immediately after creation, without an extra save").toBe(true);
    await expect(page.getByRole("textbox", { name: "ページタイトル", exact: true })).toHaveValue(title);
    await button(page, "キャンセル").click();
    await expect(button(page, "編集")).toBeVisible();
  }
  return preview;
}
async function edit(page: Page, server: string) {
  await open(page, server);
  await button(page, "編集").click();
  const editor = page.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  return editor;
}
async function append(page: Page, editor: Locator, text: string) {
  await editor.click();
  await editor.evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element); range.collapse(false);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
  await page.keyboard.insertText(text);
  await expect(page.getByText("未保存", { exact: true }).first()).toBeVisible();
}
test.use({ locale: "ja-JP", viewport: { width: 1440, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] });

test("CORE-MANUAL-A04: hierarchy, private identifiers, persisted navigation and history", async ({ page, project, server }) => {
  await open(page, server);
  const generated = await repository(page, server);
  await test.step("製品レール・header・ツリー・本文・アウトライン", async () => {
    await expect(page.locator("header").first()).toBeVisible();
    await expect(page.getByRole("complementary", { name: "製品", exact: true })).toBeVisible();
    await expect(tree(page)).toBeVisible();
    await expect(page.locator("#document-content")).toBeVisible();
    await expect(page.getByRole("navigation", { name: /目次|見出し/ }).first()).toBeVisible();
  });
  await test.step("Folderは直下だけ、パンくず・本文・前後文書はPageに対応", async () => {
    await tree(page).getByText("受入", { exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("受入");
    await expect(page.getByRole("button", { name: "受入ガイド 文書", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "受入の節 フォルダ", exact: true })).toBeVisible();
    await expect(page.locator("main").getByRole("button", { name: "受入詳細 文書", exact: true })).toHaveCount(0);
    await open(page, server);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("受入ガイド");
    await expect(page.getByRole("navigation", { name: "パンくず" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "前後の文書" });
    await expect(nav).toBeVisible();
    const link = nav.getByRole("button").first();
    const title = await link.innerText();
    await link.click();
    await expect.poll(async () => title.includes(await page.getByRole("heading", { level: 1 }).innerText())).toBe(true);
    const text = await page.locator("body").innerText();
    const current = generated.pages.find((item: { title: string }) => text.includes(item.title) && item.title === "受入詳細");
    expect(current).toBeTruthy();
    expect(text).not.toContain(current.relativePath);
    expect(text).not.toContain(path.basename(current.relativePath));
    expect(text).not.toContain(current.name);
    const data = (await (await page.request.get(`${server}/api/v1/pages/${current.name}`)).json()).data;
    for (const block of data.knownBlocks ?? []) if (block.id && block.id !== current.title) expect(text).not.toMatch(new RegExp(`\\b${block.id}\\b`));
  });
  await test.step("ツリー開閉・pointer幅変更をreloadで保持", async () => {
    await button(page, "文書ナビゲーションを閉じる").click();
    await expect(tree(page)).toBeHidden();
    await page.reload(); await expect(tree(page)).toBeHidden();
    await button(page, "文書ナビゲーションを開く").click();
    const separator = page.getByRole("separator", { name: "文書ナビゲーションの幅" });
    const before = Number(await separator.getAttribute("aria-valuenow"));
    const box = (await separator.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 10 }); await page.mouse.up();
    const after = (await separator.getAttribute("aria-valuenow"))!;
    expect(Number(after)).toBeGreaterThan(before);
    await page.reload();
    await expect(separator).toHaveAttribute("aria-valuenow", after);
    await expect(tree(page)).toBeVisible();
  });
  await test.step("戻る・進むでPageと見出し位置を復元", async () => {
    await open(page, server);
    await page.locator("nav ol li > a").last().click();
    const first = page.url();
    await page.getByRole("navigation", { name: "前後の文書" }).getByRole("button").first().click();
    const second = page.url();
    await page.goBack(); await expect(page).toHaveURL(first);
    await expect(page.locator(`[id="${decodeURIComponent(new URL(first).hash.slice(1))}"]`)).toBeInViewport();
    await page.goForward(); await expect(page).toHaveURL(second);
  });
  expect(Object.keys(await files(project.content))).toHaveLength(4);
});

test("CORE-MANUAL-A05: search states, keyboard selection, heading focus and copied URL", async ({ page, server }) => {
  await open(page, server);
  const start = page.url();
  await button(page, "全文検索を開く").click();
  const dialog = page.getByRole("dialog");
  const input = page.getByRole("textbox", { name: "文書を検索" });
  await expect(input).toHaveValue("");
  await expect(dialog.getByRole("option")).toHaveCount(0);
  await input.fill("unfindable-acceptance-92814");
  await expect(dialog.getByText(/見つかりません|0件|ありません/).first()).toBeVisible();
  await input.fill("目的");
  await expect.poll(() => dialog.getByRole("option").count()).toBeGreaterThan(1);
  const text = await dialog.getByRole("option").first().innerText();
  expect(text).toMatch(/受入ガイド|受入詳細/);
  expect(text).toContain("目的");
  expect(text.split("\n").filter(Boolean).length).toBeGreaterThanOrEqual(3);
  await input.press("ArrowDown"); await expect(dialog.getByRole("option").first()).toBeFocused();
  await page.keyboard.press("ArrowDown"); await expect(dialog.getByRole("option").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp"); await expect(dialog.getByRole("option").first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect.poll(() => new URL(page.url()).hash).not.toBe("");
  await expect(page.locator(`[id="${decodeURIComponent(new URL(page.url()).hash.slice(1))}"]`)).toBeFocused();
  await page.goBack(); await expect(page).toHaveURL(start);
  await button(page, "全文検索を開く").click();
  await input.press("Escape"); await expect(dialog).toBeHidden();
  await page.locator("nav ol li > a").last().click();
  const url = page.url();
  await page.getByRole("button", { name: /見出し.*リンク.*コピー|リンク.*コピー/ }).first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
});

test("CORE-MANUAL-A06: deep Folder/Page creation, collision, real YAML and validate", async ({ page, server, project }) => {
  test.setTimeout(90_000);
  expect(cli(project.root, "validate").status).toBe(0);
  const git = (...args: string[]) => spawnSync("git", args, { cwd: project.root, encoding: "utf8" });
  expect(git("init", "-q").status).toBe(0);
  expect(git("add", ".").status).toBe(0);
  expect(git("-c", "user.name=Acceptance", "-c", "user.email=acceptance@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", "baseline").status).toBe(0);
  await open(page, server);
  let parent = "";
  for (const title of ["manual-acceptance", "level-2", "level-3", "level-4"]) {
    await test.step(`Folder ${parent}/${title}: ID不要・確定前無変更・即時反映`, async () => {
      await create(page, project.content, "folder", title, parent);
      await button(page, "すべて展開").click();
      await expect(tree(page).getByText(title, { exact: true })).toBeVisible();
      expect((await stat(path.join(project.content, parent, title))).isDirectory()).toBe(true);
    });
    parent = [parent, title].filter(Boolean).join("/");
  }
  for (const title of ["manual-destination", "manual-archive-target"]) await create(page, project.content, "folder", title);
  let existing: { relativePath: string } | undefined;
  for (const [title, destination] of [["Core受入・編集対象", parent], ["削除確認1", "manual-archive-target"], ["削除確認2", "manual-archive-target"]] as const) {
    await test.step(`Page ${title}: ID不要・即時保存・ツリーとFolder一覧`, async () => {
      await create(page, project.content, "page", title, destination);
      const created = (await repository(page, server)).pages.find((item: { title: string }) => item.title === title);
      expect(created).toBeTruthy();
      if (title === "Core受入・編集対象") existing = created;
      expect(path.posix.dirname(created.relativePath)).toBe(destination);
      await button(page, "すべて展開").click();
      await expect(tree(page).getByText(title, { exact: true })).toBeVisible();
      await tree(page).getByText(destination.split("/").pop()!, { exact: true }).click();
      await expect(button(page, `${title} 文書`)).toBeVisible();
    });
  }
  await button(page, "すべて展開").click();
  const row = tree(page).getByRole("row").filter({ has: page.getByText("level-4", { exact: true }) });
  await expect(row).toHaveAttribute("aria-level", "4");
  await row.focus(); await page.keyboard.press("ArrowLeft"); await expect(row).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowRight"); await expect(row).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown"); await expect(row).not.toBeFocused();
  const file = path.join(project.content, existing!.relativePath);
  const source = await readFile(file, "utf8");
  const preview = await create(page, project.content, "page", "Core受入・編集対象", parent, "Core受入・編集対象-2");
  expect(preview).not.toContain(`content/${existing!.relativePath}`);
  expect(await readFile(file, "utf8")).toBe(source);
  const duplicates = (await repository(page, server)).pages.filter((item: { title: string }) => item.title === "Core受入・編集対象");
  expect(duplicates).toHaveLength(2);
  expect(duplicates[0].relativePath).not.toBe(duplicates[1].relativePath);
  const all = await files(project.content);
  expect(Object.keys(all).some(file => file.startsWith(`${parent}/`) && parse(all[file]!).kind === "Page")).toBe(true);
  const result = cli(project.root, "validate");
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(git("status", "--short").stdout.trim()).not.toBe("");
});

test.describe("newly created editing Page", () => {
test.use({ startMode: "editing" });
test("CORE-MANUAL-A07: Japanese composition, formatting, clipboard undo/redo and lossless YAML save", async ({ page, server, project }) => {
  test.setTimeout(60_000);
  const file = path.join(project.content, "acceptance/guide.yaml");
  const before = parse(await readFile(file, "utf8"));
  const editor = await edit(page, server);
  expect(page.url()).toContain("/pages/acceptance-guide/");
  await expect(page.locator('[class*="preview-pane"]')).toHaveCount(0);
  await page.getByRole("textbox", { name: "ページタイトル", exact: true }).fill("Core受入・編集対象 更新後");
  await expect(page.getByText("未保存", { exact: true }).first()).toBeVisible();
  await test.step("IME変換中は保存・焦点移動せず確定文字は重複しない", async () => {
    await editor.focus();
    await editor.dispatchEvent("compositionstart", { data: "" });
    await editor.dispatchEvent("compositionupdate", { data: "日本語変換" });
    await editor.dispatchEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, isComposing: true, keyCode: 229 });
    await editor.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, keyCode: 229 });
    await page.waitForTimeout(300); // Give a wrongly triggered save time to reach disk.
    await expect(editor).toBeFocused();
    expect(parse(await readFile(file, "utf8"))).toEqual(before);
    await editor.dispatchEvent("compositionend", { data: "" });
    await page.keyboard.insertText("日本語変換");
    expect((await editor.innerText()).split("日本語変換").length - 1).toBe(1);
  });
  await test.step("toolbar/keyboardの見出し・段落・強調・リスト・リンク・引用・code", async () => {
    await editor.focus(); await page.keyboard.press("Control+End"); await page.keyboard.press("Enter");
    await button(page, "見出し2").click(); await page.keyboard.insertText("受入見出し"); await page.keyboard.press("Enter");
    await page.keyboard.press("Control+b"); await page.keyboard.insertText("受入太字"); await page.keyboard.press("Control+b"); await page.keyboard.press("Enter");
    await button(page, "箇条書き").click(); await page.keyboard.insertText("受入項目"); await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
    await page.keyboard.type("> "); await page.keyboard.insertText("受入引用"); await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
    await page.keyboard.insertText("受入段落");
    await page.keyboard.press("Enter");
    await page.locator('summary[aria-label="その他の書式"]').click();
    await button(page, "コードブロック").click(); await page.keyboard.insertText("acceptance-code");
    await expect(editor.locator("h2").last()).toContainText("受入見出し");
    await expect(editor.locator("strong")).toContainText("受入太字");
    await expect(editor.locator("li")).toContainText("受入項目");
    await expect(editor.locator("blockquote")).toContainText("受入引用");
    await expect(editor.locator("pre")).toContainText("acceptance-code");
  });
  await editor.focus(); await page.keyboard.press("Control+End");
  await page.evaluate(() => navigator.clipboard.writeText("貼付日本語一行目\n貼付日本語二行目"));
  await page.keyboard.press("Control+V"); await expect(editor).toContainText("貼付日本語二行目");
  await button(page, "元に戻す").click(); await expect(editor).not.toContainText("貼付日本語二行目");
  await expect(editor).toContainText("日本語変換");
  await button(page, "やり直す").click(); await expect(editor).toContainText("貼付日本語二行目");
  // Apply the link last: the following save must preserve the selected link,
  // rather than inadvertently replacing it with the next typed paragraph.
  await editor.getByText("受入段落", { exact: true }).click();
  await page.keyboard.press("Home"); await page.keyboard.press("Shift+End");
  await button(page, "リンク").click();
  await page.getByRole("dialog").getByRole("textbox", { name: "リンク先URL" }).fill("https://example.com/acceptance");
  await button(page.getByRole("dialog"), "挿入").click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(editor.locator('a[href="https://example.com/acceptance"]')).toContainText("受入段落");
  await page.waitForTimeout(300); // Milkdown's markdown callback is debounced.
  await page.route("**/api/v1/pages/**", async route => {
    if (["PATCH", "PUT", "POST"].includes(route.request().method())) await new Promise(resolve => setTimeout(resolve, 300));
    await route.continue();
  });
  await button(page, "保存").first().click();
  await expect(page.getByText("保存中", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/YAMLへ保存しました/).first()).toBeVisible();
  await expect(button(page, "編集")).toBeVisible();
  const text = await page.locator("article.document section[data-block-id]").allTextContents();
  expect(text.join("\n")).toContain("貼付日本語二行目");
  await page.reload(); await expect(button(page, "編集")).toBeVisible();
  expect(await page.locator("article.document section[data-block-id]").allTextContents()).toEqual(text);
  const after = parse(await readFile(file, "utf8"));
  expect(after.metadata.title).toBe("Core受入・編集対象 更新後");
  const markdown = after.spec.blocks.filter((block: { type: string }) => block.type === "rich-text").map((block: { content: string }) => block.content).join("\n");
  for (const expected of ["## 受入見出し", "**受入太字**", "受入項目", "> 受入引用", "https://example.com/acceptance", "```", "acceptance-code", "貼付日本語二行目"]) expect(markdown).toContain(expected);
  const normalized = structuredClone(after);
  normalized.metadata.title = before.metadata.title;
  for (const block of normalized.spec.blocks) {
    const original = before.spec.blocks.find((item: { id: string }) => item.id === block.id);
    expect(original).toBeTruthy();
    if (block.type === "rich-text") block.content = original.content;
  }
  expect(normalized).toEqual(before);
  expect(Object.keys(await files(project.content))).toContain("acceptance/guide.yaml");
  const result = cli(project.root, "validate");
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
});

test("CORE-MANUAL-A08: cancel, Page/Folder/settings guards and browser unload preserve unsaved input", async ({ page, project, server }) => {
  test.setTimeout(60_000);
  const file = path.join(project.content, "acceptance/guide.yaml");
  const saved = await readFile(file, "utf8");
  const marker = "保存してはいけない一時入力";
  let editor = await edit(page, server);
  await append(page, editor, marker);
  const cancel = () => button(page, "キャンセル").first().click();
  await cancel();
  await expect(page.getByRole("heading", { name: "未保存の変更があります" })).toBeVisible();
  await button(page, "編集を続ける").click();
  await expect(editor).toContainText(marker); await expect(editor).toBeFocused();
  await cancel(); await button(page, "変更を破棄").click();
  await expect(button(page, "編集")).toBeVisible();
  await expect(page.locator("#document-content")).not.toContainText(marker);
  expect(await readFile(file, "utf8")).toBe(saved);
  for (const destination of ["別Page", "別Folder", "設定"]) await test.step(destination, async () => {
    editor = await edit(page, server); await append(page, editor, marker);
    await button(page, "すべて展開").click();
    const navigate = () => destination === "設定" ? button(page, "設定").click() : tree(page).getByText(destination === "別Page" ? "受入詳細" : "受入の節", { exact: true }).click();
    const url = page.url();
    await navigate(); await expect(page.getByRole("heading", { name: "未保存の変更があります" })).toBeVisible();
    expect(page.url()).toBe(url);
    await button(page, "編集を続ける").click();
    await expect(editor).toContainText(marker); await expect(editor).toBeFocused();
    await navigate(); await button(page, "変更を破棄").click();
    await expect(editor).toBeHidden();
    if (destination === "設定") await expect(page.getByRole("heading", { name: "設定・管理詳細" })).toBeVisible();
    else await expect(page.getByRole("heading", { level: 1 })).toHaveText(destination === "別Page" ? "受入詳細" : "受入の節");
    expect(await readFile(file, "utf8")).toBe(saved);
    await open(page, server);
    await expect(page.locator("#document-content")).not.toContainText(marker);
  });
  for (const action of ["reload", "close"]) await test.step(`ブラウザ${action}: beforeunload拒否で保持`, async () => {
    editor = await edit(page, server); await append(page, editor, marker);
    const dialog = page.waitForEvent("dialog");
    const operation = action === "reload" ? page.reload({ timeout: 2000 }).catch(() => {}) : page.close({ runBeforeUnload: true });
    const prompt = await dialog;
    expect(prompt.type()).toBe("beforeunload"); await prompt.dismiss(); await operation;
    expect(page.isClosed()).toBe(false); await expect(editor).toContainText(marker);
    expect(await readFile(file, "utf8")).toBe(saved);
  });
  await cancel(); await button(page, "変更を破棄").click();
});

test.describe("CORE-MANUAL-D02: malformed configuration", () => {
  test.use({ startMode: "malformed" });
  test("diagnostic and parser reason, no setup, CLI failure without writes", async ({ page, server, project }) => {
    await page.goto(server, { waitUntil: "networkidle" });
    await expect(page.getByText(/設定ファイルを確認してください/)).toBeVisible();
    await expect(page.getByRole("list", { name: "セットアップの進行状況" })).toHaveCount(0);
    await expect(page.locator("body")).toContainText(/YAML|解析|schemaVersion/i);
    await expect(page.getByText(/line 2/)).toBeVisible();
    const result = cli(project.root, "validate");
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/yaml|schemaVersion|config|設定/i);
    expect(await readFile(project.config, "utf8")).toBe("schemaVersion: [\n");
    expect(await readdir(project.root)).toEqual(["vellym.config.yaml"]);
  });
});

test.describe("CORE-MANUAL-B01: initialized but empty", () => {
  test.use({ startMode: "empty" });
  test("empty workspace remains ready and creates first Folder/Page with validate", async ({ page, server, project }) => {
    await page.goto(server, { waitUntil: "networkidle" });
    await expect(page.getByRole("list", { name: "セットアップの進行状況" })).toHaveCount(0);
    await expect(page.getByText("まだ文書がありません")).toBeVisible();
    await expect(button(page, "新規作成")).toBeVisible();
    await expect(tree(page)).toBeVisible();
    await button(page, "全文検索を開く").click();
    await page.getByRole("textbox", { name: "文書を検索" }).fill("存在しない検索語");
    await expect(page.getByText(/0件/).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await button(page, "設定").click();
    await expect(page.getByRole("heading", { name: "設定・管理詳細" })).toBeVisible();
    const response = await page.request.get(`${server}/api/v1/repository`);
    expect(response.ok()).toBe(true);
    expect((await response.json()).diagnostics).toHaveLength(0);
    await expect(page.getByRole("region", { name: "読み込みの問題" }).getByText("読み込めない文書はありません。")).toBeVisible();
    await page.goto(server, { waitUntil: "networkidle" });
    await create(page, project.content, "folder", "最初のフォルダ");
    await create(page, project.content, "page", "最初のページ");
    await page.reload();
    await expect(tree(page)).toBeVisible();
    const all = await files(project.content);
    expect(Object.values(all).filter(source => parse(source).kind === "Folder")).toHaveLength(1);
    expect(Object.values(all).filter(source => parse(source).kind === "Page")).toHaveLength(1);
    const result = cli(project.root, "validate", "--json");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data.pages).toHaveLength(1);
  });
});
