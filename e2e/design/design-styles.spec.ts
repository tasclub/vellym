import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, openTreeRow } from "../fixtures.js";
import type { Locator, Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "styles-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "styles-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 400, height: 200, fills: [{ color: "#ffffff" }], children: [
        { id: "a", type: "rectangle", x: 20, y: 20, width: 60, height: 40, radius: 6, fills: [{ color: "#cc3333" }] },
        { id: "b", type: "rectangle", x: 120, y: 20, width: 60, height: 40, fills: [{ color: "#33cc33" }] }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string };
const yaml = async (content: string, file: string) => parse(await readFile(path.join(content, `design/${file}.yaml`), "utf8").catch(() => "{}"));
const node = async (content: string, id: string) =>
  ((await yaml(content, "+boards/board")).spec.root.children as Saved[]).find(child => child.id === id)!;
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
const drawn = (page: Page, id: string) => page.getByTestId(`design-node-${id}`);
const paint = (page: Page, id: string) => drawn(page, id).evaluate(element => getComputedStyle(element).backgroundImage);
async function select(page: Page, id: string) {
  const b = (await drawn(page, id).boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", `board/${id}`);
}
async function type(locator: Locator, value: string) { await locator.fill(value); await locator.press("Enter"); }

test("create, apply, update from a node, rename and delete shared styles @DESIGN-C02", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  await openTreeRow(page, { name: /styles-canvas/ });
  await expect(drawn(page, "a")).toBeVisible();

  // From a's look: the canvas gets its DesignStyles, and a uses the style instead of its own values.
  await select(page, "a");
  await type(page.getByTestId("design-style-create"), "brand");
  await settle(page);
  await expect.poll(async () => (await yaml(project.content, "styles-canvas-styles")).spec?.styles)
    .toEqual({ brand: { fills: [{ color: "#cc3333" }], radius: 6 } });
  await expect.poll(async () => (await yaml(project.content, "canvas")).spec.styles).toBe("styles-canvas-styles");
  await expect.poll(() => node(project.content, "a")).toEqual({ id: "a", type: "rectangle", x: 20, y: 20, width: 60, height: 40, styles: ["brand"] });
  await expect.poll(() => paint(page, "a")).toContain("rgb(204, 51, 51)");

  // b takes the style: what the style sets replaces b's own values (Figma's way), so b shows the style.
  await select(page, "b");
  await page.getByTestId("design-style-apply").selectOption("brand");
  await settle(page);
  await expect.poll(async () => (await node(project.content, "b")).styles).toEqual(["brand"]);
  expect(await node(project.content, "b")).not.toHaveProperty("fills");
  await expect(drawn(page, "b")).toHaveCSS("border-radius", "6px");
  await expect.poll(() => paint(page, "b")).toContain("rgb(204, 51, 51)");

  // b's own fill (set again) goes into the style: every user shows it.
  await page.getByTestId("design-fill-add").click();
  await type(page.getByTestId("design-fill-0-color"), "#33cc33");
  await settle(page);
  await expect.poll(() => paint(page, "b")).toContain("rgb(51, 204, 51)");
  await page.getByTestId("design-style-update-brand").click();
  await settle(page);
  await expect.poll(async () => (await yaml(project.content, "styles-canvas-styles")).spec.styles.brand.fills).toEqual([{ color: "#33cc33" }]);
  expect(await node(project.content, "b")).not.toHaveProperty("fills");
  await expect.poll(() => paint(page, "a")).toContain("rgb(51, 204, 51)");

  // The list: usage, renaming (users follow), deleting after saying how many use it (they keep their look).
  await page.getByTestId("design-styles-open").click();
  await expect(page.getByTestId("design-styles-dialog")).toBeVisible();
  await expect(page.getByTestId("design-style-usage-brand")).toContainText("2");
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  await type(page.getByTestId("design-style-name-brand"), "accent");
  await settle(page);
  await expect.poll(async () => Object.keys((await yaml(project.content, "styles-canvas-styles")).spec.styles)).toEqual(["accent"]);
  expect((await node(project.content, "a")).styles).toEqual(["accent"]);
  await page.getByTestId("design-style-delete-accent").click();
  await expect(page.getByTestId("design-style-confirm")).toContainText("2");
  await page.getByTestId("design-style-confirm-ok").click();
  await settle(page);
  await expect.poll(async () => (await yaml(project.content, "styles-canvas-styles")).spec.styles).toEqual({});
  expect(await node(project.content, "a")).toMatchObject({ radius: 6, fills: [{ color: "#33cc33" }] });
  expect((await node(project.content, "a")).styles).toBeUndefined();
  expect(await paint(page, "a")).toContain("rgb(51, 204, 51)");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-styles-dialog")).toHaveCount(0);
  await expect(page.getByTestId("design-styles-open")).toBeFocused();
});

// Styles made one after another, before the first one's file and link are saved and read back:
// the second goes into the same DesignStyles (no second create, no 409), and both can be applied.
test("a second style made right after the canvas's first one joins the same styles @DESIGN-C02", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const conflicts: string[] = [];
  page.on("response", response => { if (response.status() === 409) conflicts.push(`${response.request().method()} ${response.url()}`); });
  await page.goto(server);
  await openTreeRow(page, { name: /styles-canvas/ });
  await expect(drawn(page, "a")).toBeVisible();
  await select(page, "a");
  await type(page.getByTestId("design-style-create"), "first");
  await select(page, "b");
  await type(page.getByTestId("design-style-create"), "second");
  await settle(page);
  await expect.poll(async () => Object.keys((await yaml(project.content, "styles-canvas-styles")).spec?.styles ?? {}).sort()).toEqual(["first", "second"]);
  await expect.poll(async () => (await node(project.content, "b")).styles).toEqual(["second"]);
  // The other one is offered to apply at once (a already uses "first").
  await select(page, "a");
  await expect(page.getByTestId("design-style-apply")).toBeEnabled();
  await page.getByTestId("design-style-apply").selectOption("second");
  await settle(page);
  await expect.poll(async () => (await node(project.content, "a")).styles).toEqual(["first", "second"]);
  expect(conflicts).toEqual([]);
});
