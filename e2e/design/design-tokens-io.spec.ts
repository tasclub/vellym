import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { test as base, expect } from "../fixtures.js";

const color = (hex: string, components: number[]) => ({ $type: "color", $value: { colorSpace: "srgb", components, hex } });
const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "io-canvas", { formatVersion: 1, tokens: { files: ["io.tokens.json"] } });
    await writeFile(path.join(project.content, "design/io.tokens.json"), JSON.stringify({ color: { brand: color("#3366cc", [0.2, 0.4, 0.8]) } }));
    await write("+boards/board", "DesignBoard", "board", { canvas: "io-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 200, height: 100, fills: [{ color: "#ffffff" }], children: [] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

test("tokens are imported with a choice per token, refused when broken, and exported as CSS @DESIGN-C02", async ({ page, server, project }, info) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /io-canvas/ }).click();
  await expect(page.getByTestId("design-node-root")).toBeVisible();
  await page.getByTestId("design-tokens-open").click();
  await expect(page.getByTestId("design-token-row-color.brand")).toBeVisible();

  // A broken file: the reasons, nothing imported.
  await page.getByTestId("design-tokens-import-file").setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{ nope") });
  await expect(page.getByTestId("design-tokens-import-errors")).toContainText("JSON");
  // A file with a change and a new token: keep the old brand, add the gap.
  await page.getByTestId("design-tokens-import-file").setInputFiles({ name: "new.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
    color: { brand: color("#ff0000", [1, 0, 0]) }, space: { gap: { $type: "dimension", $value: { value: 8, unit: "px" } } } })) });
  await expect(page.getByTestId("design-tokens-import-choice-color.brand")).toHaveValue("replace");
  await page.getByTestId("design-tokens-import-choice-color.brand").selectOption("skip");
  await page.getByTestId("design-tokens-import-run").click();
  await expect(page.getByTestId("design-token-row-space.gap")).toBeVisible();
  await expect.poll(async () => JSON.parse(await readFile(path.join(project.content, "design/io.tokens.json"), "utf8"))).toEqual({
    color: { brand: color("#3366cc", [0.2, 0.4, 0.8]) }, space: { gap: { $type: "dimension", $value: { value: 8, unit: "px" } } } });

  // CSS variables, downloaded.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-tokens-export-css").click()]);
  const file = info.outputPath("tokens.css");
  await download.saveAs(file);
  expect(await readFile(file, "utf8")).toBe(":root {\n  --color-brand: color(srgb 0.2 0.4 0.8 / 1);\n  --space-gap: 8px;\n}\n");
});
