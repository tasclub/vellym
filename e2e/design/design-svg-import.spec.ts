import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import type { Page } from "@playwright/test";
import { test as base, expect, openTreeRow } from "../fixtures.js";

// SVG becomes shapes on the canvas (a frame of paths), never an uploaded file.
const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    await write("canvas", "DesignCanvas", "svg-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "svg-canvas", x: 40, y: 40, root: {
      id: "root", type: "frame", width: 600, height: 400, fills: [{ color: "#ffffff" }], children: [
        { id: "card", type: "frame", name: "Card", x: 300, y: 40, width: 240, height: 200, fills: [{ color: "#eeeeee" }], children: [] }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Node = Record<string, unknown> & { id: string; type: string; children?: Node[] };
const root = async (content: string) => parse(await readFile(path.join(content, "design/+boards/board.yaml"), "utf8")).spec.root as Node;
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
// A 16-unit icon drawn at 32px: a group moved by a transform, a round-capped stroke, a rectangle,
// a circle, and an evenodd ring.
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 16 16" fill="none">
  <g transform="translate(2 2)"><path id="tick" d="M0 6L4 10L12 2" stroke="#336699" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></g>
  <rect x="1" y="12" width="6" height="3" fill="#cc3333"/>
  <circle cx="12" cy="13" r="2" fill="currentColor"/>
  <path d="M8 0h4v4h-4z M9 1h2v2h-2z" fill-rule="evenodd" fill="#00aa00"/>
</svg>`;

async function open(page: Page, server: string) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const uploads: string[] = [];
  await page.route("**/api/v1/assets", route => { uploads.push(route.request().method()); return route.continue(); });
  await page.goto(server);
  await openTreeRow(page, { name: /svg-canvas/ });
  await expect(page.getByTestId("design-node-card")).toBeVisible();
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();
  return uploads;
}

test("an SVG from the image picker becomes a frame of paths, keeping shapes, colours and strokes @DESIGN-A02", async ({ page, server, project }) => {
  const uploads = await open(page, server);
  await page.getByTestId("design-board-label-board").click();
  await page.getByTestId("design-image-input").setInputFiles({ name: "check.svg", mimeType: "image/svg+xml", buffer: Buffer.from(ICON) });
  await settle(page);
  expect(uploads).toEqual([]);
  const frame = (await root(project.content)).children!.find(child => child.name === "check")!;
  expect(frame).toMatchObject({ type: "frame", width: 32, height: 32, fills: [] });
  const paths = frame.children!;
  expect(paths.map(item => item.type)).toEqual(["path", "path", "path", "path"]);
  const [tick, rect, circle, ring] = paths as Node[];
  // The group's move and the viewBox's doubling are in the coordinates; the stroke doubles too.
  expect(tick).toMatchObject({ name: "tick", x: 4, y: 8, width: 24, height: 16, fills: [], strokes: [{ color: "#336699" }], strokeWidth: 3, strokeCap: "round", strokeJoin: "round", strokeAlign: "center" });
  expect(rect).toMatchObject({ x: 2, y: 24, width: 12, height: 6, fills: [{ color: "#cc3333" }] });
  expect(circle).toMatchObject({ x: 20, y: 22, width: 8, height: 8, fills: [{ color: "#000000" }] });
  expect(ring).toMatchObject({ fillRule: "evenodd", fills: [{ color: "#00aa00" }], width: 8, height: 8 });
  for (const item of paths) expect(String(item.d)).toMatch(/^M/);
  // Drawn on the canvas, and selected.
  await expect(page.getByTestId(`design-node-${tick!.id}`)).toBeVisible();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", `board/${frame.id}`);
});

test("an SVG dropped on a frame goes into it; pasted SVG text too, leaving out what it cannot keep @DESIGN-A02", async ({ page, server, project }) => {
  const uploads = await open(page, server);
  const card = (await page.getByTestId("design-node-card").boundingBox())!;
  await page.evaluate(({ svg, x, y }) => {
    const data = new DataTransfer();
    data.items.add(new File([svg], "dropped.svg", { type: "image/svg+xml" }));
    const target = document.querySelector('[data-testid="design-viewport"]')!;
    for (const type of ["dragenter", "dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data }));
  }, { svg: ICON, x: card.x + card.width / 2, y: card.y + card.height / 2 });
  await settle(page);
  const inCard = (await root(project.content)).children!.find(child => child.id === "card")!.children!;
  expect(inCard).toHaveLength(1);
  // Centred on the drop point, in the card's coordinates.
  expect(inCard[0]).toMatchObject({ name: "dropped", x: 104, y: 84, width: 32, height: 32 });

  // Paste: into the selected frame (the card), with a text element left out and said so.
  await page.getByTestId("design-layer-card").click();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/card");
  await page.getByTestId("design-viewport").focus();
  await page.evaluate(svg => {
    const data = new DataTransfer();
    data.setData("text/plain", svg);
    document.querySelector('[data-testid="design-viewport"]')!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  }, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#123456"/><text>Hi</text></svg>`);
  await settle(page);
  const after = (await root(project.content)).children!.find(child => child.id === "card")!.children!;
  expect(after).toHaveLength(2);
  expect(after[1]).toMatchObject({ type: "frame", width: 10, height: 10, children: [{ type: "path", fills: [{ color: "#123456" }] }] });
  await expect(page.getByTestId("design-canvas")).toContainText("1 elements it cannot keep");
  expect(uploads).toEqual([]);
});

test("scripts in an SVG never run, and text that is not an SVG says so @DESIGN-A02", async ({ page, server, project }) => {
  await open(page, server);
  await page.getByTestId("design-board-label-board").click();
  const hostile = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="window.__svg=1">
    <script>window.__svg=2</script><foreignObject><img src="x" onerror="window.__svg=3"/></foreignObject>
    <rect width="10" height="10" fill="#000" onmouseover="window.__svg=4"/></svg>`;
  await page.getByTestId("design-image-input").setInputFiles({ name: "hostile.svg", mimeType: "image/svg+xml", buffer: Buffer.from(hostile) });
  await settle(page);
  const frame = (await root(project.content)).children!.find(child => child.name === "hostile")!;
  expect(frame.children).toHaveLength(1);
  expect(JSON.stringify(frame)).not.toMatch(/__svg|script/);
  await page.mouse.move(10, 10);
  expect(await page.evaluate(() => (window as unknown as { __svg?: number }).__svg)).toBeUndefined();
  // A broken file: nothing is added, and the reason shows.
  const before = (await root(project.content)).children!.length;
  await page.getByTestId("design-image-input").setInputFiles({ name: "broken.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg><path></svg") });
  await expect(page.getByTestId("design-canvas")).toContainText("Could not read the SVG");
  expect((await root(project.content)).children!.length).toBe(before);
});
