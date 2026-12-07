import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { parse, stringify } from "yaml";
import { cliPath, test as base, expect, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, title: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title }, spec
      }));
    await write("canvas", "DesignCanvas", "canvas", "Navigation canvas", {
      formatVersion: 1, pages: [{ id: "main", title: "Main page" }, { id: "second", title: "Second page" }, { id: "empty", title: "Empty page" }],
      notes: [{ page: "main", x: 20, y: 290, text: "Main annotation", kind: "title" },
        { page: "main", x: 350, y: 290, text: "<script>plain text</script>", kind: "sticky" },
        { page: "second", x: 20, y: 290, text: "Second annotation", kind: "sticky" }]
    });
    await write("empty", "DesignCanvas", "empty-canvas", "Empty canvas", { formatVersion: 1 });
    for (const [name, page, x, y, color] of [
      ["first-board", "main", -20, 10, "#ffffff"], ["far-board", "main", 2400, 1600, "#ffffff"],
      ["second-board", "second", 40, 20, "#dbeafe"]
    ] as const) {
      await write(`+boards/${name}`, "DesignBoard", name, name, {
        canvas: "canvas", page, x, y, root: { id: "root", type: "frame", width: 240, height: 160,
          fills: [{ color }], children: [{ id: "caption", type: "text", x: 12, y: 12, text: name, fontSize: 16 }] }
      });
    }
    await use(project);
  }
});
test.use({ plugins: ["design"] });

test.describe("canvas creation", () => {
  test.use({
    project: async ({ project }, use) => {
      const config = parse(await readFile(project.config, "utf8"));
      config.ui.language = "ja";
      config.i18n.defaultLocale = "ja";
      await writeFile(project.config, stringify(config));
      await use(project);
    }
  });

  test("Japanese canvases in the chosen folder, saved on creation with immediate boards @DESIGN-A01", async ({ page, server, project }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(server);
    const title = "画面の設計";
    const openDialog = async () => {
      await page.getByRole("button", { name: "新規作成", exact: true }).click();
      // The menu names what is made (a noun), beside the ticket tracker.
      await page.getByRole("menuitem", { name: "デザインキャンバス", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "デザインキャンバスを作成" });
      await expect(dialog.getByLabel("作成先")).toHaveValue("");
      return dialog;
    };
    const create = async (fileName?: string) => {
      const dialog = await openDialog();
      await dialog.getByRole("textbox", { name: "名前 必須", exact: true }).fill(title);
      if (fileName) await dialog.getByRole("textbox", { name: "ファイル名", exact: true }).fill(fileName);
      await dialog.getByRole("button", { name: "作成", exact: true }).click();
      // Saved at once: no draft to save, and boards can be added straight away.
      await expect(page.getByTestId("design-add-board")).toBeVisible();
      await expect(page.getByTestId("document-save")).toHaveCount(0);
      await expect(page.getByRole("group", { name: "書式", exact: true })).toHaveCount(0);
      await expect(page.locator('[contenteditable="true"]')).toHaveCount(0);
    };
    // Select a root document so the canvas is created at the content root.
    await openTreeRow(page, { name: /Fixture topic/ });
    // Cancelling makes no file.
    const before = await readdir(project.content);
    const cancelled = await openDialog();
    await cancelled.getByRole("textbox", { name: "名前 必須", exact: true }).fill(title);
    await cancelled.getByRole("button", { name: "キャンセル", exact: true }).click();
    await expect(cancelled).toHaveCount(0);
    expect(await readdir(project.content)).toEqual(before);
    await create();
    // The canvas sits directly in the chosen folder (the content root): no folder of its own.
    const folder = project.content;
    const canvasesIn = async () => (await Promise.all((await readdir(folder)).filter(file => file.endsWith(".yaml"))
      .map(async file => parse(await readFile(path.join(folder, file), "utf8"))))).filter(item => item.kind === "DesignCanvas");
    expect(await readdir(folder)).not.toContain(title);
    const [canvas, ...others] = await canvasesIn();
    expect(others).toHaveLength(0);
    expect(canvas.metadata.title).toBe(title);
    expect(canvas.metadata.name).toMatch(/^design-canvas-/);
    // Saved, the canvas opens as a workspace (its title in the bar).
    await expect(page.getByTestId("plugin-workspace")).toBeVisible();
    await expect(page.getByRole("heading", { name: title, exact: true })).toHaveCount(1);
    const canvasBox = (await page.getByTestId("design-canvas").boundingBox())!;
    const workspaceBox = (await page.locator(".browse-workspace").boundingBox())!;
    expect(canvasBox.width).toBeGreaterThanOrEqual(800);
    expect(workspaceBox.width - canvasBox.width).toBeLessThan(180);
    expect((await page.getByTestId("design-viewport").boundingBox())!.height).toBeGreaterThanOrEqual(480);
    const url = page.url();
    for (let number = 1; number <= 2; number++) {
      await page.getByTestId("design-add-board").click();
      await expect(page.getByRole("button", { name: `ボード ${number}`, exact: true })).toBeVisible();
      await expect(page.getByTestId("design-add-board")).toBeEnabled();
      expect(page.url()).toBe(url);
      await expect(page.getByTestId("document-save")).toHaveCount(0);
    }
    const boardFiles = (await readdir(path.join(folder, "+boards"))).filter(file => file.endsWith(".yaml"));
    expect(boardFiles).toHaveLength(2);
    const boards = await Promise.all(boardFiles.map(async file =>
      parse(await readFile(path.join(folder, "+boards", file), "utf8"))));
    expect(boards.map(board => board.metadata.title).sort()).toEqual(["ボード 1", "ボード 2"]);
    expect(boards.every(board => board.spec.canvas === canvas.metadata.name)).toBe(true);
    expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
    await page.getByTestId("design-hand").click();
    await expect(page.getByTestId("design-hand")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("design-hand")).not.toHaveCSS("background-color",
      await page.getByTestId("design-zoom-trigger").evaluate(element => getComputedStyle(element).backgroundColor));
    await page.screenshot({ path: testInfo.outputPath("full-canvas.png") });
    await page.reload();
    await expect(page.getByRole("button", { name: /^ボード [12]$/ })).toHaveCount(2);
    // Back (opened by its address: its folder, the content root): the canvas is a root document.
    await page.getByTestId("workspace-back").click();
    const tree = page.getByRole("treegrid").first();
    await expect(tree.getByRole("row", { name: title, exact: true })).toHaveAttribute("aria-level", "1");
    await expect(tree.getByRole("button", { name: new RegExp(`^(フォルダ|Open).*${title}`) })).toHaveCount(0);
    // A second canvas in the same folder sits beside it, and the boards stay with their canvas.
    await create("画面の設計-2");
    const both = await canvasesIn();
    expect(both.map(item => item.metadata.title)).toEqual([title, title]);
    expect(new Set(both.map(item => item.metadata.name)).size).toBe(2);
    expect((await readdir(path.join(folder, "+boards"))).filter(file => file.endsWith(".yaml"))).toHaveLength(2);
  });
});

