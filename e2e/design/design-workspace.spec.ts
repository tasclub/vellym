import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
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

const buttonsTest = test.extend({
  project: async ({ project, locale }, use) => {
    const config = parse(await readFile(project.config, "utf8"));
    config.ui.language = locale === "ja-JP" ? "ja" : "en";
    await writeFile(project.config, stringify(config));
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name === "ws-canvas" ? "画面の設計" : name }, spec
      }));
    await write("canvas", "DesignCanvas", "ws-canvas", {
      formatVersion: 1, pages: [{ id: "first", title: "First" }, { id: "second", title: "Second" }],
      styles: "button-styles", tokens: { files: ["buttons.tokens.json"] }
    });
    await write("styles", "DesignStyles", "button-styles", { styles: { brand: { fills: [{ color: "#3366cc" }] } } });
    await writeFile(path.join(project.content, "design/buttons.tokens.json"), JSON.stringify({
      color: { brand: { $type: "color", $value: { colorSpace: "srgb", components: [0.2, 0.4, 0.8], alpha: 1 } } }
    }));
    await write("+boards/home", "DesignBoard", "home", {
      canvas: "ws-canvas", page: "first", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 400, height: 300, fills: [{ color: "#ffffff" }], children: [
        { id: "group", type: "group", x: 20, y: 20, width: 100, height: 100, children: [
          { id: "rect", type: "rectangle", width: 100, height: 100, fills: [{ color: "#3366cc" }] }
        ] }
      ] }
    });
    await mkdir(path.join(project.content, "design/+components"), { recursive: true });
    await write("+components/button", "DesignComponent", "button", {
      canvas: "ws-canvas", page: "first", x: 500, y: 40,
      properties: { size: { type: "variant", options: ["medium"], default: "medium" } },
      variants: [{ id: "medium", values: { size: "medium" }, root: {
        id: "button-root", type: "frame", width: 160, height: 60, fills: [{ color: "#3366cc" }], children: []
      } }]
    });
    execFileSync(process.execPath, [cliPath, "validate", "--config", project.config], { stdio: "inherit" });
    await use(project);
  }
});

