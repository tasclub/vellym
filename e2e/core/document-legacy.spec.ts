import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { parse, stringify } from "yaml";
import { test, expect, cliPath, repositoryRoot } from "../fixtures.js";

// Each group owns its fixture before the standard server starts. The assertions
// intentionally retain the old checks, including failures, not just happy paths.
const source = (name: string, title: string, slug?: string, kind = "Page") => stringify({
  apiVersion: "vellym.tasclub.com/v1", kind,
  metadata: { name, title, ...(slug ? { slug } : {}) },
  spec: { locale: "ja", blocks: [] }
});
const jaConfig = 'schemaVersion: "1.0"\ncontentRoot: content\noutputDir: dist\nui:\n  language: ja\ni18n:\n  defaultLocale: ja\nplugins: []\n';

const admin = test.extend({
  project: async ({ project }, use) => {
    await unlink(project.pageFile);
    await writeFile(project.config, jaConfig);
    await mkdir(path.join(project.content, "_archive"));
    for (const [file, text] of Object.entries({
      "one.yaml": source("one", "Home", "home"),
      "migrate-one.yaml": source("migrate-one", "First migration"),
      "migrate-two.yaml": source("migrate-two", "Second migration"),
      "already-named.yaml": source("already-named", "Already named", "custom-url"),
      "unhandled.yaml": source("unhandled", "Unhandled memo", "unhandled-memo", "Memo"),
      "_archive/archived.yaml": source("archived", "Archived item", "archived-item")
    })) await writeFile(path.join(project.content, file), text);
    await use(project);
  }
});

