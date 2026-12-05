import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { parse, stringify } from "yaml";
import { test as base, expect, cliPath } from "../fixtures.js";

const apiVersion = "vellym.tasclub.com/v1";
type Mode = "disabled" | "enabled" | "missing" | "version" | "activate" | "bundle" | "render";
const test = base.extend<{ mode: Mode }>({
  mode: ["enabled", { option: true }],
  project: async ({ project, mode }, use) => {
    const name = `@failure/${mode}`;
    const plugins = mode === "disabled" ? [] : ["@vellym/tickets", ...(mode === "enabled" ? [] : [name])];
    await writeFile(project.config, stringify({ schemaVersion: "1.0", contentRoot: "content", outputDir: "dist",
      ui: { language: "ja" }, i18n: { defaultLocale: "ja" }, plugins }));
    if (!["enabled", "disabled", "missing"].includes(mode)) {
      const dir = path.join(project.root, "node_modules", name);
      await mkdir(path.join(dir, "browser"), { recursive: true });
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", type: "module",
        engines: { vellym: mode === "version" ? ">=99.0.0" : ">=0.5.0-beta" },
        exports: { ".": "./index.mjs", "./browser": "./browser/index.js" },
        vellym: { id: mode, contributes: { kinds: [{ kind: "Gadget", showInDocumentTree: true, hasBlocks: false }],
          views: [{ id: "gadget.board", kind: "Gadget", type: "list", static: true }] } } }));
      await writeFile(path.join(dir, "index.mjs"), mode === "activate"
        ? 'export function activate() { throw new Error("D03 activation failure"); }'
        : `export function activate(host) {
          host.registerKind({ kind: "Gadget" });
          host.registerView({ id: "gadget.board", opensKind: "Gadget", view: () => ({ type: "list", id: "gadget.board", kind: "Gadget", title: { ja: "道具" }, columns: [] }) });
        }`);
      await writeFile(path.join(dir, "browser/index.js"), mode === "bundle" ? "export default {{{ syntax error"
        : mode === "render" ? `export default { activate(host) { host.registerViewRenderer("gadget.board", { mount() { throw new Error("D05 render failure"); } }); } };`
          : "export default { activate() {} };");
    }
    const files = {
      "work/tracker.yaml": { apiVersion, kind: "TicketTracker", metadata: { name: "work", title: "受入の作業" },
        spec: { statuses: [{ id: "open", label: "未着手", category: "open" }, { id: "done", label: "完了", category: "closed" }],
          fields: [{ id: "priority", label: "優先度", type: "select", listColumn: true, options: [{ value: "high", label: "高" }] }] } },
      ...Object.fromEntries(["one", "two"].map((name, i) => [`work/+tickets/${name}.yaml`, {
        apiVersion, kind: "Ticket", metadata: { name, title: i ? "検索を速くする" : "通知を見直す" },
        spec: { status: i ? "done" : "open", fields: { priority: "high" },
          blocks: [{ id: "body", type: "rich-text", content: `${name}の本文。受入確認のための説明。` }] }
      }])),
      "gadget.yaml": { apiVersion, kind: "Gadget", metadata: { name: "gadget", title: "道具" }, spec: {} }
    };
    for (const [file, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(project.content, file)), { recursive: true });
      await writeFile(path.join(project.content, file), stringify(body));
    }
    await writeFile(project.pageFile, stringify({ apiVersion, kind: "Page", metadata: { name: "topic", title: "案内" },
      spec: { locale: "ja", blocks: [{ id: "body", type: "rich-text", content: "[[one]]を見る。" }] } }));
    await use(project);
  }
});
test.use({ plugins: ["tickets"] });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const open = (page: Page, server: string, name: string) => page.goto(`${server}/ja/pages/${name}/`, { waitUntil: "networkidle" });
async function bytes(content: string) {
  return Object.fromEntries(await Promise.all((await readdir(content, { recursive: true })).filter(f => f.endsWith(".yaml")).sort()
    .map(async f => [f, await readFile(path.join(content, f), "utf8")])));
}
async function edit(page: Page, marker: string) {
  await button(page, "編集").click();
  await page.locator('[contenteditable="true"]').first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(` ${marker}`);
  await page.waitForTimeout(400); // Milkdown publishes markdown after its debounce.
  await button(page, "保存").first().click();
  await expect(button(page, "編集")).toBeVisible();
}
async function core(page: Page, server: string, file: string) {
  await open(page, server, "topic");
  await expect(page.getByRole("treegrid").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "案内" })).toBeVisible();
  await page.getByRole("button", { name: "全文検索を開く" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").or(dialog.getByRole("searchbox")).or(dialog.getByRole("textbox")).first().fill("案内");
  await expect(dialog.getByText("案内").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await edit(page, "core-survived");
  expect(await readFile(file, "utf8")).toContain("core-survived");
  await page.reload();
  await expect(page.locator("main")).toContainText("core-survived");
}

test.describe("disabled plugin", () => {
  test.use({ mode: "disabled" });
  test("disabled save survives re-enabling without losing values or files @TICKET-MANUAL-D01 @TICKET-MANUAL-D04", async ({ project, server, page, resources }) => {
    const before = await bytes(project.content);
    const bootstrap = await (await page.request.get(`${server}/api/v1/bootstrap`)).json();
    expect(bootstrap.data.plugins.documentTreeCommands).toEqual([]);
    await open(page, server, "topic");
    await button(page, "新規作成").click();
    await expect(page.getByRole("menuitem", { name: "チケット管理" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const tree = page.getByRole("treegrid").first();
    await expect(tree).not.toContainText("受入の作業");
    await expect(tree).not.toContainText("通知を見直す");
    for (const query of ["通知を見直す", "受入確認のための説明"]) {
      const response = await page.request.get(`${server}/api/v1/search?q=${encodeURIComponent(query)}`);
      expect(response.ok()).toBe(true);
      expect(await response.text()).toContain("one");
    }
    await page.getByRole("link", { name: /通知を見直す|one/ }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: "通知を見直す" })).toBeVisible();
    await expect(page.locator("main")).toContainText("oneの本文");
    await page.getByRole("button", { name: /^設定/ }).first().click();
    await expect(page.locator("main")).toContainText(/Ticket[^\n]*2/);
    await expect(page.locator("main")).toContainText("TicketTracker");
    await open(page, server, "one");
    await edit(page, "D01-persisted");
    const after = await bytes(project.content);
    expect(Object.keys(after)).toEqual(Object.keys(before));
    expect(Object.keys(after).filter(f => before[f] !== after[f])).toEqual(["work/+tickets/one.yaml"]);
    expect(parse(after["work/+tickets/one.yaml"]).spec).toMatchObject({ status: "open", fields: { priority: "high" } });
    expect(after["work/+tickets/one.yaml"]).toContain("D01-persisted");
    await page.reload();
    await expect(page.locator("main")).toContainText("D01-persisted");
    const config = parse(await readFile(project.config, "utf8"));
    config.plugins = ["@vellym/tickets"];
    await writeFile(project.config, stringify(config));
    const allocator = createServer();
    await new Promise<void>(resolve => allocator.listen(0, "127.0.0.1", resolve));
    const address = allocator.address();
    if (!address || typeof address === "string") throw new Error("No allocated port");
    await new Promise<void>(resolve => allocator.close(() => resolve()));
    const enabled = spawn(process.execPath, [cliPath, "dev", "--config", project.config, "--port", String(address.port)], { cwd: project.root, stdio: "ignore" });
    resources.push(async () => {
      if (enabled.exitCode !== null || enabled.signalCode !== null) return;
      const exited = new Promise<void>(resolve => enabled.once("exit", () => resolve()));
      enabled.kill("SIGTERM");
      const timeout = setTimeout(() => enabled.kill("SIGKILL"), 5_000);
      try { await exited; } finally { clearTimeout(timeout); }
    });
    const origin = `http://127.0.0.1:${address.port}`;
    await expect.poll(async () => {
      try { return (await fetch(`${origin}/api/v1/bootstrap`)).status; } catch { await delay(100); return 0; }
    }, { timeout: 30_000 }).toBe(200);
    await open(page, origin, "work");
    await button(page, "チケット一覧").click();
    await expect(page.getByRole("table").first()).toContainText("通知を見直す");
    await open(page, origin, "one");
    await expect(page.locator('dl[class*="plugin-detail-fields"]')).toContainText("高");
    await expect(page.locator('dl[class*="plugin-detail-fields"]')).toContainText("未着手");
    await expect(page.locator("main")).toContainText("D01-persisted");
    const validation = spawnSync(process.execPath, [cliPath, "validate", "--json"], { cwd: project.root, encoding: "utf8" });
    expect(validation.status, validation.stderr).toBe(0);
    expect(JSON.parse(validation.stdout).diagnostics.filter((d: { code: string; file?: string }) =>
      d.code === "UNKNOWN_RESOURCE_KIND" && /work\//.test(d.file ?? ""))).toEqual([]);
    expect(await bytes(project.content)).toEqual(after);
  });
});

for (const mode of ["missing", "version", "activate", "bundle", "render"] as const) {
  test.describe(mode, () => {
    test.use({ mode, allowedErrors: mode === "bundle" ? [/Unexpected token|SyntaxError/] : mode === "render" ? [/D05 render failure/] : [] });
    test(`failure stays local; core saves and healthy ticket view survives @TICKET-MANUAL-D03 @TICKET-MANUAL-D05 @TICKET-MANUAL-D06`, async ({ project, server, page }) => {
      const before = await bytes(project.content);
      const bootstrap = await (await page.request.get(`${server}/api/v1/bootstrap`)).json();
      if (mode === "bundle" || mode === "render") {
        await open(page, server, "gadget");
        await expect(page.locator("main")).toContainText(mode === "bundle" ? /bundle/ : "D05 render failure");
        await expect(page.getByRole("treegrid").first()).toBeVisible();
        expect((await page.locator("body").innerText()).trim().length).toBeGreaterThan(50);
        await page.getByRole("treegrid").first().getByRole("row").filter({ hasText: "案内" }).click();
        await expect(page.getByRole("heading", { level: 1, name: "案内" })).toBeVisible();
        await expect(page.locator("main")).not.toContainText("D05 render failure");
      } else {
        expect(JSON.stringify(bootstrap.diagnostics)).toContain(`@failure/${mode}`);
        expect(JSON.stringify(bootstrap.diagnostics)).not.toContain("@vellym/tickets");
        expect(bootstrap.diagnostics).toContainEqual(expect.objectContaining({
          code: { missing: "PLUGIN_RESOLVE_FAILED", version: "PLUGIN_VERSION_UNSUPPORTED", activate: "PLUGIN_ACTIVATE_FAILED" }[mode],
          severity: "warning", message: expect.any(Object)
        }));
      }
      await page.reload();
      await core(page, server, project.pageFile);
      await open(page, server, "work");
      await expect(page.getByRole("table").first()).toContainText("通知を見直す");
      const after = await bytes(project.content);
      expect(Object.keys(after)).toEqual(Object.keys(before));
      expect(Object.keys(after).filter(f => before[f] !== after[f])).toEqual(["topic.yaml"]);
    });
  });
}
