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
    await write("canvas", "DesignCanvas", "text-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "text-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 600, height: 400, fills: [{ color: "#fff" }], children: [
        { id: "title", type: "text", x: 20, y: 300, text: "見出し", fontSize: 20, fills: [{ color: "#111111" }] }
      ] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const boardFile = (content: string) => path.join(content, "design/+boards/board.yaml");
const node = async (content: string, id: string) =>
  (parse(await readFile(boardFile(content), "utf8")).spec.root.children as Record<string, unknown>[]).find(child => child.id === id);
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function open(page: Page, server: string) {
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.goto(server);
  await openTreeRow(page, { name: /text-canvas/ });
  await expect(page.getByTestId("design-node-title")).toBeVisible();
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();
}

test("T places text and edits at once; Japanese input composes without touching the model @DESIGN-A01", async ({ page, server, project }) => {
  await open(page, server);
  const board = (await page.getByTestId("design-board-board").boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("t");
  await expect(page.getByTestId("design-tool-text")).toHaveAttribute("aria-pressed", "true");
  await page.mouse.click(board.x + 40, board.y + 40);
  const editor = page.getByTestId("design-text-editor");
  await expect(editor).toBeFocused();
  await page.keyboard.type("価格 ");
  // Composing: the model (and the saved file) does not change until the edit ends.
  await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
  await expect(editor).toContainText("にほん");
  expect(await node(project.content, "text-1")).toBeUndefined();
  await cdp.send("Input.imeSetComposition", { text: "日本", selectionStart: 2, selectionEnd: 2 });
  await cdp.send("Input.insertText", { text: "日本" });
  // Escape during composition would cancel the composition; after it, Escape finishes the edit.
  await page.keyboard.press("Enter");
  await page.keyboard.type("2行目");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await settle(page);
  await expect.poll(() => node(project.content, "text-1")).toMatchObject({ type: "text", text: "価格 日本\n2行目", autoResize: "widthAndHeight", x: 40, y: 40 });
  await expect(page.getByTestId("design-node-text-1")).toHaveText("価格 日本\n2行目");
  await expect(page.getByTestId("design-tool-select")).toHaveAttribute("aria-pressed", "true");

  // Double-click existing text: the caret goes to the end; Ctrl+Enter finishes.
  const title = (await page.getByTestId("design-node-title").boundingBox())!;
  await page.mouse.dblclick(title.x + title.width / 2, title.y + title.height / 2);
  await expect(editor).toBeFocused();
  await cdp.send("Input.imeSetComposition", { text: "ご", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: "語" });
  await page.keyboard.press("Control+Enter");
  await settle(page);
  await expect.poll(async () => (await node(project.content, "title"))?.text).toBe("見出し語");

  // An empty new text disappears again.
  await page.keyboard.press("t");
  await page.mouse.click(board.x + 300, board.y + 200);
  await expect(editor).toBeFocused();
  await page.keyboard.press("Escape");
  await settle(page);
  expect(await node(project.content, "text-2")).toBeUndefined();
});

test("typing / ? e and [ in a text stays in the text (no app shortcut opens) @DESIGN-A01", async ({ page, server, project }) => {
  await open(page, server);
  const board = (await page.getByTestId("design-board-board").boundingBox())!;
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("t");
  await page.mouse.click(board.x + 40, board.y + 40);
  await expect(page.getByTestId("design-text-editor")).toBeFocused();
  await page.keyboard.type("a/b?c e[d]");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await settle(page);
  await expect.poll(async () => (await node(project.content, "text-1"))?.text).toBe("a/b?c e[d]");
});

test("formatting: whole text from the panel, a selected part becomes its own run @DESIGN-A01", async ({ page, server, project }) => {
  await open(page, server);
  const title = page.getByTestId("design-node-title");
  const box = (await title.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const panel = page.getByTestId("design-inspector");
  await expect(panel.getByRole("heading", { name: /^(文字|Text)$/ })).toBeVisible();
  await page.getByTestId("design-field-font-size").fill("32");
  await page.getByTestId("design-field-font-size").press("Enter");
  await page.getByTestId("design-field-text-align").selectOption("center");
  await page.getByTestId("design-field-text-decoration").selectOption("underline");
  await page.getByTestId("design-field-letter-spacing").fill("2");
  await page.getByTestId("design-field-letter-spacing").press("Enter");
  await page.getByTestId("design-field-line-height").fill("150%");
  await page.getByTestId("design-field-line-height").press("Enter");
  await page.getByTestId("design-field-auto-resize").selectOption("none");
  await page.getByTestId("design-field-vertical-align").selectOption("bottom");
  await settle(page);
  await expect.poll(() => node(project.content, "title")).toMatchObject({
    fontSize: 32, textAlign: "center", textDecoration: "underline", letterSpacing: 2, lineHeight: "150%", autoResize: "none", verticalAlign: "bottom"
  });
  await expect(title).toHaveCSS("font-size", "32px");
  await expect(title).toHaveCSS("justify-content", "flex-end");

  // Select the last character while editing, then make it bold from the panel.
  const bigger = (await title.boundingBox())!;
  await page.mouse.dblclick(bigger.x + bigger.width / 2, bigger.y + bigger.height - 10);
  const editor = page.getByTestId("design-text-editor");
  await expect(editor).toBeFocused();
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(page.getByTestId("design-text-range")).toContainText("1");
  await page.getByTestId("design-field-font-weight").selectOption("700");
  await settle(page);
  await expect.poll(async () => (await node(project.content, "title"))?.spans).toEqual([{ text: "見出" }, { text: "し", fontWeight: 700 }]);
  expect(await node(project.content, "title")).not.toHaveProperty("text");
  await expect(title.locator("span").nth(1)).toHaveCSS("font-weight", "700");
  // "Apply to all" returns to whole-text formatting.
  await page.getByTestId("design-text-range").getByRole("button").click();
  await page.getByTestId("design-field-font-weight").selectOption("400");
  await settle(page);
  await expect.poll(async () => (await node(project.content, "title"))?.text).toBe("見出し");
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
});

// Font and line-height tokens (fontFamily, number and dimension), with a mode; a family whose file is missing.
const tokenTest = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    const json = (file: string, value: unknown) => writeFile(path.join(project.content, `design/${file}`), JSON.stringify(value));
    await json("type.tokens.json", {
      font: { heading: { $type: "fontFamily", $value: ["Georgia", "serif"] }, brand: { $type: "fontFamily", $value: ["Brand Sans", "sans-serif"] } },
      leading: { body: { $type: "number", $value: 1.5 }, fixed: { $type: "dimension", $value: { value: 24, unit: "px" } } },
      size: { body: { $type: "dimension", $value: { value: 16, unit: "px" } } } });
    await json("type.resolver.json", { version: "2025.10", sets: { base: { sources: [{ $ref: "type.tokens.json" }] } },
      modifiers: { surface: { default: "chrome", contexts: { chrome: [], paper: [{ leading: { body: { $type: "number", $value: 2 } } }] } } },
      resolutionOrder: [{ $ref: "#/sets/base" }, { $ref: "#/modifiers/surface" }] });
    await write("canvas", "DesignCanvas", "type-canvas", { formatVersion: 1, tokens: { files: ["type.tokens.json"], resolver: "type.resolver.json" },
      fonts: [{ family: "Brand Sans", source: "local", weights: [400], path: "fonts/brand-missing.woff2" }] });
    await write("+boards/board", "DesignBoard", "board", { canvas: "type-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 600, height: 400, fills: [{ color: "#fff" }], children: [
        { id: "body", type: "text", x: 20, y: 20, width: 300, autoResize: "height", text: "本文の文字", fontSize: 20 },
        { id: "label", type: "text", x: 20, y: 200, text: "札", fontSize: 16 }] } });
    await use(project);
  }
});
tokenTest.describe("text tokens", () => {
  tokenTest.use({ plugins: ["design"],
    // The font file is missing on purpose.
    allowedErrors: [/status of 404 \(Not Found\) \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/assets\?path=fonts%2F/] });
  tokenTest("font and line-height tokens are picked, saved as references, drawn and follow the mode @DESIGN-A01", async ({ page, server, project }) => {
    await page.setViewportSize({ width: 1600, height: 1100 });
    await page.goto(server);
    await openTreeRow(page, { name: /type-canvas/ });
    await page.getByTestId("design-zoom-trigger").click();
    await page.getByTestId("design-zoom-reset").click();
    const body = page.getByTestId("design-board-board").getByTestId("design-node-body");
    const box = (await body.boundingBox())!;
    await page.mouse.click(box.x + 5, box.y + 5);
    await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/body");
    const field = (id: string) => page.getByTestId(`design-field-${id}`).locator("xpath=..");
    // The font size offers dimension tokens only (not the number one).
    await field("font-size").getByTestId("design-token-button").click();
    await expect(page.getByTestId("design-token-size.body")).toBeVisible();
    await expect(page.getByTestId("design-token-leading.body")).toHaveCount(0);
    await page.keyboard.press("Escape");
    // Font family: fontFamily tokens.
    await field("font-family").getByTestId("design-token-button").click();
    await expect(page.getByTestId("design-token-leading.body")).toHaveCount(0);
    await page.getByTestId("design-token-font.heading").click();
    await expect(body).toHaveCSS("font-family", /Georgia/);
    // Line height: a number token is a ratio of the font size.
    await field("line-height").getByTestId("design-token-button").click();
    await page.getByTestId("design-token-leading.body").click();
    await expect(body).toHaveCSS("line-height", "30px");
    await expect(page.locator("#design-field-line-height-help")).toBeVisible();
    await settle(page);
    await expect.poll(async () => { const n = await node(project.content, "body"); return [n?.fontFamily, n?.lineHeight]; })
      .toEqual(["{font.heading}", "{leading.body}"]);
    // The mode changes the ratio.
    await page.getByTestId("design-mode-surface").selectOption("paper");
    await expect(body).toHaveCSS("line-height", "40px");
    // A dimension token is a length; typed by hand, a reference is taken too.
    await page.getByTestId("design-field-line-height").fill("{leading.fixed}");
    await page.getByTestId("design-field-line-height").press("Enter");
    await expect(body).toHaveCSS("line-height", "24px");
    await settle(page);
    await page.reload();
    await expect(page.getByTestId("design-board-board").getByTestId("design-node-body")).toHaveCSS("font-family", /Georgia/);
    expect((await node(project.content, "body"))?.lineHeight).toBe("{leading.fixed}");
  });
  tokenTest("a token naming a family whose file is missing marks the board and the text @DESIGN-F01", async ({ page, server }) => {
    await page.setViewportSize({ width: 1600, height: 1100 });
    await page.goto(server);
    await openTreeRow(page, { name: /type-canvas/ });
    await page.getByTestId("design-zoom-trigger").click();
    await page.getByTestId("design-zoom-reset").click();
    await expect(page.getByTestId("design-board-font-missing-board")).toHaveCount(0);
    const label = page.getByTestId("design-board-board").getByTestId("design-node-label");
    const box = (await label.boundingBox())!;
    await page.mouse.click(box.x + 3, box.y + 3);
    await page.getByTestId("design-field-font-family").locator("xpath=..").getByTestId("design-token-button").click();
    await page.getByTestId("design-token-font.brand").click();
    await expect(page.getByTestId("design-board-font-missing-board")).toBeVisible();
    await expect(page.getByTestId("design-text-font-missing")).toContainText("Brand Sans");
  });
});
