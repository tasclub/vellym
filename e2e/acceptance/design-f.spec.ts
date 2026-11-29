import { execFileSync } from "node:child_process";
import { readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { designTest as base, expect, openCanvas, readYaml, resource, settle, vellym } from "./design-project.js";
import { cliPath } from "../fixtures.js";

// DESIGN-F01・F02 (デザインキャンバス受入シナリオ「F. フォント・静的版・性能」).
// DESIGN-F03 (性能) is e2e/design/design-perf.spec.ts (`npm run test:e2e:perf`, on its own).

/** A stand-in for Google Fonts: the CSS API (one face per asked weight) and the WOFF2 files. */
async function fakeGoogle(): Promise<{ origin: string; server: Server }> {
  const font = Buffer.from("wOF2-test-font");
  let origin = "";
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/css2") {
      const weights = (url.searchParams.get("family") ?? "").split("@")[1]?.split(";") ?? ["400"];
      response.writeHead(200, { "Content-Type": "text/css" });
      response.end(weights.map(weight => `@font-face { font-family: 'Noto Sans JP'; font-weight: ${weight}; src: url(${origin}/w${weight}.woff2) format('woff2'); unicode-range: U+0000-00FF, U+3000-30FF; }`).join("\n"));
      return;
    }
    response.writeHead(200, { "Content-Type": "font/woff2", "Content-Length": font.length });
    response.end(request.method === "HEAD" ? undefined : font);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, server };
}
const test = base.extend<{ google: string }>({
  // The dev server starts after the project and inherits these variables.
  google: async ({}, use) => {
    const { origin, server } = await fakeGoogle();
    const before = [process.env.VELLYM_GOOGLE_FONTS_CSS_URL, process.env.VELLYM_GOOGLE_FONTS_FILE_URL];
    process.env.VELLYM_GOOGLE_FONTS_CSS_URL = `${origin}/css2`;
    process.env.VELLYM_GOOGLE_FONTS_FILE_URL = origin;
    try { await use(origin); } finally {
      if (before[0] === undefined) delete process.env.VELLYM_GOOGLE_FONTS_CSS_URL; else process.env.VELLYM_GOOGLE_FONTS_CSS_URL = before[0];
      if (before[1] === undefined) delete process.env.VELLYM_GOOGLE_FONTS_FILE_URL; else process.env.VELLYM_GOOGLE_FONTS_FILE_URL = before[1];
      server.close();
    }
  },
  project: async ({ project, google: _google }, use) => { await use(project); }
});
async function files(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]))).flat();
}

const start = { "design/canvas.yaml": resource("DesignCanvas", "fonts", { formatVersion: 1 }),
  "design/+boards/home.yaml": resource("DesignBoard", "home", { canvas: "fonts", x: 40, y: 40, startingPoint: true,
    root: { id: "root", type: "frame", width: 300, height: 160, fills: [{ color: "#ffffff" }], children: [
      { id: "label", type: "text", x: 20, y: 20, text: "こんにちは", fontSize: 20, fontFamily: "Noto Sans JP" },
      { id: "card", type: "rectangle", x: 20, y: 80, width: 100, height: 40, fills: [{ color: "#1a73e8" }] }] } }) };

