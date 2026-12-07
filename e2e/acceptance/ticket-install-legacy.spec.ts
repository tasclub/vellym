import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test as base, expect, repositoryRoot } from "../fixtures.js";
import { parse } from "yaml";

const test = base.extend<{ packed: { host: string; root: string; cli: string; packs: string[] }; enabled: boolean }>({
  enabled: [true, { option: true }],
  packed: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), "vellym-ticket-e2e-"));
    try {
      const packs = [];
      for (const workspace of ["vellym", "@vellym/plugin-api", "@vellym/tickets"]) {
        const output = command(repositoryRoot, "npm", ["pack", "--workspace", workspace, "--pack-destination", root, "--json"]);
        packs.push(path.join(root, JSON.parse(output)[0].filename));
      }
      const host = path.join(root, "npx-host");
      await mkdir(host);
      await writeFile(path.join(host, "package.json"), '{"private":true,"type":"module"}');
      command(host, "npm", ["install", ...packs]);
      await use({ host, root, cli: path.join(host, "node_modules/vellym/dist/cli.mjs"), packs });
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  project: async ({ packed, enabled }, use) => {
    const root = path.join(packed.root, "project");
    command(packed.host, process.execPath, [packed.cli, "init", root, "--language", "ja", ...(enabled ? ["--plugins", "tickets"] : [])]);
    // Never symlink the repository; enabled project receives only packed artifacts.
    if (enabled) command(root, "npm", ["install", ...packed.packs]);
    const config = path.join(root, "docs/vellym.config.yaml");
    if (!enabled) await writeFile(config, (await readFile(config, "utf8")).replace("plugins: []", 'plugins:\n  - "@vellym/tickets"'));
    const content = path.join(root, "docs");
    const pageFile = path.join(content, "guide.yaml");
    await writeFile(pageFile, 'apiVersion: vellym.tasclub.com/v1\nkind: Page\nmetadata: { name: acceptance-guide, title: 受入ガイド }\nspec:\n  locale: ja\n  blocks:\n    - { id: body, type: rich-text, format: commonmark, content: "受入確認の本文" }\n');
    await use({ root, config, content, pageFile });
  },
  server: async ({ packed, project, enabled }, use) => {
    const probe = createServer();
    await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    if (!address || typeof address === "string") throw Error("No port");
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const origin = `http://127.0.0.1:${address.port}`;
    const child = spawn(process.execPath, [packed.cli, "dev", "--config", project.config, "--port", String(address.port)], { cwd: project.root, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", failure: Error | undefined;
    child.stdout.on("data", chunk => output += chunk);
    child.stderr.on("data", chunk => output += chunk);
    child.on("error", error => { failure = error; });
    try {
      const deadline = Date.now() + 30_000;
      while (true) {
        if (failure) throw failure;
        if (child.exitCode !== null || child.signalCode !== null) throw Error(output);
        let ready = false;
        try { ready = (await fetch(`${origin}/api/v1/bootstrap`, { signal: AbortSignal.timeout(1000) })).ok; } catch {}
        if (ready) break;
        if (Date.now() > deadline) throw Error(`Startup timeout: ${output}`);
        await delay(100);
      }
      if (enabled) expect(output).not.toMatch(/PLUGIN_|プラグイン.*(失敗|読み込めません)/);
      await use(origin);
      if (enabled) expect(output).not.toMatch(/PLUGIN_|プラグイン.*(失敗|読み込めません)/);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
        child.kill("SIGTERM");
        const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
        try { await exited; } finally { clearTimeout(timer); }
      }
    }
  }
});

function command(cwd: string, command: string, args: string[]) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 120_000,
    env: { ...process.env, npm_config_offline: "true", npm_config_audit: "false", npm_config_fund: "false" } });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  return result.stdout;
}

test.setTimeout(180_000);
test("A02 packed tickets activates its create menu and opens a newly saved tracker", async ({ page, server, project }) => {
  const bootstrap = await (await fetch(`${server}/api/v1/bootstrap`)).json();
  expect(bootstrap.diagnostics.filter((item: { code?: string }) => /PLUGIN/.test(item.code ?? ""))).toEqual([]);
  expect(bootstrap.data.plugins.browserEntries.map((entry: { id: string }) => entry.id)).toEqual(["tickets"]);
  await page.goto(server, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "新規作成", exact: true }).click();
  const command = page.getByRole("menuitem", { name: "チケット管理", exact: true });
  await expect(command).toBeVisible();
  await command.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "名前 必須", exact: true }).fill("acceptance-tracker");
  await dialog.getByRole("button", { name: "作成", exact: true }).click();
  await page.getByRole("button", { name: "保存して作成", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "チケット一覧", exact: true })).toBeVisible();
  // Both persisted and reloadable, rather than merely rendering a draft.
  const repository = await (await fetch(`${server}/api/v1/repository`)).json();
  expect(JSON.stringify(repository)).toContain("acceptance-tracker");
  const trackers = [];
  for (const file of await readdir(project.content, { recursive: true })) {
    if (file.endsWith(".yaml")) {
      const document = parse(await readFile(path.join(project.content, file), "utf8"));
      if (document?.kind === "TicketTracker") trackers.push(document);
    }
  }
  expect(trackers).toHaveLength(1);
  expect(trackers[0].metadata.title).toBe("acceptance-tracker");
  await page.reload();
  await expect(page.getByRole("button", { name: "チケット一覧", exact: true })).toBeVisible();
});

test.describe("missing target dependency", () => {
  test.use({ enabled: false });
  test("A03 npx-style CLI host cannot supply tickets, but tree search and editing still work", async ({ page, server }) => {
    const bootstrap = await (await fetch(`${server}/api/v1/bootstrap`)).json();
    expect(bootstrap.diagnostics.some((item: unknown) => JSON.stringify(item).includes("@vellym/tickets"))).toBe(true);
    expect(bootstrap.data.plugins.browserEntries).toEqual([]);
    await page.goto(server, { waitUntil: "networkidle" });
    await expect(page.getByRole("treegrid").first()).toBeVisible();
    const response = await fetch(`${server}/api/v1/search?q=${encodeURIComponent("受入")}`);
    expect(response.ok).toBe(true);
    const results = (await response.json()).data;
    expect(Array.isArray(results.results ?? results.hits ?? results)).toBe(true);
    await page.goto(`${server}/ja/pages/acceptance-guide/`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "編集", exact: true }).click();
    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible();
    await page.getByRole("button", { name: "キャンセル", exact: true }).first().click();
  });
});
