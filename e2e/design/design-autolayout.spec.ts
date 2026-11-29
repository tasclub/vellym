import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect } from "../fixtures.js";
import type { Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "layout-canvas", { formatVersion: 1 });
    const rect = (id: string, x: number | undefined, y: number | undefined, width: number, height: number, color = "#9ab") =>
      ({ id, type: "rectangle", ...(x === undefined ? {} : { x, y }), width, height, fills: [{ color }] });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "layout-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 700, height: 520, fills: [{ color: "#fff" }], children: [
        rect("a", 40, 40, 60, 40, "#c55"), rect("b", 120, 50, 80, 30, "#5c5"), rect("c", 220, 40, 50, 50, "#55c"),
        { id: "col", type: "frame", x: 40, y: 300, width: 300, height: 150, padding: 8, fills: [{ color: "#eee" }],
          layout: { display: "flex", flexDirection: "column", gap: 8 },
          children: [rect("d", undefined, undefined, 100, 30), rect("e", undefined, undefined, 100, 30)] }
      ] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string; children?: Saved[] };
const boardFile = (content: string) => path.join(content, "design/+boards/board.yaml");
const root = async (content: string) => parse(await readFile(boardFile(content), "utf8")).spec.root as Saved;
const find = (node: Saved, id: string): Saved | undefined =>
  node.id === id ? node : node.children?.map(child => find(child, id)).find(Boolean);
const saved = async (content: string, id: string) => find(await root(content), id);
const ids = async (content: string, id: string) => (await saved(content, id))?.children?.map(child => child.id);
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function open(page: Page, server: string) {
  await page.setViewportSize({ width: 1700, height: 1100 });
  await page.goto(server);
  // The host's "saved" notice above the canvas comes after each save and goes 5s later, moving the
  // whole canvas between measuring and pressing. Hidden here; the move itself is its own ticket.
  await page.addStyleTag({ content: ".notice.success { display: none !important; }" });
  await page.getByRole("treegrid").getByRole("row", { name: /layout-canvas/ }).click();
  await expect(page.getByTestId("design-node-a")).toBeVisible();
  await page.getByTestId("design-zoom-reset").click();
}
const box = async (page: Page, id: string) => (await page.getByTestId(`design-node-${id}`).boundingBox())!;
async function click(page: Page, id: string, options: { modifiers?: ("Shift" | "Control")[]; at?: { x: number; y: number } } = {}) {
  const b = await box(page, id);
  await page.mouse.move(b.x + (options.at?.x ?? b.width / 2), b.y + (options.at?.y ?? b.height / 2));
  for (const key of options.modifiers ?? []) await page.keyboard.down(key);
  await page.mouse.down(); await page.mouse.up();
  for (const key of options.modifiers ?? []) await page.keyboard.up(key);
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, during?: () => Promise<void>) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  if (during) await during();
  await page.mouse.up();
}
const centre = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

interface Rect { x: number; y: number; width: number; height: number }
/** The drawn children's boxes inside the drawn frame (100% zoom, so CSS px). */
async function drawn(page: Page, frame: string, children: string[]) {
  const outer = await box(page, frame);
  const inner = await Promise.all(children.map(async id => {
    const b = await box(page, id);
    return { x: b.x - outer.x, y: b.y - outer.y, width: b.width, height: b.height };
  }));
  return { frame: { x: 0, y: 0, width: outer.width, height: outer.height }, children: inner };
}
/**
 * The same values written as plain CSS in the page, laid out by the browser: the reference the
 * drawn auto layout must match.
 */
async function reference(page: Page, css: { frame: Record<string, string>; children: Record<string, string>[] }) {
  return page.evaluate(({ frame, children }) => {
    const host = document.createElement("div");
    Object.assign(host.style, { position: "absolute", left: "0px", top: "0px", boxSizing: "border-box", ...frame });
    const items = children.map(style => {
      const child = document.createElement("div");
      Object.assign(child.style, { boxSizing: "border-box", position: "relative", flex: "0 0 auto", ...style });
      host.append(child);
      return child;
    });
    document.body.append(host);
    const outer = host.getBoundingClientRect();
    const result = { frame: { x: 0, y: 0, width: outer.width, height: outer.height }, children: items.map(item => {
      const r = item.getBoundingClientRect();
      return { x: r.x - outer.x, y: r.y - outer.y, width: r.width, height: r.height };
    }) };
    host.remove();
    return result;
  }, css);
}
function close(actual: { frame: Rect; children: Rect[] }, expected: { frame: Rect; children: Rect[] }) {
  for (const [a, e] of [[actual.frame, expected.frame], ...actual.children.map((child, i) => [child, expected.children[i]!])] as [Rect, Rect][])
    for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(a[key] - e[key]), `${key}: ${a[key]} vs ${e[key]}`).toBeLessThanOrEqual(0.5);
}

