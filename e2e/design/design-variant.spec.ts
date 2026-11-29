import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect } from "../fixtures.js";
import type { Locator, Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    await mkdir(path.join(project.content, "design/+components"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "variant-canvas", { formatVersion: 1 });
    await write("+components/button", "DesignComponent", "button", { canvas: "variant-canvas", x: 700, y: 40,
      root: { id: "btn-root", type: "frame", width: 120, height: 40, fills: [{ color: "#ddd" }], children: [
        { id: "label", type: "text", x: 8, y: 8, text: "Go", fontSize: 16, fontFamily: "sans-serif" },
        { id: "icon", type: "instance", component: "dot", x: 90, y: 10 }] } });
    await write("+components/dot", "DesignComponent", "dot", { canvas: "variant-canvas", x: 700, y: 200,
      root: { id: "dot-root", type: "frame", width: 20, height: 20, children: [
        { id: "glyph", type: "ellipse", width: 20, height: 20, fills: [{ color: "#36c" }] }] } });
    await write("+boards/board", "DesignBoard", "board", { canvas: "variant-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 600, height: 300, fills: [{ color: "#fff" }], children: [
        { id: "btn", type: "instance", component: "button", x: 20, y: 20 }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string; children?: Saved[] };
const read = async (content: string, file: string) => parse(await readFile(path.join(content, `design/${file}.yaml`), "utf8")).spec;
const button = (content: string) => read(content, "+components/button");
const btn = async (content: string) => ((await read(content, "+boards/board")).root.children as Saved[])[0]!;
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
const host = (page: Page, name: string) => page.getByTestId(`design-board-${name}`);
async function click(page: Page, locator: Locator, modifier?: "Control") {
  const b = (await locator.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.down(); await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}
async function type(locator: Locator, value: string) { await locator.fill(value); await locator.press("Enter"); }

test("variants, properties, nested overrides and detaching @DESIGN-C01", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1700, height: 1100 });
  await page.goto(server);
  // The host's "saved" notice moves the canvas while it comes and goes (ticket-01m86dsavenotice000000000).
  await page.addStyleTag({ content: ".notice.success { display: none !important; }" });
  await page.getByRole("treegrid").getByRole("row", { name: /variant-canvas/ }).click();
  await expect(host(page, "board").getByTestId("design-node-btn")).toBeVisible();
  await page.getByTestId("design-zoom-fit").click();

  // An axis turns the component into a set of variants; duplicating makes the next one.
  await page.getByTestId("design-board-label-button").click();
  await type(page.getByTestId("design-axis-name"), "size");
  await type(page.getByTestId("design-axis-value"), "medium");
  await settle(page);
  await expect.poll(async () => (await button(project.content)).variants?.map((v: Saved) => [v.id, v.values])).toEqual([["medium", { size: "medium" }]]);
  expect((await button(project.content)).root).toBeUndefined();
  await page.getByTestId("design-board-label-button#medium").click();
  await expect(page.getByTestId("design-axis-size")).toContainText("medium");
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  await page.getByTestId("design-variant-duplicate").click();
  await expect(page.getByTestId("design-board-label-button#medium-2")).toBeVisible();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "button#medium-2/btn-root");
  await type(page.getByTestId("design-axis-size-add"), "small");
  await page.getByTestId("design-variant-value-size").selectOption("small");
  await type(page.getByTestId("design-field-width"), "80");
  await settle(page);
  await expect.poll(async () => (await button(project.content)).variants.map((v: Saved & { root: Saved }) => [v.values, v.root.width]))
    .toEqual([[{ size: "medium" }, 120], [{ size: "small" }, 80]]);

  // Properties: a text and a boolean, bound to the medium variant's text and icon.
  await page.getByTestId("design-board-label-button#medium").click();
  await page.getByTestId("design-property-type").selectOption("text");
  await type(page.getByTestId("design-property-name"), "label");
  await type(page.getByTestId("design-property-label-default"), "Go");
  await page.getByTestId("design-property-type").selectOption("boolean");
  await type(page.getByTestId("design-property-name"), "showIcon");
  await settle(page);
  await expect.poll(async () => (await button(project.content)).properties).toEqual({
    size: { type: "variant", options: ["medium", "medium-2", "small"], default: "medium" },
    label: { type: "text", default: "Go" }, showIcon: { type: "boolean", default: true } });
  await click(page, host(page, "button#medium").getByTestId("design-node-label"), "Control");
  await page.getByTestId("design-bind-text").selectOption("label");
  await click(page, host(page, "button#medium").getByTestId("design-node-icon/glyph"), "Control");
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Shift+Enter");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "button#medium/icon");
  await page.getByTestId("design-bind-visible").selectOption("showIcon");
  await settle(page);
  await expect.poll(async () => (await button(project.content)).variants[0].root.children.map((c: Saved) => c.bind))
    .toEqual([{ text: "label" }, { visible: "showIcon" }]);

  // The instance picks its variant and properties; a missing combination shows the default, marked.
  await page.keyboard.press("Escape");
  await click(page, host(page, "board").getByTestId("design-node-btn"));
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/btn");
  await page.getByTestId("design-instance-prop-size").selectOption("small");
  await settle(page);
  await expect.poll(async () => (await btn(project.content)).variant).toEqual({ size: "small" });
  await expect(host(page, "board").getByTestId("design-node-btn")).toHaveCSS("width", "80px");
  await page.getByTestId("design-instance-prop-size").selectOption("medium-2");
  await expect(page.getByTestId("design-instance-missing-variant")).toBeVisible();
  await expect(host(page, "board").getByTestId("design-node-btn")).toHaveCSS("width", "120px");
  await page.getByTestId("design-instance-prop-size").selectOption("medium");
  await expect(page.getByTestId("design-instance-missing-variant")).toHaveCount(0);
  await type(page.getByTestId("design-instance-prop-label"), "Start");
  await page.getByTestId("design-instance-prop-showIcon").uncheck();
  await settle(page);
  await expect.poll(async () => { const node = await btn(project.content); return [node.variant, node.properties]; })
    .toEqual([undefined, { label: "Start", showIcon: false }]);
  await expect(host(page, "board").getByTestId("design-node-btn/label")).toHaveText("Start");
  await expect(host(page, "board").getByTestId("design-node-btn/icon")).toHaveCSS("display", "none");
  await page.getByTestId("design-instance-prop-showIcon").check();

  // Inside the nested instance: the override path is icon/glyph.
  await click(page, host(page, "board").getByTestId("design-node-btn/icon/glyph"), "Control");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/btn/icon/glyph");
  await type(page.getByTestId("design-field-opacity"), "30");
  await settle(page);
  await expect.poll(async () => (await btn(project.content)).overrides).toEqual({ "icon/glyph": { opacity: 0.3 } });

  // Detach: a plain frame tree; the nested instance stays one and keeps its part of the overrides.
  await page.keyboard.press("Escape");
  await click(page, host(page, "board").getByTestId("design-node-btn/label"));
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/btn");
  await page.getByTestId("design-instance-detach").click();
  await settle(page);
  await expect.poll(() => btn(project.content)).toMatchObject({ id: "btn", type: "frame", x: 20, y: 20, width: 120, children: [
    { id: "label", type: "text", text: "Start" },
    { id: "icon", type: "instance", component: "dot", visible: true, overrides: { glyph: { opacity: 0.3 } } }] });
  expect(await btn(project.content)).not.toHaveProperty("component");
});
