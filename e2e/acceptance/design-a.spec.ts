import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { designTest as test, expect, openCanvas, readYaml, resource, settle, vellym } from "./design-project.js";
import type { Page } from "@playwright/test";

// DESIGN-A01〜A03 (デザインキャンバス受入シナリオ「A. 作る」).
type Saved = Record<string, unknown> & { id: string; children?: Saved[] };
const boards = async (docs: string, folder = "") => {
  const dir = path.join(docs, folder, "+boards");
  const files = await readdir(dir).catch(() => [] as string[]);
  return Promise.all(files.map(file => readYaml(path.join(dir, file))));
};
const zoom = (page: Page) => page.getByTestId("design-zoom").textContent();

test.describe("DESIGN-A01", () => {
  test("a canvas and its first board from nothing; pan, zoom and fit @DESIGN-A01 @smoke", async ({ page, server, project }) => {
    await page.setViewportSize({ width: 1700, height: 1100 });
    await page.goto(server);
    await page.getByRole("button", { name: "新規作成", exact: true }).click();
    await page.getByRole("menuitem", { name: "デザインキャンバス", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "デザインキャンバスを作成" });
    await dialog.getByRole("textbox", { name: "名前 必須", exact: true }).fill("アプリ");
    await dialog.getByRole("button", { name: "作成", exact: true }).click();
    await expect(page.getByTestId("design-add-board")).toBeVisible();

    // F, then a drag on the empty canvas makes a board of that size.
    await page.getByTestId("design-tool-frame").click();
    const viewport = (await page.getByTestId("design-viewport").boundingBox())!;
    await page.mouse.move(viewport.x + 200, viewport.y + 150);
    await page.mouse.down();
    await page.mouse.move(viewport.x + 400, viewport.y + 350, { steps: 4 });
    await page.mouse.move(viewport.x + 590, viewport.y + 550, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByRole("button", { name: "ボード 1", exact: true })).toBeVisible();
    await expect.poll(async () => (await boards(project.content)).length).toBe(1);
    const [board] = await boards(project.content);
    expect(board).toMatchObject({ kind: "DesignBoard", spec: { root: { type: "frame" } } });
    expect(board.spec.root.width).toBeGreaterThan(300);
    const check = vellym(project.root, "validate");
    expect(check.status, check.output).toBe(0);
    await page.reload();
    await expect(page.getByRole("button", { name: "ボード 1", exact: true })).toBeVisible();

    // Pan (wheel), zoom (Ctrl+wheel), and Shift+1 shows everything.
    const stage = page.getByTestId("design-board-stage");
    const before = await stage.evaluate(element => element.style.transform);
    await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
    await page.mouse.wheel(120, 80);
    await expect.poll(() => stage.evaluate(element => element.style.transform)).not.toBe(before);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -200);
    await page.keyboard.up("Control");
    await expect.poll(() => zoom(page)).not.toBe("100%");
    await page.getByTestId("design-viewport").focus();
    await page.keyboard.press("Shift+1");
    const label = (await page.getByRole("button", { name: "ボード 1", exact: true }).boundingBox())!;
    const area = (await page.getByTestId("design-viewport").boundingBox())!;
    expect(label.x).toBeGreaterThanOrEqual(area.x);
    expect(label.x + label.width).toBeLessThanOrEqual(area.x + area.width);
  });

});