admin("admin-text: Japanese/English source, warnings and migration counts", async ({ page, project, server }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server}/ja/pages/one/`);
  await page.getByRole("button", { name: /^設定/ }).click();
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1, name: "設定・管理詳細" })).toBeVisible();
  const sourceInfo = main.locator('section[aria-labelledby="source-title"]');
  await expect(sourceInfo.locator("code").nth(0)).toHaveText(project.root);
  await expect(sourceInfo.locator("code").nth(1)).toHaveText(path.basename(project.config));
  await expect(sourceInfo.getByText("content", { exact: true })).toHaveAttribute("title", project.content);
  await expect(sourceInfo).toContainText("コンテンツ保存先");
  await expect(sourceInfo).toContainText("ローカルYAMLへ書き込み（commitは行いません）");
  await expect(sourceInfo.locator("input, select, textarea")).toHaveCount(0);
  await expect(sourceInfo.locator("p")).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "構成テンプレートを追加" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "アーカイブ済み" })).toBeVisible();
  const archivedRow = main.locator('section[aria-labelledby="archived-title"] li').filter({ hasText: "Archived item" });
  await expect(archivedRow).toBeVisible();
  await page.route("**/api/v1/structure/plan", route => route.fulfill({
    status: 200, json: { data: { executable: false }, diagnostics: [] }
  }));
  await archivedRow.getByRole("button", { name: "復元", exact: true }).click();
  await expect(archivedRow.getByRole("alert")).toHaveText("復元できませんでした。");
  await expect(main.locator('section[aria-labelledby="archived-title"] > p[role="alert"]')).toHaveCount(0);
  await page.unroute("**/api/v1/structure/plan");
  await expect(main).toContainText("作成済みの文書の言語は変わりません。");
  await expect(main).toContainText("どのプラグインも解釈しないkindです。検索とリンクから開けます。");
  for (const removed of [
    "ソース情報や読み込み状態を確認し、", "この画面では変更できません",
    "画面の表示言語を切り替えます。", "必要になったFolderとPageだけを選んで追加します。",
    "個々のページのURL名は各ページの編集画面", "アーカイブした文書・フォルダを元の場所に戻します。",
    "文書ツリーには出ませんが、本文だけの文書として検索とリンクから開けます。"
  ]) await expect(main).not.toContainText(removed);
  await main.getByRole("button", { name: "変更内容を確認", exact: true }).click();
  const applyRoot = main.getByRole("button", { name: "保存先を変更", exact: true });
  await expect(applyRoot).toBeVisible();
  await expect(applyRoot.locator("..").locator("small")).toHaveText("既存のファイルは移動しません。");
  const slugSection = main.locator("details").filter({ hasText: "URL名が未設定のページに一括で追加" });
  await slugSection.locator("summary").click();
  await slugSection.getByRole("button", { name: "URL名の移行内容を確認", exact: true }).click();
  await expect(slugSection.getByRole("button", { name: "URL名を付ける（2件）", exact: true })).toBeVisible();
  await expect(slugSection).toContainText("2ページ");
  await expect(slugSection).not.toContainText("個々のページのURL名は");
  await main.locator("select").selectOption("en");
  await main.getByRole("button", { name: "この言語に切り替える", exact: true }).click();
  await expect(main.getByRole("heading", { level: 1, name: "Settings & admin details" })).toBeVisible();
  await expect(sourceInfo.getByText("content", { exact: true })).toHaveAttribute("title", project.content);
  await expect(main).toContainText("Existing documents keep their language.");
  await expect(main).toContainText("No plugin interprets this kind, but you can open it from search and links.");
  await expect(main.getByRole("button", { name: "Change location", exact: true }).locator("..").locator("small"))
    .toHaveText("Existing files are not moved.");
  const enSlug = main.locator("details").first();
  await expect(enSlug.getByRole("button", { name: "Add URL names (2)", exact: true })).toBeVisible();
  for (const removed of [
    "View source information and loading status,", "it cannot be changed here.", "Switches the interface language.",
    "Choose and add only the Folders and Pages you need.", "Each page's URL name can also be changed any time",
    "Move archived documents and folders back to their original location.", "stay out of the document tree but open as body-only documents"
  ]) await expect(main).not.toContainText(removed);
  await enSlug.getByRole("button", { name: "Add URL names (2)", exact: true }).click();
  await expect(enSlug.getByRole("status")).toHaveText("Added URL names to 2 page(s)");
  await enSlug.getByRole("button", { name: "Preview URL name migration", exact: true }).click();
  await expect(enSlug).toContainText("No pages need migration");
  await expect(enSlug.getByRole("button", { name: /Add URL names/ })).toHaveCount(0);
});

const pageSource = "apiVersion: vellym.tasclub.com/v1\nkind: Page\nmetadata:\n  name: sample\n  title: Sample page\nspec:\n  blocks: []\n";
const archiveTest = test.extend({
  project: async ({ project }, use) => {
    await unlink(project.pageFile);
    await mkdir(path.join(project.content, "empty"));
    await mkdir(path.join(project.content, "full"));
    await writeFile(path.join(project.content, "full/_index.yaml"), "apiVersion: vellym.tasclub.com/v1\nkind: Folder\nmetadata:\n  title: Full folder\nspec:\n  locale: en\n");
    await writeFile(path.join(project.content, "full/sample.yaml"), pageSource);
    await use(project);
  }
});
archiveTest("archive-preview: plan identity, failures, conflicts and stale responses", async ({ page, project, server, allowedErrors }, testInfo) => {
  allowedErrors.push(
    /Failed to load resource:.*status of 500 .*\(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/structure\/plan\)$/,
    /Failed to load resource:.*status of 409 .*\(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/structure\/apply\)$/,
    /Failed to load resource:.*status of 404 .*\(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/pages\/sample\?locale=en\)$/
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server);
  const dialog = page.getByRole("dialog");
  const archive = dialog.getByRole("button", { name: "Archive", exact: true });
  const review = dialog.getByRole("button", { name: "Review", exact: true });
  const open = async (title: string) => {
    await page.getByRole("treegrid").getByRole("button", { name: `Actions for ${title}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    await expect(dialog).toBeVisible();
  };
  const cancel = async () => {
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
  };
  const previewUrl = "**/api/v1/structure/plan";
  const applyUrl = "**/api/v1/structure/apply";
  let previews = 0, applies = 0;
  let displayedPlan: any, sentPlan: any;
  page.on("request", request => {
    if (request.url().endsWith("/structure/plan")) previews++;
    if (request.url().endsWith("/structure/apply")) {
      applies++;
      sentPlan = request.postDataJSON().plan;
    }
  });
  const capture = async (route: import("@playwright/test").Route) => {
    const response = await route.fetch();
    displayedPlan = (await response.json()).data;
    await route.fulfill({ response });
  };
  await page.route(previewUrl, capture);
  await open("Full folder");
  await expect(archive).toBeEnabled();
  await expect(dialog).toContainText("_archive/full");
  await expect(dialog).toContainText("full");
  await expect(dialog).toContainText("Affected pages: 1");
  await expect(dialog).toContainText('After archiving, you can restore from "Archived" in Settings.');
  expect(displayedPlan.affectedPages).toBe(1);
  expect(displayedPlan.warnings.length).toBeGreaterThan(0);
  for (const warning of displayedPlan.warnings) await expect(dialog).toContainText(warning);
  expect(applies).toBe(0);
  expect(await readFile(path.join(project.content, "full/sample.yaml"), "utf8")).toBe(pageSource);
  const bounds = await dialog.evaluate(node => {
    const box = node.getBoundingClientRect();
    return { width: box.width, height: box.height, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
  });
  expect(bounds.width).toBeGreaterThan(0);
  expect(bounds.height).toBeGreaterThan(0);
  expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth);
  await page.screenshot({ path: testInfo.outputPath("nonempty-folder.png") });
  await cancel();
  await open("empty");
  await expect(archive).toBeEnabled();
  expect(displayedPlan.affectedPages).toBe(0);
  await expect(dialog).toContainText("Affected pages: 0");
  expect(displayedPlan.warnings.some((warning: string) => warning.includes("空でない"))).toBe(false);
  await expect(dialog).toContainText("_archive/empty");
  const confirmedEmpty = structuredClone(displayedPlan);
  const beforeEmpty = previews;
  await archive.click();
  await expect(dialog).toBeHidden();
  expect(previews).toBe(beforeEmpty);
  expect(sentPlan).toEqual(confirmedEmpty);
  await page.unroute(previewUrl);
  await page.route(previewUrl, route => route.fulfill({
    status: 500, json: { data: null, diagnostics: [{ code: "INTERNAL", message: "Preview unavailable" }] }
  }));
  await open("Full folder");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(archive).toBeDisabled();
  const beforeFailure = applies;
  await page.unroute(previewUrl);
  await page.route(previewUrl, capture);
  await review.click();
  await expect(archive).toBeEnabled();
  expect(applies).toBe(beforeFailure);
  await cancel();
  await page.unroute(previewUrl);
  await page.route(previewUrl, async route => {
    const response = await route.fetch();
    const envelope = await response.json();
    envelope.data.executable = false;
    envelope.data.conflict = "Synthetic preview conflict";
    await route.fulfill({ response, json: envelope });
  });
  await open("Full folder");
  await expect(dialog).toContainText("Synthetic preview conflict");
  await expect(archive).toBeDisabled();
  await cancel();
  await page.unroute(previewUrl);
  let release!: () => void, received!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const pending = new Promise<void>(resolve => { received = resolve; });
  await page.route(previewUrl, async route => {
    const response = await route.fetch();
    if (route.request().postDataJSON().type === "archive-folder") {
      received();
      await held;
    } else displayedPlan = (await response.json()).data;
    await route.fulfill({ response });
  });
  await open("Full folder");
  await pending;
  await expect(archive).toBeDisabled();
  await cancel();
  const fullRow = page.getByRole("row").filter({ has: page.getByRole("button", { name: "Actions for Full folder", exact: true }) });
  if (await fullRow.getAttribute("aria-expanded") === "false") await fullRow.getByRole("button").first().click();
  await open("Sample page");
  await expect(archive).toBeEnabled();
  await expect(dialog).toContainText("_archive/full/sample.yaml");
  const pagePlan = structuredClone(displayedPlan);
  const late = page.waitForResponse(response =>
    response.url().endsWith("/structure/plan") && response.request().postDataJSON().type === "archive-folder");
  release();
  await late;
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(dialog).toContainText("_archive/full/sample.yaml");
  expect(pagePlan.affectedPages).toBe(1);
  await page.route(applyUrl, route => route.fulfill({
    status: 409, json: { data: null, diagnostics: [{ code: "STRUCTURE_CONFLICT", message: "Synthetic apply conflict" }] }
  }));
  const beforeConflict = previews;
  await archive.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(archive).toBeDisabled();
  expect(sentPlan).toEqual(pagePlan);
  expect(previews).toBe(beforeConflict);
  expect(await readFile(path.join(project.content, "full/sample.yaml"), "utf8")).toBe(pageSource);
  await page.unroute(applyUrl);
  await page.unroute(previewUrl);
  await page.route(previewUrl, capture);
  await review.click();
  await expect(archive).toBeEnabled();
  const refreshed = structuredClone(displayedPlan);
  const beforeApply = previews;
  await archive.click();
  await expect(dialog).toBeHidden();
  expect(previews).toBe(beforeApply);
  expect(sentPlan).toEqual(refreshed);
  expect(await readFile(path.join(project.content, "_archive/full/sample.yaml"), "utf8")).toBe(pageSource);
  await page.reload();
  await expect(page.getByRole("treegrid").getByRole("button", { name: "Actions for Sample page", exact: true })).toHaveCount(0);
});