for (const locale of ["ja", "en"] as const) buttonsTest.describe(locale, () => {
buttonsTest.use({ locale: locale === "ja" ? "ja-JP" : "en-US" });
buttonsTest(`design actions use styled buttons (${locale}) @DESIGN-BUTTONS`, async ({ page, server }, info) => {
  const shot = async (name: string) => {
    await expect(page.locator('input[type="file"]:visible')).toHaveCount(0);
    // Native Chromium buttons use an outset border. Styled tabs/icons may have
    // no class and appearance:auto, so inspect their actual border too.
    const native = await page.locator("button:visible").evaluateAll(buttons => buttons.filter(button => {
      const style = getComputedStyle(button);
      // React Aria's screen-reader-only dismiss button is clipped to 1px.
      if (button.id.startsWith("react-aria") && button.style.width === "1px" && button.style.height === "1px" && button.tabIndex === -1) return false;
      return style.appearance === "auto" && ["outset", "inset"].includes(style.borderTopStyle);
    }).map(button => button.outerHTML));
    expect(native).toEqual([]);
    await page.screenshot({ path: info.outputPath(`${locale}-${name}.png`) });
  };
  const common = async (id: string) => {
    const button = page.getByTestId(id);
    await expect(button).toBeVisible();
    await expect(button).toHaveClass(/_button_/);
    if (id !== "design-inspector-board-home") await expect(button).toHaveCSS("border-top-style", "solid");
  };
  await open(page, `${server}/${locale}/pages/topic/`);
  await expect(page.getByTestId("design-inspector").getByRole("heading", { name: locale === "ja" ? "ボード" : "Boards", exact: true })).toBeVisible();
  await common("design-inspector-board-home");
   await expect(page.getByTestId("design-toggle-left-panel")).toHaveCount(0);
   await expect(page.getByTestId("design-toggle-right-panel")).toHaveCount(0);
  await page.getByTestId("design-left-tab-pages").click();
  await common("design-page-add");
  await common("design-page-delete");
  await shot("boards-pages-toolbar");
  await page.getByTestId("design-page-delete").click();
  await common("design-page-confirm-cancel");
  await common("design-page-confirm-ok");
  await expect(page.getByTestId("design-page-confirm-cancel")).toBeFocused();
  await shot("page-delete");
  await page.getByTestId("design-page-confirm-cancel").click();

  await page.getByTestId("design-board-home").getByTestId("design-node-group").click();
  await common("design-ungroup");
  await shot("structure");
  await page.getByTestId("design-board-label-button#medium").click();
  await common("design-variant-duplicate");
  await shot("component-variant");
  await page.getByTestId("design-back-to-boards").click();
  await page.getByTestId("design-inspector-board-home").click();
  await expect(page.getByTestId("design-back-to-boards")).toHaveText(locale === "ja" ? "← ボード" : "← Boards");
  await page.getByTestId("design-fill-0-color-swatch").click();
  await expect(page.getByTestId("design-fill-0-color-picker").getByRole("button")).toHaveClass(/_button_/);
  await shot("color-inspector");
  await page.getByTestId("design-fill-0-color-picker").getByRole("button").click();
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Delete");
  await common("design-confirm-cancel");
  await common("design-confirm-ok");
  await expect(page.getByTestId("design-confirm-cancel")).toBeFocused();
  await shot("board-delete");
  await page.getByTestId("design-confirm-cancel").click();
  await page.getByTestId("design-back-to-boards").click();

  for (const dialog of ["tokens", "styles", "fonts", "export"]) {
    await page.getByTestId(`design-${dialog}-open`).click();
    await common(`design-${dialog}-close`);
    if (dialog === "tokens") {
      await common("design-token-add");
      await page.getByTestId("design-token-toggle-color.brand").click();
      await common("design-token-delete-color.brand");
      await shot("tokens");
      await page.getByTestId("design-token-delete-color.brand").click();
      await common("design-token-confirm-cancel");
      await common("design-token-confirm-ok");
      await shot("token-delete");
      await page.getByTestId("design-token-confirm-cancel").click();
      await expect(page.getByTestId("design-tokens-close")).toBeFocused();
      await page.getByTestId("design-tokens-import-file").setInputFiles({
        name: "import.tokens.json", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ space: { extra: { $type: "dimension", $value: { value: 8, unit: "px" } } } }))
      });
      await common("design-tokens-import-run");
      await common("design-tokens-import-cancel");
      await shot("token-import");
      await page.getByTestId("design-tokens-import-cancel").click();
    } else if (dialog === "styles") {
      await common("design-style-delete-brand");
      await shot("styles");
      await page.getByTestId("design-style-delete-brand").click();
      await common("design-style-confirm-cancel");
      await common("design-style-confirm-ok");
      await shot("style-delete");
      await page.getByTestId("design-style-confirm-cancel").click();
      await expect(page.getByTestId("design-styles-close")).toBeFocused();
    } else if (dialog === "fonts") {
      await page.getByTestId("design-font-Abel").click();
      await common("design-font-size");
      await common("design-font-add");
      await common("design-font-upload");
      await common("design-font-file-pick");
      await shot("fonts");
      const chooser = page.waitForEvent("filechooser");
      await page.getByTestId("design-font-file-pick").click();
      await (await chooser).setFiles({ name: "fixture.woff2", mimeType: "font/woff2", buffer: Buffer.from("fixture") });
      await expect(page.getByTestId("design-font-file-name")).toHaveText("fixture.woff2");
      await expect(page.getByTestId("design-font-upload")).toBeEnabled();
      await page.getByTestId("design-font-upload").scrollIntoViewIfNeeded();
      await shot("fonts-local");
    } else {
      await expect(page.getByTestId("design-export-range").locator('option[value="page"]')).toHaveText(
        locale === "ja" ? "ページ内のすべてのボード（1枚ずつ）" : "All boards on this page (one file each)");
      await shot("export");
    }
    await page.getByTestId(`design-${dialog}-close`).click();
    await expect(page.getByTestId(`design-${dialog}-open`)).toBeFocused();
  }
  await page.getByTestId("design-present").click();
  await common("design-presentation-close");
  await expect(page.getByTestId("design-presentation-close")).toBeFocused();
  await shot("presentation");
  await page.getByTestId("design-presentation-close").click();
  await expect(page.getByTestId("design-present")).toBeFocused();
});
});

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

