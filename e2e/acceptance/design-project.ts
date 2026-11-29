import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import { test as base, expect, cliPath } from "../fixtures.js";
import type { Page } from "@playwright/test";

/**
 * The design acceptance scenarios' preparation: the Japanese `vellym init` with the design plugin.
 * The scenario's `init --plugins design` arrives with ticket-01m86dpublish0000000000000 (the
 * official plugin list); until then the plugin is added to the config. `files` are written into
 * docs/ (the starting state a step needs), as YAML or (for .json) JSON.
 */
export const vellym = (cwd: string, ...args: string[]) => {
  const result = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: "utf8", timeout: 120_000 });
  if (result.error) throw result.error;
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};
export const designTest = base.extend<{ files: Record<string, unknown> }>({
  // The default here, not `test.use` in this module: that applies only to the first spec file a
  // worker loads.
  plugins: async ({}, use) => { await use(["design"]); },
  files: [{}, { option: true }],
  project: async ({ project, files }, use) => {
    await unlink(project.config);
    await unlink(project.pageFile);
    await rm(project.content, { recursive: true });
    const init = vellym(project.root, "init", "--language", "ja");
    expect(init.status, init.output).toBe(0);
    const docs = path.join(project.root, "docs"), configFile = path.join(docs, "vellym.config.yaml");
    const config = parse(await readFile(configFile, "utf8")) as Record<string, unknown>;
    await writeFile(configFile, stringify({ ...config, plugins: [...(config.plugins as string[] | undefined ?? []), "@vellym/design"] }));
    for (const [file, value] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(docs, file)), { recursive: true });
      await writeFile(path.join(docs, file), file.endsWith(".json") ? JSON.stringify(value) : stringify(value));
    }
    await use({ ...project, config: configFile, content: docs });
  }
});
export { expect };

export const resource = (kind: string, name: string, spec: unknown) => ({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec });
export const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
export async function openCanvas(page: Page, server: string, name: RegExp) {
  await page.setViewportSize({ width: 1700, height: 1100 });
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name }).first().click();
  await expect(page.getByTestId("design-canvas")).toBeVisible();
}
export const readYaml = async (file: string) => parse(await readFile(file, "utf8"));