test.describe("DESIGN-A01 board name", () => {
  test.use({ files: { "design/canvas.yaml": resource("DesignCanvas", "accept-a", { formatVersion: 1 }),
    "design/+boards/board.yaml": resource("DesignBoard", "board", { canvas: "accept-a", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 300, height: 200, children: [] } }) } });
  test("the new board is renamed to ホーム @DESIGN-A01", async ({ page, server, project }) => {
    await openCanvas(page, server, /accept-a/);
    const file = path.join(project.content, "design/+boards/board.yaml");
    // Double-click the label, type, Enter: the title changes, saved as metadata.title. The layers show
    // it at once too, before the host's refreshed data (held back here) arrives.
    await page.getByTestId("design-left-tab-layers").click();
    await page.getByTestId("design-board-label-board").dblclick();
    const input = page.getByTestId("design-board-rename");
    await expect(input).toBeFocused();
    let hold = true;
    await page.route("**/api/v1/pages/accept-a*", async route => {
      if (hold && route.request().method() === "GET") await new Promise(resolve => setTimeout(resolve, 1500));
      await route.continue();
    });
    await input.fill("ホーム");
    await input.press("Enter");
    await expect(page.getByTestId("design-board-label-board")).toHaveText("ホーム");
    await expect(page.getByTestId("design-layers")).toContainText("ホーム", { timeout: 1000 });
    hold = false;
    await expect.poll(async () => (await readYaml(file)).metadata.title).toBe("ホーム");
    await expect(page.getByTestId("design-reloaded")).toHaveCount(0);
    // The layers show it; Escape keeps the name; F2 on the selected board renames it again.
    await page.getByTestId("design-left-tab-layers").click();
    await expect(page.getByTestId("design-layers")).toContainText("ホーム");
    await page.getByTestId("design-board-label-board").dblclick();
    await page.getByTestId("design-board-rename").fill("別の名前");
    await page.getByTestId("design-board-rename").press("Escape");
    await expect(page.getByTestId("design-board-label-board")).toHaveText("ホーム");
    await page.getByTestId("design-board-label-board").click();
    await page.keyboard.press("F2");
    await page.getByTestId("design-board-rename").fill("ホーム 2");
    await page.getByTestId("design-board-rename").press("Enter");
    await expect.poll(async () => (await readYaml(file)).metadata.title).toBe("ホーム 2");
    // A move right after still saves (the rename left the board's hash for it).
    await page.getByTestId("design-viewport").focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await readYaml(file)).spec.x).toBe(41);
    await expect(page.getByTestId("design-reloaded")).toHaveCount(0);
  });
});

const empty = { "design/canvas.yaml": resource("DesignCanvas", "accept-a", { formatVersion: 1 }),
  "design/+boards/home.yaml": resource("DesignBoard", "home", { canvas: "accept-a", x: 40, y: 40,
    root: { id: "root", type: "frame", width: 600, height: 420, fills: [{ color: "#ffffff" }], children: [] } }) };

test.describe("DESIGN-A02", () => {
  test.use({ files: empty });
  test("shapes and Japanese text are drawn, styled, nudged, and saved within a second as drawn @DESIGN-A02", async ({ page, server, project }) => {
    await openCanvas(page, server, /accept-a/);
    await page.getByTestId("design-zoom-trigger").click();
    await page.getByTestId("design-zoom-reset").click();
    const file = path.join(project.content, "design/+boards/home.yaml");
    const children = async () => (await readYaml(file)).spec.root.children as Saved[];
    const root = (await page.getByTestId("design-board-home").getByTestId("design-node-root").boundingBox())!;
    const draw = async (tool: () => Promise<void>, x: number, y: number, w: number, h: number) => {
      await tool();
      await page.mouse.move(root.x + x, root.y + y);
      await page.mouse.down();
      await page.mouse.move(root.x + x + w / 2, root.y + y + h / 2, { steps: 3 });
      await page.mouse.move(root.x + x + w, root.y + y + h, { steps: 3 });
      await page.mouse.up();
    };
    await draw(() => page.getByTestId("design-tool-rectangle").click(), 20, 20, 120, 80);
    await page.getByTestId("design-fill-0-kind").selectOption("linearGradient");
    await draw(() => page.getByTestId("design-tool-ellipse").click(), 180, 20, 100, 80);
    await page.getByTestId("design-shadow-add").click();
    await draw(async () => { await page.getByTestId("design-tool-more").selectOption("star"); }, 320, 20, 90, 90);
    await page.getByTestId("design-stroke-add").click();
    await page.getByTestId("design-field-stroke-align").selectOption("inside");

    // T and Japanese typed through the IME.
    await page.getByTestId("design-tool-text").click();
    await page.mouse.click(root.x + 20, root.y + 200);
    const editor = page.getByTestId("design-text-editor");
    await expect(editor).toBeFocused();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "おすすめ", selectionStart: 4, selectionEnd: 4 });
    await cdp.send("Input.insertText", { text: "おすすめの商品" });
    await page.keyboard.press("Control+Enter");

    // The rectangle: 3px with arrows, then 10px with Shift.
    const rect = page.getByTestId("design-board-home").getByTestId("design-node-rectangle-1");
    const box = (await rect.boundingBox())!;
    await page.mouse.click(box.x + 5, box.y + 5);
    await page.getByTestId("design-viewport").focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    const nudged = Date.now();
    await expect.poll(async () => (await children()).find(child => child.id === "rectangle-1"), { timeout: 3000, intervals: [50] })
      .toMatchObject({ x: 23, y: 30 });
    const elapsed = Date.now() - nudged;
    expect(elapsed, `saved after ${elapsed}ms`).toBeLessThanOrEqual(1000 + 200);
    await settle(page);

    const saved = await children();
    const by = (type: string) => saved.find(child => child.type === type)!;
    expect(by("rectangle").fills).toEqual([expect.objectContaining({ type: "linearGradient" })]);
    expect(by("ellipse").shadows).toHaveLength(1);
    expect(by("star")).toMatchObject({ strokes: [expect.anything()] });
    expect(by("star").strokeAlign ?? "inside").toBe("inside");
    expect(by("text")).toMatchObject({ text: "おすすめの商品" });
    // Drawn where the YAML says (100% zoom: CSS px from the board's top-left).
    const host = page.getByTestId("design-board-home");
    const origin = (await host.getByTestId("design-node-root").boundingBox())!;
    for (const node of saved.filter(child => child.type !== "text")) {
      const drawn = (await host.getByTestId(`design-node-${node.id}`).boundingBox())!;
      for (const [a, b] of [[drawn.x - origin.x, node.x], [drawn.y - origin.y, node.y], [drawn.width, node.width], [drawn.height, node.height]] as [number, number][])
        expect(Math.abs(a - b), `${node.id}: ${a} vs ${b}`).toBeLessThanOrEqual(0.5);
    }
  });
});