async function openCanvas(page: Page, origin: string) {
  await page.goto(origin);
  await openTreeRow(page, { name: /Navigation canvas/ });
  await expect(page.getByTestId("design-board-first-board").getByTestId("design-node-caption")).toHaveText("first-board");
}
async function view(page: Page) {
  return page.getByTestId("design-board-stage").evaluate(element => {
    const matrix = new DOMMatrix((element as HTMLElement).style.transform);
    return { x: matrix.e, y: matrix.f, scale: matrix.a };
  });
}

test("wheel, cursor-centered zoom, hand and space drag only transform the world @DESIGN-A01", async ({ page, server }) => {
  await openCanvas(page, server);
  const viewport = page.getByTestId("design-viewport");
  const box = (await viewport.boundingBox())!;
  const px = Math.round(box.x + 180), py = Math.round(box.y + 160);
  const localX = px - box.x, localY = py - box.y;
  const start = await view(page);
  await page.getByTestId("design-board-first-board").evaluate(element => {
    (window as unknown as { boardMutations: number }).boardMutations = 0;
    new MutationObserver(records => {
      (window as unknown as { boardMutations: number }).boardMutations += records.length;
    }).observe(element.shadowRoot!, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  await page.mouse.move(px, py);
  await page.mouse.wheel(25, 45);
  await expect.poll(() => view(page)).toEqual({ ...start, x: start.x - 25, y: start.y - 45 });
  for (const modifier of ["Control", "Meta"] as const) {
    const before = await view(page);
    await page.keyboard.down(modifier);
    await page.mouse.wheel(0, -25);
    await page.keyboard.up(modifier);
    await expect.poll(async () => (await view(page)).scale).toBeGreaterThan(before.scale);
    const after = await view(page);
    // Chromium serializes CSS transform numbers with limited precision (< 0.01px here).
    expect((localX - before.x) / before.scale).toBeCloseTo((localX - after.x) / after.scale, 2);
    expect((localY - before.y) / before.scale).toBeCloseTo((localY - after.y) / after.scale, 2);
  }
  await page.getByTestId("design-hand").click();
  const beforeDrag = await view(page);
  await page.mouse.move(px, py);
  await page.mouse.down();
  await page.mouse.move(px + 45, py + 30, { steps: 4 });
  await page.mouse.up();
  const afterDrag = await view(page);
  expect(afterDrag.x).toBeCloseTo(beforeDrag.x + 45, 2);
  expect(afterDrag.y).toBeCloseTo(beforeDrag.y + 30, 2);
  expect(afterDrag.scale).toBe(beforeDrag.scale);
  await page.getByTestId("design-hand").click();
  await viewport.focus();
  await page.keyboard.down("Space");
  const beforeSpace = await view(page);
  await page.mouse.move(px, py);
  await page.mouse.down();
  await page.mouse.move(px - 30, py - 20);
  await page.mouse.up();
  await page.keyboard.up("Space");
  const afterSpace = await view(page);
  expect(afterSpace.x).toBeCloseTo(beforeSpace.x - 30, 2);
  expect(afterSpace.y).toBeCloseTo(beforeSpace.y - 20, 2);
  expect(afterSpace.scale).toBe(beforeSpace.scale);
  expect(await page.evaluate(() => (window as unknown as { boardMutations: number }).boardMutations)).toBe(0);
  await page.keyboard.press("h");
  await expect(page.getByTestId("design-hand")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("v");
  await expect(page.getByTestId("design-hand")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Shift+Digit0");
  expect((await view(page)).scale).toBe(1);
  await expect(page.getByTestId("design-zoom")).toHaveText("100%");
});

test("ctrl-wheel zoom is gradual, bounded per event and cursor-centered @DESIGN-A01", async ({ page, server }) => {
  await openCanvas(page, server);
  const viewport = page.getByTestId("design-viewport");
  const box = (await viewport.boundingBox())!;
  const px = Math.round(box.x + 180), py = Math.round(box.y + 160);
  const localX = px - box.x, localY = py - box.y;
  const worldPoint = (v: { x: number; y: number; scale: number }) => ({
    x: (localX - v.x) / v.scale,
    y: (localY - v.y) / v.scale,
  });
  await page.mouse.move(px, py);

  const start = await view(page);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await view(page)).scale).toBeGreaterThan(start.scale);
  const afterTick = await view(page);
  expect(afterTick.scale).toBeGreaterThanOrEqual(1.1);
  expect(afterTick.scale).toBeLessThan(1.25);
  await expect(page.getByTestId("design-zoom")).toHaveText(/^(11\d|12[0-5])%$/);
  expect(worldPoint(afterTick).x).toBeCloseTo(worldPoint(start).x, 2);
  expect(worldPoint(afterTick).y).toBeCloseTo(worldPoint(start).y, 2);

  let before = afterTick;
  await page.keyboard.down("Control");
  for (let index = 0; index < 10; index += 1) {
    await page.mouse.wheel(0, -5);
    await expect.poll(async () => (await view(page)).scale).toBeGreaterThan(before.scale);
    const after = await view(page);
    expect(after.scale - before.scale).toBeLessThan(0.05);
    before = after;
  }
  await page.keyboard.up("Control");

  for (const deltaMode of [1, 2]) {
    const previous = await view(page);
    await viewport.evaluate((element, { clientX, clientY, mode }) => {
      element.dispatchEvent(new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        clientX,
        clientY,
        deltaY: -100,
        deltaMode: mode,
      }));
    }, { clientX: px, clientY: py, mode: deltaMode });
    await expect.poll(async () => (await view(page)).scale).toBeGreaterThan(previous.scale);
    const after = await view(page);
    expect(after.scale / previous.scale).toBeCloseTo(Math.exp(0.2), 5);
    expect(worldPoint(after).x).toBeCloseTo(worldPoint(previous).x, 2);
    expect(worldPoint(after).y).toBeCloseTo(worldPoint(previous).y, 2);
  }
});

test("zoom menu maintains the viewport center and supports keyboard navigation @DESIGN-A01", async ({ page, server }) => {
  await openCanvas(page, server);
  const trigger = page.getByTestId("design-zoom-trigger"), viewport = page.getByTestId("design-viewport");
  const size = await viewport.evaluate(el => ({ width: el.clientWidth, height: el.clientHeight }));
  const center = (v: { x: number; y: number; scale: number }) => ({ x: (size.width / 2 - v.x) / v.scale, y: (size.height / 2 - v.y) / v.scale });
  const initial = center(await view(page));
  for (const percent of [25, 100, 400]) {
    await trigger.click();
    await page.getByRole("menuitem", { name: `${percent}%`, exact: true }).click();
    const current = await view(page), point = center(current);
    expect(current.scale).toBe(percent / 100);
    expect(point.x).toBeCloseTo(initial.x, 2);
    expect(point.y).toBeCloseTo(initial.y, 2);
    await expect(page.getByTestId("design-zoom")).toHaveText(`${percent}%`);
    await expect(page.getByTestId("design-board-stage")).toHaveAttribute("data-design-scale", String(percent / 100));
  }
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("design-zoom-selection")).toBeDisabled();
  await page.keyboard.press("End");
  await expect(page.getByTestId("design-zoom-fit")).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  expect((await view(page)).scale).toBe(4);
  await trigger.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  expect((await view(page)).scale).toBe(3);
  await trigger.press("Enter");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  await page.getByRole("menuitem", { name: "5%", exact: true }).click();
  await trigger.click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  expect((await view(page)).scale).toBeCloseTo(0.05);
  const rect = (await viewport.boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -25);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await view(page)).scale).toBeGreaterThan(0.05);
  await expect(page.getByTestId("design-zoom")).toHaveText(`${Math.round((await view(page)).scale * 100)}%`);
  await trigger.click();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("design-zoom-fit")).toBeFocused();
  await page.keyboard.press("Escape");
});

