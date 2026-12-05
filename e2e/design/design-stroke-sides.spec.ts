import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import { test as base, expect, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

// Per-side strokes from the stroke section: a header's bottom rule, a right rule on the centre line,
// and a rounded box with its own widths and a gradient, outside.
const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    await write("canvas", "DesignCanvas", "sides-canvas", { formatVersion: 1 });
    const box = (id: string, y: number, extra = {}) => ({ id, type: "rectangle", x: 40, y, width: 200, height: 60, fills: [{ color: "#ffffff" }], ...extra });
    await write("+boards/board", "DesignBoard", "board", { canvas: "sides-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 320, height: 320, fills: [{ color: "#ffffff" }], children: [box("header", 20), box("tree", 120), box("card", 220, { radius: 8 })] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const saved = async (content: string, id: string) =>
  (parse(await readFile(path.join(content, "design/+boards/board.yaml"), "utf8")).spec.root.children as Record<string, unknown>[]).find(child => child.id === id)!;
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function type(page: Page, id: string, value: string) { const field = page.getByTestId(id); await field.fill(value); await field.press("Enter"); }
async function pick(page: Page, id: string) {
  const b = (await page.getByTestId("design-board-board").getByTestId(`design-node-${id}`).boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", `board/${id}`);
}
/** The colours drawn at points relative to a node's top-left (page pixels), read from a screenshot. */
async function colours(page: Page, id: string, points: [number, number][]) {
  await page.mouse.move(5, 5);
  // Nothing selected: the selection's outline would cover the edges.
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-selection")).toHaveCount(0);
  const b = (await page.getByTestId("design-board-board").getByTestId(`design-node-${id}`).boundingBox())!;
  const margin = 6, clip = { x: b.x - margin, y: b.y - margin, width: b.width + 2 * margin, height: b.height + 2 * margin };
  const shot = (await page.screenshot({ clip, path: test.info().outputPath(`${id}.png`) })).toString("base64");
  return page.evaluate(async ([data, list, m]) => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0);
    return (list as [number, number][]).map(([x, y]) => [...context.getImageData(x + (m as number), y + (m as number), 1, 1).data.slice(0, 3)]);
  }, [shot, points, margin] as const);
}
const dark = (rgb: number[]) => Math.max(...rgb) < 120;
const light = (rgb: number[]) => Math.min(...rgb) > 200;

test("bottom only, right on the centre line, and custom widths outside with a gradient @DESIGN-A02", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server}/en/pages/topic/`);
  await openTreeRow(page, { name: /sides-canvas/ });
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();

  // The header: a 1px rule on its bottom only, inside.
  await pick(page, "header");
  await page.getByTestId("design-stroke-add").click();
  await page.getByTestId("design-field-stroke-sides").selectOption("bottom");
  await settle(page);
  expect((await saved(project.content, "header")).strokeWidths).toEqual({ top: 0, right: 0, bottom: 1, left: 0 });
  const [bottom, top, left] = await colours(page, "header", [[100, 59], [100, 0], [0, 30]]);
  expect(dark(bottom!)).toBe(true);
  expect(light(top!)).toBe(true);
  expect(light(left!)).toBe(true);

  // The tree: 2px on its right, on the centre line (half outside the box).
  await pick(page, "tree");
  await page.getByTestId("design-stroke-add").click();
  await page.getByTestId("design-field-stroke-sides").selectOption("right");
  await type(page, "design-field-stroke-width", "2");
  await page.getByTestId("design-field-stroke-align").selectOption("center");
  await settle(page);
  expect(await saved(project.content, "tree")).toMatchObject({ strokeWidths: { top: 0, right: 2, bottom: 0, left: 0 }, strokeAlign: "center" });
  const [inner, outer, treeTop] = await colours(page, "tree", [[199, 30], [200, 30], [100, 0]]);
  expect(dark(inner!)).toBe(true);
  expect(dark(outer!)).toBe(true);
  expect(light(treeTop!)).toBe(true);

  // The card: rounded, its own widths (1, 0, 3, 0), outside, a gradient.
  await pick(page, "card");
  await page.getByTestId("design-stroke-add").click();
  await page.getByTestId("design-stroke-0-kind").selectOption("linearGradient");
  await page.getByTestId("design-field-stroke-sides").selectOption("custom");
  for (const [side, width] of [["top", "1"], ["right", "0"], ["bottom", "3"], ["left", "0"]]) await type(page, `design-field-stroke-${side}`, width!);
  await page.getByTestId("design-field-stroke-align").selectOption("outside");
  await settle(page);
  expect(await saved(project.content, "card")).toMatchObject({ strokeWidths: { top: 1, right: 0, bottom: 3, left: 0 }, strokeAlign: "outside" });
  const [cardTop, cardBottom, cardLeft, cardRight] = await colours(page, "card", [[100, -1], [100, 61], [-2, 30], [201, 30]]);
  expect(light(cardTop!)).toBe(false);
  expect(light(cardBottom!)).toBe(false);
  expect(light(cardLeft!)).toBe(true);
  expect(light(cardRight!)).toBe(true);

  // Back to all sides: the per-side widths go.
  await pick(page, "header");
  await page.getByTestId("design-field-stroke-sides").selectOption("all");
  await settle(page);
  expect(await saved(project.content, "header")).not.toHaveProperty("strokeWidths");
});
