import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import { test as base, expect, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

// Drawing tools show the frame a new node goes into; Ctrl/Cmd puts it one frame up (beside a child
// that covers its parent).
const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    await write("canvas", "DesignCanvas", "target-canvas", { formatVersion: 1 });
    await write("+boards/screen", "DesignBoard", "screen", { canvas: "target-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 600, height: 400, fills: [{ color: "#ffffff" }], layout: { display: "flex", flexDirection: "row", gap: 0 }, children: [
        { id: "main", type: "frame", name: "本体", width: 600, height: 400, sizing: { width: "fill", height: "fill" }, fills: [{ color: "#eeeeee" }], children: [] }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const file = (content: string) => path.join(content, "design/+boards/screen.yaml");
const children = async (content: string) => parse(await readFile(file(content), "utf8")).spec.root.children as { id: string; type: string; children?: { id: string }[] }[];
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");

test("the target frame is shown, Ctrl/Cmd draws one frame up, and an undo removes it @DESIGN-A01", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server}/en/pages/topic/`);
  await openTreeRow(page, { name: /target-canvas/ });
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();
  const main = (await page.getByTestId("design-board-screen").getByTestId("design-node-main").boundingBox())!;
  const at = { x: main.x + 200, y: main.y + 150 };
  // (a) The frame tool over the covering child names it.
  await page.getByTestId("design-tool-frame").click();
  await page.mouse.move(at.x, at.y);
  await expect(page.getByTestId("design-draw-target")).toHaveAttribute("data-node", "screen/main");
  await expect(page.getByTestId("design-draw-target-label")).toHaveText("Into 本体");
  // (b) Ctrl/Cmd: the root (the board's name).
  await page.keyboard.down("Control");
  await expect(page.getByTestId("design-draw-target")).toHaveAttribute("data-node", "screen/root");
  await expect(page.getByTestId("design-draw-target-label")).toHaveText("Into screen");
  // (c) Drawn with Ctrl/Cmd: a child of the root, last in its flow.
  await page.mouse.down();
  await page.mouse.move(at.x + 30, at.y + 30, { steps: 3 });
  await page.mouse.move(at.x + 60, at.y + 60, { steps: 3 });
  await expect(page.getByTestId("design-draw-target")).toHaveAttribute("data-node", "screen/root");
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("design-draw-target")).toHaveCount(0);
  await settle(page);
  await expect.poll(async () => (await children(project.content)).map(child => child.id)).toEqual(["main", "frame-1"]);
  // (d) One undo removes it.
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Control+z");
  await settle(page);
  await expect.poll(async () => (await children(project.content)).map(child => child.id)).toEqual(["main"]);
  // (e) Without Ctrl/Cmd it goes into the covering child, as before.
  await page.getByTestId("design-tool-rectangle").click();
  await page.mouse.move(at.x, at.y);
  await expect(page.getByTestId("design-draw-target-label")).toHaveText("Into 本体");
  await page.mouse.down();
  await page.mouse.move(at.x + 30, at.y + 30, { steps: 3 });
  await page.mouse.move(at.x + 60, at.y + 60, { steps: 3 });
  await page.mouse.up();
  await settle(page);
  await expect.poll(async () => (await children(project.content)).find(child => child.id === "main")?.children?.map(child => child.id)).toEqual(["rectangle-1"]);
  // The select tool shows no target.
  await expect(page.getByTestId("design-draw-target")).toHaveCount(0);
});
