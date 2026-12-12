import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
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
  await page.getByTestId("design-zoom-trigger").click();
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
  await page.getByTestId("design-zoom-trigger").click();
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

const embedTest = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    await write("canvas", "DesignCanvas", "embed-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "embed-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 200, height: 100, children: [
        { id: "image", type: "image", asset: "review.png", width: 50, height: 50 },
        { id: "paint", type: "rectangle", x: 60, width: 50, height: 50, fills: [{ type: "image", asset: "review.png" }] }
      ] } });
    await use(project);
  }
});
embedTest.describe("single-board image embedding", () => {
embedTest.use({ plugins: ["design"], allowedErrors: async ({}, use) => {
  await use([/^Failed to load resource: the server responded with a status of 500 \(Internal Server Error\) \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/assets\?path=review\.png\)$/]);
} });
embedTest("embedding failures stop export and retry succeeds @DESIGN-E02", async ({ page, server }, info) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aRsAAAAASUVORK5CYII=", "base64");
  let fail = false;
  let requests = 0;
  await page.route("**/api/v1/assets?path=review.png", route => { requests++; return fail
    ? route.fulfill({ status: 500 })
    : route.fulfill({ status: 200, contentType: "image/png", body: png }); });
  await page.goto(server);
  await openTreeRow(page, { name: /embed-canvas/ });
  await expect(page.getByTestId("design-node-image")).toBeVisible();
  await page.getByTestId("design-export-open").click();
  const downloads: string[] = [];
  page.on("download", download => downloads.push(download.suggestedFilename()));
  fail = true;
  for (const format of ["svg", "png", "pdf"]) {
    await page.getByTestId("design-export-format").selectOption(format);
    await page.getByTestId("design-export-run").click();
    await expect(page.getByTestId("design-export-error")).toContainText("review.png");
    await expect(page.getByTestId("design-export-run")).toBeEnabled();
    expect(downloads).toEqual([]);
  }
  fail = false;
  await page.getByTestId("design-export-format").selectOption("svg");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
  const file = info.outputPath("embedded.svg");
  await download.saveAs(file);
  expect(await readFile(file, "utf8")).toContain("data:image/png;base64,");
  await expect(page.getByTestId("design-export-error")).toHaveCount(0);
  await page.getByTestId("design-export-embed-images").uncheck();
  requests = 0;
  const [external] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
  const externalFile = info.outputPath("external.svg");
  await external.saveAs(externalFile);
  expect(await readFile(externalFile, "utf8")).toContain("/api/v1/assets?path=review.png");
  expect(requests).toBe(0);
});
});

// Synthetic unused font: embedding must collect registered fonts even when no text uses them.
// Not rendering this family avoids invalid-font browser errors; no external font service is used.
const failureTest = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "failure-canvas", { formatVersion: 1,
      fonts: [{ family: "Unused fixture", source: "local", weights: [400], path: "fixture.woff2" }] });
    for (const [index, name] of ["first", "second"].entries()) {
      await write(`+boards/${name}`, "DesignBoard", name, { canvas: "failure-canvas", x: 40 + index * 240, y: 40,
        root: { id: "root", type: "frame", width: 200, height: 100, children: [
          { id: `${name}-image`, type: "image", asset: `${name}.png`, width: 50, height: 50 },
          { id: `${name}-paint`, type: "rectangle", x: 60, width: 50, height: 50,
            fills: [{ type: "image", asset: `${name}.png` }] }
        ] } });
    }
    await use(project);
  }
});
failureTest.describe("embedding failure contracts", () => {
failureTest.use({ plugins: ["design"], allowedErrors: async ({}, use) => { await use([
  /^Failed to load resource: net::ERR_FAILED \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/assets\?path=second\.png\)$/,
  /^Failed to load resource: the server responded with a status of 500 \(Internal Server Error\) \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/assets\?path=(second\.png|fixture\.woff2)\)$/
]); } });
const fixturePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aRsAAAAASUVORK5CYII=", "base64");

async function openFailureExport(page: Page, server: string) {
  await page.goto(server);
  await openTreeRow(page, { name: /failure-canvas/ });
  await expect(page.getByTestId("design-node-second-image")).toBeVisible();
  await page.getByTestId("design-export-open").click();
}

async function expectEmbedFailure(page: Page, kind: "image" | "font", asset: string) {
  const alert = page.getByTestId("design-export-error");
  await expect(alert).toHaveAttribute("role", "alert");
  await expect(alert).toContainText(`Could not embed ${kind}: ${asset}`);
  await expect(alert).toContainText("Check the file and try exporting again.");
  await expect(page.getByTestId("design-export-run")).toBeEnabled();
  await expect(page.getByTestId("design-export-close")).toBeEnabled();
}