test.describe("DESIGN-A03", () => {
  test.use({ files: { ...empty, "design/+boards/home.yaml": resource("DesignBoard", "home", { canvas: "accept-a", x: 40, y: 40,
    root: { id: "root", type: "frame", width: 600, height: 420, fills: [{ color: "#ffffff" }], children: [
      { id: "plate", type: "rectangle", x: 300, y: 40, width: 160, height: 100, fills: [{ color: "#3366cc" }] },
      { id: "hole", type: "ellipse", x: 380, y: 60, width: 60, height: 60, fills: [{ color: "#cc3333" }] }] } }) } });
  test("a pen curve, a subtract boolean that follows its children, and the exported result @DESIGN-A03", async ({ page, server, project }) => {
    await openCanvas(page, server, /accept-a/);
    await page.getByTestId("design-zoom-trigger").click();
    await page.getByTestId("design-zoom-reset").click();
    const file = path.join(project.content, "design/+boards/home.yaml");
    const children = async () => (await readYaml(file)).spec.root.children as Saved[];
    const host = page.getByTestId("design-board-home");
    const root = (await host.getByTestId("design-node-root").boundingBox())!;
    // Three points, the middle one a curve.
    await page.getByTestId("design-tool-pen").click();
    await page.mouse.click(root.x + 30, root.y + 200);
    await page.mouse.move(root.x + 120, root.y + 300);
    await page.mouse.down();
    await page.mouse.move(root.x + 170, root.y + 300, { steps: 4 });
    await page.mouse.up();
    await page.mouse.click(root.x + 220, root.y + 200);
    await page.keyboard.press("Enter");
    await settle(page);
    await expect.poll(async () => (await children()).find(child => child.type === "path")?.d).toMatch(/^M[\d. ]+C[\d. ]+C[\d. ]+$/);

    // Subtract the ellipse from the rectangle; moving the ellipse changes the result.
    await page.mouse.click(root.x + 310, root.y + 50);
    await page.keyboard.down("Shift");
    await page.mouse.click(root.x + 410, root.y + 90);
    await page.keyboard.up("Shift");
    await page.getByTestId("design-tool-boolean").selectOption("subtract");
    await settle(page);
    await expect.poll(async () => (await children()).find(child => child.type === "boolean")).toMatchObject({ operation: "subtract" });
    const result = host.getByTestId("design-node-boolean-1").locator("path").first();
    await expect.poll(() => result.getAttribute("d")).toMatch(/\d/);
    const before = await result.getAttribute("d");
    await page.getByTestId("design-left-tab-layers").click();
    // Open the boolean's row in the layers (→) and pick its ellipse.
    await page.getByTestId("design-layer-boolean-1").focus();
    await page.keyboard.press("ArrowRight");
    await page.getByTestId("design-layer-hole").click();
    // Drawn only as part of the result, so the selection shows in the layers.
    await expect(page.getByTestId("design-layer-hole")).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("design-viewport").focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await settle(page);
    await expect.poll(() => result.getAttribute("d")).not.toBe(before);

    // The exported SVG carries the result path.
    await page.keyboard.press("Escape");
    await page.getByTestId("design-export-open").click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
    const saved = test.info().outputPath("home.svg");
    await download.saveAs(saved);
    const svg = await readFile(saved, "utf8");
    expect(svg).toContain(`<g data-id="boolean-1"`);
    expect(svg).toContain(`d="${await result.getAttribute("d")}"`);
  });
});
