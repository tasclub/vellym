import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, cliPath, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "layers-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "layers-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 500, height: 400, fills: [{ color: "#fff" }], children: [
        { id: "a", type: "rectangle", x: 10, y: 10, width: 60, height: 40, fills: [{ color: "#abc" }] },
        { id: "card", type: "frame", x: 100, y: 100, width: 200, height: 200, fills: [{ color: "#eee" }], children: [
          { id: "inner", type: "rectangle", x: 10, y: 10, width: 40, height: 40, fills: [{ color: "#cba" }] }
        ] },
        { id: "b", type: "rectangle", name: "Button", x: 350, y: 10, width: 60, height: 40, fills: [{ color: "#bcd" }] }
      ] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const boardFile = (content: string) => path.join(content, "design/+boards/board.yaml");
const saved = async (content: string) => parse(await readFile(boardFile(content), "utf8")).spec.root;
const ids = (node: { children?: { id: string }[] }) => node.children!.map(child => child.id);
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function open(page: Page, server: string) {
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.goto(server);
  await openTreeRow(page, { name: /layers-canvas/ });
  await expect(page.getByTestId("design-node-a")).toBeVisible();
}

test("the layer tree selects with the canvas, toggles, renames and reorders by keys and drags @DESIGN-A01", async ({ page, server, project }) => {
  await open(page, server);
  const tree = page.getByRole("tree", { name: /レイヤー|Layers/ });
  await expect(tree).toBeVisible();
  // Top-most first, as drawn: b, card, a.
  await expect(tree.getByRole("treeitem")).toHaveText([/Board ?board/, /Button/, /card/, /Rectangle ?a/]);

  // Selection follows both ways; a nested selection opens its parent.
  await page.getByTestId("design-layer-b").click();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/b");
  const inner = (await page.getByTestId("design-node-inner").boundingBox())!;
  await page.keyboard.down("Control");
  await page.mouse.click(inner.x + inner.width / 2, inner.y + inner.height / 2);
  await page.keyboard.up("Control");
  await expect(page.getByTestId("design-layer-inner")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("design-layer-card")).toHaveAttribute("aria-expanded", "true");

  // Hide and lock from the row buttons: line icons (no emoji), the state in aria-pressed.
  for (const button of [page.getByTestId("design-layer-a-hide"), page.getByTestId("design-layer-b-lock")]) {
    await expect(button.locator("svg")).toHaveCount(1);
    expect(await button.innerText()).toBe("");
    await expect(button).toHaveAttribute("aria-pressed", "false");
  }
  await expect(page.getByTestId("design-layer-a-hide").locator("svg")).toHaveAttribute("data-icon", "eye");
  await page.getByTestId("design-layer-a-hide").click();
  await expect(page.getByTestId("design-node-a")).toHaveCSS("display", "none");
  await expect(page.getByTestId("design-layer-a-hide")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("design-layer-a-hide").locator("svg")).toHaveAttribute("data-icon", "eyeOff");
  await page.getByTestId("design-layer-b-lock").click();
  await expect(page.getByTestId("design-layer-b-lock").locator("svg")).toHaveAttribute("data-icon", "lock");
  await settle(page);
  await expect.poll(async () => (await saved(project.content)).children.map((child: Record<string, unknown>) => [child.id, child.visible, child.locked]))
    .toEqual([["a", false, undefined], ["card", undefined, undefined], ["b", undefined, true]]);
  await page.getByTestId("design-layer-a-hide").click();
  await page.getByTestId("design-layer-b-lock").click();

  // Rename with a double-click, and with F2 from the keyboard.
  await page.getByTestId("design-layer-a").dblclick();
  await page.getByTestId("design-layer-rename").fill("Logo");
  await page.getByTestId("design-layer-rename").press("Enter");
  await expect(page.getByTestId("design-layer-a")).toContainText("Logo");
  await page.getByTestId("design-layer-card").focus();
  await page.keyboard.press("F2");
  await page.getByTestId("design-layer-rename").fill("Card");
  await page.getByTestId("design-layer-rename").press("Enter");
  await settle(page);
  await expect.poll(async () => (await saved(project.content)).children.map((child: Record<string, unknown>) => child.name))
    .toEqual(["Logo", "Card", "Button"]);

  // Keyboard: Alt+Up moves a layer toward the top; Alt+Left takes it out of its frame; Alt+Right puts it in.
  await page.getByTestId("design-layer-a").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await settle(page);
  await expect.poll(async () => ids(await saved(project.content))).toEqual(["card", "a", "b"]);
  await page.getByTestId("design-layer-inner").focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await settle(page);
  await expect.poll(async () => ids(await saved(project.content))).toEqual(["card", "inner", "a", "b"]);
  // It stays where it was on the board: 100+10.
  await expect.poll(async () => (await saved(project.content)).children[1]).toMatchObject({ id: "inner", x: 110, y: 110 });
  await page.getByTestId("design-layer-inner").focus();
  await page.keyboard.press("Alt+ArrowRight");
  await settle(page);
  await expect.poll(async () => ids((await saved(project.content)).children[0])).toEqual(["inner"]);
  // One step back with undo.
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Control+z");
  await settle(page);
  await expect.poll(async () => ids(await saved(project.content))).toEqual(["card", "inner", "a", "b"]);

  // Arrow keys move the focus; Enter selects.
  await page.getByTestId("design-layer-b").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("design-layer-a")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/a");

  // Drag b into the card frame.
  await page.getByTestId("design-layer-b").dragTo(page.getByTestId("design-layer-card"), {
    targetPosition: { x: 60, y: 14 }
  });
  await settle(page);
  await expect.poll(async () => ids((await saved(project.content)).children[0])).toEqual(["b"]);
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
});

