import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, openTreeRow } from "../fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "export-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "export-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 360, height: 240, fills: [{ color: "#ffffff" }], children: [
        { id: "card", type: "rectangle", x: 20, y: 20, width: 120, height: 80, radius: 12, fills: [{ color: "#3366cc" }],
          strokes: [{ color: "#112244" }], strokeWidth: 2, strokeAlign: "center" },
        { id: "dot", type: "ellipse", x: 170, y: 20, width: 80, height: 80, fills: [{ color: "#cc3333" }] },
        { id: "fade", type: "rectangle", x: 270, y: 20, width: 70, height: 80,
          fills: [{ type: "linearGradient", angle: 90, stops: [{ position: 0, color: "#ffcc00" }, { position: 1, color: "#00aa66" }] }] },
        { id: "row", type: "frame", x: 20, y: 130, width: 200, height: 40, fills: [{ color: "#eeeeee" }],
          layout: { display: "flex", gap: 10, alignItems: "center" }, padding: 5, children: [
            { id: "chip-a", type: "rectangle", width: 40, height: 30, fills: [{ color: "#663399" }] },
            { id: "chip-b", type: "rectangle", width: 60, height: 30, fills: [{ color: "#339966" }] }] },
        { id: "label", type: "text", x: 240, y: 130, width: 100, height: 60, autoResize: "height", fontFamily: "sans-serif", fontSize: 16,
          text: "Exported text wraps", fills: [{ color: "#222222" }] }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

test("the board exported as SVG looks like the canvas (at most 5% of pixels differ) @DESIGN-E02", async ({ page, server, browser }, info) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  await openTreeRow(page, { name: /export-canvas/ });
  await expect(page.getByTestId("design-node-label")).toBeVisible();
  await page.getByTestId("design-zoom-reset").click();

  await page.getByTestId("design-export-open").click();
  await expect(page.getByTestId("design-export-dialog")).toBeVisible();
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  await expect(page.getByTestId("design-export-range")).toHaveValue("page");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
  expect(download.suggestedFilename()).toBe("board.svg");
  const file = info.outputPath("board.svg");
  await download.saveAs(file);
  const svg = await readFile(file, "utf8");
  // The parts: boxes as rect (rounded), the ellipse as its drawn path, the gradient, one tspan per line.
  expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="360" height="240"/);
  expect(svg).toContain('rx="12"');
  expect(svg).toContain("<linearGradient");
  expect(svg).toMatch(/<g data-id="dot"[^>]*><path d="M/);
  expect((svg.match(/<tspan /g) ?? []).length).toBeGreaterThanOrEqual(2);
  // The flex children are where the browser placed them: 5px padding, 10px gap.
  expect(svg).toContain('<g data-id="chip-a" transform="translate(5 5)"');
  expect(svg).toContain('<g data-id="chip-b" transform="translate(55 5)"');
  await page.getByTestId("design-export-close").click();
  await expect(page.getByTestId("design-export-open")).toBeFocused();

  // Pixels: the canvas's board, and the SVG drawn as an image at the same size.
  await page.mouse.move(5, 5);
  const shot = await page.getByTestId("design-board-board").screenshot();
  const other = await browser.newPage({ viewport: { width: 400, height: 280 } });
  await other.setContent(`<body style="margin:0;background:#fff"><img id="svg" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></body>`);
  await other.locator("#svg").evaluate((image: HTMLImageElement) => image.decode());
  const drawn = await other.locator("#svg").screenshot();
  const ratio = await other.evaluate(async ([a, b]) => {
    const load = async (data: string) => { const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode(); return image; };
    const [x, y] = await Promise.all([load(a!), load(b!)]);
    const pixels = (image: HTMLImageElement) => {
      const canvas = document.createElement("canvas");
      canvas.width = 360; canvas.height = 240;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0, 360, 240);
      return context.getImageData(0, 0, 360, 240).data;
    };
    const p = pixels(x), q = pixels(y);
    let differ = 0;
    for (let i = 0; i < p.length; i += 4)
      if (Math.abs(p[i]! - q[i]!) > 48 || Math.abs(p[i + 1]! - q[i + 1]!) > 48 || Math.abs(p[i + 2]! - q[i + 2]!) > 48) differ++;
    return differ / (360 * 240);
  }, [shot.toString("base64"), drawn.toString("base64")]);
  await other.close();
  info.annotations.push({ type: "pixel-difference", description: `${(ratio * 100).toFixed(2)}%` });
  expect(ratio).toBeLessThanOrEqual(0.05);
});

