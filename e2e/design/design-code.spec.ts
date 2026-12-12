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
    await write("canvas", "DesignCanvas", "code-canvas", { formatVersion: 1, styles: "code-styles", tokens: { files: ["code.tokens.json"] } });
    await write("code-styles", "DesignStyles", "code-styles", { styles: { card: { radius: 8 } } });
    await writeFile(path.join(project.content, "design/code.tokens.json"), JSON.stringify({
      color: { brand: { $type: "color", $value: { colorSpace: "srgb", components: [0.2, 0.4, 0.8], hex: "#3366cc" } } } }));
    await write("+boards/home", "DesignBoard", "home", { canvas: "code-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 300, height: 200, fills: [{ color: "#ffffff" }], children: [
        { id: "button", type: "rectangle", x: 20, y: 20, width: 120, height: 40, styles: ["card"], fills: [{ color: "{color.brand}" }] }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const board = async (content: string) => parse(await readFile(path.join(content, "design/+boards/home.yaml"), "utf8")).spec;
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");

test("design controls match host buttons in each state @DESIGN-E02", async ({ page, server }, info) => {
  await page.goto(server);
  await openTreeRow(page, { name: /code-canvas/ });
  await page.getByTestId("design-tab-code").click();
  for (const id of ["design-code-canvas-copy", "design-export-close", "design-export-run"]) {
    if (id === "design-export-close") await page.getByTestId("design-export-open").click();
    const target = page.getByTestId(id);
    await target.evaluate(async (element, id) => {
      // Resolve the same public import-map entry used by external plugins.
      const load = new Function("specifier", "return import(specifier)") as (s: string) => Promise<any>;
      const [React, ReactDOM, ui] = await Promise.all([load("react"), load("react-dom/client"), load("@vellym/plugin-api/ui")]);
      const mount = document.createElement("span");
      element.after(mount);
      ReactDOM.createRoot(mount).render(React.createElement(ui.Button, {
        "data-testid": `${id}-reference`, tone: id === "design-export-run" ? "primary" : "default"
      }, element.textContent));
    }, id);
    const reference = page.getByTestId(`${id}-reference`);
    await expect(reference).toBeVisible();
    const style = (locator: typeof target) => locator.evaluate(element => {
      const s = getComputedStyle(element);
      return [s.backgroundColor, s.border, s.borderRadius, s.font, s.padding, s.color, s.opacity, s.outline];
    });
    for (const state of ["normal", "hover", "focus", "disabled"] as const) {
      if (state === "hover") await target.hover({ force: true });
      if (state === "focus") { await page.mouse.move(0, 0); await page.keyboard.press("Tab"); await target.focus(); }
      if (state === "disabled") await target.evaluate((e: HTMLButtonElement) => { e.disabled = true; e.blur(); });
      if (state === "focus") expect(await target.evaluate(e => e.matches(":focus-visible"))).toBe(true);
      const actual = await style(target);
      await info.attach(`${id}-${state}`, { body: await target.screenshot(), contentType: "image/png" });
      if (state === "hover") await reference.hover({ force: true });
      if (state === "focus") await reference.focus();
      if (state === "disabled") await reference.evaluate((e: HTMLButtonElement) => { e.disabled = true; });
      if (state === "focus") expect(await reference.evaluate(e => e.matches(":focus-visible"))).toBe(true);
      expect(actual, `${id} ${state}`).toEqual(await style(reference));
      await info.attach(`${id}-reference-${state}`, { body: await reference.screenshot(), contentType: "image/png" });
    }
    await target.evaluate((e: HTMLButtonElement) => { e.disabled = false; });
    await reference.evaluate(e => e.parentElement!.remove());
  }
});

test("the code tab shows and copies CSS with token variables and classes, and edits implementation files @DESIGN-E02", async ({ page, server, project, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  await openTreeRow(page, { name: /code-canvas/ });
  await expect(page.getByTestId("design-node-button")).toBeVisible();

  // The selected node: its CSS (as drawn), the token as a variable, the style as a class.
  const button = (await page.getByTestId("design-node-button").boundingBox())!;
  await page.mouse.click(button.x + 10, button.y + 10);
  await page.getByTestId("design-tab-code").click();
  const css = page.getByTestId("design-code-css");
  await expect(css).toContainText(".button {");
  await expect(css).toContainText("var(--color-brand)");
  await expect(css).toContainText("width: 120px;");
  await expect(page.getByTestId("design-code-classes")).toContainText(".card");
  await page.getByTestId("design-code-css-copy").click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await css.textContent());
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);

  // Nothing selected: the canvas CSS, and the boards' implementation files.
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-code-canvas")).toContainText("--color-brand:");
  await expect(page.getByTestId("design-code-canvas")).toContainText(".card {");
  const add = page.getByTestId("design-implemented-add-home");
  await add.fill("src/pages/Home.tsx"); await add.press("Enter");
  await add.fill("/src/pages/Home.css"); await add.press("Enter");
  await settle(page);
  await expect.poll(async () => (await board(project.content)).implementedBy).toEqual(["src/pages/Home.tsx", "src/pages/Home.css"]);
  await page.getByTestId("design-implemented-copy-src/pages/Home.tsx").click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("src/pages/Home.tsx");
  await page.getByTestId("design-implemented-remove-src/pages/Home.css").click();
  await settle(page);
  await expect.poll(async () => (await board(project.content)).implementedBy).toEqual(["src/pages/Home.tsx"]);
});