// F2 bridges canvas selection to the layer tree rename field.
test("F2 on one selected canvas element starts a layer rename and returns focus @DESIGN-A01", async ({ page, server, project }) => {
  await open(page, server);
  await page.getByTestId("design-left-tab-layers").click();
  const card = page.getByTestId("design-layer-card");
  await expect(card).toHaveAttribute("aria-expanded", "false");
  await page.getByTestId("design-left-tab-pages").click();
  const inner = (await page.getByTestId("design-node-inner").boundingBox())!;
  await page.keyboard.down("Control");
  await page.mouse.click(inner.x + inner.width / 2, inner.y + inner.height / 2);
  await page.keyboard.up("Control");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/inner");
  const viewport = page.getByTestId("design-viewport");
  await viewport.focus();
  await page.keyboard.press("F2");
  await expect(page.getByTestId("design-left-tab-layers")).toHaveAttribute("aria-selected", "true");
  await expect(card).toHaveAttribute("aria-expanded", "true");
  const rename = page.getByTestId("design-layer-rename");
  await expect(rename).toBeFocused();
  await rename.fill("Nested");
  await rename.press("Enter");
  await expect(viewport).toBeFocused();
  await expect.poll(async () => (await saved(project.content)).children[1]!.children?.[0]?.name).toBe("Nested");
  await expect(page.getByTestId("design-layer-inner")).toContainText("Nested");
  await settle(page);

  await page.keyboard.press("F2");
  await expect(rename).toBeFocused();
  await rename.fill("Discarded");
  await rename.press("Escape");
  await expect(viewport).toBeFocused();
  await expect(page.getByTestId("design-layer-inner")).toContainText("Nested");
  await expect.poll(async () => (await saved(project.content)).children[1]!.children?.[0]?.name).toBe("Nested");

  const a = (await page.getByTestId("design-node-a").boundingBox())!;
  await page.keyboard.down("Shift");
  await page.mouse.click(a.x + a.width / 2, a.y + a.height / 2);
  await page.keyboard.up("Shift");
  await expect(page.getByTestId("design-selection-status")).toHaveText("2 selected");
  await viewport.focus();
  await page.keyboard.press("F2");
  await expect(page.getByTestId("design-layer-rename")).toHaveCount(0);
});

test("F2 on a selected canvas element does nothing when the canvas is read-only @DESIGN-A01", async ({ page, project, staticServer }) => {
  test.setTimeout(120_000);
  execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { timeout: 90_000 });
  const [build] = await readdir(path.join(project.root, "dist"));
  const origin = await staticServer(path.join(project.root, "dist", build!), "/site");
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.goto(`${origin}/site/`);
  await openTreeRow(page, { name: /layers-canvas/ });
  await expect(page.getByTestId("design-node-inner")).toBeVisible();
  const inner = (await page.getByTestId("design-node-inner").boundingBox())!;
  await page.keyboard.down("Control");
  await page.mouse.click(inner.x + inner.width / 2, inner.y + inner.height / 2);
  await page.keyboard.up("Control");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/inner");
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("F2");
  await expect(page.getByTestId("design-layer-rename")).toHaveCount(0);
  await expect(page.getByTestId("design-board-rename")).toHaveCount(0);
});

// A text without a name is listed by its first line, not its id; a name, when given, wins.
const textTest = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    await write("canvas", "DesignCanvas", "text-layers", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "text-layers", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 500, height: 300, children: [
        { id: "text-1", type: "text", x: 10, y: 10, text: "\n現在のUI・UX基準\n二行目", fontSize: 20 },
        { id: "text-2", type: "text", x: 10, y: 60, text: "x".repeat(60), fontSize: 12 },
        { id: "text-3", type: "text", name: "見出し", x: 10, y: 120, text: "本文", fontSize: 12 }
      ] } });
    await use(project);
  }
});
textTest.use({ plugins: ["design"] });
textTest("texts are listed by their first line @DESIGN-A01", async ({ page, server }) => {
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.goto(server);
  await openTreeRow(page, { name: /text-layers/ });
  await expect(page.getByTestId("design-layer-text-1")).toContainText("現在のUI・UX基準");
  await expect(page.getByTestId("design-layer-text-1")).not.toContainText("二行目");
  await expect(page.getByTestId("design-layer-text-2")).toContainText(`${"x".repeat(40)}…`);
  await expect(page.getByTestId("design-layer-text-3")).toContainText("見出し");
  await expect(page.getByTestId("design-layer-text-3")).not.toContainText("本文");
});

test("a frame clips its content from the panel (Clip content) @DESIGN-A01", async ({ page, server, project }) => {
  await open(page, server);
  await page.getByTestId("design-layer-card").click();
  const clip = page.getByTestId("design-field-clip");
  await expect(clip).not.toBeChecked();
  await clip.check();
  await settle(page);
  await expect.poll(async () => (await saved(project.content)).children.find((child: { id: string }) => child.id === "card")?.clip).toBe(true);
  await expect.poll(() => page.getByTestId("design-node-card").evaluate(element => getComputedStyle(element).overflow)).toBe("hidden");
  await clip.uncheck();
  await settle(page);
  await expect.poll(async () => (await saved(project.content)).children.find((child: { id: string }) => child.id === "card")?.clip).toBeUndefined();
  // Not offered for a shape.
  await page.getByTestId("design-layer-a").click();
  await expect(clip).toHaveCount(0);
});
