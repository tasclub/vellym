import { execFileSync } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { designTest as test, expect, openCanvas, readYaml, resource, settle } from "./design-project.js";
import { cliPath } from "../fixtures.js";
import type { Download, Page } from "@playwright/test";

// DESIGN-D01・E01・E02 (デザインキャンバス受入シナリオ「D. 保存」「E. プロトタイプと受け渡し」).
type Saved = Record<string, unknown> & { id: string };
const board = (canvas: string, name: string, x: number, children: unknown[], extra: object = {}) =>
  resource("DesignBoard", name, { canvas, x, y: 40, ...extra,
    root: { id: "root", type: "frame", width: 360, height: 240, fills: [{ color: "#ffffff" }], children } });
async function pick(page: Page, name: string, id: string) {
  const b = (await page.getByTestId(`design-board-${name}`).getByTestId(`design-node-${id}`).boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", `${name}/${id}`);
}
async function type(page: Page, id: string, value: string) { const field = page.getByTestId(id); await field.fill(value); await field.press("Enter"); }

test.describe("DESIGN-D01", () => {
  test.use({ files: { "design/canvas.yaml": resource("DesignCanvas", "save", { formatVersion: 1 }),
    "design/+boards/board.yaml": board("save", "board", 40, [{ id: "rect", type: "rectangle", x: 10, y: 10, width: 80, height: 60, fills: [{ color: "#3366cc" }] }]) } });
  test("undo across saves, and an outside change reloads the screen without being overwritten @DESIGN-D01", async ({ page, server, project }) => {
    await openCanvas(page, server, /save/);
    await page.getByTestId("design-zoom-trigger").click();
    await page.getByTestId("design-zoom-reset").click();
    const file = path.join(project.content, "design/+boards/board.yaml");
    const x = async () => ((await readYaml(file)).spec.root.children as Saved[])[0]!.x;
    const rect = page.getByTestId("design-board-board").getByTestId("design-node-rect");
    // Five moves of 10px, each its own drag.
    for (let i = 0; i < 5; i++) {
      const b = (await rect.boundingBox())!;
      await page.mouse.move(b.x + 20, b.y + 20);
      await page.mouse.down();
      await page.mouse.move(b.x + 25, b.y + 20, { steps: 2 });
      await page.mouse.move(b.x + 30, b.y + 20, { steps: 2 });
      await page.mouse.up();
      await expect(rect).toHaveCSS("left", `${20 + i * 10}px`);
    }
    await settle(page);
    await expect.poll(x).toBe(60);
    // Three undos, after the save.
    await page.getByTestId("design-viewport").focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Control+z");
    await expect(rect).toHaveCSS("left", "30px");
    await settle(page);
    await expect.poll(x).toBe(30);

    // Outside: x becomes 200; the screen reloads and says so, and does not write it back.
    const document = await readYaml(file);
    document.spec.root.children[0].x = 200;
    await writeFile(file, stringify(document));
    await expect(page.getByTestId("design-reloaded")).toBeVisible();
    await expect(rect).toHaveCSS("left", "200px");
    await page.waitForTimeout(1500);
    expect(await x()).toBe(200);
  });
});

test.describe("DESIGN-E01", () => {
  test.use({ files: { "design/canvas.yaml": resource("DesignCanvas", "proto", { formatVersion: 1 }),
    "design/+boards/home.yaml": board("proto", "home", 40, [{ id: "button", type: "rectangle", x: 20, y: 20, width: 120, height: 40, fills: [{ color: "#1a73e8" }] }]),
    "design/+boards/settings.yaml": board("proto", "settings", 460, [{ id: "close", type: "rectangle", x: 20, y: 20, width: 40, height: 40, fills: [{ color: "#cc3333" }] }]) } });
  test("navigate with a slide and go back, saved as reactions and played in the presentation @DESIGN-E01", async ({ page, server, project }) => {
    await openCanvas(page, server, /proto/);
    await page.getByTestId("design-zoom-trigger").click();
    await page.getByTestId("design-zoom-reset").click();
    const children = async (name: string) => (await readYaml(path.join(project.content, `design/+boards/${name}.yaml`))).spec.root.children as Saved[];

    // ホームのボタン: クリックで設定へ、スライド（左）300ms.
    await pick(page, "home", "button");
    await page.getByTestId("design-tab-prototype").click();
    await page.getByTestId("design-reaction-add").click();
    await page.getByTestId("design-reaction-0-destination").selectOption("settings");
    await page.getByTestId("design-reaction-0-transition").selectOption("slideIn");
    await page.getByTestId("design-reaction-0-direction").selectOption("left");
    await type(page, "design-reaction-0-duration", "300");
    // 設定の閉じるボタン: 戻る.
    await pick(page, "settings", "close");
    await page.getByTestId("design-reaction-add").click();
    await page.getByTestId("design-reaction-0-action").selectOption("back");
    await page.getByTestId("design-board-label-home").click();
    await page.getByTestId("design-starting-point").check();
    await settle(page);
    await expect.poll(async () => (await children("home"))[0]!.reactions).toEqual([{ trigger: "click", action: "navigate", destination: "settings",
      transition: expect.objectContaining({ type: "slideIn", direction: "left" }) }]);
    // 300ms is the field's default: written or left out (which means 300).
    const [reaction] = (await children("home"))[0]!.reactions as [{ transition: { duration?: number } }];
    expect(reaction.transition.duration ?? 300).toBe(300);
    await expect.poll(async () => (await children("settings"))[0]!.reactions).toEqual([expect.objectContaining({ trigger: "click", action: "back" })]);
    expect((await readYaml(path.join(project.content, "design/+boards/home.yaml"))).spec.startingPoint).toBe(true);

    // The presentation: the button goes to 設定, its close button back to ホーム.
    await page.getByTestId("design-present").click();
    const show = page.getByTestId("design-presentation");
    await expect(show.getByTestId("design-board-home")).toBeVisible();
    await show.getByTestId("design-node-button").click();
    await expect(show.getByTestId("design-board-settings")).toBeVisible();
    await expect(show.getByTestId("design-board-home")).toHaveCount(0);
    await show.getByTestId("design-node-close").click();
    await expect(show.getByTestId("design-board-home")).toBeVisible();
    await expect(show.getByTestId("design-board-settings")).toHaveCount(0);
    await show.getByTestId("design-presentation-close").click();
  });
});

const tokens = { color: { primary: { $type: "color", $value: { colorSpace: "srgb", components: [0.102, 0.451, 0.91], hex: "#1a73e8" } } } };
test.describe("DESIGN-E02", () => {
  test.use({ files: { "design/canvas.yaml": resource("DesignCanvas", "handoff", { formatVersion: 1, styles: "handoff-styles", tokens: { files: ["handoff.tokens.json"] } }),
    "design/handoff-styles.yaml": resource("DesignStyles", "handoff-styles", { styles: { card: { radius: 8 } } }),
    "design/handoff.tokens.json": tokens,
    "design/+boards/home.yaml": board("handoff", "home", 40, [
      { id: "row", type: "frame", x: 20, y: 20, width: 260, height: 60, fills: [{ color: "#eeeeee" }], styles: ["card"],
        layout: { display: "flex", gap: 10, alignItems: "center" }, padding: 10, children: [
          { id: "chip-a", type: "rectangle", width: 60, height: 40, fills: [{ color: "{color.primary}" }] },
          { id: "chip-b", type: "rectangle", width: 80, height: 40, fills: [{ color: "#339966" }] }] },
      { id: "dot", type: "ellipse", x: 40, y: 120, width: 80, height: 80, fills: [{ color: "#cc3333" }] }]) } });

  test("code as drawn, implementation files (also in the static build), and SVG, PNG, PDF and token exports @DESIGN-E02", async ({ page, server, project, browser, staticServer }, info) => {
    test.setTimeout(180_000);
    await openCanvas(page, server, /handoff/);
    await page.getByTestId("design-zoom-trigger").click();
    await page.getByTestId("design-zoom-reset").click();

    // The frame's code: the declarations the canvas draws with, the token as a variable, the style as a class.
    await pick(page, "home", "row");
    await page.getByTestId("design-tab-code").click();
    const css = page.getByTestId("design-code-css");
    await expect(css).toContainText(".row {");
    const drawn = page.getByTestId("design-board-home").getByTestId("design-node-row");
    for (const [property, value] of [["display", "flex"], ["gap", "10px"], ["align-items", "center"], ["width", "260px"], ["padding", "10px"]] as const) {
      await expect(drawn).toHaveCSS(property === "padding" ? "padding-top" : property, value);
      await expect(css).toContainText(`${property}: ${value};`);
    }
    await expect(page.getByTestId("design-code-classes")).toContainText(".card");

    // Nothing selected: the board's implementation file.
    await page.getByTestId("design-viewport").focus();
    await page.keyboard.press("Escape");
    await type(page, "design-implemented-add-home", "src/pages/Home.tsx");
    await settle(page);
    await expect.poll(async () => (await readYaml(path.join(project.content, "design/+boards/home.yaml"))).spec.implementedBy).toEqual(["src/pages/Home.tsx"]);

    // Exports: SVG (looks like the canvas), PNG at 2x, PDF.
    const exportAs = async (format: string, scale?: string) => {
      await page.getByTestId("design-export-open").click();
      await page.getByTestId("design-export-format").selectOption(format);
      if (scale) await page.getByTestId("design-export-scale").selectOption(scale);
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
      const file = info.outputPath(download.suggestedFilename());
      await download.saveAs(file);
      await page.getByTestId("design-export-close").click();
      return readFile(file);
    };
    const svg = (await exportAs("svg")).toString("utf8");
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="360" height="240"/);
    await page.mouse.move(5, 5);
    const shot = await page.getByTestId("design-board-home").screenshot();
    const other = await browser.newPage({ viewport: { width: 400, height: 280 } });
    await other.setContent(`<body style="margin:0;background:#fff"><img id="svg" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></body>`);
    await other.locator("#svg").evaluate((image: HTMLImageElement) => image.decode());
    const image = await other.locator("#svg").screenshot();
    const ratio = await other.evaluate(async ([a, b]) => {
      const load = async (data: string) => { const element = new Image(); element.src = `data:image/png;base64,${data}`; await element.decode(); return element; };
      const pixels = (element: HTMLImageElement) => {
        const canvas = document.createElement("canvas");
        canvas.width = 360; canvas.height = 240;
        const context = canvas.getContext("2d")!;
        context.drawImage(element, 0, 0, 360, 240);
        return context.getImageData(0, 0, 360, 240).data;
      };
      const [p, q] = (await Promise.all([load(a!), load(b!)])).map(pixels) as [Uint8ClampedArray, Uint8ClampedArray];
      let differ = 0;
      for (let i = 0; i < p.length; i += 4)
        if (Math.abs(p[i]! - q[i]!) > 48 || Math.abs(p[i + 1]! - q[i + 1]!) > 48 || Math.abs(p[i + 2]! - q[i + 2]!) > 48) differ++;
      return differ / (360 * 240);
    }, [shot.toString("base64"), image.toString("base64")]);
    await other.close();
    info.annotations.push({ type: "pixel-difference", description: `${(ratio * 100).toFixed(2)}%` });
    expect(ratio).toBeLessThanOrEqual(0.05);
    const png = await exportAs("png", "2");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([720, 480]);
    const pdf = await exportAs("pdf");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.subarray(-6).toString()).toContain("%%EOF");

    // Tokens: DTCG (the same as the file) and CSS.
    await page.getByTestId("design-tokens-open").click();
    const save = async (id: string) => {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId(id).click()]) as [Download, unknown];
      const file = info.outputPath(download.suggestedFilename());
      await download.saveAs(file);
      return readFile(file, "utf8");
    };
    expect(JSON.parse(await save("design-tokens-export-json"))).toEqual(JSON.parse(await readFile(path.join(project.content, "design/handoff.tokens.json"), "utf8")));
    expect(await save("design-tokens-export-css")).toContain("--color-primary:");
    await page.getByTestId("design-tokens-close").click();

    // The static build shows the implementation file, without editing.
    execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { cwd: project.root, timeout: 90_000 });
    const dist = path.join(project.root, "docs", "dist");
    const root = await readdir(dist).then(() => dist, () => path.join(project.root, "dist"));
    const [build] = await readdir(root);
    const origin = await staticServer(path.join(root, build!), "/site");
    await openCanvas(page, `${origin}/site/`, /handoff/);
    await page.getByTestId("design-tab-code").click();
    await expect(page.getByTestId("design-implemented-copy-src/pages/Home.tsx")).toBeVisible();
    await expect(page.getByTestId("design-implemented-add-home")).toHaveCount(0);
  });
});
