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
    await write("canvas", "DesignCanvas", "grid-canvas", { formatVersion: 1 });
    const rect = (id: string, x: number, color: string) => ({ id, type: "rectangle", x, y: 10, width: 60, height: 40, fills: [{ color }] });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "grid-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 700, height: 500, fills: [{ color: "#fff" }], children: [
        { id: "grid", type: "frame", x: 20, y: 20, width: 340, height: 230, fills: [{ color: "#eee" }],
          children: [rect("a", 10, "#c55"), rect("b", 90, "#5c5"), rect("c", 170, "#55c")] }
      ] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string; children?: Saved[] };
const boardFile = (content: string) => path.join(content, "design/+boards/board.yaml");
const frame = async (content: string) => (parse(await readFile(boardFile(content), "utf8")).spec.root.children as Saved[])[0]!;
const child = async (content: string, id: string) => (await frame(content)).children!.find(item => item.id === id)!;
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
const node = (page: Page, id: string) => page.getByTestId(`design-node-${id}`);
async function click(page: Page, locator: Locator, options: { modifier?: "Control"; at?: { x: number; y: number } } = {}) {
  const b = (await locator.boundingBox())!;
  await page.mouse.move(b.x + (options.at?.x ?? b.width / 2), b.y + (options.at?.y ?? b.height / 2));
  if (options.modifier) await page.keyboard.down(options.modifier);
  await page.mouse.down(); await page.mouse.up();
  if (options.modifier) await page.keyboard.up(options.modifier);
}
async function drag(page: Page, from: Locator, to: Locator, during?: () => Promise<void>) {
  const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
  const start = { x: a.x + a.width / 2, y: a.y + a.height / 2 }, end = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
  await page.mouse.move(end.x, end.y, { steps: 4 });
  if (during) await during();
  await page.mouse.up();
}
async function type(locator: Locator, value: string) { await locator.fill(value); await locator.press("Enter"); }
/** Children's boxes inside the grid frame as drawn (100% zoom). */
async function drawn(page: Page, ids: string[]) {
  const outer = (await node(page, "grid").boundingBox())!;
  return Promise.all(ids.map(async id => { const b = (await node(page, id).boundingBox())!; return { x: b.x - outer.x, y: b.y - outer.y, width: b.width, height: b.height }; }));
}

test("a grid layout from the panel, its cells on the canvas, and children dragged into cells @DESIGN-B01", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1700, height: 1100 });
  await page.goto(server);
  // The host's "saved" notice moves the canvas while it comes and goes (ticket-01m86dsavenotice000000000).
  await page.addStyleTag({ content: ".notice.success { display: none !important; }" });
  await page.getByRole("treegrid").getByRole("row", { name: /grid-canvas/ }).click();
  await expect(node(page, "a")).toBeVisible();
  await page.getByTestId("design-zoom-reset").click();

  await click(page, node(page, "grid"), { at: { x: 5, y: 220 } });
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/grid");
  await page.getByTestId("design-grid-add-layout").click();
  await settle(page);
  await expect.poll(async () => (await frame(project.content)).layout).toEqual({ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", columnGap: 0, rowGap: 0 });
  expect((await child(project.content, "a")).x).toBeUndefined();

  // Three 100px columns, two 80px rows (as CSS text), gaps 10 and 20.
  await type(page.getByTestId("design-grid-columns-count"), "3");
  await type(page.getByTestId("design-grid-columns-size"), "100");
  await type(page.getByTestId("design-grid-rows"), "repeat(2, 80px)");
  await type(page.getByTestId("design-field-column-gap"), "10");
  await type(page.getByTestId("design-field-grid-row-gap"), "20");
  await settle(page);
  await expect.poll(async () => (await frame(project.content)).layout).toEqual({ display: "grid",
    gridTemplateColumns: "repeat(3, 100px)", gridTemplateRows: "repeat(2, 80px)", columnGap: 10, rowGap: 20 });
  await expect(page.getByTestId("design-grid-cell")).toHaveCount(6);
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);

  // The drawn children match the same values laid out by the browser as plain CSS.
  const reference = await page.evaluate(() => {
    const host = document.createElement("div");
    Object.assign(host.style, { position: "absolute", left: "0", top: "0", width: "340px", height: "230px", boxSizing: "border-box",
      display: "grid", gridTemplateColumns: "repeat(3, 100px)", gridTemplateRows: "repeat(2, 80px)", columnGap: "10px", rowGap: "20px" });
    const items = [0, 1, 2].map(() => { const item = document.createElement("div"); Object.assign(item.style, { width: "60px", height: "40px" }); host.append(item); return item; });
    document.body.append(host);
    const outer = host.getBoundingClientRect();
    const boxes = items.map(item => { const r = item.getBoundingClientRect(); return { x: r.x - outer.x, y: r.y - outer.y, width: r.width, height: r.height }; });
    host.remove();
    return boxes;
  });
  const boxes = await drawn(page, ["a", "b", "c"]);
  boxes.forEach((box, i) => { for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(box[key] - reference[i]![key])).toBeLessThanOrEqual(0.5); });

  // Drag a into the last cell (column 3, row 2): the target cell shows while dragging.
  await click(page, node(page, "a"), { modifier: "Control" });
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/a");
  await drag(page, node(page, "a"), page.getByTestId("design-grid-cell").nth(5), async () => {
    await expect(page.getByTestId("design-grid-cell-target")).toBeVisible();
  });
  await settle(page);
  await expect.poll(async () => { const a = await child(project.content, "a"); return [a.gridColumn, a.gridRow]; }).toEqual(["3", "2"]);
  const [placed] = await drawn(page, ["a"]);
  expect(Math.abs(placed!.x - 220)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(placed!.y - 100)).toBeLessThanOrEqual(0.5);

  // b spans two columns from the panel; dragged to the last column it keeps the span inside the grid.
  await click(page, node(page, "b"), { modifier: "Control" });
  await type(page.getByTestId("design-grid-column"), "1 / 3");
  await settle(page);
  await expect.poll(async () => (await child(project.content, "b")).gridColumn).toBe("1 / 3");
  await drag(page, node(page, "b"), page.getByTestId("design-grid-cell").nth(2));
  await settle(page);
  await expect.poll(async () => { const b = await child(project.content, "b"); return [b.gridColumn, b.gridRow]; }).toEqual(["2 / 4", "1"]);

  // Removing the grid keeps everyone where the browser drew them.
  await page.keyboard.press("Escape");
  await click(page, node(page, "grid"), { at: { x: 5, y: 220 } });
  const before = await drawn(page, ["a", "b", "c"]);
  await page.getByTestId("design-grid-remove").click();
  await settle(page);
  await expect.poll(async () => (await frame(project.content)).layout).toBeUndefined();
  expect(await child(project.content, "a")).toMatchObject({ x: before[0]!.x, y: before[0]!.y });
  expect((await child(project.content, "b")).gridColumn).toBeUndefined();
  const after = await drawn(page, ["a", "b", "c"]);
  after.forEach((box, i) => expect(Math.abs(box.x - before[i]!.x) + Math.abs(box.y - before[i]!.y)).toBeLessThanOrEqual(1));
});