test("fit all, board labels, selection, annotations and offscreen boards @DESIGN-A01", async ({ page, server }, testInfo) => {
  await openCanvas(page, server);
  const viewport = page.getByTestId("design-viewport");
  await expect(page.getByTestId("design-board-far-board")).toHaveCSS("content-visibility", "auto");
  await expect(page.getByTestId("design-board-far-board")).toHaveCSS("contain-intrinsic-size", /(?:auto )?240px (?:auto )?160px/);
  await expect(page.getByTestId("design-note")).toHaveCount(2);
  await expect(page.getByTestId("design-note").nth(1)).toHaveText("<script>plain text</script>");
  await viewport.focus();
  await page.keyboard.press("Shift+Digit1");
  const all = await view(page);
  expect(all.scale).toBeLessThan(1);
  const viewportBox = (await viewport.boundingBox())!;
  for (const id of ["first-board", "far-board"]) {
    const boardBox = (await page.getByTestId(`design-board-${id}`).boundingBox())!;
    expect(boardBox.x).toBeGreaterThanOrEqual(viewportBox.x);
    expect(boardBox.y).toBeGreaterThanOrEqual(viewportBox.y);
    expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(viewportBox.x + viewportBox.width);
    expect(boardBox.y + boardBox.height).toBeLessThanOrEqual(viewportBox.y + viewportBox.height);
  }
  await page.getByTestId("design-board-label-first-board").click();
  await page.keyboard.press("Shift+Digit2");
  expect((await view(page)).scale).toBeGreaterThan(all.scale);
  await expect(page.getByTestId("design-board-label-first-board")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("design-board-first-board").getByTestId("design-node-root")).toHaveCSS("background-image", /255|fff/);
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  const screenshot = testInfo.outputPath("canvas.png");
  await page.getByTestId("design-canvas").screenshot({ path: screenshot });
  await testInfo.attach("canvas", { path: screenshot, contentType: "image/png" });
});

