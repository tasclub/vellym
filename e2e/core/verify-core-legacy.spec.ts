import { execFileSync } from "node:child_process";
import { cp, mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { test as base, expect, repositoryRoot } from "../fixtures";

// Same corpus and CommonMark as verify-core.mjs: the 100th page is the unique search hit.
function pageYaml(index: number): string {
  const id = String(index).padStart(3, "0");
  return `apiVersion: vellym.tasclub.com/v1alpha1
kind: Page
metadata:
  name: page-${id}
  title: 検証ページ ${id}
spec:
  blocks:
    - id: body
      type: rich-text
      format: commonmark
      content: |
        ## 概要

        ${index === 99 ? "検証目印-099" : `検証本文-${id}`}

        **太字**と*強調*、[リンク](https://example.com)、\`code\`。

        - 項目1
        - 項目2

        > 引用

        \`\`\`text
        code block
        \`\`\`

        編集位置:
`;
}

const test = base.extend({
  project: async ({ project }, use) => {
    // Replace, rather than add to, the default single Page.
    await writeFile(project.pageFile, "apiVersion: vellym.tasclub.com/v1alpha1\nkind: Page\nmetadata: [\n");
    await writeFile(project.config, 'schemaVersion: "1.0"\ncontentRoot: content\noutputDir: dist\nui:\n  language: ja\nplugins: []\n');
    for (let folder = 0; folder < 10; folder++) await mkdir(path.join(project.content, `section-${folder}`));
    await Promise.all(Array.from({ length: 100 }, (_, i) =>
      writeFile(path.join(project.content, `section-${Math.floor(i / 10)}/page-${String(i).padStart(3, "0")}.yaml`), pageYaml(i))));
    await use(project);
  }
});
test.use({ viewport: { width: 1440, height: 900 } });

const gitTest = test.extend({
  project: async ({ project }, use) => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project.root, stdio: "pipe" });
    git("init"); git("config", "user.name", "History test"); git("config", "user.email", "history@example.invalid");
    git("add", "."); git("commit", "-m", "Initial document");
    const original = path.join(project.content, "section-0/page-000.yaml");
    await writeFile(original, pageYaml(0).replace("検証本文-000", "Committed second version"));
    git("add", "."); git("commit", "-m", "Second version");
    git("mv", "content/section-0/page-000.yaml", "content/section-0/moved.yaml");
    git("commit", "-m", "Move document");
    await writeFile(path.join(project.content, "section-0/moved.yaml"), pageYaml(0).replace("検証本文-000", "Working version " + "長い行".repeat(120)));
    await use(project);
  }
});