for (const failure of ["network", "reader-error", "reader-abort"] as const) {
  failureTest(`late-board ${failure} stops all files and permits retry @DESIGN-E02`, async ({ page, server }, info) => {
    let fail = false;
    const requests: string[] = [];
    await page.route("**/api/v1/assets?path=*", async route => {
      const asset = new URL(route.request().url()).searchParams.get("path")!;
      requests.push(asset);
      if (fail && failure === "network" && asset === "second.png") return route.abort("failed");
      await route.fulfill({ contentType: asset.endsWith(".png") ? "image/png" : "font/woff2",
        body: asset.endsWith(".png") ? fixturePng : Buffer.from("synthetic unused font") });
    });
    await openFailureExport(page, server);
    const downloads: string[] = [];
    page.on("download", download => downloads.push(download.suggestedFilename()));
    fail = true;
    if (failure !== "network") {
      // Only readAsDataURL calls during export are affected; blob reads elsewhere remain native.
      // Fail the second PNG read, after the first board (including its font) was prepared.
      await page.evaluate(mode => {
        const original = FileReader.prototype.readAsDataURL;
        let images = 0;
        FileReader.prototype.readAsDataURL = function (blob) {
          if (blob.type === "image/png" && ++images === 2) {
            queueMicrotask(() => this.dispatchEvent(new ProgressEvent(mode === "reader-error" ? "error" : "abort")));
          } else original.call(this, blob);
        };
        (window as unknown as { restoreReader: () => void }).restoreReader = () => { FileReader.prototype.readAsDataURL = original; };
      }, failure);
    }
    requests.length = 0;
    await page.getByTestId("design-export-run").click();
    await expectEmbedFailure(page, "image", "second.png");
    expect(requests).toContain("first.png");
    expect(requests).toContain("second.png");
    expect(downloads).toEqual([]);
    await expect(page.getByTestId("design-export-embed-images")).toBeChecked();
    fail = false;
    if (failure !== "network") await page.evaluate(() => (window as unknown as { restoreReader: () => void }).restoreReader());
    await page.getByTestId("design-export-run").click();
    await expect.poll(() => downloads.length).toBe(2);
    await expect(page.getByTestId("design-export-error")).toHaveCount(0);
    await expect(page.getByTestId("design-export-run")).toBeEnabled();
    await page.screenshot({ path: info.outputPath("retried-dialog.png") });
    await page.getByTestId("design-export-close").click();
    await expect(page.getByTestId("design-export-dialog")).toHaveCount(0);
  });
}

failureTest("font embedding succeeds, fails explicitly, and OFF never fetches @DESIGN-E02", async ({ page, server }, info) => {
  let failFont = false, fontRequests = 0;
  await page.route("**/api/v1/assets?path=*", async route => {
    const font = new URL(route.request().url()).searchParams.get("path") === "fixture.woff2";
    if (font) fontRequests++;
    await route.fulfill({ status: font && failFont ? 500 : 200,
      contentType: font ? "font/woff2" : "image/png", body: font ? Buffer.from("synthetic unused font") : fixturePng });
  });
  await openFailureExport(page, server);
  const downloads: string[] = [];
  page.on("download", download => downloads.push(download.suggestedFilename()));
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
  await expect.poll(() => downloads.length).toBe(2);
  const file = info.outputPath("font-embedded.svg");
  await download.saveAs(file);
  const svg = await readFile(file, "utf8");
  expect(svg).toContain("data:font/woff2;base64,");
  expect(svg).toContain("Unused fixture");
  expect((svg.match(/data:image\/png;base64,/g) ?? []).length).toBe(2); // node and paint
  failFont = true;
  downloads.length = 0;
  await page.getByTestId("design-export-run").click();
  await expectEmbedFailure(page, "font", "fixture.woff2");
  expect(downloads).toEqual([]);
  await page.getByTestId("design-export-embed-fonts").uncheck();
  fontRequests = 0;
  const [external] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
  await expect.poll(() => downloads.length).toBe(2);
  const offFile = info.outputPath("font-off.svg");
  await external.saveAs(offFile);
  expect(await readFile(offFile, "utf8")).not.toContain("@font-face");
  expect(fontRequests).toBe(0);
  await expect(page.getByTestId("design-export-error")).toHaveCount(0);
});

