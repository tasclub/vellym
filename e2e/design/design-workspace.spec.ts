import { execFileSync } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, cliPath, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

// A detail view with `paperWidth: "workspace"` (the design canvas) gets the whole area under the
// product header: no document tree, breadcrumbs, outline or title band; a bar with back, title and
// the page actions instead.
const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, title: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title }, spec }));
    await write("canvas", "DesignCanvas", "ws-canvas", "画面の設計", { formatVersion: 1 });
    await write("+boards/home", "DesignBoard", "home", "home", { canvas: "ws-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 400, height: 300, fills: [{ color: "#ffffff" }], children: [] } });
    await write("other", "DesignCanvas", "other-canvas", "別の画面", { formatVersion: 1 });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

/** From a document page, open the canvas in the tree (inside the app). */
async function open(page: Page, topic: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(topic);
  await expect(page.getByRole("heading", { name: "Fixture topic" })).toBeVisible();
  await openTreeRow(page, { name: /画面の設計/ });
  await expect(page.getByTestId("design-canvas")).toBeVisible();
}
const box = async (page: Page, testId: string) => (await page.getByTestId(testId).boundingBox())!;

test("the canvas opens as a workspace that fills the window, and back returns @DESIGN-WORKSPACE", async ({ page, server }, info) => {
  await open(page, `${server}/en/pages/topic/`);
  await page.screenshot({ path: info.outputPath("workspace.png") });
  // No document tree, breadcrumbs or outline; the bar has back and the title.
  await expect(page.getByRole("navigation", { name: /パンくず|[Bb]readcrumb/ })).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toHaveCount(0);
  await expect(page.locator("[data-plugin-workspace]")).toBeVisible();
  await expect(page.locator("[data-plugin-workspace] h1")).toHaveText("画面の設計");
  const canvas = await box(page, "design-canvas");
  expect(canvas.x).toBeLessThanOrEqual(52 + 1);
  expect(canvas.width).toBeGreaterThanOrEqual(1388 - 1);
  expect(canvas.y + canvas.height).toBeGreaterThanOrEqual(900 - 1);
  expect(canvas.height).toBeGreaterThanOrEqual(806 - 1);
  // No page scroll.
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  // Back: opened from the tree inside the app, so back is the previous screen.
  await page.getByTestId("workspace-back").click();
  await expect(page.getByTestId("design-canvas")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Fixture topic" })).toBeVisible();
  // Back is an app navigation: the browser's back opens the workspace again.
  await page.goBack();
  await expect(page.getByTestId("design-canvas")).toBeVisible();
});

test("opened by its URL, back goes to the canvas's folder", async ({ page, server }) => {
  await open(page, `${server}/en/pages/topic/`);
  // A fresh load of the canvas's address: no screen of the app before it.
  await page.goto(page.url());
  await expect(page.getByTestId("design-canvas")).toBeVisible();
  await expect(page.getByTestId("workspace-back")).toHaveAttribute("aria-label", /design/);
  await page.getByTestId("workspace-back").click();
  await expect(page.getByTestId("design-canvas")).toHaveCount(0);
  // The folder's list shows the canvas.
  await expect(page.getByRole("main")).toContainText("画面の設計");
});

test("side panels toggle independently, persist per canvas, and keep keyboard editing available", async ({ page, server }) => {
  await open(page, `${server}/en/pages/topic/`);
  const firstCanvasUrl = page.url();
  const leftFrame = page.getByTestId("design-left-panel-frame"), rightFrame = page.getByTestId("design-right-panel-frame");
  const leftToggle = page.getByTestId("design-toggle-left-panel"), rightToggle = page.getByTestId("design-toggle-right-panel");
  const viewport = page.getByTestId("design-viewport");
  const firstStorageKey = "vellym.design.panels.design/canvas.yaml";
  const otherStorageKey = "vellym.design.panels.design/other.yaml";
  const readStoredPanels = (key: string) => page.evaluate(storageKey => {
    const value = localStorage.getItem(storageKey);
    return value === null ? null : JSON.parse(value);
  }, key);

  await expect(leftToggle).toHaveAttribute("aria-pressed", "true");
  await expect(rightToggle).toHaveAttribute("aria-pressed", "true");
  const shortcuts = await viewport.getAttribute("aria-keyshortcuts");
  expect(shortcuts).toContain("Control+\\");
  expect(shortcuts).toContain("Meta+\\");
  const initialWidth = (await box(page, "design-viewport")).width;
  await page.getByTestId("design-left-tab-layers").click();
  await leftToggle.click();
  await expect(leftFrame).toHaveAttribute("hidden", "");
  await expect(leftToggle).toHaveAttribute("aria-pressed", "false");
  expect((await box(page, "design-viewport")).width).toBeGreaterThan(initialWidth + 200);
  await rightToggle.click();
  await expect(rightFrame).toHaveAttribute("hidden", "");
  await expect(rightToggle).toHaveAttribute("aria-pressed", "false");
  expect((await box(page, "design-viewport")).width).toBeGreaterThan(initialWidth + 500);

  // The shortcut restores both panels and the still-mounted left panel keeps its selected tab.
  await viewport.focus();
  await page.keyboard.press("Control+\\");
  await expect(leftFrame).not.toHaveAttribute("hidden", "");
  await expect(rightFrame).not.toHaveAttribute("hidden", "");
  await expect(page.getByTestId("design-left-tab-layers")).toHaveAttribute("aria-selected", "true");

  // The same shortcut is ignored while the canvas's inline name editor has focus.
  await page.getByTestId("design-board-label-home").click();
  await page.keyboard.press("F2");
  const rename = page.getByTestId("design-board-rename");
  await expect(rename).toBeVisible();
  await page.keyboard.press("Control+\\");
  await expect(leftToggle).toHaveAttribute("aria-pressed", "true");
  await expect(rightToggle).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(rename).toHaveCount(0);

  await page.keyboard.press("Control+\\");
  await expect(leftFrame).toHaveAttribute("hidden", "");
  await expect(rightFrame).toHaveAttribute("hidden", "");
  const boardX = (await box(page, "design-board-label-home")).x;
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await box(page, "design-board-label-home")).x).toBeGreaterThan(boardX);
  await expect.poll(() => readStoredPanels(firstStorageKey)).toEqual({ left: false, right: false });

  // A different canvas has its own default state and storage entry.
  await page.goto(`${server}/en/pages/other-canvas/`);
  await expect(page.getByTestId("design-canvas")).toBeVisible();
  await expect(leftToggle).toHaveAttribute("aria-pressed", "true");
  await expect(rightToggle).toHaveAttribute("aria-pressed", "true");
  await rightToggle.click();
  await expect.poll(() => readStoredPanels(otherStorageKey)).toEqual({ left: true, right: false });

  // The first canvas retains its own hidden state across a fresh load. Invalid storage resets safely.
  await page.goto(firstCanvasUrl);
  await expect(leftToggle).toHaveAttribute("aria-pressed", "false");
  await expect(rightToggle).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(leftToggle).toHaveAttribute("aria-pressed", "false");
  await expect(rightToggle).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(key => localStorage.setItem(key, "{broken"), firstStorageKey);
  await page.reload();
  await expect(leftToggle).toHaveAttribute("aria-pressed", "true");
  await expect(rightToggle).toHaveAttribute("aria-pressed", "true");
});

test("a saved notice does not cover the side panels", async ({ page, server }) => {
  await open(page, `${server}/en/pages/topic/`);
  await page.getByTestId("design-board-label-home").click();
  await page.getByTestId("design-field-width").fill("420");
  await page.getByTestId("design-field-width").press("Enter");
  const toast = page.locator(".notice.success").first();
  await expect(toast).toBeVisible({ timeout: 10_000 });
  const t = (await toast.boundingBox())!, right = await box(page, "design-inspector"), left = await box(page, "design-left-panel");
  const overlaps = (a: typeof t, b: typeof t) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  expect(overlaps(t, right)).toBe(false);
  expect(overlaps(t, left)).toBe(false);
});

test("the static build shows the same workspace, read only", async ({ page, project, staticServer }) => {
  test.setTimeout(120_000);
  execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { timeout: 90_000 });
  const [build] = await readdir(path.join(project.root, "dist"));
  const origin = await staticServer(path.join(project.root, "dist", build!), "/site");
  await open(page, `${origin}/site/pages/topic/`);
  await expect(page.locator("[data-plugin-workspace]")).toBeVisible();
  expect((await box(page, "design-canvas")).width).toBeGreaterThanOrEqual(1388 - 1);
  await expect(page.getByTestId("design-add-board")).toHaveCount(0);
});