for (const width of [390, 1024, 1280]) gitTest(`Git history real commits, rename, keyboard and a11y ${width}px`, async ({ page, server, request }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${server}/ja/pages/page-000/`);
  await expect(page.getByRole("heading", { name: "検証ページ 000", exact: true })).toBeVisible();
  const response = await request.get(`${server}/api/v1/git/history?path=section-0%2Fmoved.yaml&limit=50`);
  expect(response.ok()).toBe(true); expect((await response.json()).data.available).toBe(true);
  await page.getByRole("button", { name: "履歴", exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(4);
  await expect(page.getByText("移動: section-0/page-000.yaml → section-0/moved.yaml", { exact: true })).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("option").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByText("この2つの版に違いはありません。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "今との差分", exact: true }).click();
  await expect(page.getByRole("table")).toBeVisible();
  const overflow = await page.evaluate(() => [...document.querySelectorAll(".document-paper, main"), document.documentElement].map(el => ({ width: el.clientWidth, scroll: el.scrollWidth })));
  expect(overflow.every(m => m.scroll <= m.width)).toBe(true);
  await axe(page, `history ${width}`);
  await page.getByRole("button", { name: "この版を表示", exact: true }).click();
  await expect(page.getByText("Committed second version", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "編集", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "この版と今の差分", exact: true }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await page.reload(); await expect(page.getByRole("listbox")).toBeVisible();
  expect(new URL(page.url()).searchParams.has("history")).toBe(true);
  await page.getByRole("button", { name: "文書に戻る", exact: true }).click();
  await expect(page.getByRole("button", { name: "履歴", exact: true })).toBeFocused();
  await page.goBack(); await expect(page.getByRole("listbox")).toBeVisible();
  await page.goBack(); await expect(page.getByRole("button", { name: "履歴", exact: true })).toBeVisible();
});

gitTest("Git history edge states: paging, shallow, folding, layout, unreadable, new, retry, unavailable", async ({ page, server, request, allowedErrors }) => {
  allowedErrors.push(/^Failed to load resource: the server responded with a status of 500 \(Internal Server Error\) \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/git\/(?:status|history\?path=section-0%2Fmoved\.yaml&limit=50&offset=0)\)$/);
  const response = await request.get(`${server}/api/v1/git/history?path=section-0%2Fmoved.yaml`);
  expect(response.ok()).toBe(true);
  const envelope = await response.json();
  const commits = Array.from({ length: 51 }, (_, i) => ({ hash: i.toString(16).padStart(40, "0"), date: "2026-11-10T12:00:00Z", author: "UI fixture", subject: `Commit ${i}` }));
  let state = "pages", fail = false;
  await page.route("**/api/v1/git/**", async route => {
    const url = new URL(route.request().url());
    if (fail) return route.fulfill({ status: 500, json: { error: { code: "INTERNAL", message: "failure" } } });
    let data;
    if (url.pathname.endsWith("history")) {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      data = state === "unavailable" ? { available: false, reason: "unavailable" } : {
        available: true, shallow: true, tracked: state !== "untracked", uncommitted: state === "new",
        commits: state === "pages" ? commits.slice(offset, offset + 50) : [], nextOffset: state === "pages" && offset === 0 ? 50 : null
      };
    } else if (url.pathname.endsWith("content")) data = { available: true, shallow: false, source: "[broken" };
    else data = { available: true, shallow: false, diff: state === "pages" ? `@@ -1,22 +1,22 @@\n${" context\n".repeat(10)}-old\n+new\n${" context\n".repeat(10)}` : "" };
    await route.fulfill({ json: { ...envelope, data } });
  });
  await page.goto(`${server}/ja/pages/page-000/?history`);
  await expect(page.getByRole("option")).toHaveCount(50);
  await page.getByRole("button", { name: "さらに表示", exact: true }).click();
  await expect(page.getByText("これより前の履歴は、このリポジトリに含まれていません（shallow clone）。", { exact: true })).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(51);
  await page.getByRole("button", { name: "7行の変更なし", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "7行の変更なし", exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "1列", exact: true }).click(); await page.reload();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("button", { name: "1列", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.getByRole("button", { name: "左右", exact: true })).not.toBeVisible();
  await page.getByRole("button", { name: "この版を表示", exact: true }).click();
  await expect(page.getByText("この版は表示できません。差分は見られます。", { exact: true })).toBeVisible();
  state = "new"; await page.reload();
  await expect(page.getByText("このファイルはまだコミットされていません。", { exact: true })).toBeVisible();
  await expect(page.getByText("この2つの版に違いはありません。", { exact: true })).toBeVisible();
  fail = true; await page.reload(); await expect(page.getByRole("alert")).toBeVisible();
  fail = false; await page.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  for (state of ["unavailable", "untracked"]) {
    await page.goto(`${server}/ja/pages/page-000/`);
    await expect(page.getByRole("heading", { name: "検証ページ 000", exact: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("button", { name: "履歴", exact: true })).toHaveCount(0);
  }
});

const treeTest = base.extend<{ treeLanguage: string }>({
  treeLanguage: ["ja", { option: true }],
  project: async ({ project, treeLanguage }, use) => {
    await unlink(project.pageFile);
    await writeFile(project.config, `schemaVersion: "1.0"\ncontentRoot: content\noutputDir: dist\nui:\n  language: ${treeLanguage}\nplugins: []\n`);
    const headings = ["## 概要", "### 目的", "### 範囲", "## 文書ツリーの展開状態を保存して再読込後も同じ形で開く", "### 初回の展開", "### 再読込", "## 左サイドバーの開閉を文書ナビゲーションの見出し行へ移す", "### 閉じる", "### 開く", "## 全展開と全折りたたみのボタンを狭い幅でも一行に収める", "### 220px", "### 268px", "## 関連"];
    const write = async (file: string, name: string, body: string) => {
      const target = path.join(project.content, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, `apiVersion: vellym.tasclub.com/v1\nkind: Page\nmetadata:\n  name: ${name}\n  title: ${name}\nspec:\n  locale: ja\n  blocks:\n    - id: body\n      type: rich-text\n      content: |\n${body.split("\n").map(line => `        ${line}`).join("\n")}\n`);
    };
    await write("index.yaml", "index", headings.map(h => `${h}\n\n本文。`).join("\n\n"));
    await write("alpha/a1.yaml", "a1", "本文"); await write("alpha/nested/n1.yaml", "n1", "本文"); await write("beta/b1.yaml", "b1", "本文");
    await use(project);
  }
});

for (const language of ["ja", "en"]) treeTest.describe(`tree ${language}`, () => {
  treeTest.use({ treeLanguage: language, viewport: { width: 1440, height: 900 } });
  treeTest("expansion persistence, pointer/keyboard rail, toolbar widths and outline rows", async ({ page, server }, testInfo) => {
    await page.goto(`${server}/ja/pages/index/`);
    const tree = page.getByRole("treegrid");
    await expect(tree).toBeVisible();
    await page.waitForLoadState("networkidle");
    if (language === "ja") {
      const state = () => tree.getByRole("row").evaluateAll(rows => Object.fromEntries(rows.filter(row => row.hasAttribute("aria-expanded")).map(row => [row.textContent!.trim().match(/^[a-z0-9-]+/)?.[0], row.getAttribute("aria-expanded")])));
      await expect.poll(state).toMatchObject({ alpha: "true", beta: "true" });
      expect((await state()).nested).not.toBe("true");
      await page.getByRole("button", { name: "すべて折りたたむ", exact: true }).click();
      await page.reload(); await expect(tree).toBeVisible();
      await expect.poll(state).toMatchObject({ alpha: "false", beta: "false" });
      await tree.getByRole("row").filter({ hasText: /^beta/ }).first().focus();
      await page.keyboard.press("ArrowRight");
      await expect.poll(state).toMatchObject({ beta: "true" });
      // Wait for the persisted state, not just a transient DOM update.
      await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage))).toContain("beta");
      await page.reload(); await expect(tree).toBeVisible();
      await expect.poll(state).toMatchObject({ alpha: "false", beta: "true" });
      const nav = page.locator('aside[aria-label="文書ナビゲーション"]');
      const close = page.getByRole("button", { name: "文書ナビゲーションを閉じる" }), open = page.getByRole("button", { name: "文書ナビゲーションを開く" });
      await close.click(); await expect(nav).not.toBeVisible(); await open.click(); await expect(nav).toBeVisible();
      await close.focus(); await page.keyboard.press("Enter"); await expect(open).toBeVisible();
      await open.focus(); await page.keyboard.press("Enter"); await expect(close).toBeVisible();
      await expect(page.locator("header").getByRole("button", { name: /^文書ナビゲーション/ }).filter({ visible: true })).toHaveCount(0);
    }
    const separator = page.getByRole("separator", { name: /^(文書ナビゲーションの幅|Document navigation width)$/ });
    for (const target of [268, 220]) {
      await separator.focus();
      for (const [key, direction] of [["ArrowLeft", -1], ["ArrowRight", 1]] as const) {
        for (let i = 0; i < 40; i++) {
          const previous = Number(await separator.getAttribute("aria-valuenow"));
          if (direction === -1 ? previous <= target : previous >= target) break;
          await page.keyboard.press(key);
          await expect(separator).toHaveAttribute("aria-valuenow", String(Math.min(420, Math.max(220, previous + direction * 12))));
        }
      }
      await expect(separator).toHaveAttribute("aria-valuenow", String(target));
      for (const label of language === "ja" ? ["すべて展開", "すべて折りたたむ"] : ["Expand all", "Collapse all"]) {
        const fit = await page.getByRole("button", { name: label, exact: true }).evaluate(el => {
          const s = getComputedStyle(el), line = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.5;
          const padding = parseFloat(s.paddingTop) + parseFloat(s.paddingBottom) + parseFloat(s.borderTopWidth) + parseFloat(s.borderBottomWidth);
          const r = el.getBoundingClientRect(), panel = el.closest("aside")!.getBoundingClientRect();
          return { scroll: el.scrollWidth, client: el.clientWidth, height: r.height, limit: line * 1.5 + padding, right: r.right, panelRight: panel.right };
        });
        expect(fit.scroll).toBeLessThanOrEqual(fit.client); expect(fit.height).toBeLessThan(fit.limit); expect(fit.right).toBeLessThanOrEqual(fit.panelRight + 0.5);
      }
    }
    if (language === "ja") {
      const rows = await page.evaluate(() => [...document.querySelectorAll("nav ol li > a")].map(a => {
        const li = a.closest("li")!, s = getComputedStyle(li), own = getComputedStyle(a);
        const inner = li.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
        const line = parseFloat(own.lineHeight) || parseFloat(own.fontSize) * 1.5;
        const content = a.getBoundingClientRect().height - parseFloat(own.paddingTop) - parseFloat(own.paddingBottom) - parseFloat(own.borderTopWidth) - parseFloat(own.borderBottomWidth);
        return { gap: Math.abs(a.getBoundingClientRect().width - inner), lines: Math.round(content / line) };
      }));
      expect(rows.length).toBeGreaterThanOrEqual(12); expect(rows.every(row => row.gap <= 1)).toBe(true);
      await testInfo.attach("outline-lines", { body: JSON.stringify(rows), contentType: "application/json" });
    }
  });
});

async function axe(page: Page, state: string) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations, state).toEqual([]);
}

test("100 Pages: isolated YAML, skip link, browse/settings/folder/search/reflow accessibility", async ({ page, server, request }) => {
  const repository = await request.get(`${server}/api/v1/repository`);
  expect(repository.ok()).toBe(true);
  const body = await repository.json();
  expect(body.data.pages).toHaveLength(100);
  expect(body.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ file: "topic.yaml" })]));
  const search = await request.get(`${server}/api/v1/search?q=${encodeURIComponent("検証目印-099")}`);
  expect(search.ok()).toBe(true);
  expect((await search.json()).data).toMatchObject({ total: 1, results: [{ pageId: "page-099" }] });
  await page.goto(server);
  await expect(page.getByRole("button", { name: "編集", exact: true })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toContainText("本文へ移動");
  await page.keyboard.press("Enter");
  await expect(page.locator("#document-content")).toBeFocused();
  await axe(page, "browse");
  expect(await page.getByText("100", { exact: true }).count()).toBeGreaterThanOrEqual(1);
  await expect(page.getByRole("navigation", { name: "前後の文書" })).toHaveCount(1);
  await page.getByRole("button", { name: /^設定/ }).click();
  await expect(page.getByRole("heading", { name: "設定・管理詳細" })).toBeVisible();
  expect(await page.getByText(/topic\.yaml/).count()).toBeGreaterThanOrEqual(1);
  await axe(page, "settings loading problems");
  await page.getByRole("button", { name: "文書", exact: true }).click();
  const folder = page.getByRole("treegrid", { name: "文書" }).getByText("section-0", { exact: true });
  await expect(folder).toHaveCount(1);
  await folder.click();
  await expect(page.getByRole("heading", { name: "section-0", level: 1 })).toBeVisible();
  expect(await page.getByText("検証ページ 000", { exact: true }).count()).toBeGreaterThanOrEqual(1);
  await axe(page, "folder");
  await page.getByRole("button", { name: "検証ページ 000 文書", exact: true }).click();
  await page.getByRole("button", { name: "全文検索を開く" }).click();
  await page.getByRole("textbox", { name: "文書を検索" }).fill("検証目印-099");
  await expect(page.getByRole("option", { name: /検証ページ 099/ })).toBeVisible();
  await axe(page, "search dialog");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 320, height: 800 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const reflow = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  expect(reflow.scroll).toBeLessThanOrEqual(reflow.client);
  await axe(page, "320px / 200%");
});

test("committed Japanese input, undo/redo, clipboard, responsive draft and CommonMark save", async ({ page, context, server, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  await page.goto(`${server}/ja/pages/page-000/`);
  await page.getByRole("button", { name: "編集", exact: true }).click();
  const editor = page.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await axe(page, "editor");
  await editor.click();
  await editor.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element); range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges(); selection?.addRange(range);
  });
  // This is committed text, just as in the old check, not a claim to simulate an OS IME.
  await page.keyboard.insertText("日本語入力");
  await expect(editor).toContainText("日本語入力");
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(editor).not.toContainText("日本語入力");
  await page.getByRole("button", { name: "やり直す" }).click();
  await expect(editor).toContainText("日本語入力");
  await editor.click();
  await page.evaluate(() => navigator.clipboard.writeText("貼り付け確認"));
  await page.keyboard.press("Control+V");
  await expect(editor).toContainText("貼り付け確認");
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.locator(".edit-mobile-fallback")).toBeVisible();
  await expect(page.getByText("この幅では閲覧だけができます。本文とチケットの項目の編集は、幅768px以上の画面で行ってください。", { exact: true })).toBeVisible();
  await expect(editor).not.toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(editor).toBeVisible();
  await expect(editor).toContainText("日本語入力");
  await expect(editor).toContainText("貼り付け確認");
  await page.getByRole("button", { name: /^設定/ }).click();
  await expect(page.getByRole("heading", { name: "未保存の変更があります" })).toBeVisible();
  await page.getByRole("button", { name: "編集を続ける" }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/YAMLへ保存しました/)).toBeVisible();
  const saved = await request.get(`${server}/api/v1/pages/page-000`);
  expect(saved.ok()).toBe(true);
  const markdown = (await saved.json()).data.knownBlocks[0].content;
  for (const text of ["**太字**", "*強調*", "[リンク](https://example.com)", "`code`", "> 引用", "```text", "日本語入力", "貼り付け確認"]) expect(markdown).toContain(text);
  expect(markdown).toMatch(/^[-*+] 項目1$/m);
  await page.reload();
  await expect(page.locator("#document-content")).toContainText("日本語入力");
  await expect(page.locator("#document-content")).toContainText("貼り付け確認");
});

