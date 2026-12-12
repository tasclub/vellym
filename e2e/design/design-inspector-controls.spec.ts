import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import type { Page } from "@playwright/test";
import { test as base, expect, openTreeRow } from "../fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "controls-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "controls-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 500, height: 350, fills: [{ color: "#ffffff" }], children: [
        { id: "a", type: "rectangle", x: 20, y: 20, width: 60, height: 40, radius: 6, fills: [{ color: "#cc3333" }] },
        { id: "b", type: "rectangle", x: 100, y: 100, width: 60, height: 40 },
        { id: "c", type: "rectangle", x: 300, y: 250, width: 60, height: 40 },
        { id: "missing", type: "rectangle", x: 400, y: 20, width: 60, height: 40, radius: "{space.missing}",
          fills: [{ color: "{color.missing}" }] },
        { id: "text", type: "text", x: 20, y: 300, text: "Text", fontFamily: "{font.missing}", fontSize: 16 }
      ] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

async function open(page: Page, server: string) {
  await page.setViewportSize({ width: 1700, height: 1100 });
  await page.goto(server);
  await openTreeRow(page, { name: /controls-canvas/ });
  await expect(page.getByTestId("design-node-a")).toBeVisible();
}
async function select(page: Page, id: string, add = false) {
  const box = (await page.getByTestId(`design-board-board`).getByTestId(`design-node-${id}`).boundingBox())!;
  if (add) await page.keyboard.down("Shift");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  if (add) await page.keyboard.up("Shift");
}
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");

test("inspector buttons, aligned style fields and distribution conditions @DESIGN-C01", async ({ page, server, project }, info) => {
  await open(page, server);
  await select(page, "a");
  // The common Button's module class is shared by all these actions.
  const common = (await page.getByTestId("design-group").getAttribute("class"))!;
  expect(common).toMatch(/button/);
  for (const id of ["design-frame-around", "design-styles-list"]) await expect(page.getByTestId(id)).toHaveAttribute("class", common);
  const apply = (await page.getByTestId("design-style-apply").boundingBox())!;
  const create = (await page.getByTestId("design-style-create").boundingBox())!;
  expect(Math.abs(apply.y - create.y)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("design-style-create")).toHaveAttribute("aria-describedby", /.+/);
  await page.getByTestId("design-style-create").scrollIntoViewIfNeeded();
  await page.getByTestId("design-style-create").locator("../..").screenshot({ path: info.outputPath("style-fields.png") });
  for (const axis of ["x", "y"]) {
    const button = page.getByTestId(`design-distribute-${axis}`);
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute("title", /3/);
    await expect(button.locator("svg")).toHaveCount(1);
    expect(Number(await button.evaluate(el => getComputedStyle(el).opacity))).toBeLessThan(1);
  }
  await page.screenshot({ path: info.outputPath("inspector-controls.png") });
  await select(page, "b", true);
  await select(page, "c", true);
  for (const axis of ["x", "y"]) {
    await expect(page.getByTestId(`design-distribute-${axis}`)).toBeEnabled();
    await page.getByTestId(`design-distribute-${axis}`).click();
    await settle(page);
  }
  await expect.poll(async () => {
    const nodes = parse(await readFile(path.join(project.content, "design/+boards/board.yaml"), "utf8")).spec.root.children;
    return nodes.slice(0, 3).map((node: { x: number; y: number }) => [node.x, node.y]);
  }).toEqual([[20, 20], [160, 135], [300, 250]]);
  await select(page, "a");
  await page.keyboard.press("Control+Alt+KeyK");
  await settle(page);
  for (const id of ["design-instance-go", "design-instance-reset-all", "design-instance-detach"]) {
    await expect(page.getByTestId(id)).toHaveAttribute("class", common);
  }
});

test("token marks only appear for matching candidates or existing references, which stay replaceable @DESIGN-C02", async ({ page, server }) => {
  await open(page, server);
  await select(page, "a");
  const radiusInput = page.getByTestId("design-field-radius-0");
  await expect(radiusInput).toBeVisible();
  const radius = radiusInput.locator("..");
  await expect(radius.getByTestId("design-token-button")).toHaveCount(0);
  await expect(page.getByTestId("design-fill-0").getByTestId("design-token-button")).toHaveCount(0);
  // Missing references still have their mark, even without a single matching token.
  await select(page, "missing");
  await expect(radius.getByTestId("design-token-button")).toBeVisible();
  await expect(page.getByTestId("design-fill-0").getByTestId("design-token-button")).toBeVisible();
  await radius.getByTestId("design-token-button").click();
  await expect(page.getByTestId("design-token-list")).toBeVisible();
  await page.keyboard.press("Escape");
  await radiusInput.fill("8");
  await radiusInput.press("Enter");
  await settle(page);
  await expect(radius.getByTestId("design-token-button")).toHaveCount(0);
  await page.getByTestId("design-fill-0-color").fill("#112233");
  await page.getByTestId("design-fill-0-color").press("Enter");
  await settle(page);
  await expect(page.getByTestId("design-fill-0").getByTestId("design-token-button")).toHaveCount(0);
  await select(page, "text");
  const font = page.getByTestId("design-field-font-family").locator("..");
  await expect(font.getByTestId("design-token-button")).toBeVisible();
  await page.getByTestId("design-field-font-family").fill("sans-serif");
  await page.getByTestId("design-field-font-family").press("Enter");
  await settle(page);
  await expect(font.getByTestId("design-token-button")).toHaveCount(0);
  // A colour token alone must not expose dimension pickers.
  await page.getByTestId("design-tokens-open").click();
  await page.getByTestId("design-token-new-path").fill("color.brand");
  await page.getByTestId("design-token-new-value").fill("#3366cc");
  await page.getByTestId("design-token-add").click();
  await expect(page.getByTestId("design-token-row-color.brand")).toBeVisible();
  await page.getByTestId("design-tokens-close").click();
  await select(page, "a");
  await expect(radius.getByTestId("design-token-button")).toHaveCount(0);
  await expect(page.getByTestId("design-fill-0").getByTestId("design-token-button")).toBeVisible();
  await page.getByTestId("design-tokens-open").click();
  await page.getByTestId("design-token-new-path").fill("space.radius");
  await page.getByTestId("design-token-new-type").selectOption("dimension");
  await page.getByTestId("design-token-new-value").fill("12");
  await page.getByTestId("design-token-add").click();
  await expect(page.getByTestId("design-token-row-space.radius")).toBeVisible();
  await page.getByTestId("design-tokens-close").click();
  await expect(radius.getByTestId("design-token-button")).toBeVisible();
});

const japanese = test.extend({
  project: async ({ project }, use) => {
    const config = parse(await readFile(project.config, "utf8"));
    config.ui.language = "ja";
    await writeFile(project.config, stringify(config));
    await use(project);
  }
});
japanese("Japanese style labels stay on one line with aligned inputs @DESIGN-C02", async ({ page, server }, info) => {
  await open(page, server);
  await select(page, "a");
  const apply = page.getByTestId("design-style-apply"), create = page.getByTestId("design-style-create");
  await create.scrollIntoViewIfNeeded();
  expect(Math.abs((await apply.boundingBox())!.y - (await create.boundingBox())!.y)).toBeLessThanOrEqual(1);
  const labels = create.locator("../..").locator("label");
  await expect(labels).toHaveCount(2);
  for (const label of await labels.all()) {
    expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(label).toHaveCSS("white-space", "nowrap");
  }
  await create.locator("../..").screenshot({ path: info.outputPath("style-fields-ja.png") });
});
