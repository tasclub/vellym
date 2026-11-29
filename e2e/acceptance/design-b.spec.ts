import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import { test as base, expect, cliPath } from "../fixtures.js";
import type { Locator, Page } from "@playwright/test";

// DESIGN-B01・B02 (デザインキャンバス受入シナリオ「B. 並べる」), from `vellym init --plugins design --language ja`.
const vellym = (cwd: string, ...args: string[]) => {
  const result = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: "utf8", timeout: 60_000 });
  if (result.error) throw result.error;
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};
const rect = (id: string, x: number, y: number, width: number, height: number, color: string, extra: object = {}) =>
  ({ id, type: "rectangle", x, y, width, height, fills: [{ color }], ...extra });
const test = base.extend<{ root: Record<string, unknown> }>({
  root: [{}, { option: true }],
  project: async ({ project, root }, use) => {
    await unlink(project.config);
    await unlink(project.pageFile);
    await rm(project.content, { recursive: true });
    // The scenario's `init --plugins design` comes with ticket-01m86dpublish0000000000000 (the official
    // plugin list): until then the Japanese init gets the design plugin in its config.
    const init = vellym(project.root, "init", "--language", "ja");
    expect(init.status, init.output).toBe(0);
    const docs = path.join(project.root, "docs"), configFile = path.join(docs, "vellym.config.yaml");
    const config = parse(await readFile(configFile, "utf8")) as Record<string, unknown>;
    await writeFile(configFile, stringify({ ...config, plugins: [...(config.plugins as string[] | undefined ?? []), "@vellym/design"] }));
    await mkdir(path.join(docs, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) => writeFile(path.join(docs, `design/${file}.yaml`),
      stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    await write("canvas", "DesignCanvas", "accept-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "accept-canvas", x: 40, y: 40, root });
    await use({ ...project, config: path.join(docs, "vellym.config.yaml"), content: docs });
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string; children?: Saved[] };
const tree = async (content: string) => parse(await readFile(path.join(content, "design/+boards/board.yaml"), "utf8")).spec.root as Saved;
const find = (node: Saved, id: string): Saved | undefined => node.id === id ? node : node.children?.map(child => find(child, id)).find(Boolean);
const saved = async (content: string, id: string) => find(await tree(content), id);
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
const node = (page: Page, id: string) => page.getByTestId(`design-node-${id}`);
async function open(page: Page, server: string) {
  await page.setViewportSize({ width: 1700, height: 1100 });
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /accept-canvas/ }).click();
  await expect(page.getByTestId("design-board-board")).toBeVisible();
  await page.getByTestId("design-zoom-reset").click();
}
async function click(page: Page, locator: Locator, options: { modifiers?: ("Shift" | "Control")[]; at?: { x: number; y: number } } = {}) {
  const b = (await locator.boundingBox())!;
  await page.mouse.move(b.x + (options.at?.x ?? b.width / 2), b.y + (options.at?.y ?? b.height / 2));
  for (const key of options.modifiers ?? []) await page.keyboard.down(key);
  await page.mouse.down(); await page.mouse.up();
  for (const key of options.modifiers ?? []) await page.keyboard.up(key);
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, during?: () => Promise<void>, modifier?: "Control") {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  if (during) await during();
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}
async function type(locator: Locator, value: string) { await locator.fill(value); await locator.press("Enter"); }
const centre = async (locator: Locator) => { const b = (await locator.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
/** Children's boxes inside a frame as drawn (100% zoom: CSS px). */
async function drawn(page: Page, frame: string, ids: string[]) {
  const outer = (await node(page, frame).boundingBox())!;
  return Promise.all(ids.map(async id => { const b = (await node(page, id).boundingBox())!; return { x: b.x - outer.x, y: b.y - outer.y, width: b.width, height: b.height }; }));
}
/** The same values written as plain CSS, laid out by the browser. */
const reference = (page: Page, frame: Record<string, string>, children: Record<string, string>[]) => page.evaluate(([frame, children]) => {
  const host = document.createElement("div");
  Object.assign(host.style, { position: "absolute", left: "0", top: "0", boxSizing: "border-box", ...frame });
  const items = children.map(style => { const item = document.createElement("div"); Object.assign(item.style, { boxSizing: "border-box", position: "relative", flex: "0 0 auto", ...style }); host.append(item); return item; });
  document.body.append(host);
  const outer = host.getBoundingClientRect();
  const boxes = items.map(item => { const r = item.getBoundingClientRect(); return { x: r.x - outer.x, y: r.y - outer.y, width: r.width, height: r.height }; });
  host.remove();
  return boxes;
}, [frame, children] as const);
function close(actual: { x: number; y: number; width: number; height: number }[], expected: typeof actual) {
  actual.forEach((box, i) => { for (const key of ["x", "y", "width", "height"] as const)
    expect(Math.abs(box[key] - expected[i]![key]), `${i} ${key}: ${box[key]} vs ${expected[i]![key]}`).toBeLessThanOrEqual(0.5); });
}

test.describe("DESIGN-B01", () => {
  test.use({ root: { id: "root", type: "frame", width: 800, height: 520, fills: [{ color: "#ffffff" }], children: [
    rect("r1", 40, 40, 60, 40, "#c55"), rect("r2", 120, 40, 80, 40, "#5c5"), rect("r3", 220, 40, 50, 40, "#55c"),
    { id: "g", type: "frame", x: 40, y: 260, width: 330, height: 200, fills: [{ color: "#eee" }], children: [
      rect("c1", 10, 10, 50, 30, "#c90"), rect("c2", 80, 10, 50, 30, "#09c"), rect("c3", 150, 10, 50, 30, "#9c0"), rect("c4", 220, 10, 50, 30, "#c09")] }] } });

  test("auto layout and grid: saved as CSS, laid out like CSS, reordered in children @DESIGN-B01", async ({ page, server, project }) => {
    await open(page, server);
    // Three rectangles, Shift+A; gap 16, padding 24, centred.
    await click(page, node(page, "r1"));
    await click(page, node(page, "r2"), { modifiers: ["Shift"] });
    await click(page, node(page, "r3"), { modifiers: ["Shift"] });
    await page.keyboard.press("Shift+A");
    await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/frame-1");
    await type(page.getByTestId("design-field-gap"), "16");
    await type(page.getByTestId("design-field-padding"), "24");
    await page.getByTestId("design-layout-align-1-1").click();
    // A fixed 400px frame: one child fills, one leaves the flow.
    await page.getByTestId("design-sizing-width").selectOption("fixed");
    await type(page.getByTestId("design-field-width"), "400");
    await click(page, node(page, "r2"), { modifiers: ["Control"] });
    await page.getByTestId("design-sizing-width").selectOption("fill");
    const r3 = (await drawn(page, "frame-1", ["r3"]))[0]!;
    await click(page, node(page, "r3"), { modifiers: ["Control"] });
    await page.getByTestId("design-layout-absolute").check();
    await settle(page);
    // Saved as CSS names and values.
    await expect.poll(() => saved(project.content, "frame-1")).toMatchObject({ width: 400, padding: 24,
      layout: { display: "flex", flexDirection: "row", gap: 16, justifyContent: "center", alignItems: "center" } });
    expect(await saved(project.content, "r2")).toMatchObject({ sizing: { width: "fill" } });
    expect(await saved(project.content, "r3")).toMatchObject({ position: "absolute", x: r3.x, y: r3.y });

    // Drag r1 past the middle of r2: children follow the new order.
    await click(page, node(page, "r1"), { modifiers: ["Control"] });
    const r2 = (await node(page, "r2").boundingBox())!;
    await drag(page, await centre(node(page, "r1")), { x: r2.x + r2.width * 0.8, y: r2.y + r2.height / 2 }, async () => {
      await expect(page.getByTestId("design-insertion")).toBeVisible();
    });
    await settle(page);
    await expect.poll(async () => (await saved(project.content, "frame-1"))!.children!.map(child => child.id)).toEqual(["r2", "r1", "r3"]);
    // Drawn where the same CSS puts them (within 0.5px).
    const flex = { display: "flex", flexDirection: "row", gap: "16px", padding: "24px", justifyContent: "center", alignItems: "center", width: "400px" };
    close(await drawn(page, "frame-1", ["r2", "r1", "r3"]), await reference(page, flex, [
      { flex: "1 1 0", minWidth: "0px", height: "40px" }, { width: "60px", height: "40px" },
      { position: "absolute", left: `${r3.x}px`, top: `${r3.y}px`, width: "50px", height: "40px" }]));

    // Another frame gets a grid: repeat(3, 1fr).
    await page.keyboard.press("Escape");
    await click(page, node(page, "g"), { at: { x: 5, y: 190 } });
    await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/g");
    await page.getByTestId("design-grid-add-layout").click();
    await type(page.getByTestId("design-grid-columns"), "repeat(3, 1fr)");
    await type(page.getByTestId("design-field-column-gap"), "10");
    await settle(page);
    await expect.poll(async () => (await saved(project.content, "g"))!.layout).toMatchObject({ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", columnGap: 10 });
    close(await drawn(page, "g", ["c1", "c2", "c3", "c4"]), await reference(page,
      { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", columnGap: "10px", rowGap: "0px", width: "330px", height: "200px" },
      ["c1", "c2", "c3", "c4"].map(() => ({ width: "50px", height: "30px" }))));
  });
});

test.describe("DESIGN-B02", () => {
  test.use({ root: { id: "root", type: "frame", width: 800, height: 520, fills: [{ color: "#ffffff" }], children: [
    { id: "card", type: "frame", x: 40, y: 40, width: 300, height: 200, fills: [{ color: "#eee" }], children: [rect("b", 250, 160, 40, 30, "#36c")] },
    rect("s1", 450, 40, 100, 60, "#c63"), rect("s2", 470, 300, 80, 80, "#6c3")] } });

  test("constraints keep a corner, a drag snaps to a sibling's edge with a guide, Alt shows distances @DESIGN-B02", async ({ page, server, project }) => {
    await open(page, server);
    // b keeps its distance from the card's bottom right when the card grows.
    await click(page, node(page, "b"), { modifiers: ["Control"] });
    await page.getByTestId("design-constraint-right").click();
    await page.getByTestId("design-constraint-bottom").click();
    await page.keyboard.press("Escape");
    await click(page, node(page, "card"), { at: { x: 5, y: 190 } });
    await type(page.getByTestId("design-field-width"), "400");
    await type(page.getByTestId("design-field-height"), "250");
    await settle(page);
    await expect.poll(() => saved(project.content, "b")).toMatchObject({ x: 350, y: 210, constraints: { horizontal: "right", vertical: "bottom" } });
    const card = (await node(page, "card").boundingBox())!, b = (await node(page, "b").boundingBox())!;
    expect(Math.abs(card.x + card.width - (b.x + b.width) - 10)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(card.y + card.height - (b.y + b.height) - 10)).toBeLessThanOrEqual(0.5);

    // s2's left edge dropped 3px from s1's: it snaps to it, with a guide.
    const from = await centre(node(page, "s2"));
    await drag(page, from, { x: from.x - 23, y: from.y }, async () => {
      await expect(page.getByTestId("design-guide").first()).toBeVisible();
    });
    await settle(page);
    await expect.poll(async () => (await saved(project.content, "s2"))!.x).toBe(450);
    const s1 = (await node(page, "s1").boundingBox())!, s2 = (await node(page, "s2").boundingBox())!;
    expect(Math.abs(s1.x - s2.x)).toBeLessThanOrEqual(0.5);

    // Alt over another node shows the distance.
    await click(page, node(page, "s1"));
    await page.keyboard.down("Alt");
    const target = await centre(node(page, "s2"));
    await page.mouse.move(target.x, target.y, { steps: 3 });
    await expect(page.getByTestId("design-distance").first()).toBeVisible();
    await expect(page.getByTestId("design-distance").first()).toContainText(/\d/);
    await page.keyboard.up("Alt");
  });
});
