import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

// The canvas toolbar is one row of icon buttons, the drawing area takes the rest of the workspace.
const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    const json = (file: string, value: unknown) => writeFile(path.join(project.content, `design/${file}`), JSON.stringify(value));
    await json("bar.tokens.json", { color: { brand: { $type: "color", $value: { colorSpace: "srgb", components: [0.2, 0.4, 0.8], hex: "#3366cc" } } } });
    await json("bar.resolver.json", { version: "2025.10", sets: { base: { sources: [{ $ref: "bar.tokens.json" }] } },
      modifiers: { surface: { default: "chrome", contexts: { chrome: [], paper: [] } } },
      resolutionOrder: [{ $ref: "#/sets/base" }, { $ref: "#/modifiers/surface" }] });
    await write("canvas", "DesignCanvas", "bar-canvas", { formatVersion: 1, tokens: { files: ["bar.tokens.json"], resolver: "bar.resolver.json" } });
    await write("+boards/home", "DesignBoard", "home", { canvas: "bar-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 400, height: 300, fills: [{ color: "#ffffff" }], children: [
        { id: "toolbar-a", type: "rectangle", x: 20, y: 20, width: 40, height: 40, fills: [{ color: "#cc3333" }] },
        { id: "toolbar-b", type: "ellipse", x: 100, y: 20, width: 40, height: 40, fills: [{ color: "#3333cc" }] }
      ] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

async function open(page: Page, server: string, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.goto(`${server}/en/pages/topic/`);
  await openTreeRow(page, { name: /bar-canvas/ });
  await expect(page.getByTestId("design-canvas")).toBeVisible();
}
const box = async (page: Page, testId: string) => (await page.getByTestId(testId).boundingBox())!;
async function selectNode(page: Page, id: string, shift = false) {
  const bounds = await box(page, `design-node-${id}`);
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  if (shift) await page.keyboard.up("Shift");
}

test("one row of tools; the drawing area, the panel tabs and the mode field have room @DESIGN-WORKSPACE", async ({ page, server }, info) => {
  await open(page, server, 1440, 900);
  await page.screenshot({ path: info.outputPath("toolbar.png") });
  const bar = page.getByRole("toolbar", { name: "Canvas toolbar" });
  const barBox = (await bar.boundingBox())!;
  expect(barBox.height).toBeLessThanOrEqual(44);
  // Every control sits on the bar's one row.
  const tops = await bar.locator("button:visible, select:visible").evaluateAll(items => items.map(item => Math.round(item.getBoundingClientRect().top)));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(4);
  // Icon buttons keep their names (and keys).
  await expect(page.getByTestId("design-tool-frame")).toHaveAccessibleName("Frame (F)");
  await expect(page.getByTestId("design-tool-frame").locator("svg")).toHaveCount(1);
  const area = await box(page, "design-viewport");
  expect(area.width).toBeGreaterThanOrEqual(860);
  expect(area.height).toBeGreaterThanOrEqual(720);
  // The tabs keep one line each.
  for (const tab of ["design", "prototype", "code"]) expect((await box(page, `design-tab-${tab}`)).height).toBeLessThanOrEqual(40);
  // The mode's name and its field are apart.
  const mode = page.getByTestId("design-mode-surface");
  const name = page.locator(".design-mode-name");
  expect((await mode.boundingBox())!.x - ((await name.boundingBox())!.x + (await name.boundingBox())!.width)).toBeGreaterThanOrEqual(4);
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
});

test("the toolbar is one tab stop; buttons move along it and Tab enters and exits", async ({ page, server }) => {
  await open(page, server, 1440, 900);
  const select = page.getByTestId("design-tool-select");
  await select.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("design-hand")).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByTestId("design-present")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(select).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("design-present")).toBeFocused();
  // Only the current one is in the tab order.
  const tabbable = await page.getByRole("toolbar", { name: "Canvas toolbar" }).locator("button:not([disabled]), select:not([disabled])")
    .evaluateAll(items => items.filter(item => (item as HTMLElement).tabIndex === 0).length);
  expect(tabbable).toBe(1);
  // Enter still presses the button.
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("design-tool-frame")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("design-tool-frame")).toHaveAttribute("aria-pressed", "true");
  const toolbar = page.getByRole("toolbar", { name: "Canvas toolbar" });
  await page.keyboard.press("Tab");
  expect(await toolbar.evaluate(element => element.contains(document.activeElement))).toBe(false);
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("design-tool-frame")).toBeFocused();
  expect(await toolbar.evaluate(element => element.contains(document.activeElement))).toBe(true);
});

