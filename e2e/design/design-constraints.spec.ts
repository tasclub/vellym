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
    await write("canvas", "DesignCanvas", "constraint-canvas", { formatVersion: 1 });
    const rect = (id: string, x: number, y: number, width: number, height: number, constraints?: unknown) =>
      ({ id, type: "rectangle", x, y, width, height, fills: [{ color: "#9ab" }], ...(constraints ? { constraints } : {}) });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "constraint-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 700, height: 500, fills: [{ color: "#fff" }], children: [
        { id: "card", type: "frame", x: 20, y: 20, width: 300, height: 200, fills: [{ color: "#eee" }], children: [
          rect("a", 10, 10, 40, 30),
          rect("b", 250, 160, 40, 30),
          rect("c", 130, 85, 40, 30, { horizontal: "center", vertical: "center" }),
          rect("d", 10, 50, 280, 20, { horizontal: "leftRight", vertical: "topBottom" }),
          rect("e", 60, 100, 60, 40)
        ] }
      ] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string; children?: Saved[] };
const boardFile = (content: string) => path.join(content, "design/+boards/board.yaml");
const card = async (content: string) => (parse(await readFile(boardFile(content), "utf8")).spec.root.children as Saved[])[0]!;
const child = async (content: string, id: string) => (await card(content)).children!.find(item => item.id === id)!;
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function open(page: Page, server: string) {
  await page.setViewportSize({ width: 1700, height: 1100 });
  await page.goto(server);
  // The host's "saved" notice moves the canvas while it comes and goes (ticket-01m86dsavenotice000000000).
  await page.addStyleTag({ content: ".notice.success { display: none !important; }" });
  await page.getByRole("treegrid").getByRole("row", { name: /constraint-canvas/ }).click();
  await expect(page.getByTestId("design-node-a")).toBeVisible();
  await page.getByTestId("design-zoom-reset").click();
}
async function click(page: Page, id: string, at?: { x: number; y: number }, modifier?: "Control") {
  const b = (await page.getByTestId(`design-node-${id}`).boundingBox())!;
  await page.mouse.move(b.x + (at?.x ?? b.width / 2), b.y + (at?.y ?? b.height / 2));
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.down(); await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}
async function dragHandle(page: Page, dx: number, dy: number, modifier?: "Control") {
  const h = (await page.getByTestId("design-handle-se").boundingBox())!;
  const x = h.x + h.width / 2, y = h.y + h.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 });
  await page.mouse.move(x + dx, y + dy, { steps: 3 });
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}

test("children follow their constraints when the parent resizes, except with Ctrl @DESIGN-B02", async ({ page, server, project }) => {
  await open(page, server);
  // b: right and bottom from the diagram; Shift+click joins opposite sides.
  await click(page, "b", undefined, "Control");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/b");
  await page.getByTestId("design-constraint-right").click();
  await page.getByTestId("design-constraint-bottom").click();
  await expect(page.getByTestId("design-constraint-right")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("design-constraint-left")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("design-constraint-horizontal")).toHaveValue("right");
  await page.getByTestId("design-constraint-top").click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("design-constraint-vertical")).toHaveValue("topBottom");
  await page.getByTestId("design-constraint-bottom").click();
  await settle(page);
  await expect.poll(async () => (await child(project.content, "b")).constraints).toEqual({ horizontal: "right", vertical: "bottom" });
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  // e: scale both ways from the selects; left/top (the default) is not saved.
  await click(page, "e", undefined, "Control");
  await page.getByTestId("design-constraint-horizontal").selectOption("scale");
  await page.getByTestId("design-constraint-vertical").selectOption("scale");
  await click(page, "a", undefined, "Control");
  await page.getByTestId("design-constraint-horizontal").selectOption("right");
  await page.getByTestId("design-constraint-horizontal").selectOption("left");
  await settle(page);
  await expect.poll(async () => (await child(project.content, "e")).constraints).toEqual({ horizontal: "scale", vertical: "scale" });
  expect((await child(project.content, "a")).constraints).toBeUndefined();

  // The card's size typed in the panel: 300×200 → 400×250, one operation with its children.
  await page.keyboard.press("Escape");
  await click(page, "card", { x: 5, y: 195 });
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/card");
  const width = page.getByTestId("design-field-width");
  await width.fill("400"); await width.press("Enter");
  const height = page.getByTestId("design-field-height");
  await height.fill("250"); await height.press("Enter");
  await settle(page);
  await expect.poll(async () => (await card(project.content)).children!.map(item => [item.id, item.x, item.y, item.width, item.height])).toEqual([
    ["a", 10, 10, 40, 30], ["b", 350, 210, 40, 30], ["c", 180, 110, 40, 30], ["d", 10, 50, 380, 70], ["e", 80, 125, 80, 50]
  ]);
  // Drawn where saved: b keeps 10px from the right and the bottom.
  const outer = (await page.getByTestId("design-node-card").boundingBox())!, b = (await page.getByTestId("design-node-b").boundingBox())!;
  expect(Math.abs(outer.x + outer.width - (b.x + b.width) - 10)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(outer.y + outer.height - (b.y + b.height) - 10)).toBeLessThanOrEqual(0.5);

  // The corner handle: +40, +20 follows; with Ctrl held the children stay.
  await dragHandle(page, 40, 20);
  await settle(page);
  await expect.poll(async () => [(await card(project.content)).width, (await child(project.content, "b")).x, (await child(project.content, "d")).width])
    .toEqual([440, 390, 420]);
  await dragHandle(page, 10, 10, "Control");
  await settle(page);
  await expect.poll(async () => (await card(project.content)).width).toBe(450);
  expect(await child(project.content, "b")).toMatchObject({ x: 390, y: 230 });
  expect(await child(project.content, "d")).toMatchObject({ width: 420, height: 90 });
  // One undo puts the Ctrl resize back, and another the followed one.
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await settle(page);
  await expect.poll(async () => [(await card(project.content)).width, (await child(project.content, "b")).x]).toEqual([400, 350]);
});