const draft = test.extend({
  plugins: ["tickets", "kanban", "wbs"],
  project: async ({ project }, use) => {
    await unlink(project.pageFile);
    await cp(path.join(repositoryRoot, "how-to-use/content/demo-tickets"), path.join(project.content, "demo-tickets"), { recursive: true });
    const config = parse(await readFile(project.config, "utf8"));
    config.i18n.defaultLocale = "ja";
    await writeFile(project.config, stringify(config));
    await use(project);
  }
});
const entries = {
  "ticket list": async (page: import("@playwright/test").Page) => {
    await page.getByRole("button", { name: "Ticket list", exact: true }).click();
    await page.getByRole("button", { name: "New ticket", exact: true }).click();
  },
  "document tree": async (page: import("@playwright/test").Page) => {
    await page.getByRole("button", { name: "Create in デモ：チケット管理" }).click();
    await page.getByRole("menuitem", { name: "Create ticket management with minimal setup", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").fill("draft-tracker");
    await expect(dialog.getByRole("heading", { name: "New create ticket management with minimal setup", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
  },
  kanban: async (page: import("@playwright/test").Page) => {
    await page.getByRole("button", { name: "Kanban", exact: true }).click();
    await page.getByRole("button", { name: "New ticket", exact: true }).click();
  }
};
const leaves = {
  "open another document": (page: import("@playwright/test").Page) => page.getByText("デモの見どころ", { exact: true }).first().click(),
  cancel: (page: import("@playwright/test").Page) => page.getByRole("button", { name: "Cancel", exact: true }).first().click(),
  "browser back": (page: import("@playwright/test").Page) => page.goBack(),
  reload: (page: import("@playwright/test").Page) => page.reload()
};
const yamlFiles = async (content: string) => (await readdir(content, { recursive: true })).filter(name => name.endsWith(".yaml")).sort();
for (const [entryName, start] of Object.entries(entries)) {
  for (const [leaveName, leave] of Object.entries(leaves)) {
    draft(`create-draft: ${entryName} / ${leaveName} leaves no YAML`, async ({ page, project, server, allowedErrors }) => {
      // Reload asks the server for an intentionally never-saved draft.
      if (leaveName === "reload") allowedErrors.push(/Failed to load resource:.*status of 404 .*\(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/pages\/(?:ticket-[a-z0-9]+|draft-tracker-[a-z0-9]+)\?locale=ja\)$/);
      page.on("dialog", dialog => { void dialog.accept(); });
      const before = await yamlFiles(project.content);
      await page.goto(`${server}/ja/pages/demo-tickets/`);
      await start(page);
      await expect(page.getByRole("button", { name: "Save", exact: true }).first()).toBeVisible();
      await leave(page);
      await page.waitForLoadState("networkidle");
      expect(await yamlFiles(project.content)).toEqual(before);
    });
  }
}
draft("create-draft: first save writes exactly one valid file", async ({ page, project, server }) => {
  const before = await yamlFiles(project.content);
  await page.goto(`${server}/ja/pages/demo-tickets/`);
  await entries["ticket list"](page);
  await page.waitForURL(/\/pages\/ticket-[0-9a-z]+\/$/);
  const name = page.url().match(/ticket-[0-9a-z]+/)![0];
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  expect((await yamlFiles(project.content)).filter(file => !before.includes(file))).toEqual([`demo-tickets/+tickets/${name}.yaml`]);
  const validate = spawnSync(process.execPath, [cliPath, "validate", "--strict", "--json", "--config", project.config], { encoding: "utf8" });
  expect(JSON.parse(validate.stdout).diagnostics.filter((item: any) => item.file?.includes(name) || item.path?.includes(name)), validate.stdout).toEqual([]);
});
draft("create-draft: typed fields persist and changed draft warns before reload", async ({ page, project, server }) => {
  const listUrl = `${server}/ja/pages/demo-tickets/`;
  await page.goto(listUrl);
  await entries["ticket list"](page);
  await page.waitForURL(/\/pages\/ticket-[0-9a-z]+\/$/);
  const name = page.url().match(/ticket-[0-9a-z]+/)![0];
  const title = page.getByRole("textbox", { name: "Page title", exact: true });
  await title.fill("Typed title");
  await expect(title).toHaveValue("Typed title");
  const body = page.locator('[contenteditable="true"]').first();
  await body.fill("Typed body");
  await expect(body).toContainText("Typed body");
  // Milkdown's model callback is debounced; DOM text alone is not the save model.
  await page.waitForTimeout(600);
  await page.locator("#plugin-field-assignee").fill("Alice");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  const saved = await readFile(path.join(project.content, `demo-tickets/+tickets/${name}.yaml`), "utf8");
  expect(saved).toContain("title: Typed title");
  expect(saved).toContain("Typed body");
  expect(saved).toContain("assignee: Alice");
  expect(saved).not.toContain("title: New ticket");
  await page.goto(listUrl);
  await entries["ticket list"](page);
  await page.waitForURL(/\/pages\/ticket-[0-9a-z]+\/$/);
  const unsavedUrl = page.url();
  await page.getByRole("textbox").first().fill("Typed title");
  let asked = false;
  page.once("dialog", dialog => { asked = true; void dialog.dismiss(); });
  // Dismissed beforeunload intentionally never completes a navigation.
  await page.reload({ timeout: 2_000 }).catch(() => undefined);
  expect(asked).toBe(true);
  expect(page.url()).toBe(unsavedUrl);
});
draft("create-draft: external file collision is reported without overwriting", async ({ page, project, server, allowedErrors }) => {
  allowedErrors.push(/Failed to load resource:.*status of 409 .*\(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/plugins\/resources\)$/);
  await page.goto(`${server}/ja/pages/demo-tickets/`);
  await entries["ticket list"](page);
  await page.waitForURL(/\/pages\/ticket-[0-9a-z]+\/$/);
  const name = page.url().match(/ticket-[0-9a-z]+/)![0];
  const file = path.join(project.content, `demo-tickets/+tickets/${name}.yaml`);
  await writeFile(file, "external: true\n");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.getByRole("alert").filter({ hasText: "Conflicted with an external change" })).toBeVisible();
  expect(await readFile(file, "utf8")).toBe("external: true\n");
});

const outlineTest = test.extend({
  project: async ({ project }, use) => {
    await writeFile(project.config, jaConfig);
    await unlink(project.pageFile);
    const doc = parse(source("focus-guide", "Focus guide"));
    doc.spec.blocks = [{ id: "body", type: "rich-text", format: "commonmark", content: "## First heading\n\nFirst section.\n\n## 日本語の見出し\n\nTarget section." }];
    await writeFile(path.join(project.content, "focus-guide.yaml"), stringify(doc));
    await use(project);
  }
});
outlineTest("document-outline-copy: dynamic and static links focus a Japanese heading in a new tab", async ({ page, context, project, server, staticServer }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const build = spawnSync(process.execPath, [cliPath, "build", "--config", project.config, "--json"], { cwd: project.root, encoding: "utf8", timeout: 60_000 });
  expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0);
  const staticOrigin = await staticServer(JSON.parse(build.stdout).data.outputDir, "");
  // Reuse the error-observed fixture page for both opening and following links.
  for (const [origin, route] of [[server, "/ja/pages/focus-guide/"], [staticOrigin, "/pages/focus-guide/"]]) {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await page.goto(`${origin}${route}`, { waitUntil: "networkidle" });
    const outline = page.getByRole("navigation", { name: "このページの見出し" });
    await outline.getByRole("link", { name: "日本語の見出し", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: "日本語の見出し", exact: true })).toBeFocused();
    const copy = outline.getByRole("button", { name: "現在の見出しへのリンクをコピー", exact: true });
    await expect(copy).toHaveAttribute("title", "現在の見出しへのリンクをコピー");
    const titleBox = await outline.getByRole("heading", { name: "このページ", exact: true }).boundingBox();
    const buttonBox = await copy.boundingBox();
    expect(titleBox).not.toBeNull();
    expect(buttonBox).not.toBeNull();
    expect(Math.abs(titleBox!.y + titleBox!.height / 2 - buttonBox!.y - buttonBox!.height / 2)).toBeLessThanOrEqual(1);
    expect(buttonBox!.width).toBeLessThanOrEqual(40);
    await copy.click();
    await expect(outline.getByRole("status")).toHaveText("リンクをコピーしました");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(page.url());
    expect(new URL(copied).origin).toBe(origin);
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on("pageerror", error => errors.push(error.message));
    tab.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    try {
      await tab.goto(copied, { waitUntil: "networkidle" });
      await expect(tab.getByRole("heading", { level: 2, name: "日本語の見出し", exact: true })).toBeFocused();
      expect(errors).toEqual([]);
    } finally { await tab.close(); }
  }
});

const editorText = test.extend({
  plugins: ["tickets"],
  project: async ({ project }, use) => {
    const config = parse(jaConfig);
    config.plugins = ["@vellym/tickets"];
    await writeFile(project.config, stringify(config));
    await unlink(project.pageFile);
    await writeFile(path.join(project.content, "tracker.yaml"), 'apiVersion: vellym.tasclub.com/v1\nkind: TicketTracker\nmetadata: { name: tracker, title: Work }\nspec:\n  statuses:\n    - { id: open, label: Open, category: open }\n  fields: []\n');
    const doc = parse(source("page-id", "Test page", "old-name"));
    doc.spec.blocks = [{ id: "body", type: "rich-text", content: "Page content" }];
    await writeFile(path.join(project.content, "page.yaml"), stringify(doc));
    await mkdir(path.join(project.content, "+tickets"));
    await writeFile(path.join(project.content, "+tickets/ticket-01aaaa.yaml"), 'apiVersion: vellym.tasclub.com/v1\nkind: Ticket\nmetadata: { name: ticket-01aaaa, title: Related commit test }\nspec:\n  status: open\n  blocks:\n    - id: body\n      type: rich-text\n      content: Ticket content\n');
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project.root, stdio: "pipe" });
    git("init", "-q");
    git("config", "user.name", "Editor text test");
    git("config", "user.email", "editor-text@example.invalid");
    git("config", "commit.gpgSign", "false");
    git("add", ".");
    git("commit", "-qm", "Add editor text fixtures");
    await use(project);
  }
});
editorText("editor-text: live URL preview, YAML suffix and related-commit tooltip", async ({ page, server }) => {
  await page.goto(`${server}/ja/pages/old-name/`);
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByRole("button", { name: "ページ設定", exact: true }).click();
  const settings = page.getByRole("group", { name: "ページ設定" });
  const slug = page.getByLabel("URL名");
  await expect(settings.locator("output")).toHaveText("/pages/old-name/");
  await slug.fill("new-name");
  await expect(settings.locator("output")).toHaveText("/pages/new-name/");
  await slug.fill("");
  await expect(settings.locator("output")).toHaveText("/pages/page-id/");
  await expect(settings).not.toContainText("内部IDとは別の、URLに表示される変更可能な名前です。");
  const file = page.getByLabel("YAMLファイル名");
  await expect(file).toHaveValue("page");
  await expect(settings.getByText(".yaml", { exact: true })).toBeVisible();
  await file.fill("page.yaml");
  await expect(file).toHaveValue("page.yaml");
  await expect(settings).not.toContainText("URL名と内部IDには影響しません。.yamlは省略できます。");
  await page.goto(`${server}/ja/pages/ticket-01aaaa/`);
  const related = page.locator('section[aria-labelledby="plugin-related-commits"]');
  await expect(related.getByRole("heading", { name: "関連するコミット" })).toHaveAttribute(
    "title", "コミットメッセージにこのページの名前（ticket-01aaaa）を書くと、ここに出ます。"
  );
  await expect(related.locator("p")).toHaveText("このページの名前を含むコミットはありません。");
});
const emptyTest = test.extend({
  project: async ({ project }, use) => {
    await unlink(project.pageFile);
    await writeFile(project.config, jaConfig);
    await use(project);
  }
});
emptyTest("editor-text: concise empty project state", async ({ page, server }) => {
  await page.goto(`${server}/ja/`);
  await expect(page.getByRole("heading", { name: "まだ文書がありません" })).toBeVisible();
  await expect(page.getByRole("button", { name: "最初のPageを作る" })).toBeVisible();
  await expect(page.getByText("文書ツリーの「＋」から最初のページまたはフォルダを作成できます。")).toHaveCount(0);
});

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const imageToolbar = test.extend({
  project: async ({ project }, use) => {
    const doc = parse(await readFile(project.pageFile, "utf8"));
    doc.spec.blocks = [
      { id: "first", type: "rich-text", content: "First block" },
      { id: "second", type: "rich-text", content: "Second block" }
    ];
    await writeFile(project.pageFile, stringify(doc));
    await use(project);
  }
});
imageToolbar("editor-image-toolbar: last focused block receives image and mobile hides insertion", async ({ page, server }) => {
  await page.goto(`${server}/en/pages/topic/`);
  await page.getByTestId("document-edit").click();
  const editors = page.locator('[contenteditable="true"]');
  await expect(editors).toHaveCount(2);
  await expect(page.locator(".block-editor").getByRole("button", { name: "Insert image" })).toHaveCount(0);
  const button = page.getByRole("toolbar").getByRole("button", { name: "Insert image" });
  await expect(button).toBeVisible();
  await editors.nth(1).click();
  await page.keyboard.press("End");
  const chooser = page.waitForEvent("filechooser");
  await button.click();
  await (await chooser).setFiles({ name: "test.png", mimeType: "image/png", buffer: png });
  await expect(editors.nth(1).locator('img[alt="test.png"]')).toHaveCount(1);
  await expect(editors.nth(0).locator('img[alt="test.png"]')).toHaveCount(0);
  await page.setViewportSize({ width: 767, height: 900 });
  await expect(button).toBeHidden();
});

