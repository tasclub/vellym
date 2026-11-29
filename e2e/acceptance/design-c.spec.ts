import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { designTest as test, expect, openCanvas, readYaml, resource, settle } from "./design-project.js";
import type { Locator, Page } from "@playwright/test";

// DESIGN-C01・C02 (デザインキャンバス受入シナリオ「C. デザインシステム」).
type Saved = Record<string, unknown> & { id: string; children?: Saved[] };
async function type(locator: Locator, value: string) { await locator.fill(value); await locator.press("Enter"); }
async function deep(page: Page, locator: Locator) {
  const b = (await locator.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.keyboard.down("Control"); await page.mouse.down(); await page.mouse.up(); await page.keyboard.up("Control");
}

test.describe("DESIGN-C01", () => {
  test.use({ files: {
    "design/canvas.yaml": resource("DesignCanvas", "parts", { formatVersion: 1 }),
    "design/+boards/home.yaml": resource("DesignBoard", "home", { canvas: "parts", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 420, height: 300, fills: [{ color: "#ffffff" }], children: [
        { id: "button", type: "frame", x: 20, y: 20, width: 140, height: 44, radius: 4, fills: [{ color: "#1a73e8" }], children: [
          { id: "label", type: "text", x: 16, y: 12, text: "ボタン", fontSize: 16, fontFamily: "sans-serif", fills: [{ color: "#ffffff" }] }] }] } }) } });

  test("a button component with size variants and a label, two instances, following, overrides and deleting @DESIGN-C01", async ({ page, server, project }) => {
    await openCanvas(page, server, /parts/);
    const board = (name: string) => page.getByTestId(`design-board-${name}`);
    const componentFile = async () => {
      const dir = path.join(project.content, "design/+components");
      const [file] = await readdir(dir);
      return readYaml(path.join(dir, file!));
    };
    const instances = async () => ((await readYaml(path.join(project.content, "design/+boards/home.yaml"))).spec.root.children as Saved[])
      .filter(child => child.type === "instance");

    // Ctrl+Alt+K on the button.
    // Right after opening, the canvas can redraw as its data arrives and drop a press: press again until selected.
    let button = (await board("home").getByTestId("design-node-button").boundingBox())!;
    await expect(async () => {
      button = (await board("home").getByTestId("design-node-button").boundingBox())!;
      await page.mouse.click(button.x + 4, button.y + 4);
      await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "home/button", { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("Control+Alt+KeyK");
    // Making a component writes three files; under a full parallel run it can take more than 5s.
    await expect.poll(async () => (await componentFile().catch(() => undefined))?.kind, { timeout: 15_000 }).toBe("DesignComponent");
    const name = (await componentFile()).metadata.name as string;
    await page.getByTestId("design-zoom-fit").click();

    // Variants size: medium and small; a text property "label" bound in both.
    await page.getByTestId(`design-board-label-${name}`).click();
    await type(page.getByTestId("design-axis-name"), "size");
    await type(page.getByTestId("design-axis-value"), "medium");
    await page.getByTestId(`design-board-label-${name}#medium`).click();
    await type(page.getByTestId("design-axis-size-add"), "small");
    await page.getByTestId("design-variant-duplicate").click();
    await page.getByTestId("design-variant-value-size").selectOption("small");
    await page.getByTestId("design-property-type").selectOption("text");
    await type(page.getByTestId("design-property-name"), "label");
    await type(page.getByTestId("design-property-label-default"), "ボタン");
    // Both variants in view (the copy is drawn to the right of the first).
    await page.getByTestId("design-zoom-fit").click();
    for (const variant of ["medium", "medium-2"]) {
      await deep(page, board(`${name}#${variant}`).getByTestId("design-node-label"));
      await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", `${name}#${variant}/label`);
      await page.getByTestId("design-bind-text").selectOption("label");
    }
    await settle(page);

    // Two instances: the button itself and one from the Components tab, which is small with 購入.
    await page.keyboard.press("Escape");
    await page.getByTestId("design-board-label-home").click();
    await page.getByTestId("design-left-tab-components").click();
    await page.getByTestId(`design-component-${name}`).press("Enter");
    await settle(page);
    await expect.poll(async () => (await instances()).length).toBe(2);
    const second = (await instances())[1]!.id;
    await page.getByTestId("design-zoom-fit").click();
    const placed = (await board("home").getByTestId(`design-node-${second}`).boundingBox())!;
    await page.mouse.click(placed.x + 3, placed.y + 3);
    await page.getByTestId("design-instance-prop-size").selectOption("small");
    await type(page.getByTestId("design-instance-prop-label"), "購入");
    await settle(page);

    // The component's corners change: both instances follow.
    for (const variant of ["medium", "medium-2"]) {
      await page.getByTestId(`design-board-label-${name}#${variant}`).click();
      for (let i = 0; i < 4; i++) await type(page.getByTestId(`design-field-radius-${i}`), "12");
    }
    await settle(page);
    for (const id of ["button", second]) await expect(board("home").getByTestId(`design-node-${id}`)).toHaveCSS("border-radius", "12px");

    // The first instance's text colour overridden, then put back.
    await deep(page, board("home").getByTestId("design-node-button/label"));
    await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "home/button/label");
    await type(page.getByTestId("design-fill-0-color"), "#ffcc00");
    await settle(page);
    await expect.poll(async () => (await instances())[0]!.overrides).toEqual({ label: { fills: [{ color: "#ffcc00" }] } });
    await page.keyboard.press("Escape");
    // Left of the label, halfway down: inside the button whatever the zoom (its corners are round now).
    const first = (await board("home").getByTestId("design-node-button").boundingBox())!;
    await page.mouse.click(first.x + 4, first.y + first.height / 2);
    await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "home/button");
    await page.getByTestId("design-override-label-reset").click();
    await settle(page);
    await expect.poll(async () => (await instances())[0]!.overrides).toBeUndefined();

    // Saved in the format: the component's variants and properties, the instance's choices.
    const component = await componentFile();
    expect(component.spec.properties).toEqual({ size: { type: "variant", options: ["medium", "small"], default: "medium" },
      label: { type: "text", default: "ボタン" } });
    expect(component.spec.variants.map((variant: { values: object }) => variant.values)).toEqual([{ size: "medium" }, { size: "small" }]);
    expect((await instances())[1]).toMatchObject({ component: name, variant: { size: "small" }, properties: { label: "購入" } });
    await expect(board("home").getByTestId(`design-node-${second}/label`)).toHaveText("購入");

    // Deleting the component in use says how many use it (and is cancelled here).
    await page.getByTestId(`design-board-label-${name}#medium`).click();
    await page.getByTestId("design-viewport").focus();
    await page.keyboard.press("Delete");
    await expect(page.getByTestId("design-confirm-delete")).toContainText("2");
    await page.getByTestId("design-confirm-cancel").click();
  });
});

test.describe("DESIGN-C02", () => {
  test.use({ files: {
    "design/canvas.yaml": resource("DesignCanvas", "tokens", { formatVersion: 1 }),
    "design/+boards/home.yaml": resource("DesignBoard", "home", { canvas: "tokens", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 420, height: 300, fills: [{ color: "#ffffff" }], children: [
        { id: "card", type: "rectangle", x: 20, y: 20, width: 120, height: 60, fills: [{ color: "#888888" }] },
        { id: "title", type: "text", x: 20, y: 120, text: "見出しの文字", fontSize: 24, fontWeight: 700, fontFamily: "sans-serif" },
        { id: "subtitle", type: "text", x: 20, y: 180, text: "もう一つの見出し", fontSize: 14, fontFamily: "sans-serif" }] } }) } });

  test("a token with a dark mode, a shared text style on two texts, and switching the mode @DESIGN-C02", async ({ page, server, project }) => {
    await openCanvas(page, server, /tokens/);
    await page.getByTestId("design-zoom-reset").click();
    const host = page.getByTestId("design-board-home");
    const click = async (id: string) => { const b = (await host.getByTestId(`design-node-${id}`).boundingBox())!; await page.mouse.click(b.x + 4, b.y + 4); };

    // color.primary #1a73e8, and #8ab4f8 in the dark mode.
    await page.getByTestId("design-tokens-open").click();
    await type(page.getByTestId("design-token-new-path"), "color.primary");
    await type(page.getByTestId("design-token-new-value"), "#1a73e8");
    await expect(page.getByTestId("design-token-row-color.primary")).toBeVisible();
    await type(page.getByTestId("design-mode-contexts"), "light, dark");
    await type(page.getByTestId("design-token-mode-color.primary-dark"), "#8ab4f8");
    await page.getByTestId("design-tokens-close").click();

    // The rectangle's fill is the token.
    await click("card");
    await page.getByTestId("design-fill-0").getByTestId("design-token-button").click();
    await page.getByTestId("design-token-color.primary").click();
    // The title's text style becomes 見出し, applied to the subtitle too; then the style grows.
    await click("title");
    await type(page.getByTestId("design-style-create"), "見出し");
    await click("subtitle");
    await page.getByTestId("design-style-apply").selectOption("見出し");
    await click("title");
    await type(page.getByTestId("design-field-font-size"), "30");
    await page.getByTestId("design-style-update-見出し").click();
    await settle(page);
    for (const id of ["title", "subtitle"]) await expect(host.getByTestId(`design-node-${id}`)).toHaveCSS("font-size", "30px");

    // Saved: DTCG 2025.10 tokens and the Resolver.
    const tokens = JSON.parse(await readFile(path.join(project.content, "design/tokens.tokens.json"), "utf8"));
    expect(tokens).toEqual({ color: { primary: { $type: "color", $value: { colorSpace: "srgb", components: [0.102, 0.451, 0.91], hex: "#1a73e8" } } } });
    const resolver = JSON.parse(await readFile(path.join(project.content, "design/tokens.resolver.json"), "utf8"));
    expect(resolver).toMatchObject({ version: "2025.10", modifiers: { theme: { default: "light",
      contexts: { light: [], dark: [{ color: { primary: { $type: "color", $value: { hex: "#8ab4f8" } } } }] } } } });

    // The dark mode changes the rectangle's colour.
    const fill = () => host.getByTestId("design-node-card").evaluate(element => getComputedStyle(element).backgroundImage);
    await expect.poll(fill).toContain("0.102 0.451 0.91");
    await page.getByTestId("design-mode-theme").selectOption("dark");
    await expect.poll(fill).toContain("0.541 0.706 0.973");
  });
});
