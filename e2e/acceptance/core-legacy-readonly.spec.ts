import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { stringify } from "yaml";
import { cliPath, test as base, expect } from "../fixtures.js";

// The same content is served by dev for mobile and built to real files for static.
const test = base.extend({
  project: async ({ project }, use) => {
    await writeFile(project.config, stringify({
      schemaVersion: "1.0", contentRoot: "content", outputDir: "dist/vellym",
      ui: { language: "ja" }, i18n: { defaultLocale: "ja" }, plugins: []
    }));
    await mkdir(path.join(project.content, "manual"), { recursive: true });
    await writeFile(path.join(project.content, "manual/_index.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Folder",
      metadata: { title: "閲覧受入" }, spec: { locale: "ja", order: ["source.yaml", "target.yaml", "unsupported.yaml"] }
    }));
    const pages = [
      ["source", "静的リンク元", "モバイル検索固有語\n\n## 静的見出し\n\n本文 [[static-target]] と [[static-missing]]\n"],
      ["target", "静的リンク先", "## 遷移先見出し\n\n遷移先本文\n"],
      ["unsupported", "未対応block保持確認", "## 表示できる本文\n\nこの本文は閲覧できる。\n"],
      ["archived", "アーカイブ文書", "非表示\n"]
    ];
    await mkdir(path.join(project.content, "_archive"), { recursive: true });
    for (const [name, title, content] of pages) {
      const directory = name === "archived" ? "_archive" : "manual";
      await writeFile(path.join(project.content, directory, `${name}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind: "Page",
        metadata: { name: `static-${name}`, title },
        spec: { locale: "ja", blocks: [
          { id: "body", type: "rich-text", format: "commonmark", content },
          ...(name === "unsupported" ? [{ id: "future", type: "future-widget", value: "keep-this-exact-value" }] : [])
        ] }
      }));
    }
    await use(project);
  }
});

async function noHorizontalOverflow(page: Page, selector: string) {
  expect(await page.locator(selector).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
}

test("CORE-MANUAL-A16: mobile drawer, reading navigation and no editing", async ({ project, server, page }) => {
  const sourceFile = path.join(project.content, "manual/source.yaml");
  const original = await readFile(sourceFile, "utf8");
  const writes: string[] = [];
  page.on("request", request => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(`${request.method()} ${request.url()}`);
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${server}/ja/pages/static-source/`, { waitUntil: "networkidle" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const open = button("文書ナビゲーションを開く");
  const drawer = page.getByRole("dialog", { name: "文書ナビゲーション" });

  await test.step("body fits; drawer closes and returns focus", async () => {
    await expect(page.getByText("モバイル検索固有語")).toBeVisible();
    await noHorizontalOverflow(page, "#document-content");
    await open.focus();
    await open.click();
    await expect(drawer).toBeVisible();
    await button("文書ナビゲーションを閉じる").click();
    await expect(drawer).toBeHidden();
    await expect(open).toBeFocused();
  });
  await test.step("reach Folder and Page from drawer", async () => {
    await open.click();
    await expect(drawer.getByRole("treegrid", { name: "文書" })).toBeVisible();
    await drawer.getByText("閲覧受入", { exact: true }).click();
    await expect(drawer).toBeHidden();
    await open.click();
    await drawer.getByRole("button", { name: "すべて展開" }).click();
    await drawer.getByText("静的リンク元", { exact: true }).click();
    await expect(page.getByRole("heading", { name: "静的リンク元", exact: true })).toBeVisible();
  });
  await test.step("search reaches Page; outline reaches heading", async () => {
    await button("全文検索を開く").click();
    await page.getByRole("textbox", { name: "文書を検索" }).fill("モバイル検索固有語");
    await page.getByRole("option").filter({ hasText: "静的リンク元" }).first().click();
    await expect(page.getByRole("heading", { name: "静的リンク元", exact: true })).toBeVisible();
    await page.locator("summary").filter({ hasText: "見出し" }).click();
    await page.getByRole("link", { name: "静的見出し", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: "静的見出し", exact: true })).toBeFocused();
  });
  await test.step("previous/next controls navigate", async () => {
    const nav = page.getByRole("navigation", { name: "前後の文書" });
    await nav.scrollIntoViewIfNeeded();
    await expect(nav.getByRole("button")).toHaveCount(2);
    await expect(nav.getByRole("button").first()).toBeVisible();
    await nav.getByRole("button").first().click();
    await expect(page.getByRole("heading", { name: "静的リンク元", exact: true })).toHaveCount(0);
    await page.getByRole("navigation", { name: "前後の文書" }).getByRole("button").last().click();
    await expect(page.getByRole("heading", { name: "静的リンク元", exact: true })).toBeVisible();
  });
  await page.goto(`${server}/ja/pages/static-source/`, { waitUntil: "networkidle" });
  await test.step("edit entry points and edit shortcut cannot mutate mobile content", async () => {
    await expect(button("編集")).toBeHidden();
    await expect(button("新規作成")).toBeHidden();
    await page.locator("#document-content").click();
    await page.keyboard.press("e");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.locator('[contenteditable="true"]')).toHaveCount(0);
    await expect(button("保存")).toBeHidden();
    await expect(page.getByRole("heading", { name: "静的リンク元", exact: true })).toBeVisible();
    await page.reload({ waitUntil: "networkidle" });
    expect(await readFile(sourceFile, "utf8")).toBe(original);
    expect(writes).toEqual([]);
  });
  await test.step("200% text keeps content and drawer controls reachable", async () => {
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    await expect(page.getByText("モバイル検索固有語")).toBeVisible();
    await expect(open).toBeVisible();
    await noHorizontalOverflow(page, "html");
    await open.click();
    await expect(button("文書ナビゲーションを閉じる")).toBeVisible();
    await button("文書ナビゲーションを閉じる").click();
  });
});

for (const prefix of ["", "/sub"]) {
  for (const width of [1280, 375]) {
    test(`CORE-MANUAL-A17: static ${prefix || "root"} ${width}px files and HTTP reading`, async ({
      project, staticServer, page, request
    }) => {
      test.setTimeout(120_000);
      const result = JSON.parse(execFileSync(process.execPath, [cliPath, "build", "--json", "--config", project.config], {
        cwd: project.root, encoding: "utf8", timeout: 120_000
      })) as { data: { outputDir: string } };
      const output = result.data.outputDir;
      await test.step("timestamped output, README, real pages and archive exclusion", async () => {
        expect(path.basename(output)).toMatch(/^\d{8}-\d{6}-vellym$/);
        expect(await readFile(path.join(output, "README.md"), "utf8")).toMatch(/python3 -m http\.server/);
        expect(await readFile(path.join(output, "index.html"), "utf8")).toContain("<html");
        for (const name of ["source", "target", "unsupported"]) {
          expect(await readFile(path.join(output, "pages", `static-${name}`, "index.html"), "utf8")).toContain("<html");
        }
        await expect(readFile(path.join(output, "pages/static-archived/index.html"))).rejects.toMatchObject({ code: "ENOENT" });
      });
      const origin = await staticServer(output, prefix);
      const responses: Array<{ pathname: string; status: number }> = [];
      page.on("response", response => responses.push({ pathname: new URL(response.url()).pathname, status: response.status() }));
      expect((await request.get(`${origin}${prefix}/pages/static-archived/`)).status()).toBe(404);
      await page.setViewportSize({ width, height: 812 });
      await page.goto(`${origin}${prefix}/pages/static-source/`, { waitUntil: "networkidle" });
      await test.step("body, heading, internal link, broken link and backlinks", async () => {
        await expect(page.getByRole("heading", { name: "静的リンク元", level: 1 })).toBeVisible();
        await expect(page.getByRole("heading", { name: "静的見出し", exact: true })).toBeVisible();
        await noHorizontalOverflow(page, "html");
        await expect(page.locator(".broken-link").filter({ hasText: "static-missing" })).toBeVisible();
        await page.getByRole("link", { name: /静的リンク先|static-target/ }).first().click();
        await expect(page.getByRole("heading", { name: "静的リンク先", level: 1 })).toBeVisible();
        expect(new URL(page.url()).pathname).toBe(`${prefix}/pages/static-target/`);
        await expect(page.getByText("このPageを参照しているPage")).toBeVisible();
        await expect(page.getByText("静的リンク元").last()).toBeVisible();
      });
      await test.step("static is read-only without management, settings or search", async () => {
        for (const name of ["編集", "新規作成", "構成管理", "設定", "全文検索を開く"]) {
          await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
        }
        await expect(page.getByRole("searchbox")).toHaveCount(0);
        await page.keyboard.press("e");
        await expect(page.locator('[contenteditable="true"]')).toHaveCount(0);
      });
      await test.step("unknown block preserves readable body; tree, breadcrumbs, headings and page turn", async () => {
        await page.goto(`${origin}${prefix}/pages/static-unsupported/`, { waitUntil: "networkidle" });
        await expect(page.getByText("この本文は閲覧できる。")).toBeVisible();
        await expect(page.getByRole("heading", { name: "表示できる本文", exact: true })).toBeVisible();
        await expect(page.getByRole("navigation", { name: /パンくず/ })).toBeAttached();
        if (width === 375) await page.getByRole("button", { name: "文書ナビゲーションを開く" }).click();
        await expect(page.getByRole("treegrid", { name: "文書" })).toBeVisible();
        if (width === 375) await page.getByRole("button", { name: "文書ナビゲーションを閉じる" }).click();
        const nav = page.getByRole("navigation", { name: "前後の文書" });
        await expect(nav).toBeVisible();
        await nav.getByRole("button").first().click();
        await expect(page.getByRole("heading", { name: "未対応block保持確認", level: 1 })).toHaveCount(0);
      });
      await test.step("heading hash navigation and successful assets/data requests", async () => {
        await page.goto(`${origin}${prefix}/pages/static-target/`, { waitUntil: "networkidle" });
        const heading = page.getByRole("heading", { name: "遷移先見出し", exact: true });
        const id = await heading.getAttribute("id");
        expect(id).toBeTruthy();
        await page.evaluate(id => { location.hash = id!; }, id);
        expect(decodeURIComponent(new URL(page.url()).hash.slice(1))).toBe(id);
        await expect(heading).toBeVisible();
        expect(responses.filter(response => response.status >= 400)).toEqual([]);
        for (const pattern of [new RegExp(`^${prefix}/assets/`), new RegExp(`^${prefix}/data/.*\\.json$`)]) {
          expect(responses.some(response => response.status === 200 && pattern.test(response.pathname))).toBe(true);
        }
      });
    });
  }
}