const uploadTest = test.extend({
  project: async ({ project }, use) => {
    const config = parse(await readFile(project.config, "utf8"));
    config.assets = { maxBytes: 1000 };
    await writeFile(project.config, stringify(config));
    const doc = parse(await readFile(project.pageFile, "utf8"));
    doc.spec.blocks[0].content = "Before After";
    await writeFile(project.pageFile, stringify(doc));
    await use(project);
  }
});
uploadTest("image-upload: paste/drop/chooser, mapped position, alt, failures, persistence and cancellation", async ({ page, project, server, allowedErrors }, testInfo) => {
  allowedErrors.push(/Failed to load resource:.*status of (?:413|415) .*\(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/assets\)$/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server}/en/pages/topic/`);
  await page.getByTestId("document-edit").click();
  const editor = page.locator('[contenteditable="true"]');
  const images = editor.locator("img:not(.ProseMirror-separator)");
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press("Control+Home");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/assets", async route => {
    if (route.request().method() === "POST") await gate;
    await route.continue();
  });
  const transfer = (kind: string, name: string, type: string, bytes: Buffer) => editor.evaluate((element, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(data.bytes)], data.name, { type: data.type }));
    const event = data.kind === "paste"
      ? new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true })
      : new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true,
          clientX: element.getBoundingClientRect().left + 20, clientY: element.getBoundingClientRect().top + 10 });
    element.dispatchEvent(event);
  }, { kind, name, type, bytes: [...bytes] });
  await transfer("paste", "clipboard.png", "image/png", png);
  await expect(page.getByRole("status").filter({ hasText: "Uploading image" })).toBeVisible();
  await page.keyboard.type("prefix ");
  release();
  await expect(images).toHaveCount(1);
  await expect(images).toHaveAttribute("alt", "clipboard.png");
  expect(await images.evaluate(img => img.parentElement!.previousSibling?.textContent)).toBe("prefix ");
  await page.getByRole("textbox", { name: "Image alternative text" }).fill("Diagram");
  await transfer("drop", "dropped.png", "image/png", png);
  await expect(images).toHaveCount(2);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Insert image" }).click();
  await (await chooser).setFiles({ name: "selected.png", mimeType: "image/png", buffer: png });
  await expect(images).toHaveCount(3);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  await transfer("paste", "unsafe.svg", "image/svg+xml", Buffer.from("<svg/>"));
  await expect(page.getByRole("alert")).toContainText("Use a PNG");
  await transfer("paste", "large.png", "image/png", Buffer.concat([png, Buffer.alloc(1000)]));
  await expect(page.getByRole("alert")).toContainText("size limit");
  await expect(images).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath("image-upload-edit.png"), fullPage: true });
  await page.getByTestId("document-save").click();
  await expect(page.getByTestId("document-edit")).toBeVisible();
  const image = page.getByRole("img", { name: "Diagram", exact: true });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const saved = await readFile(project.pageFile, "utf8");
  expect(saved).toMatch(/!\[Diagram\]\(asset:\d{4}\/\d{2}\/[0-9a-z]{26}\.png\)/);
  expect(saved.match(/asset:/g)).toHaveLength(3);
  await page.reload();
  await expect(page.getByRole("img", { name: "Diagram", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("image-upload-read.png"), fullPage: true });
  await page.getByTestId("document-edit").click();
  await expect(page.getByRole("textbox", { name: "Image alternative text" })).toHaveCount(3);
  await expect(editor.locator('img[alt="Diagram"]')).toBeVisible();
  await page.getByRole("textbox", { name: "Image alternative text" }).nth(1).fill("Updated diagram");
  await page.getByTestId("document-save").click();
  await expect(page.getByRole("img", { name: "Updated diagram", exact: true })).toBeVisible();
  await page.getByTestId("document-edit").click();
  await expect(editor).toBeVisible();
  await page.unroute("**/api/v1/assets");
  let releaseCancelled!: () => void;
  const cancelled = new Promise<void>(resolve => { releaseCancelled = resolve; });
  await page.route("**/api/v1/assets", async route => {
    if (route.request().method() === "POST") await cancelled;
    await route.continue().catch(() => {});
  });
  await transfer("paste", "cancelled.png", "image/png", png);
  await expect(page.getByRole("status").filter({ hasText: "Uploading image" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  releaseCancelled();
  await expect(page.getByTestId("document-edit")).toBeVisible();
  await page.getByTestId("document-edit").click();
  await expect(images).toHaveCount(3);
  expect(await readFile(project.pageFile, "utf8")).not.toContain("cancelled.png");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.route("**/api/v1/bootstrap*", async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.project.language = "ja";
    await route.fulfill({ response, json });
  });
  await page.reload();
  await page.getByTestId("document-edit").click();
  await expect(page.getByRole("button", { name: "画像を挿入" })).toBeVisible();
  await page.unroute("**/api/v1/assets");
  await transfer("paste", "unsafe.svg", "image/svg+xml", Buffer.from("<svg/>"));
  await expect(page.getByRole("alert")).toContainText("PNG");
  expect(await page.getByRole("alert").innerText()).not.toContain("Use a PNG");
  await page.screenshot({ path: testInfo.outputPath("image-upload-ja.png"), fullPage: true });
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  await page.evaluate(() => {
    (window as any).__VELLYM_STATIC__ = {
      appBase: location.origin + "/", assetBase: location.origin + "/assets/",
      dataBase: location.origin + "/data", buildId: "test", locale: "en", defaultLocale: "en"
    };
  });
  let staticUploads = 0;
  page.on("request", request => { if (request.method() === "POST" && request.url().endsWith("/api/v1/assets")) staticUploads++; });
  await page.getByTestId("document-edit").click();
  await expect(editor).toBeVisible();
  await expect(page.getByRole("button", { name: "画像を挿入" })).toHaveCount(0);
  await transfer("paste", "static.png", "image/png", png);
  expect(staticUploads).toBe(0);
});
