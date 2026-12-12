import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "pen-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "pen-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 400, height: 320, fills: [{ color: "#ffffff" }], children: [] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string; d?: string };
const children = async (content: string) =>
  (parse(await readFile(path.join(content, "design/+boards/board.yaml"), "utf8")).spec.root.children as Saved[]);
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");

test("the pen draws curves and closed paths, and their points are edited @DESIGN-A03", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  await openTreeRow(page, { name: /pen-canvas/ });
  await expect(page.getByTestId("design-node-root")).toBeVisible();
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();
  const root = (await page.getByTestId("design-node-root").boundingBox())!;
  const at = (x: number, y: number) => ({ x: root.x + x, y: root.y + y });
  const click = async (x: number, y: number) => { const p = at(x, y); await page.mouse.click(p.x, p.y); };

  // P, a corner point, a curve point (dragged out), a corner point, Enter.
  await page.getByTestId("design-tool-pen").click();
  await expect(page.getByTestId("design-tool-pen")).toHaveAttribute("aria-pressed", "true");
  await click(50, 50);
  const curve = at(150, 150);
  await page.mouse.move(curve.x, curve.y);
  await page.mouse.down();
  await page.mouse.move(curve.x + 25, curve.y, { steps: 3 });
  await page.mouse.move(curve.x + 50, curve.y, { steps: 3 });
  await page.mouse.up();
  await expect(page.getByTestId("design-pen-handle-1-out")).toBeVisible();
  await click(250, 50);
  await page.keyboard.press("Enter");
  await settle(page);
  await expect.poll(async () => (await children(project.content))[0]).toMatchObject({ id: "path-1", type: "path",
    x: 50, y: 50, width: 200, height: 100, d: "M0 0C0 0 50 100 100 100C150 100 200 0 200 0", strokes: [{ color: "#000000" }] });
  await expect(page.getByTestId("design-tool-select")).toHaveAttribute("aria-pressed", "true");

  // A closed path: pressing the first point again closes it.
  await page.keyboard.press("p");
  await click(50, 200); await click(120, 200); await click(120, 270); await click(50, 200);
  await settle(page);
  await expect.poll(async () => (await children(project.content))[1]).toMatchObject({ id: "path-2", x: 50, y: 200, width: 70, height: 70, d: "M0 0L70 0L70 70Z" });

  // Double-click edits its points: add one on the outline, delete it, drag a corner.
  const inside = at(110, 210);
  await page.mouse.dblclick(inside.x, inside.y);
  await expect(page.getByTestId("design-pen-point-2")).toBeVisible();
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  await click(85, 200);
  await settle(page);
  await expect.poll(async () => (await children(project.content))[1]!.d).toMatch(/^M0 0L3\d(\.\d+)? 0L70 0L70 70Z$/);
  await page.getByTestId("design-pen-point-1").click();
  await page.keyboard.press("Delete");
  await settle(page);
  await expect.poll(async () => (await children(project.content))[1]!.d).toBe("M0 0L70 0L70 70Z");
  const corner = (await page.getByTestId("design-pen-point-2").boundingBox())!;
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2 + 5, corner.y + corner.height / 2 + 5, { steps: 2 });
  await page.mouse.move(corner.x + corner.width / 2 + 10, corner.y + corner.height / 2 + 10, { steps: 2 });
  await page.mouse.up();
  await settle(page);
  await expect.poll(async () => (await children(project.content))[1]).toMatchObject({ width: 80, height: 80, d: "M0 0L70 0L80 80Z" });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-pen")).toHaveCount(0);
});
