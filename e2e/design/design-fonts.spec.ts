import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect } from "../fixtures.js";
import type { Page } from "@playwright/test";

/** A stand-in for Google Fonts: the CSS API (two unicode ranges) and the WOFF2 files. */
async function fakeGoogle(): Promise<{ origin: string; server: Server }> {
  const font = Buffer.from("wOF2-test-font");
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/css2") {
      response.writeHead(200, { "Content-Type": "text/css" });
      response.end([0, 1].map(i => `@font-face { font-family: 'Noto Sans JP'; font-weight: 400; src: url(${origin}/f${i}.woff2) format('woff2'); unicode-range: ${i ? "U+3000-30FF" : "U+0000-00FF"}; }`).join("\n"));
      return;
    }
    response.writeHead(200, { "Content-Type": "font/woff2", "Content-Length": font.length });
    response.end(request.method === "HEAD" ? undefined : font);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const origin = `http://127.0.0.1:${address.port}`;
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
  project: async ({ project, google: _google }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "fonts-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "fonts-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 300, height: 160, fills: [{ color: "#ffffff" }], children: [
        { id: "label", type: "text", x: 20, y: 20, text: "こんにちは", fontSize: 20 }] } });
    await use(project);
  }
});
// The deleted font file's 404 is what the last step is about.
test.use({ plugins: ["design"], allowedErrors: [/status of 404 \(Not Found\) \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/assets\?path=fonts%2F/] });

const canvas = async (content: string) => parse(await readFile(path.join(content, "design/canvas.yaml"), "utf8")).spec;
const label = async (content: string) => parse(await readFile(path.join(content, "design/+boards/board.yaml"), "utf8")).spec.root.children[0];
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function open(page: Page, server: string) {
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /fonts-canvas/ }).click();
  await expect(page.getByTestId("design-node-label")).toBeVisible();
}

test("Google and own fonts are added, used, and a missing file is marked @DESIGN-F01", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await open(page, server);
  await page.getByTestId("design-fonts-open").click();
  await expect(page.getByTestId("design-fonts-external")).toContainText("fonts.googleapis.com");

  // Japanese fonts named "Noto Sans JP": weight 400, its size first, then added (split by range).
  await page.getByTestId("design-fonts-japanese").check();
  const search = page.getByTestId("design-fonts-search");
  await search.fill("Noto Sans JP"); await search.press("Enter");
  await page.getByTestId("design-font-Noto Sans JP").click();
  await page.getByTestId("design-font-weight-400").check();
  await page.getByTestId("design-font-size").click();
  await expect(page.getByTestId("design-font-bytes")).toContainText("KB");
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  await page.getByTestId("design-font-add").click();
  await expect(page.getByTestId("design-font-saved-Noto Sans JP")).toBeVisible();
  await settle(page);
  await expect.poll(async () => (await canvas(project.content)).fonts?.map((font: Record<string, unknown>) => [font.family, font.source, font.weights, font.unicodeRange]))
    .toEqual([["Noto Sans JP", "google", [400], "U+0000-00FF"], ["Noto Sans JP", "google", [400], "U+3000-30FF"]]);

  // A font file of one's own.
  await page.getByTestId("design-font-file").setInputFiles({ name: "brand.woff2", mimeType: "font/woff2", buffer: Buffer.from("wOF2-own-font") });
  const family = page.getByTestId("design-font-family");
  await family.fill("Brand Sans"); await family.press("Enter");
  await page.getByTestId("design-font-local-weight").selectOption("700");
  await page.getByTestId("design-font-upload").click();
  await expect(page.getByTestId("design-font-saved-Brand Sans")).toBeVisible();
  await settle(page);
  await expect.poll(async () => (await canvas(project.content)).fonts?.at(-1)).toMatchObject({ family: "Brand Sans", source: "local", weights: [700] });
  await page.getByTestId("design-fonts-close").click();

  // Used by the text: the board's @font-face carries the ranges.
  const box = (await page.getByTestId("design-node-label").boundingBox())!;
  await page.mouse.click(box.x + 5, box.y + 5);
  const familyField = page.getByTestId("design-field-font-family");
  await familyField.fill("Noto Sans JP"); await familyField.press("Enter");
  await settle(page);
  await expect.poll(async () => (await label(project.content)).fontFamily).toBe("Noto Sans JP");
  await expect(page.getByTestId("design-node-label")).toHaveCSS("font-family", /Noto Sans JP/);
  expect(await page.getByTestId("design-board-board").evaluate((host: Element) => host.shadowRoot!.innerHTML)).toContain("unicode-range:U+3000-30FF");

  // A missing file: the board and the text section say so (the text falls back).
  const first = (await canvas(project.content)).fonts[0].path as string;
  await rm(path.join(project.root, "assets", first));
  await open(page, server);
  await expect(page.getByTestId("design-board-font-missing-board")).toBeVisible();
  const again = (await page.getByTestId("design-node-label").boundingBox())!;
  await page.mouse.click(again.x + 5, again.y + 5);
  await expect(page.getByTestId("design-text-font-missing")).toContainText("Noto Sans JP");
});