test("select Home/End stays native while arrows still move through the toolbar", async ({ page, server }) => {
  await open(page, server, 1440, 900);
  const mode = page.getByTestId("design-mode-surface");
  await mode.selectOption("chrome");
  await mode.focus();
  await page.keyboard.press("End");
  await expect(mode).toHaveValue("paper");
  await expect(mode).toBeFocused();
  await page.keyboard.press("Home");
  await expect(mode).toHaveValue("");
  await expect(mode).toBeFocused();

  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("design-tokens-open")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(mode).toBeFocused();

  // A handled or modified event must not be turned into toolbar navigation.
  await mode.evaluate(element => {
    const stop = (event: Event) => event.preventDefault();
    element.addEventListener("keydown", stop, { once: true });
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  });
  await expect(mode).toBeFocused();
  await mode.evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", {
    key: "ArrowRight", bubbles: true, cancelable: true, ctrlKey: true
  })));
  await expect(mode).toBeFocused();
});

test("shape and enabled boolean selects keep native Home/End behavior", async ({ page, server }) => {
  await open(page, server, 1440, 900);
  await expect(page.locator(".design-toolbar-divider")).toHaveCount(3);
  const shapes = page.getByTestId("design-tool-more");
  await expect(shapes).toHaveAttribute("title", "More shapes");
  await shapes.focus();
  await page.keyboard.press("End");
  await expect(shapes).toHaveValue("star");
  await expect(shapes).toBeFocused();
  await page.keyboard.press("Home");
  await expect(shapes).toBeFocused();

  await page.getByTestId("design-tool-select").click();
  await selectNode(page, "toolbar-a");
  const boolean = page.getByTestId("design-tool-boolean");
  await expect(boolean).toBeDisabled();
  await expect(boolean).toHaveAttribute("title", "Select two or more shapes to use boolean operations");
  await selectNode(page, "toolbar-b", true);
  await expect(page.getByTestId("design-selection-status")).toHaveText("2 selected");
  await expect(boolean).toBeEnabled();
  await expect(boolean).toHaveAttribute("title", "Boolean");
  await boolean.focus();
  await page.keyboard.press("End");
  await expect(page.getByTestId("design-node-boolean-1")).toBeVisible();
  await expect(page.getByTestId("design-selection-status")).toHaveText("1 selected");
  await expect(boolean).toBeDisabled();
  await expect(boolean).toHaveValue("");
  await expect(page.getByTestId("design-present")).not.toBeFocused();
  const tabStops = await page.getByRole("toolbar", { name: "Canvas toolbar" })
    .locator("button:not([disabled]), select:not([disabled])")
    .evaluateAll(items => items.filter(item => (item as HTMLElement).offsetParent !== null && (item as HTMLElement).tabIndex === 0).length);
  expect(tabStops).toBe(1);
});

test("at 1024px the drawing area keeps 400px", async ({ page, server }) => {
  await open(page, server, 1024, 768);
  expect((await box(page, "design-viewport")).width).toBeGreaterThanOrEqual(400);
  const bar = (await page.getByRole("toolbar", { name: "Canvas toolbar" }).boundingBox())!;
  expect(bar.height).toBeLessThanOrEqual(44);
});
