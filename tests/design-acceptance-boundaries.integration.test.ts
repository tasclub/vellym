import os from "node:os";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { stringify } from "yaml";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it("F01/F02: persisted multi-weight font metadata and token links survive a static build, deletion and recovery", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "design-acceptance-"));
  roots.push(root);
  await mkdir(path.join(root, "node_modules"));
  await symlink(path.resolve("node_modules/@vellym"), path.join(root, "node_modules/@vellym"));
  const content = path.join(root, "content/design");
  await mkdir(content, { recursive: true });
  const config = path.join(root, "vellym.config.yaml");
  await writeFile(config, stringify({ schemaVersion: "1.0", contentRoot: "content", outputDir: "dist",
    ui: { language: "en" }, i18n: { defaultLocale: "en" }, plugins: ["@vellym/design"] }));
  const fontPath = "fonts/日本語/family.woff2";
  const bytes = Buffer.from("wOF2-local-multi-weight");
  const asset = path.join(root, "assets", fontPath);
  await mkdir(path.dirname(asset), { recursive: true });
  await writeFile(asset, bytes);
  const fonts = [{ family: "Brand 日本語", source: "local", weights: [400, 700], path: fontPath }];
  await writeFile(path.join(content, "canvas.yaml"), stringify({
    apiVersion: "vellym.tasclub.com/v1", kind: "DesignCanvas", metadata: { name: "canvas", title: "Canvas" },
    spec: { formatVersion: 1, fonts, tokens: { files: ["base.tokens.json"] } }
  }));
  const tokens = { gap: { $type: "dimension", $value: { value: 8, unit: "px" } } };
  await writeFile(path.join(content, "base.tokens.json"), JSON.stringify(tokens));
  const cli = (command: string) => {
    const result = spawnSync(process.execPath, [path.resolve("packages/vellym/dist/cli.mjs"),
      command, "--json", "--config", config], { cwd: root, encoding: "utf8", timeout: 90_000 });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    return JSON.parse(result.stdout);
  };
  expect(cli("validate").diagnostics).toEqual([]);
  const output = cli("build").data.outputDir;
  const manifest = JSON.parse(await readFile(path.join(output, "vellym-build.json"), "utf8"));
  const viewFile = path.join(output, "data", manifest.buildId, "en/views/canvas.json");
  const payload = JSON.parse(await readFile(viewFile, "utf8")).data;
  expect(payload.descriptor.rendererData.canvas.spec).toMatchObject({ fonts, tokens: { files: ["base.tokens.json"] } });
  expect(payload.descriptor.rendererData.tokenFiles).toContainEqual(expect.objectContaining({
    relativePath: "design/base.tokens.json", value: tokens
  }));
  expect(await readFile(asset)).toEqual(bytes);
  await rm(asset);
  const missing = cli("validate").diagnostics;
  expect(missing).toEqual([expect.objectContaining({
    code: "DESIGN_FONT_FILE_MISSING", severity: "warning", file: "design/canvas.yaml", path: "/spec/fonts/0/path"
  })]);
  // Static renderer data remains a snapshot even when source assets disappear.
  expect(JSON.parse(await readFile(viewFile, "utf8")).data).toEqual(payload);
  await writeFile(asset, bytes);
  expect(cli("validate").diagnostics).toEqual([]);
}, 60_000);
