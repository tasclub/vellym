import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { test as base, expect, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "focus-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "focus-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 500, height: 300, fills: [{ color: "#fff" }], children: [
        { id: "a", type: "rectangle", x: 20, y: 20, width: 100, height: 60, fills: [{ color: "#abc" }] },
        { id: "label", type: "text", x: 20, y: 100, text: "Focus target", fontSize: 16 }
      ] }
    });
    await write("+boards/far-board", "DesignBoard", "far-board", {
      canvas: "focus-canvas", x: 2200, y: 1400,
      root: { id: "root", type: "frame", width: 300, height: 200, fills: [{ color: "#fff" }], children: [] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

async function openCanvas(page: Page, server: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server);
  await openTreeRow(page, { name: /focus-canvas/ });
  await expect(page.getByTestId("design-node-a")).toBeVisible();
}

async function clickNode(page: Page, id: string) {
  const box = (await page.getByTestId(`design-node-${id}`).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function scale(page: Page) {
  return page.getByTestId("design-board-stage").evaluate(element =>
    new DOMMatrix((element as HTMLElement).style.transform).a);
}

test("Escape restores a number and returns keyboard control to the canvas @DESIGN-A01", async ({ page, server }) => {
  await openCanvas(page, server);
  await clickNode(page, "a");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/a");

  const width = page.getByTestId("design-field-width");
  await expect(width).toHaveValue("100");
  await width.fill("120");
  await width.press("Enter");
  await expect(width).toHaveValue("120");
  await expect(width).toBeFocused();

  await width.fill("999");
  await width.press("Escape");
  await expect(width).toHaveValue("120");
  const viewport = page.getByTestId("design-viewport");
  await expect(viewport).toBeFocused();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/a");

  // These shortcuts are handled by the canvas, without another pointer or Tab operation.
  await page.keyboard.press("Shift+Digit1");
  expect(await scale(page)).toBeLessThan(1);
  await page.keyboard.press("Shift+Digit0");
  expect(await scale(page)).toBe(1);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("design-node-a")).toHaveCSS("left", "21px");
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("design-node-a")).toHaveCount(0);
});

test("Escape from text and select fields returns to the canvas without changing selection @DESIGN-A01", async ({ page, server }) => {
  await openCanvas(page, server);
  await clickNode(page, "a");
  const viewport = page.getByTestId("design-viewport");

  const blend = page.getByTestId("design-field-blend");
  await blend.focus();
  await page.keyboard.press("Escape");
  await expect(viewport).toBeFocused();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/a");
  await expect(blend).toHaveValue("normal");

  await clickNode(page, "label");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/label");
  const family = page.getByTestId("design-field-font-family");
  await family.fill("Uncommitted Family");
  await family.press("Escape");
  await expect(family).toHaveValue("");
  await expect(viewport).toBeFocused();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/label");
});
