import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { test as base, expect } from "../fixtures.js";
import type { Page } from "@playwright/test";
// @ts-expect-error The generator is plain JavaScript shared with other tools.
import { perfCanvas } from "../../tests/fixtures/design-perf/generate.mjs";

const test = base.extend({
  project: async ({ project }, use) => {
    for (const [file, document] of Object.entries(perfCanvas() as Record<string, unknown>)) {
      await mkdir(path.dirname(path.join(project.content, file)), { recursive: true });
      await writeFile(path.join(project.content, file), stringify(document));
    }
    await use(project);
  }
});
test.use({ plugins: ["design"] });
test.setTimeout(180_000);

const FRAME = 1000 / 60;
interface Stats { frames: number; mean: number; late: number; max: number }
/** Frame intervals (requestAnimationFrame) recorded in the page while `act` runs. */
async function frames(page: Page, act: () => Promise<void>): Promise<Stats> {
  await page.evaluate(() => {
    const state = { list: [] as number[], running: true, last: 0 };
    (window as unknown as { __frames: typeof state }).__frames = state;
    const tick = (time: number) => {
      if (state.last) state.list.push(time - state.last);
      state.last = time;
      if (state.running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await act();
  const list = await page.evaluate(() => {
    const state = (window as unknown as { __frames: { list: number[]; running: boolean } }).__frames;
    state.running = false;
    return state.list;
  });
  const mean = list.reduce((sum, value) => sum + value, 0) / (list.length || 1);
  return { frames: list.length, mean, late: list.filter(value => value > FRAME * 1.5).length / (list.length || 1), max: Math.max(0, ...list) };
}

/**
 * Main-thread time of one input, through the product's own handler: the same wheel event the
 * viewport listens to, then the style and layout it causes (forced right away). Paint and raster
 * are left out: without a GPU they are software and not what the budget is about.
 */
async function mainThread(page: Page, count: number, zoom: boolean): Promise<Stats> {
  const list = await page.evaluate(async ({ count, zoom }) => {
    const viewport = document.querySelector('[data-testid="design-viewport"]') as HTMLElement;
    const world = document.querySelector('[data-testid="design-board-stage"]') as HTMLElement;
    const host = document.querySelector('[data-testid="design-board-b20"]')!.shadowRoot!.querySelector('[data-node-id="c15-bg"]') as HTMLElement;
    const rect = viewport.getBoundingClientRect(), times: number[] = [];
    for (let i = 0; i < count; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const start = performance.now();
      viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2,
        deltaX: zoom ? 0 : i % 60 < 30 ? 12 : -12, deltaY: zoom ? (i < count / 2 ? -4 : 4) : 6, ctrlKey: zoom }));
      world.getBoundingClientRect(); host.getBoundingClientRect();
      times.push(performance.now() - start);
    }
    return times;
  }, { count, zoom });
  const mean = list.reduce((sum, value) => sum + value, 0) / (list.length || 1);
  return { frames: list.length, mean, late: list.filter(value => value > FRAME).length / (list.length || 1), max: Math.max(0, ...list) };
}

test("40 boards × 300 nodes: pan, zoom, drag, redraw and first display stay within their budgets @DESIGN-F03 @perf", async ({ page, server }, info) => {
  await page.addInitScript(() => { (window as unknown as { __vellymDesignTest: boolean }).__vellymDesignTest = true; });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  const software = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    const renderer = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "none";
    return { renderer, software: !gl || /swiftshader|llvmpipe|software/i.test(renderer) };
  });

  // First display: from opening the canvas until the last board has drawn its nodes.
  // Show the tree first, then time only the click on the canvas row (openTreeRow waits for the
  // network to be idle, and that wait is not display time).
  await page.waitForLoadState("networkidle");
  const back = page.getByTestId("workspace-back");
  if (await back.isVisible()) { await back.click(); await page.waitForLoadState("networkidle"); }
  const row = page.getByRole("treegrid").getByRole("row", { name: /perf-canvas/ }).first();
  await row.waitFor();
  await page.evaluate(() => { (window as unknown as { __start: number }).__start = performance.now(); });
  await row.click();
  const first = await (await page.waitForFunction(() => {
    const hosts = [...document.querySelectorAll('[data-testid^="design-board-b"]')];
    const done = hosts.length === 40 && hosts.every(host => (host.shadowRoot?.querySelectorAll("[data-node-id]").length ?? 0) >= 301);
    return done ? performance.now() - (window as unknown as { __start: number }).__start : false;
  }, undefined, { polling: "raf", timeout: 60_000 })).jsonValue() as number;

  const viewport = (await page.getByTestId("design-viewport").boundingBox())!;
  await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
  const pan = await frames(page, async () => { for (let i = 0; i < 180; i++) await page.mouse.wheel(i % 60 < 30 ? 12 : -12, 6); });
  await page.keyboard.down("Control");
  const zoom = await frames(page, async () => { for (let i = 0; i < 180; i++) await page.mouse.wheel(0, i < 90 ? -4 : 4); });
  await page.keyboard.up("Control");

  // Drag one rectangle (the real move: select, press, 120 moves, release).
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();
  const target = page.getByTestId("design-board-b0").getByTestId("design-node-c0");
  const box = (await target.boundingBox())!;
  const from = { x: box.x + 5, y: box.y + 5 };
  const drag = await frames(page, async () => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 120; i++) await page.mouse.move(from.x + i, from.y + i / 2);
    await page.mouse.up();
  });

  // Without a GPU: the main thread's share of a pan and a zoom (the product's handler, then layout).
  const panMain = software.software ? await mainThread(page, 180, false) : undefined;
  const zoomMain = software.software ? await mainThread(page, 180, true) : undefined;

  // Redraw: the shared style's colour changes; every board shows it. `main` stops at the
  // first moment the last board's node has the new colour (the main thread's work, before paint).
  // Five changes back and forth; the median counts.
  const redraws: { main: number; painted: number }[] = [];
  for (let round = 0; round < 5; round++) redraws.push(await page.evaluate(async round => {
    const colours = [["#3366cc", "#cc3366", "204, 51, 102"], ["#cc3366", "#3366cc", "51, 102, 204"]][round % 2]!;
    const start = performance.now();
    const design = (window as unknown as { __vellymDesign: { apply(operation: unknown): boolean } }).__vellymDesign;
    design.apply({ changes: [{ targetName: "perf-styles", field: "styles", before: { tile: { fills: [{ color: colours[0] }] } },
      after: { tile: { fills: [{ color: colours[1] }] } } }] });
    const last = () => document.querySelector('[data-testid="design-board-b39"]')?.shadowRoot?.querySelector('[data-node-id="c29-bg"]');
    const shown = () => { const element = last(); return !!element && getComputedStyle(element).backgroundImage.includes(colours[2]!); };
    let main: number | undefined;
    // React commits the store's change in a microtask or a task: check after each.
    for (let i = 0; i < 50 && main === undefined; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (shown()) main = performance.now() - start;
    }
    for (;;) {
      if (shown()) return { main: main ?? performance.now() - start, painted: performance.now() - start };
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (performance.now() - start > 10_000) return { main: Infinity, painted: Infinity };
    }
  }, round));
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const redraw = { main: median(redraws.map(item => item.main)), painted: median(redraws.map(item => item.painted)), rounds: redraws };

  /**
   * The budgets (requirements, non-functional): frame mean ≤ 1 frame, late ≤ 5%, max ≤ 50ms,
   * redraw ≤ 100ms, first display ≤ 1s. Without a GPU, pan and zoom are judged by their main-thread
   * time (each input's change and layout within one frame) and the redraw by its main-thread time.
   */
  const judged = (stats: Stats) => stats.mean <= FRAME + 0.5 && stats.late <= 0.05 && stats.max <= 50;
  const verdict = {
    firstDisplay: first <= 1000,
    pan: software.software ? judged(panMain!) && panMain!.max <= FRAME : judged(pan),
    zoom: software.software ? judged(zoomMain!) && zoomMain!.max <= FRAME : judged(zoom),
    drag: judged(drag),
    redraw: (software.software ? redraw.main : redraw.painted) <= 100
  };
  const result = { renderer: software.renderer, software: software.software,
    judgedBy: software.software ? "main-thread time for pan, zoom and redraw (no GPU)" : "frame times",
    firstDisplay: first, redraw, pan, zoom, drag, panMain, zoomMain, verdict };
  await writeFile(info.outputPath("design-perf.json"), JSON.stringify(result, null, 2));
  await info.attach("design-perf.json", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  console.log(JSON.stringify(result));
  expect(verdict).toEqual({ firstDisplay: true, pan: true, zoom: true, drag: true, redraw: true });
});