// Use a private copy: even a future accidental write must never change the public demo corpus.
const demoTest = base.extend({
  plugins: ["tickets", "kanban", "wbs"],
  project: async ({ project }, use) => {
    await unlink(project.pageFile);
    await cp(path.join(repositoryRoot, "how-to-use/content"), project.content, { recursive: true });
    await writeFile(project.config, 'schemaVersion: "1.0"\ncontentRoot: content\noutputDir: dist\nui:\n  language: ja\ni18n:\n  defaultLocale: ja\nplugins: ["@vellym/tickets", "@vellym/kanban", "@vellym/wbs"]\n');
    await use(project);
  }
});
// Additional legacy sections are kept as separate tests, never hidden by a single browse assertion.
demoTest.describe("ticket width contracts", () => {
  for (const width of [390, 1280]) {
    demoTest(`ticket views ${width}px`, async ({ page, server }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${server}/ja/pages/demo-tickets/`);
      const overflow = async () => {
        const m = await page.evaluate(() => ({ width: document.scrollingElement!.scrollWidth, client: document.scrollingElement!.clientWidth, left: document.scrollingElement!.scrollLeft }));
        expect(m.width).toBeLessThanOrEqual(m.client); expect(m.left).toBe(0);
      };
      for (const name of ["カンバン", "チケット一覧", "WBS"]) {
        const button = page.getByRole("button", { name, exact: true });
        await expect(button).toBeVisible(); await overflow(); await button.click();
        if (name === "チケット一覧" && width === 390) {
          const table = page.locator("table").first(), region = table.locator("..");
          await expect(region).toHaveAttribute("tabindex", "0");
          await expect(region).toHaveAttribute("role", "region");
          await expect(region).toHaveAttribute("aria-label", (await table.locator("caption").textContent())!);
          await page.evaluate(() => (document.activeElement as HTMLElement).blur());
          for (let i = 0; i < 200 && !await region.evaluate(el => el === document.activeElement); i++) await page.keyboard.press("Tab");
          await expect(region).toBeFocused();
          expect(await region.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe("none");
          for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
          await expect.poll(() => region.evaluate(el => {
            const r = el.getBoundingClientRect(), last = el.querySelector("thead th:last-child")!.getBoundingClientRect();
            return el.scrollLeft > 0 && last.left >= r.left - 1 && last.right <= r.right + 1;
          })).toBe(true);
          await page.setViewportSize({ width: 1280, height: 900 });
          await expect(region).not.toHaveAttribute("tabindex");
          await expect.poll(() => region.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
          await page.setViewportSize({ width, height: 900 });
          await expect(region).toHaveAttribute("tabindex", "0");
        }
        if (name === "WBS") await expect(page.locator(".wbs-row[data-ticket-name] .wbs-left").first()).toBeVisible();
        await overflow();
      }
      const wbs = async () => {
        const m = await page.evaluate(() => {
          const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON();
          return { left: rect(".wbs-row[data-ticket-name] .wbs-left"), row: rect(".wbs-row[data-ticket-name]"), header: rect('[class*="document-header_"]'), scroll: document.scrollingElement!.scrollLeft,
            buttons: [...document.querySelectorAll("button")].filter(b => ["カンバン", "チケット一覧", "このチケット管理の設定", "WBS"].includes(b.textContent!.trim())).map(b => b.getBoundingClientRect().toJSON()) };
        });
        expect(m.left.left).toBeGreaterThanOrEqual(0); expect(m.left.right).toBeLessThanOrEqual(width);
        expect(m.left.width).toBe(width === 390 ? 168 : 400); expect(m.row.height).toBe(width === 390 ? 44 : 36); expect(m.scroll).toBe(0);
        expect(m.buttons).toHaveLength(4);
        for (const b of m.buttons) { expect(b.height).toBe(34); expect(b.left).toBeGreaterThanOrEqual(m.header.left); expect(b.right).toBeLessThanOrEqual(m.header.right); }
        if (width === 1280) expect(new Set(m.buttons.map(b => b.top)).size).toBe(1);
      };
      await wbs();
      await page.locator(".wbs-scroll").evaluate(el => { el.scrollLeft = 400; el.scrollTop = 100; });
      await wbs(); await page.reload();
      await page.getByRole("button", { name: "WBS", exact: true }).click();
      await expect(page.locator(".wbs-row[data-ticket-name] .wbs-left").first()).toBeVisible(); await wbs();
      await page.goto(`${server}/ja/pages/overview/`);
      await expect(page.getByRole("heading", { name: "Vellymとは", level: 1, exact: true })).toBeVisible();
      if (width === 390) {
        await expect(page.getByRole("button", { name: "編集", exact: true })).toHaveCount(0);
        await page.locator("header").getByRole("button", { name: "文書ナビゲーションを開く", exact: true }).click();
        await expect(page.getByRole("button", { name: "新規作成", exact: true })).toHaveCount(0);
      } else {
        await expect(page.getByRole("button", { name: "編集", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "新規作成", exact: true })).toBeVisible();
      }
      await page.goto(`${server}/ja/pages/ticket-01m0m000000000000000000001/`);
      const fields = page.locator('dl[class*="plugin-detail-fields"]');
      await expect(fields).toBeVisible();
      const edit = page.getByRole("button", { name: "編集", exact: true });
      if (width === 390) await expect(edit).toHaveCount(0); else await expect(edit).toBeVisible();
      const layout = await fields.evaluate(dl => {
        const items = [...dl.children], narrow = items.filter(el => !el.hasAttribute("data-wide"));
        return { lefts: [...new Set(narrow.map(el => Math.round(el.querySelector("dt")!.getBoundingClientRect().left)))], wide: items.filter(el => el.hasAttribute("data-wide")).map(el => Math.round(el.getBoundingClientRect().width)), width: Math.round(dl.getBoundingClientRect().width), labels: items.map(el => el.querySelector("dt")!.textContent!.trim()) };
      });
      expect(layout.lefts).toHaveLength(width >= 1024 ? 2 : 1);
      expect(layout.wide.length).toBeGreaterThan(0);
      expect(layout.wide.every(w => w === layout.width)).toBe(true);
      expect(layout.labels).not.toContain("親");
      if (width >= 1024) {
        const referenced = page.locator('section[aria-labelledby="plugin-referenced-by"]').first();
        await expect(referenced.getByRole("heading")).toHaveText("このページを参照している");
        const child = referenced.getByRole("button").first(), title = (await child.textContent())!.trim();
        await child.click(); await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
        await page.goto(`${server}/ja/pages/ticket-01m0m000000000000000000001/`);
        await expect(fields).toBeVisible(); await edit.click();
        await expect(fields.locator("dt").filter({ hasText: /^親$/ })).toBeVisible();
        await page.getByRole("button", { name: "キャンセル", exact: true }).first().click();
      }
    });
  }
});