test("Shift+A wraps in an auto layout; the panel, canvas handles and drags change it like CSS flex @DESIGN-B01", async ({ page, server, project }) => {
  await open(page, server);
  // Shift+A wraps a, b and c (side by side: a row with the 20px between them).
  await click(page, "a");
  await click(page, "b", { modifiers: ["Shift"] });
  await click(page, "c", { modifiers: ["Shift"] });
  await page.keyboard.press("Shift+A");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/frame-1");
  await settle(page);
  await expect.poll(() => saved(project.content, "frame-1")).toMatchObject({ x: 40, y: 40,
    sizing: { width: "hug", height: "hug" }, layout: { display: "flex", flexDirection: "row", gap: 20 } });
  expect(await ids(project.content, "frame-1")).toEqual(["a", "b", "c"]);
  expect((await saved(project.content, "a"))!.x).toBeUndefined();

  // Gap 16, padding 24 and centred from the panel: saved as CSS names and values.
  const gap = page.getByTestId("design-field-gap");
  await gap.fill("16"); await gap.press("Enter");
  const padding = page.getByTestId("design-field-padding");
  await padding.fill("24"); await padding.press("Enter");
  await page.getByTestId("design-layout-align-1-1").click();
  await expect(page.getByTestId("design-layout-align-1-1")).toHaveAttribute("aria-pressed", "true");
  await settle(page);
  await expect.poll(() => saved(project.content, "frame-1")).toMatchObject({ padding: 24,
    layout: { display: "flex", flexDirection: "row", gap: 16, justifyContent: "center", alignItems: "center" } });
  const flex = { display: "flex", flexDirection: "row", gap: "16px", padding: "24px", justifyContent: "center", alignItems: "center" };
  close(await drawn(page, "frame-1", ["a", "b", "c"]), await reference(page, { frame: flex, children: [
    { width: "60px", height: "40px" }, { width: "80px", height: "30px" }, { width: "50px", height: "50px" }] }));
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);

  // A fixed 400px frame; b fills the rest of the row.
  await page.getByTestId("design-sizing-width").selectOption("fixed");
  await settle(page);
  await expect.poll(async () => (await saved(project.content, "frame-1"))!.width).toBe(270);
  const width = page.getByTestId("design-field-width");
  await width.fill("400"); await width.press("Enter");
  await click(page, "b", { modifiers: ["Control"] });
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/b");
  await page.getByTestId("design-sizing-width").selectOption("fill");
  await settle(page);
  await expect.poll(async () => (await saved(project.content, "b"))!.sizing).toEqual({ width: "fill" });
  const fixed = { ...flex, width: "400px" };
  close(await drawn(page, "frame-1", ["a", "b", "c"]), await reference(page, { frame: fixed, children: [
    { width: "60px", height: "40px" }, { flex: "1 1 0", minWidth: "0px", height: "30px" }, { width: "50px", height: "50px" }] }));

  // c leaves the flow where it is drawn; b grows into its place.
  const before = await drawn(page, "frame-1", ["c"]);
  await click(page, "c", { modifiers: ["Control"] });
  await page.getByTestId("design-layout-absolute").check();
  await settle(page);
  await expect.poll(() => saved(project.content, "c")).toMatchObject({ position: "absolute", x: before.children[0]!.x, y: before.children[0]!.y });
  close(await drawn(page, "frame-1", ["a", "b", "c"]), await reference(page, { frame: fixed, children: [
    { width: "60px", height: "40px" }, { flex: "1 1 0", minWidth: "0px", height: "30px" },
    { position: "absolute", left: `${before.children[0]!.x}px`, top: `${before.children[0]!.y}px`, width: "50px", height: "50px" }] }));

  // The canvas handles: drag the gap 10px wider and the left padding 6px wider.
  await page.keyboard.press("Escape");
  await click(page, "frame-1", { at: { x: 6, y: 6 } });
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/frame-1");
  const pill = centre((await page.getByTestId("design-spacing-gap-0").boundingBox())!);
  await drag(page, pill, { x: pill.x + 10, y: pill.y });
  await settle(page);
  await expect.poll(async () => ((await saved(project.content, "frame-1"))!.layout as Record<string, unknown>).gap).toBe(26);
  const left = centre((await page.getByTestId("design-spacing-left").boundingBox())!);
  await drag(page, left, { x: left.x + 6, y: left.y });
  await settle(page);
  await expect.poll(async () => (await saved(project.content, "frame-1"))!.padding).toEqual([24, 24, 24, 30]);

  // Drag a past the middle of b: the drop line shows, and a comes after b.
  await click(page, "a", { modifiers: ["Control"] });
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/a");
  const b = await box(page, "b");
  await drag(page, centre(await box(page, "a")), { x: b.x + b.width * 0.8, y: b.y + b.height / 2 }, async () => {
    await expect(page.getByTestId("design-insertion")).toBeVisible();
  });
  await expect(page.getByTestId("design-insertion")).toHaveCount(0);
  await settle(page);
  await expect.poll(() => ids(project.content, "frame-1")).toEqual(["b", "a", "c"]);

  // And b into the other auto layout, between d and e (a now sits under the absolute c).
  await click(page, "b", { modifiers: ["Control"] });
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/b");
  const d = await box(page, "d"), e = await box(page, "e");
  await drag(page, centre(await box(page, "b")), { x: d.x + 50, y: (d.y + d.height + e.y) / 2 }, async () => {
    await expect(page.getByTestId("design-drag-ghost")).toBeVisible();
    await expect(page.getByTestId("design-insertion")).toBeVisible();
  });
  await settle(page);
  await expect.poll(() => ids(project.content, "col")).toEqual(["d", "b", "e"]);
  expect(await ids(project.content, "frame-1")).toEqual(["a", "c"]);

  // Removing the auto layout keeps every child where the browser drew it.
  await page.keyboard.press("Escape");
  await click(page, "frame-1", { at: { x: 6, y: 6 } });
  const placed = await drawn(page, "frame-1", ["a", "c"]);
  await page.getByTestId("design-autolayout-remove").click();
  await settle(page);
  await expect.poll(async () => (await saved(project.content, "frame-1"))!.layout).toBeUndefined();
  expect(await saved(project.content, "a")).toMatchObject({ x: placed.children[0]!.x, y: placed.children[0]!.y });
  close(await drawn(page, "frame-1", ["a", "c"]), placed);
  await expect(page.getByTestId("design-autolayout-add")).toBeVisible();
});