test.describe("DESIGN-F01", () => {
  test.use({ files: start,
    // The deleted font file's 404 is what the last step is about.
    allowedErrors: [/status of 404 \(Not Found\) \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/assets\?path=fonts%2F/] });
  test("Noto Sans JP 400 and 700 and an own WOFF2, saved with licences; no outside requests; a missing file is marked @DESIGN-F01", async ({ page, server, project, google }) => {
    await openCanvas(page, server, /fonts/);
    const canvas = async () => (await readYaml(path.join(project.content, "design/canvas.yaml"))).spec;
    await page.getByTestId("design-fonts-open").click();
    const search = page.getByTestId("design-fonts-search");
    await search.fill("Noto Sans JP"); await search.press("Enter");
    await page.getByTestId("design-font-Noto Sans JP").click();
    await page.getByTestId("design-font-weight-400").check();
    await page.getByTestId("design-font-weight-700").check();
    // The total size before adding.
    await page.getByTestId("design-font-size").click();
    await expect(page.getByTestId("design-font-bytes")).toContainText(/\d/);
    await page.getByTestId("design-font-add").click();
    await expect(page.getByTestId("design-font-saved-Noto Sans JP")).toBeVisible();
    await page.getByTestId("design-font-file").setInputFiles({ name: "brand.woff2", mimeType: "font/woff2", buffer: Buffer.from("wOF2-own-font") });
    const family = page.getByTestId("design-font-family");
    await family.fill("Brand Sans"); await family.press("Enter");
    await page.getByTestId("design-font-upload").click();
    await expect(page.getByTestId("design-font-saved-Brand Sans")).toBeVisible();
    await settle(page);
    await page.getByTestId("design-fonts-close").click();

    // Recorded in the canvas; the files and the licence text under assets/fonts/.
    await expect.poll(async () => (await canvas()).fonts?.map((font: { family: string; source: string; weights: number[] }) => [font.family, font.source, font.weights]))
      .toEqual([["Noto Sans JP", "google", [400]], ["Noto Sans JP", "google", [700]], ["Brand Sans", "local", [400]]]);
    const saved = (await files(project.root)).filter(file => /[/\\]assets[/\\]fonts[/\\]/.test(file));
    for (const font of (await canvas()).fonts as { path: string }[])
      expect(saved.some(file => file.endsWith(font.path.split("/").join(path.sep))), font.path).toBe(true);
    const texts = await Promise.all(saved.filter(file => file.endsWith(".txt")).map(file => readFile(file, "utf8")));
    expect(texts.some(text => text.includes("SIL OPEN FONT LICENSE"))).toBe(true);

    // Viewing asks nothing of anyone else.
    const outside: string[] = [];
    page.on("request", request => { if (!request.url().startsWith(server) && !request.url().startsWith("data:")) outside.push(request.url()); });
    await page.reload();
    await expect(page.getByTestId("design-board-home").getByTestId("design-node-label")).toHaveCSS("font-family", /Noto Sans JP/);
    await page.waitForLoadState("networkidle");
    expect(outside, `outside requests (Google stand-in: ${google})`).toEqual([]);

    // A missing file: the board says so, and validate warns.
    const missing = ((await canvas()).fonts as { path: string }[])[0]!.path;
    await rm(saved.find(file => file.endsWith(missing.split("/").join(path.sep)))!);
    await page.reload();
    await expect(page.getByTestId("design-board-font-missing-home")).toBeVisible();
    const check = vellym(project.root, "validate");
    expect(check.output).toContain("DESIGN_FONT_FILE_MISSING");
  });
});

test.describe("DESIGN-F02", () => {
  test.use({ files: { ...start, "design/+boards/home.yaml": resource("DesignBoard", "home", { canvas: "fonts", x: 40, y: 40, startingPoint: true,
    implementedBy: ["src/pages/Home.tsx"],
    root: { id: "root", type: "frame", width: 300, height: 160, fills: [{ color: "#ffffff" }], children: [
      { id: "card", type: "rectangle", x: 20, y: 80, width: 100, height: 40, fills: [{ color: "#1a73e8" }],
        reactions: [{ trigger: "click", action: "navigate", destination: "next", transition: { type: "instant" } }] }] } }),
    "design/+boards/next.yaml": resource("DesignBoard", "next", { canvas: "fonts", x: 400, y: 40,
      root: { id: "root", type: "frame", width: 300, height: 160, fills: [{ color: "#ffeecc" }], children: [] } }) } });
  test("the static build shows the canvas, the presentation and the code, without editing @DESIGN-F02", async ({ page, project, staticServer }) => {
    test.setTimeout(150_000);
    execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { cwd: project.root, timeout: 90_000 });
    const candidates = [path.join(project.root, "docs", "dist"), path.join(project.root, "dist")];
    let root = "";
    for (const candidate of candidates) if ((await readdir(candidate).catch(() => [])).length) { root = candidate; break; }
    const [build] = await readdir(root);
    const origin = await staticServer(path.join(root, build!), "/site");
    await openCanvas(page, `${origin}/site/`, /fonts/);

    // The canvas, without the editing controls.
    await expect(page.getByTestId("design-board-home").getByTestId("design-node-card")).toBeVisible();
    for (const id of ["design-add-board", "design-tool-rectangle", "design-tool-frame", "design-tool-pen"]) await expect(page.getByTestId(id)).toHaveCount(0);
    // The code: what a node is made of.
    const card = (await page.getByTestId("design-board-home").getByTestId("design-node-card").boundingBox())!;
    await page.mouse.click(card.x + 5, card.y + 5);
    await page.getByTestId("design-tab-code").click();
    await expect(page.getByTestId("design-code-css")).toContainText(".card {");
    // The implementation files are shown, not edited.
    await page.getByTestId("design-viewport").focus();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("design-implemented-copy-src/pages/Home.tsx")).toBeVisible();
    await expect(page.getByTestId("design-implemented-add-home")).toHaveCount(0);
    await expect(page.getByTestId("design-implemented-remove-src/pages/Home.tsx")).toHaveCount(0);
    // Exporting works from the static build.
    await page.getByTestId("design-export-open").click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("design-export-run").click()]);
    expect(download.suggestedFilename()).toBe("home.svg");
    await page.getByTestId("design-export-close").click();
    // The presentation plays.
    await page.getByTestId("design-present").click();
    const show = page.getByTestId("design-presentation");
    await show.getByTestId("design-node-card").click();
    await expect(show.getByTestId("design-board-next")).toBeVisible();
    await show.getByTestId("design-presentation-close").click();
  });
});
