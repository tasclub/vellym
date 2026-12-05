import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const repository = path.resolve(".");
function run(cwd: string, command: string, args: string[]) {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", timeout: 120_000,
    env: { ...process.env, npm_config_offline: "true", npm_config_audit: "false", npm_config_fund: "false" }
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  return result.stdout;
}

describe("A02/A03 packed consumer boundaries", () => {
  it("activates locally installed tickets, but never resolves a CLI host's plugin for an isolated project", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "vellym-ticket-pack-"));
    try {
      const packs: Record<string, string> = {};
      for (const name of ["vellym", "@vellym/plugin-api", "@vellym/tickets"]) {
        const packed = JSON.parse(run(repository, "npm", ["pack", "--workspace", name, "--pack-destination", root, "--json"]));
        packs[name] = path.join(root, packed[0].filename);
      }
      const host = path.join(root, "npx-host");
      await mkdir(host);
      await writeFile(path.join(host, "package.json"), '{"private":true,"type":"module"}');
      run(host, "npm", ["install", ...Object.values(packs)]);
      const cli = path.join(host, "node_modules/vellym/dist/cli.mjs");
      expect(await realpath(cli)).not.toContain(repository);
      const installed = path.join(root, "installed");
      run(root, process.execPath, [cli, "init", installed, "--language", "ja", "--plugins", "tickets"]);
      run(installed, "npm", ["install", ...Object.values(packs)]);
      const config = path.join(installed, "docs/vellym.config.yaml");
      expect(parse(await readFile(config, "utf8")).plugins).toEqual(["@vellym/tickets"]);
      const validated = JSON.parse(run(installed, process.execPath, [cli, "validate", "--config", config, "--json"]));
      expect(JSON.stringify(validated)).not.toMatch(/PLUGIN_/);
      // Host contains tickets deliberately: this is the npx cache/consumer boundary,
      // not merely a CLI which happens not to ship the plugin.
      const isolated = path.join(root, "isolated");
      run(root, process.execPath, [cli, "init", isolated, "--language", "ja"]);
      const isolatedConfig = path.join(isolated, "docs/vellym.config.yaml");
      await writeFile(isolatedConfig, (await readFile(isolatedConfig, "utf8")).replace("plugins: []", 'plugins:\n  - "@vellym/tickets"'));
      const result = spawnSync(process.execPath, [cli, "validate", "--config", isolatedConfig, "--json"], { cwd: isolated, encoding: "utf8", timeout: 30_000 });
      expect(result.error).toBeUndefined();
      expect(result.status).not.toBeNull();
      expect(result.stdout + result.stderr).toContain("@vellym/tickets");
      expect(result.stdout + result.stderr).toContain("PLUGIN_RESOLVE_FAILED");
      // No workspace symlinks or local plugin installed in the target project.
      await expect(readFile(path.join(isolated, "node_modules/@vellym/tickets/package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);
});