test("side panels collapse to rails, resize without moving boards, and persist globally @DESIGN-PANEL-RAIL", async ({ page, server }, info) => {
  await open(page, `${server}/en/pages/topic/`);
  const firstCanvasUrl = page.url();
  const leftFrame = page.getByTestId("design-left-panel-frame"), rightFrame = page.getByTestId("design-right-panel-frame");
  const viewport = page.getByTestId("design-viewport");
  const readStoredPanels = () => page.evaluate(() => JSON.parse(localStorage.getItem("vellym.design.panels")!));
  let origin = await box(page, "design-board-label-home");
  const fixed = async () => {
    const next = await box(page, "design-board-label-home");
    expect(next.x).toBeCloseTo(origin.x, 1);
    expect(next.y).toBeCloseTo(origin.y, 1);
  };
  await expect(page.getByTestId("design-toggle-left-panel")).toHaveCount(0);
  await expect(page.getByTestId("design-toggle-right-panel")).toHaveCount(0);
  const shortcuts = await viewport.getAttribute("aria-keyshortcuts");
  expect(shortcuts).toContain("Control+\\");
  expect(shortcuts).toContain("Meta+\\");
  await page.getByTestId("design-left-tab-layers").click();
  for (const side of ["left", "right"]) {
    await page.getByTestId(`design-${side}-panel-close`).click();
    await expect(page.getByTestId(`design-${side}-panel-open`)).toBeFocused();
    expect((await box(page, `design-${side}-panel-frame`)).width).toBe(40);
    await fixed();
  }
  await page.screenshot({ path: info.outputPath("collapsed-rails.png") });
  for (const [side, tabs] of [["left", ["pages", "layers", "components"]], ["right", ["design", "prototype", "code"]]] as const) {
    for (const tab of tabs) {
      const icon = page.getByTestId(`design-${side}-rail-${tab}`);
      await expect(icon).toHaveAttribute("title", /.+/);
      await icon.click();
      await expect(page.getByTestId(side === "left" ? `design-left-tab-${tab}` : `design-tab-${tab}`)).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId(side === "left" ? `design-left-tab-${tab}` : `design-tab-${tab}`)).toBeFocused();
      await fixed();
      await page.getByTestId(`design-${side}-panel-close`).click();
    }
    await page.getByTestId(`design-${side}-panel-open`).click();
    await fixed();
  }
  for (const side of ["left", "right"]) {
    const separator = page.getByTestId(`design-${side}-panel-resize`);
    await expect(separator).toHaveAttribute("role", "separator");
    await expect(separator).toHaveAttribute("aria-orientation", "vertical");
    const initial = side === "left" ? 240 : 280, min = side === "left" ? 200 : 240;
    await separator.focus();
    await page.keyboard.press(side === "left" ? "ArrowRight" : "ArrowLeft");
    await expect(separator).toHaveAttribute("aria-valuenow", String(initial + 16));
    await fixed();
    const handle = (await separator.boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 80);
    await page.mouse.down();
    await page.mouse.move(handle.x + (side === "left" ? 700 : -700), handle.y + 80, { steps: 5 });
    await page.mouse.up();
    await expect(separator).toHaveAttribute("aria-valuenow", "480");
    await fixed();
    const end = (await separator.boundingBox())!;
    await page.mouse.move(end.x + 3, end.y + 80);
    await page.mouse.down();
    await page.mouse.move(end.x + (side === "left" ? -700 : 700), end.y + 80, { steps: 5 });
    await page.mouse.up();
    await expect(separator).toHaveAttribute("aria-valuenow", String(min));
    await fixed();
    await separator.dblclick();
    await expect(separator).toHaveAttribute("aria-valuenow", String(initial));
    await fixed();
  }
  await page.screenshot({ path: info.outputPath("expanded-panels.png") });
  // Compensation must update the navigation model, not just a visual transform:
  // fit/zoom and a later collapse still use the same screen-space anchor.
  await viewport.focus();
  await page.keyboard.press("Shift+1");
  origin = await box(page, "design-board-label-home");
  await page.getByTestId("design-left-panel-close").click();
  await fixed();
  await page.getByTestId("design-left-panel-open").click();
  await fixed();
  await page.getByTestId("design-left-tab-layers").click();
  await page.getByTestId("design-left-panel-close").click();
  await page.getByTestId("design-right-panel-close").click();

  // The shortcut restores both panels and the still-mounted left panel keeps its selected tab.
  await viewport.focus();
  await page.keyboard.press("Control+\\");
  await expect(leftFrame).toHaveAttribute("data-collapsed", "false");
  await expect(rightFrame).toHaveAttribute("data-collapsed", "false");
  await expect(page.getByTestId("design-left-tab-layers")).toHaveAttribute("aria-selected", "true");

  // The same shortcut is ignored while the canvas's inline name editor has focus.
  await page.getByTestId("design-board-label-home").click();
  await page.keyboard.press("F2");
  const rename = page.getByTestId("design-board-rename");
  await expect(rename).toBeVisible();
  await page.keyboard.press("Control+\\");
  await expect(leftFrame).toHaveAttribute("data-collapsed", "false");
  await expect(rightFrame).toHaveAttribute("data-collapsed", "false");
  await page.keyboard.press("Escape");
  await expect(rename).toHaveCount(0);

  await page.keyboard.press("Control+\\");
  await expect(leftFrame).toHaveAttribute("data-collapsed", "true");
  await expect(rightFrame).toHaveAttribute("data-collapsed", "true");
  const boardX = (await box(page, "design-board-label-home")).x;
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await box(page, "design-board-label-home")).x).toBeGreaterThan(boardX);
  await expect.poll(readStoredPanels).toEqual({ left: { open: false, width: 240 }, right: { open: false, width: 280 } });

  // Every canvas shares the same state.
  await page.goto(`${server}/en/pages/other-canvas/`);
  await expect(page.getByTestId("design-canvas")).toBeVisible();
  await expect(leftFrame).toHaveAttribute("data-collapsed", "true");
  await expect(rightFrame).toHaveAttribute("data-collapsed", "true");
  await page.getByTestId("design-right-panel-open").click();
  await page.getByTestId("design-right-panel-resize").focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(readStoredPanels).toEqual({ left: { open: false, width: 240 }, right: { open: true, width: 296 } });

  // Width and collapsed state survive navigation and reload. Invalid storage is safe.
  await page.goto(firstCanvasUrl);
  await expect(leftFrame).toHaveAttribute("data-collapsed", "true");
  await expect(page.getByTestId("design-right-panel-resize")).toHaveAttribute("aria-valuenow", "296");
  await page.reload();
  await expect(leftFrame).toHaveAttribute("data-collapsed", "true");
  await expect(page.getByTestId("design-right-panel-resize")).toHaveAttribute("aria-valuenow", "296");
  await page.evaluate(() => localStorage.setItem("vellym.design.panels", "{broken"));
  await page.reload();
  await expect(leftFrame).toHaveAttribute("data-collapsed", "false");
  await expect(rightFrame).toHaveAttribute("data-collapsed", "false");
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