// Stroke positions and per-side strokes come out where the canvas draws them.
const strokeTest = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    await write("canvas", "DesignCanvas", "stroke-canvas", { formatVersion: 1 });
    const box = (id: string, x: number, y: number, extra: object) => ({ id, type: "rectangle", x, y, width: 120, height: 70, fills: [{ color: "#ffffff" }],
      strokes: [{ color: "#223388" }], strokeWidth: 6, ...extra });
    await write("+boards/board", "DesignBoard", "board", { canvas: "stroke-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 360, height: 240, fills: [{ color: "#eeeeee" }], children: [
        box("inside", 20, 20, { radius: 10 }), box("outside", 200, 20, { strokeAlign: "outside", radius: 10 }),
        box("bottom", 20, 140, { strokeWidths: { bottom: 4 } }), box("mixed", 200, 140, { strokeAlign: "outside", radius: 8, strokeWidths: { top: 2, bottom: 6 },
          strokes: [{ type: "linearGradient", angle: 90, stops: [{ position: 0, color: "#cc3333" }, { position: 1, color: "#3333cc" }] }] })] } });
    await use(project);
  }
});
strokeTest.use({ plugins: ["design"] });
strokeTest("inside, outside and per-side strokes in the SVG look like the canvas @DESIGN-E02", async ({ page, server, browser }, info) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  await openTreeRow(page, { name: /stroke-canvas/ });
  await page.getByTestId("design-zoom-reset").click();
  await page.getByTestId("design-export-open").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
  const file = info.outputPath("board.svg");
  await download.saveAs(file);
  const svg = await readFile(file, "utf8");
  // Inside: shifted in by half the width, the corner smaller; outside: out, the corner larger.
  expect(svg).toMatch(/<g data-id="inside"[^>]*>.*<rect x="3" y="3" width="114" height="64" rx="7" fill="none" stroke="#223388" stroke-width="6"/);
  expect(svg).toMatch(/<g data-id="outside"[^>]*>.*<rect x="-3" y="-3" width="126" height="76" rx="13" fill="none"/);
  // Per side: strips cut by the box.
  expect(svg).toMatch(/<g data-id="bottom"[^>]*>.*<g clip-path="url\(#sides-\d+\)"><rect x="0" y="66" width="120" height="4" fill="#223388"\/><\/g>/);
  await page.getByTestId("design-export-close").click();
  await page.mouse.move(5, 5);
  const shot = await page.getByTestId("design-board-board").screenshot();
  const other = await browser.newPage({ viewport: { width: 400, height: 280 } });
  await other.setContent(`<body style="margin:0;background:#fff"><img id="svg" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></body>`);
  await other.locator("#svg").evaluate((image: HTMLImageElement) => image.decode());
  const drawn = await other.locator("#svg").screenshot();
  const ratio = await other.evaluate(async ([a, b]) => {
    const load = async (data: string) => { const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode(); return image; };
    const pixels = (image: HTMLImageElement) => {
      const canvas = document.createElement("canvas"); canvas.width = 360; canvas.height = 240;
      const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0, 360, 240);
      return context.getImageData(0, 0, 360, 240).data;
    };
    const [p, q] = (await Promise.all([load(a!), load(b!)])).map(pixels) as [Uint8ClampedArray, Uint8ClampedArray];
    let differ = 0;
    for (let i = 0; i < p.length; i += 4)
      if (Math.abs(p[i]! - q[i]!) > 48 || Math.abs(p[i + 1]! - q[i + 1]!) > 48 || Math.abs(p[i + 2]! - q[i + 2]!) > 48) differ++;
    return differ / (360 * 240);
  }, [shot.toString("base64"), drawn.toString("base64")]);
  await other.close();
  info.annotations.push({ type: "pixel-difference", description: `${(ratio * 100).toFixed(2)}%` });
  expect(ratio).toBeLessThanOrEqual(0.05);
});