test("touch pinch keeps the midpoint anchored @DESIGN-A01", async ({ page, server }) => {
  await openCanvas(page, server);
  const box = (await page.getByTestId("design-viewport").boundingBox())!;
  const client = await page.context().newCDPSession(page);
  const x = Math.round(box.x + 240), y = Math.round(box.y + 200);
  const before = await view(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart",
    touchPoints: [{ x: x - 40, y, id: 1 }, { x: x + 40, y, id: 2 }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchMove",
    touchPoints: [{ x: x - 80, y, id: 1 }, { x: x + 80, y, id: 2 }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const after = await view(page);
  expect(after.scale).toBeCloseTo(before.scale * 2, 3);
  expect((x - box.x - before.x) / before.scale).toBeCloseTo((x - box.x - after.x) / after.scale, 3);
  expect((y - box.y - before.y) / before.scale).toBeCloseTo((y - box.y - after.y) / after.scale, 3);
  await client.detach();
});

test("page tabs work with mouse and keyboard, including an empty page and canvas @DESIGN-A01", async ({ page, server }) => {
  await openCanvas(page, server);
  await page.getByTestId("design-page-second").click();
  await expect(page.getByTestId("design-board-first-board")).toHaveCount(0);
  await expect(page.getByTestId("design-board-second-board")).toBeVisible();
  await expect(page.getByTestId("design-note")).toHaveText("Second annotation");
  await page.getByTestId("design-page-second").press("ArrowDown");
  await expect(page.getByTestId("design-page-empty")).toBeFocused();
  await expect(page.getByTestId("design-empty")).toBeVisible();
  await expect(page.getByTestId("design-board-second-board")).toHaveCount(0);
  await page.getByTestId("design-page-empty").press("Home");
  await expect(page.getByTestId("design-board-first-board")).toBeVisible();
  await openTreeRow(page, { name: /Empty canvas/ });
  await expect(page.getByTestId("design-empty")).toBeVisible();
  await expect(page.getByTestId("design-pages")).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
});

test("static build preserves boards, notes and navigation without editing @DESIGN-F01", async ({ page, project, staticServer }) => {
  test.setTimeout(120_000);
  execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { timeout: 90_000 });
  const [build] = await readdir(path.join(project.root, "dist"));
  const origin = await staticServer(path.join(project.root, "dist", build!), "/site");
  await openCanvas(page, `${origin}/site/`);
  await expect(page.getByTestId("design-add-board")).toHaveCount(0);
  await expect(page.getByTestId("design-board-first-board").getByTestId("design-node-root")).toHaveCSS("width", "240px");
  await expect(page.getByTestId("design-note")).toHaveCount(2);
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-fit").click();
  expect((await view(page)).scale).toBeLessThan(1);
  await page.getByTestId("design-page-second").click();
  await expect(page.getByTestId("design-board-second-board").getByTestId("design-node-caption")).toHaveText("second-board");
  await expect(page.getByTestId("design-note")).toHaveText("Second annotation");
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  await page.getByTestId("design-page-empty").click();
  await expect(page.getByTestId("design-empty")).toHaveText("There are no boards on this page.");
});

test.describe("New board", () => {
// The failed creation's 500 is what the last part is about.
test.use({ allowedErrors: [/status of 500 \(Internal Server Error\) \(http:\/\/127\.0\.0\.1:\d+\/api\/v1\/plugins\/resources\)/] });
test("a board from New board is selected and brought into view, once, whatever arrives first @DESIGN-A01", async ({ page, server }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCanvas(page, server);
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();
  const area = (await page.getByTestId("design-viewport").boundingBox())!;
  const inView = async (name: string) => {
    for (const id of [`design-board-label-${name}`, `design-board-${name}`]) {
      const b = (await page.getByTestId(id).boundingBox())!;
      if (b.x < area.x - 1 || b.y < area.y - 1 || b.x + b.width > area.x + area.width + 1 || b.y + b.height > area.y + area.height + 1) return false;
    }
    return true;
  };
  // The new board goes right of the far board, outside the view; its creation answer comes late.
  await page.route("**/api/v1/plugins/resources", async route => {
    await new Promise(resolve => setTimeout(resolve, 400));
    await route.continue();
  });
  await page.getByTestId("design-add-board").click();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", /\/root$/);
  const name = (await page.getByTestId("design-selection").getAttribute("data-node"))!.split("/")[0]!;
  expect(name).not.toBe("first-board");
  expect(await inView(name)).toBe(true);
  // Zoomed out only as much as needed (a 390×844 board fits the view below 100%).
  expect((await view(page)).scale).toBeLessThanOrEqual(1);
  // Later data does not move the view back to it.
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-fit").click();
  const fitted = await view(page);
  await page.waitForTimeout(800);
  expect(await view(page)).toEqual(fitted);
  await page.unroute("**/api/v1/plugins/resources");

  // A failed creation keeps the selection and the view.
  await page.getByTestId("design-board-label-first-board").click();
  const before = await view(page);
  await page.route("**/api/v1/plugins/resources", route => route.fulfill({ status: 500, contentType: "application/json",
    body: JSON.stringify({ apiSchemaVersion: "1.0", data: null, diagnostics: [{ code: "TEST", severity: "error", message: "failed" }] }) }));
  await page.getByTestId("design-add-board").click();
  await expect(page.getByTestId("design-add-board")).toBeEnabled();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "first-board/root");
  expect(await view(page)).toEqual(before);
  await page.unroute("**/api/v1/plugins/resources");

  // A board drawn with the frame tool keeps the zoom (it is drawn where it is seen).
  const zoom = (await view(page)).scale;
  await page.getByTestId("design-tool-frame").click();
  const empty = { x: area.x + area.width - 120, y: area.y + area.height - 120 };
  await page.mouse.move(empty.x, empty.y); await page.mouse.down();
  await page.mouse.move(empty.x + 40, empty.y + 40, { steps: 3 }); await page.mouse.move(empty.x + 80, empty.y + 80, { steps: 3 }); await page.mouse.up();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", /\/root$/);
  expect((await view(page)).scale).toBe(zoom);
});
});
