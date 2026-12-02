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