failureTest("busy ignores Escape; late-board HTTP failure saves nothing in SVG PNG PDF @DESIGN-E02", async ({ page, server }, info) => {
  let fail = false;
  let entered!: () => void, release!: () => void;
  let gate: Promise<void>;
  const requests: string[] = [];
  await page.route("**/api/v1/assets?path=*", async route => {
    const asset = new URL(route.request().url()).searchParams.get("path")!;
    requests.push(asset);
    if (fail && asset === "second.png") {
      entered();
      await gate;
      await route.fulfill({ status: 500 });
    } else await route.fulfill({ contentType: asset.endsWith(".png") ? "image/png" : "font/woff2",
      body: asset.endsWith(".png") ? fixturePng : Buffer.from("synthetic unused font") });
  });
  await openFailureExport(page, server);
  const downloads: string[] = [];
  page.on("download", download => downloads.push(download.suggestedFilename()));
  fail = true;
  for (const format of ["svg", "png", "pdf"]) {
    const reached = new Promise<void>(resolve => { entered = resolve; });
    gate = new Promise<void>(resolve => { release = resolve; });
    requests.length = 0;
    await page.getByTestId("design-export-format").selectOption(format);
    // Raster formats must embed images even when the checkbox is explicitly OFF.
    if (format !== "svg") await page.getByTestId("design-export-embed-images").uncheck();
    await page.getByTestId("design-export-run").click();
    await reached;
    await expect(page.getByTestId("design-export-error")).toHaveCount(0);
    await expect(page.getByTestId("design-export-run")).toBeDisabled();
    await expect(page.getByTestId("design-export-close")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("design-export-dialog")).toBeVisible();
    expect(requests).toContain("first.png");
    release();
    await expectEmbedFailure(page, "image", "second.png");
    expect(downloads).toEqual([]);
    await expect(page.getByTestId("design-export-format")).toHaveValue(format);
  }
  await page.screenshot({ path: info.outputPath("failure-dialog.png") });
  await page.getByTestId("design-export-close").click();
  await expect(page.getByTestId("design-export-dialog")).toHaveCount(0);
});
});

// PDF reads the TTF fonts again to register them with jsPDF; a failure there must be reported.
const pdfFontTest = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "pdf-font-canvas", { formatVersion: 1,
      fonts: [{ family: "PDF fixture", source: "local", weights: [400], path: "pdf.ttf" }] });
    await write("+boards/board", "DesignBoard", "board", { canvas: "pdf-font-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 200, height: 100, children: [
        { id: "label", type: "text", x: 10, y: 10, text: "PDF", fontFamily: "PDF fixture", fontSize: 16 }
      ] } });
    await use(project);
  }
});
pdfFontTest.describe("PDF font re-read", () => {
pdfFontTest.use({ plugins: ["design"], allowedErrors: async ({}, use) => { await use([
  /^Failed to load resource: the server responded with a status of 500 \(Internal Server Error\) \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/assets\?path=pdf\.ttf\)$/
]); } });
pdfFontTest("a failed PDF re-read of the TTF is reported and saves nothing @DESIGN-E02", async ({ page, server }) => {
  let requests = 0;
  await page.route("**/api/v1/assets?path=pdf.ttf", route => {
    requests++;
    return requests === 2 ? route.fulfill({ status: 500 }) : route.fulfill({ contentType: "font/ttf", body: Buffer.from("synthetic unused font") });
  });
  await page.goto(server);
  await openTreeRow(page, { name: /pdf-font-canvas/ });
  await expect(page.getByTestId("design-node-label")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.getByTestId("design-export-open").click();
  const downloads: string[] = [];
  page.on("download", download => downloads.push(download.suggestedFilename()));
  requests = 0;
  await page.getByTestId("design-export-format").selectOption("pdf");
  await page.getByTestId("design-export-run").click();
  const alert = page.getByTestId("design-export-error");
  await expect(alert).toHaveAttribute("role", "alert");
  await expect(alert).toContainText("Could not embed font: pdf.ttf");
  await expect(page.getByTestId("design-export-run")).toBeEnabled();
  expect(requests).toBe(2);
  expect(downloads).toEqual([]);
});

pdfFontTest("unchecking font embedding skips the PDF font read @DESIGN-E02", async ({ page, server }) => {
  let requests = 0;
  await page.route("**/api/v1/assets?path=pdf.ttf", route => {
    requests++;
    return route.fulfill({ contentType: "font/ttf", body: Buffer.from("synthetic unused font") });
  });
  await page.goto(server);
  await openTreeRow(page, { name: /pdf-font-canvas/ });
  await expect(page.getByTestId("design-node-label")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.getByTestId("design-export-open").click();
  await page.getByTestId("design-export-embed-fonts").uncheck();
  requests = 0;
  await page.getByTestId("design-export-format").selectOption("pdf");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
  expect(download.suggestedFilename()).toBe("board.pdf");
  expect(requests).toBe(0);
});
});
