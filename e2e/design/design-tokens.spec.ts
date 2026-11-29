import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect } from "../fixtures.js";
import type { Locator, Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "tokens-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "tokens-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 300, height: 200, fills: [{ color: "#ffffff" }], children: [
        { id: "a", type: "rectangle", x: 20, y: 20, width: 60, height: 40, fills: [{ color: "#888888" }] }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const json = async (content: string, file: string) => JSON.parse(await readFile(path.join(content, `design/${file}`), "utf8").catch(() => "null"));
const canvas = async (content: string) => parse(await readFile(path.join(content, "design/canvas.yaml"), "utf8")).spec;
const fill = async (content: string) =>
  (parse(await readFile(path.join(content, "design/+boards/board.yaml"), "utf8")).spec.root.children[0].fills[0].color as string);
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
const paint = (page: Page) => page.getByTestId("design-node-a").evaluate(element => getComputedStyle(element).backgroundImage);
async function type(locator: Locator, value: string) { await locator.fill(value); await locator.press("Enter"); }
async function openCanvas(page: Page, server: string) {
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /tokens-canvas/ }).click();
  await expect(page.getByTestId("design-node-a")).toBeVisible();
}

test("tokens: create, refer from a value, modes change the colour and are remembered, rename and delete @DESIGN-C02", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openCanvas(page, server);

  // The first token makes the canvas's token file (DTCG) and links it.
  await page.getByTestId("design-tokens-open").click();
  await type(page.getByTestId("design-token-new-path"), "color.brand");
  await type(page.getByTestId("design-token-new-value"), "#3366cc");
  await expect(page.getByTestId("design-token-row-color.brand")).toBeVisible();
  await type(page.getByTestId("design-token-new-path"), "space.gap");
  await page.getByTestId("design-token-new-type").selectOption("dimension");
  await type(page.getByTestId("design-token-new-value"), "16");
  await type(page.getByTestId("design-token-description-color.brand"), "Main colour");
  await expect.poll(() => json(project.content, "tokens-canvas.tokens.json")).toEqual({
    color: { brand: { $type: "color", $value: { colorSpace: "srgb", components: [0.2, 0.4, 0.8], hex: "#3366cc" }, $description: "Main colour" } },
    space: { gap: { $type: "dimension", $value: { value: 16, unit: "px" } } } });
  await settle(page);
  await expect.poll(async () => (await canvas(project.content)).tokens).toEqual({ files: ["tokens-canvas.tokens.json"] });
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  await page.getByTestId("design-tokens-close").click();

  // The token picker beside the fill colour writes a reference.
  const a = (await page.getByTestId("design-node-a").boundingBox())!;
  await page.mouse.click(a.x + 10, a.y + 10);
  await page.getByTestId("design-fill-0").getByTestId("design-token-button").click();
  await page.getByTestId("design-token-color.brand").click();
  await settle(page);
  await expect.poll(() => fill(project.content)).toBe("{color.brand}");
  await expect.poll(() => paint(page)).toContain("0.2 0.4 0.8");

  // Modes: a theme with light and dark; dark has its own brand colour.
  await page.getByTestId("design-tokens-open").click();
  await type(page.getByTestId("design-mode-contexts"), "light, dark");
  await expect(page.getByTestId("design-modes-theme")).toContainText("light, dark");
  await type(page.getByTestId("design-token-mode-color.brand-dark"), "#cc3333");
  await expect.poll(async () => (await json(project.content, "tokens-canvas.resolver.json"))?.modifiers?.theme?.contexts?.dark)
    .toEqual([{ color: { brand: { $type: "color", $value: { colorSpace: "srgb", components: [0.8, 0.2, 0.2], hex: "#cc3333" } } } }]);
  await settle(page);
  await expect.poll(async () => (await canvas(project.content)).tokens).toEqual({ files: ["tokens-canvas.tokens.json"], resolver: "tokens-canvas.resolver.json" });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-tokens-open")).toBeFocused();
  await page.getByTestId("design-mode-theme").selectOption("dark");
  await expect.poll(() => paint(page)).toContain("0.8 0.2 0.2");
  // Remembered for this viewer.
  await openCanvas(page, server);
  await expect(page.getByTestId("design-mode-theme")).toHaveValue("dark");
  await expect.poll(() => paint(page)).toContain("0.8 0.2 0.2");

  // Renaming: the reference and the dark value follow. Deleting keeps the value shown (after saying how many use it).
  await page.getByTestId("design-tokens-open").click();
  await type(page.getByTestId("design-token-name-color.brand"), "color.primary");
  await settle(page);
  await expect.poll(() => fill(project.content)).toBe("{color.primary}");
  await expect.poll(async () => Object.keys((await json(project.content, "tokens-canvas.resolver.json")).modifiers.theme.contexts.dark[0].color)).toEqual(["primary"]);
  await expect(page.getByTestId("design-token-usage-color.primary")).toContainText("1");
  await page.getByTestId("design-token-delete-color.primary").click();
  await expect(page.getByTestId("design-token-confirm")).toContainText("1");
  await page.getByTestId("design-token-confirm-ok").click();
  await settle(page);
  await expect.poll(() => fill(project.content)).toContain("0.8 0.2 0.2");
  expect((await json(project.content, "tokens-canvas.tokens.json")).color).toBeUndefined();
  expect(await paint(page)).toContain("0.8 0.2 0.2");
});
