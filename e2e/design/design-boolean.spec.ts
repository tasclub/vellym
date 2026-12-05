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
    await write("canvas", "DesignCanvas", "bool-canvas", { formatVersion: 1 });
    const shape = (id: string, type: string, x: number, y: number, color: string) =>
      ({ id, type, x, y, width: 80, height: 60, fills: [{ color }] });
    await write("+boards/board", "DesignBoard", "board", { canvas: "bool-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 420, height: 260, fills: [{ color: "#ffffff" }], children: [
        shape("a", "rectangle", 20, 20, "#cc3333"), shape("b", "ellipse", 60, 50, "#3333cc"),
        shape("c", "rectangle", 220, 20, "#33cc33"), shape("d", "rectangle", 260, 60, "#cccc33")] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string; children?: Saved[] };
const children = async (content: string) =>
  (parse(await readFile(path.join(content, "design/+boards/board.yaml"), "utf8")).spec.root.children as Saved[]);
const ids = async (content: string) => (await children(content)).map(child => child.id);
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function at(page: Page, id: string, x: number, y: number, modifiers: ("Shift" | "Control")[] = []) {
  const b = (await page.getByTestId(`design-node-${id}`).boundingBox())!;
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(b.x + x, b.y + y);
  for (const key of modifiers) await page.keyboard.up(key);
}

test("booleans, groups, frames and masks from the toolbar, the panel and keys @DESIGN-A03", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  await openTreeRow(page, { name: /bool-canvas/ });
  await expect(page.getByTestId("design-node-a")).toBeVisible();
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();

  // Subtract b from a from the toolbar: one boolean that takes a's look; then union from the panel.
  await at(page, "a", 10, 10);
  await at(page, "b", 70, 50, ["Shift"]);
  await page.getByTestId("design-tool-boolean").selectOption("subtract");
  await settle(page);
  await expect.poll(() => ids(project.content)).toEqual(["boolean-1", "c", "d"]);
  expect((await children(project.content))[0]).toMatchObject({ type: "boolean", operation: "subtract", x: 20, y: 20, width: 120, height: 90,
    fills: [{ color: "#cc3333" }], children: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 40, y: 30 }] });
  await expect.poll(() => page.getByTestId("design-node-boolean-1").locator("path").first().getAttribute("d")).toMatch(/\d/);
  await page.getByTestId("design-boolean-operation").selectOption("union");
  await settle(page);
  await expect.poll(async () => (await children(project.content))[0]!.operation).toBe("union");
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  // Ungroup gives a and b back where they were.
  await page.getByTestId("design-ungroup").click();
  await settle(page);
  await expect.poll(async () => (await children(project.content)).map(child => [child.id, child.x, child.y]))
    .toEqual([["a", 20, 20], ["b", 60, 50], ["c", 220, 20], ["d", 260, 60]]);

  // Ctrl+G groups c and d; Shift+Ctrl+G ungroups; Ctrl+Alt+G frames them (undone).
  await at(page, "c", 10, 10);
  await at(page, "d", 70, 50, ["Shift"]);
  await page.keyboard.press("Control+g");
  await settle(page);
  await expect.poll(() => ids(project.content)).toEqual(["a", "b", "group-1"]);
  expect((await children(project.content))[2]).toMatchObject({ type: "group", x: 220, y: 20, children: [{ id: "c", x: 0, y: 0 }, { id: "d", x: 40, y: 40 }] });
  await page.keyboard.press("Shift+Control+g");
  await settle(page);
  await expect.poll(() => ids(project.content)).toEqual(["a", "b", "c", "d"]);
  await page.keyboard.press("Control+Alt+g");
  await settle(page);
  await expect.poll(async () => (await children(project.content))[2]).toMatchObject({ id: "frame-1", type: "frame", width: 120, height: 100 });
  await page.keyboard.press("Control+z");
  await settle(page);
  await expect.poll(() => ids(project.content)).toEqual(["a", "b", "c", "d"]);

  // c as the mask of d: d is cut to c's outline (not drawn, nor hit, outside it).
  await at(page, "c", 10, 10);
  await at(page, "d", 70, 50, ["Shift"]);
  await page.keyboard.press("Control+Alt+m");
  await settle(page);
  await expect.poll(async () => (await children(project.content))[2]).toMatchObject({ id: "group-1",
    children: [{ id: "c", mask: true }, { id: "d" }] });
  const outside = await page.getByTestId("design-board-board").evaluate((host: Element) => {
    const d = host.shadowRoot!.querySelector('[data-node-id="d"]')!.getBoundingClientRect();
    return host.shadowRoot!.elementsFromPoint(d.right - 5, d.bottom - 5).map(element => element.getAttribute("data-node-id")).filter(Boolean);
  });
  expect(outside).not.toContain("d");
  await expect(page.getByTestId("design-node-c")).toHaveCSS("opacity", "0");
  // Select the mask itself (outside d) and remove it.
  await page.keyboard.press("Escape");
  await at(page, "c", 10, 10, ["Control"]);
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/c");
  await page.getByTestId("design-unmask").click();
  await settle(page);
  await expect.poll(async () => (await children(project.content))[2]!.children![0]!.mask).toBeUndefined();
});