test("a notice over the workspace (the file watch is down) does not move the canvas", async ({ page, server, browser }) => {
  // The same canvas, normally: where the drawing area starts.
  await open(page, `${server}/en/pages/topic/`);
  const normal = (await page.getByTestId("design-viewport").boundingBox())!;
  // The file watch cannot connect: its notice shows, over the view.
  const other = await browser.newPage();
  await other.route("**/api/v1/events*", route => route.abort());
  await open(other, `${server}/en/pages/topic/`);
  const notice = other.getByTestId("workspace-notices").locator(".notice");
  await expect(notice.first()).toBeVisible({ timeout: 15_000 });
  const moved = (await other.getByTestId("design-viewport").boundingBox())!;
  expect(moved.y).toBe(normal.y);
  expect(moved.height).toBe(normal.height);
  // A save meanwhile: its notice stacks with the watch notice instead of covering it.
  await other.getByTestId("design-board-label-home").click();
  await other.getByTestId("design-field-width").fill("420");
  await other.getByTestId("design-field-width").press("Enter");
  const saved = other.getByTestId("workspace-notices").locator(".notice.success");
  await expect(saved).toBeVisible({ timeout: 10_000 });
  const a = (await saved.boundingBox())!, b = (await other.getByTestId("workspace-notices").locator(".notice.warning").boundingBox())!;
  expect(a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
  await other.close();
});

test("workspace diagnostics are collapsed over the work area and stay clear of notices", async ({ browser, server, project }) => {
  const page = await browser.newPage();
  // The real design validator reports duplicate node IDs in one tree. Keep that
  // shape in the fixture while exercising the host's generic detail renderer.
  await writeFile(path.join(project.content, "design/+boards/home.yaml"), stringify({
    apiVersion: "vellym.tasclub.com/v1", kind: "DesignBoard",
    metadata: { name: "home", title: "home" },
    spec: {
      canvas: "ws-canvas", x: 40, y: 40,
      root: {
        id: "root", type: "frame", width: 400, height: 300, fills: [{ color: "#ffffff" }],
        children: [
          { id: "duplicate", type: "rectangle", x: 20, y: 20, width: 40, height: 40 },
          { id: "duplicate", type: "ellipse", x: 80, y: 20, width: 40, height: 40 }
        ]
      }
    }
  }));

  let includeDiagnostics = false;
  await page.route("**/api/v1/events*", (route) => route.abort());
  await page.route("**/api/v1/plugins/views/ws-canvas*", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as {
      data: { viewId: string; descriptor: Record<string, unknown>; [key: string]: unknown } | null
    };
    if (!body.data) {
      await route.fulfill({ response });
      return;
    }
    // Use an unregistered view ID to select PluginDetailView rather than the
    // design plugin's custom renderer. This isolates the host diagnostic layout.
    body.data = {
      ...body.data,
      viewId: "test.workspace-diagnostics",
      descriptor: {
        ...body.data.descriptor,
        type: "detail",
        fields: [],
        body: "none",
        paperWidth: "workspace"
      },
      targetDiagnostics: includeDiagnostics
        ? Array.from({ length: 20 }, (_, index) => ({
            code: "DESIGN_DUPLICATE_ID",
            path: `/spec/root/children/${index}`,
            message: "Node ID is duplicated within the file."
          }))
        : []
    };
    await route.fulfill({ response, body: JSON.stringify(body) });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server}/en/pages/topic/`);
  await openTreeRow(page, { name: /画面の設計/ });
  const detailPanel = page.getByTestId("plugin-detail-workspace");
  await expect(detailPanel).toBeVisible();
  const baseline = (await detailPanel.boundingBox())!;

  await page.getByTestId("workspace-back").click();
  await expect(page.getByRole("heading", { name: "Fixture topic" })).toBeVisible();
  includeDiagnostics = true;
  await openTreeRow(page, { name: /画面の設計/ });
  await expect(detailPanel).toBeVisible();
  const withDiagnostics = (await detailPanel.boundingBox())!;
  expect(withDiagnostics.y).toBe(baseline.y);
  expect(withDiagnostics.height).toBe(baseline.height);

  const disclosure = detailPanel.locator("details");
  const summary = disclosure.locator("summary");
  await expect(summary).toHaveText("This document has 20 problems");
  await expect(disclosure).not.toHaveAttribute("open", "");
  await expect(disclosure.locator("ul")).not.toBeVisible();
  expect((await disclosure.boundingBox())!.height).toBeLessThanOrEqual(40);

  // Native details/summary is keyboard operable; opening it reveals a bounded,
  // scrollable list without changing the work area's geometry.
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(disclosure).toHaveJSProperty("open", true);
  await expect(disclosure.locator("ul")).toBeVisible();
  const panelBox = (await disclosure.boundingBox())!;
  expect((await summary.boundingBox())!.height).toBeLessThanOrEqual(32);
  expect(panelBox.height).toBeLessThanOrEqual(withDiagnostics.height * 0.4 + 1);
  expect(await disclosure.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);

  const toast = page.getByTestId("workspace-notices").locator(".notice").first();
  await expect(toast).toBeVisible({ timeout: 15_000 });
  const toastBox = (await toast.boundingBox())!;
  const raisedPanelBox = (await disclosure.boundingBox())!;
  const overlaps = (a: typeof toastBox, b: typeof toastBox) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  expect(overlaps(raisedPanelBox, toastBox)).toBe(false);
  await page.close();
});
