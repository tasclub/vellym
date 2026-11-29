import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(repository, "packages/vellym/dist/cli.mjs");
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

/** A project whose canvas lists a font file in the assets (`present` decides whether it is there). */
async function project(present: boolean) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "vellym-font-validate-")));
  roots.push(root);
  await mkdir(path.join(root, "node_modules"));
  await symlink(path.join(repository, "node_modules/@vellym"), path.join(root, "node_modules/@vellym"));
  await mkdir(path.join(root, "content/design"), { recursive: true });
  await writeFile(path.join(root, "vellym.config.yaml"), stringify({ schemaVersion: "1.0", contentRoot: "content", outputDir: "dist",
    ui: { language: "en" }, i18n: { defaultLocale: "en" }, plugins: ["@vellym/design"] }));
  await writeFile(path.join(root, "content/design/canvas.yaml"), stringify({ apiVersion: "vellym.tasclub.com/v1", kind: "DesignCanvas",
    metadata: { name: "fonts", title: "Fonts" }, spec: { formatVersion: 1,
      fonts: [{ family: "Brand Sans", source: "local", weights: [400], path: "fonts/Brand Sans/brand.woff2" },
        { family: "Outside", source: "local", weights: [400], path: "../secret.woff2" }] } }));
  if (present) {
    await mkdir(path.join(root, "assets/fonts/Brand Sans"), { recursive: true });
    await writeFile(path.join(root, "assets/fonts/Brand Sans/brand.woff2"), "wOF2-test");
  }
  await writeFile(path.join(root, "secret.woff2"), "wOF2-outside");
  return root;
}
function validate(root: string) {
  const result = spawnSync(process.execPath, [cli, "validate", "--json", "--config", path.join(root, "vellym.config.yaml")], { cwd: root, encoding: "utf8" });
  const report = JSON.parse(result.stdout) as { diagnostics: { code: string; path?: string; severity: string; file: string }[] };
  return report.diagnostics.filter(diagnostic => diagnostic.code === "DESIGN_FONT_FILE_MISSING");
}

describe("validate and the canvas's font files", () => {
  it("warns for a font file the assets do not have (and for one outside the assets)", async () => {
    expect(validate(await project(true))).toEqual([
      { file: "design/canvas.yaml", path: "/spec/fonts/1/path", code: "DESIGN_FONT_FILE_MISSING", severity: "warning", message: expect.anything() }]);
    const missing = validate(await project(false));
    expect(missing.map(item => [item.path, item.severity])).toEqual([["/spec/fonts/0/path", "warning"], ["/spec/fonts/1/path", "warning"]]);
  });
});
