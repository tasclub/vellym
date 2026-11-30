import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, openTreeRow } from "../fixtures.js";
import type { Locator, Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "tokens-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "tokens-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 300, height: 200, fills: [{ color: "#ffffff" }], children: [
        { id: "a", type: "rectangle", x: 20, y: 20, width: 60, height: 40, fills: [{ color: "#888888" }] }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const json = async (content: string, file: string) => JSON.parse(await readFile(path.join(content, `design/${file}`), "utf8").catch(() => "null"));
const canvas = async (content: string) => parse(await readFile(path.join(content, "design/canvas.yaml"), "utf8")).spec;
const fill = async (content: string) =>
  (parse(await readFile(path.join(content, "design/+boards/board.yaml"), "utf8")).spec.root.children[0].fills[0].color as string);
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
const paint = (page: Page) => page.getByTestId("design-node-a").evaluate(element => getComputedStyle(element).backgroundImage);
async function type(locator: Locator, value: string) { await locator.fill(value); await locator.press("Enter"); }
/** Open a token's row in the list (its fields show below it; one row at a time). */
async function openToken(page: Page, path: string) {
  const toggle = page.getByTestId(`design-token-toggle-${path}`);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}
async function openCanvas(page: Page, server: string) {
  await page.goto(server);
  await openTreeRow(page, { name: /tokens-canvas/ });
  await expect(page.getByTestId("design-node-a")).toBeVisible();
}

test("tokens: create, refer from a value, modes change the colour and are remembered, rename and delete @DESIGN-C02", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openCanvas(page, server);

  // The first token makes the canvas's token file (DTCG) and links it.
  await page.getByTestId("design-tokens-open").click();
  await type(page.getByTestId("design-token-new-path"), "color.brand");
  await type(page.getByTestId("design-token-new-value"), "#3366cc");
  await expect(page.getByTestId("design-token-row-color.brand")).toBeVisible();
  await type(page.getByTestId("design-token-new-path"), "space.gap");
  await page.getByTestId("design-token-new-type").selectOption("dimension");
  await type(page.getByTestId("design-token-new-value"), "16");
  await expect(page.getByTestId("design-token-toggle-space.gap")).toHaveAttribute("aria-expanded", "true");
  await openToken(page, "color.brand");
  await type(page.getByTestId("design-token-description-color.brand"), "Main colour");
  await expect.poll(() => json(project.content, "tokens-canvas.tokens.json")).toEqual({
    color: { brand: { $type: "color", $value: { colorSpace: "srgb", components: [0.2, 0.4, 0.8], hex: "#3366cc" }, $description: "Main colour" } },
    space: { gap: { $type: "dimension", $value: { value: 16, unit: "px" } } } });
  await settle(page);
  await expect.poll(async () => (await canvas(project.content)).tokens).toEqual({ files: ["tokens-canvas.tokens.json"] });
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  await page.getByTestId("design-tokens-close").click();

  // The token picker beside the fill colour writes a reference.
  const a = (await page.getByTestId("design-node-a").boundingBox())!;
  await page.mouse.click(a.x + 10, a.y + 10);
  await page.getByTestId("design-fill-0").getByTestId("design-token-button").click();
  await page.getByTestId("design-token-color.brand").click();
  await settle(page);
  await expect.poll(() => fill(project.content)).toBe("{color.brand}");
  await expect.poll(() => paint(page)).toContain("0.2 0.4 0.8");

  // Modes: a theme with light and dark; dark has its own brand colour.
  await page.getByTestId("design-tokens-open").click();
  await type(page.getByTestId("design-mode-contexts"), "light, dark");
  await expect(page.getByTestId("design-modes-theme")).toContainText("light, dark");
  await openToken(page, "color.brand");
  await type(page.getByTestId("design-token-mode-color.brand-dark"), "#cc3333");
  await expect.poll(async () => (await json(project.content, "tokens-canvas.resolver.json"))?.modifiers?.theme?.contexts?.dark)
    .toEqual([{ color: { brand: { $type: "color", $value: { colorSpace: "srgb", components: [0.8, 0.2, 0.2], hex: "#cc3333" } } } }]);
  await settle(page);
  await expect.poll(async () => (await canvas(project.content)).tokens).toEqual({ files: ["tokens-canvas.tokens.json"], resolver: "tokens-canvas.resolver.json" });
  // Escape in an open row closes the row (the focus back on it), then the dialog.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-token-toggle-color.brand")).toBeFocused();
  await expect(page.getByTestId("design-token-toggle-color.brand")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-tokens-open")).toBeFocused();
  await page.getByTestId("design-mode-theme").selectOption("dark");
  await expect.poll(() => paint(page)).toContain("0.8 0.2 0.2");
  // Remembered for this viewer.
  await openCanvas(page, server);
  await expect(page.getByTestId("design-mode-theme")).toHaveValue("dark");
  await expect.poll(() => paint(page)).toContain("0.8 0.2 0.2");

  // Renaming: the reference and the dark value follow. Deleting keeps the value shown (after saying how many use it).
  await page.getByTestId("design-tokens-open").click();
  await openToken(page, "color.brand");
  await type(page.getByTestId("design-token-name-color.brand"), "color.primary");
  await settle(page);
  await expect.poll(() => fill(project.content)).toBe("{color.primary}");
  await expect.poll(async () => Object.keys((await json(project.content, "tokens-canvas.resolver.json")).modifiers.theme.contexts.dark[0].color)).toEqual(["primary"]);
  await expect(page.getByTestId("design-token-usage-color.primary")).toContainText("1");
  await openToken(page, "color.primary");
  await page.getByTestId("design-token-delete-color.primary").click();
  await expect(page.getByTestId("design-token-confirm")).toContainText("1");
  await page.getByTestId("design-token-confirm-ok").click();
  await settle(page);
  await expect.poll(() => fill(project.content)).toContain("0.8 0.2 0.2");
  expect((await json(project.content, "tokens-canvas.tokens.json")).color).toBeUndefined();
  expect(await paint(page)).toContain("0.8 0.2 0.2");
});

test("queued mode edits use the last successful hash despite delayed old notifications @DESIGN-C02", async ({ page, server, project }) => {
  const tokens = Object.fromEntries(["a", "b", "c"].map(key => [key, { $type: "fontFamily", $value: key }]));
  await writeFile(path.join(project.content, "design/base.tokens.json"), JSON.stringify(tokens));
  await writeFile(path.join(project.content, "design/base.resolver.json"), JSON.stringify({
    version: "2025.10", sets: { base: { sources: [{ $ref: "base.tokens.json" }] } },
    modifiers: { theme: { contexts: { light: [], dark: [] }, default: "light" } },
    resolutionOrder: [{ $ref: "#/sets/base" }, { $ref: "#/modifiers/theme" }]
  }));
  const document = parse(await readFile(path.join(project.content, "design/canvas.yaml"), "utf8"));
  document.spec.tokens = { files: ["base.tokens.json"], resolver: "base.resolver.json" };
  await writeFile(path.join(project.content, "design/canvas.yaml"), stringify(document));
  let oldView: string | undefined;
  let freeze = false;
  let staleNotifications = 0;
  await page.route("**/api/v1/plugins/views/**", async route => {
    if (freeze && oldView) {
      staleNotifications++;
      return route.fulfill({ status: 200, contentType: "application/json", body: oldView });
    }
    const response = await route.fetch();
    oldView = await response.text();
    await route.fulfill({ response });
  });
  await openCanvas(page, server);
  await page.getByTestId("design-tokens-open").click();
  await openToken(page, "a");
  await expect(page.getByTestId("design-token-mode-a-dark")).toBeVisible();
  let reloads = 0;
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) reloads++; });
  freeze = true;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const writes: { baseHash: string; value: unknown }[] = [];
  const hashes: string[] = [];
  await page.route("**/api/v1/plugins/files", async route => {
    writes.push(route.request().postDataJSON());
    const response = await route.fetch();
    const body = await response.json();
    expect(response.status(), JSON.stringify(body)).toBe(200);
    hashes.push(body.data.hash);
    if (writes.length === 1) await held;
    await route.fulfill({ response });
  });
  try {
    // Opening the next row leaves the field, which commits it (one row is open at a time).
    await page.getByTestId("design-token-mode-a-dark").fill("first");
    await openToken(page, "b");
    await expect.poll(() => writes.length).toBe(1);
    await page.getByTestId("design-token-mode-b-dark").fill("second");
    await openToken(page, "c");
    await page.getByTestId("design-token-mode-c-dark").fill("third");
    await page.getByTestId("design-tokens-close").focus();
    expect(writes).toHaveLength(1);
  } finally { release(); }
  await expect.poll(() => hashes.length).toBe(3);
  expect(writes.slice(1).map(write => write.baseHash)).toEqual(hashes.slice(0, 2));
  const expected = [{ a: { $type: "fontFamily", $value: "first" }, b: { $type: "fontFamily", $value: "second" }, c: { $type: "fontFamily", $value: "third" } }];
  await expect.poll(async () => (await json(project.content, "base.resolver.json")).modifiers.theme.contexts.dark).toEqual(expected);
  await expect(page.getByTestId("design-reloaded")).toHaveCount(0);
  expect(staleNotifications).toBeGreaterThanOrEqual(2);
  expect(reloads).toBe(0);
  freeze = false;
  await page.reload();
  await openTreeRow(page, { name: /tokens-canvas/ });
  await page.getByTestId("design-tokens-open").click();
  for (const [key, value] of [["a", "first"], ["b", "second"], ["c", "third"]]) {
    await openToken(page, key!);
    await expect(page.getByTestId(`design-token-mode-${key}-dark`)).toHaveValue(value!);
  }
});

test("new tokens and modes are available before their notifications @DESIGN-C02", async ({ page, server, project }) => {
  let snapshot: string | undefined;
  await page.route("**/api/v1/plugins/views/**", async route => {
    if (snapshot) return route.fulfill({ status: 200, contentType: "application/json", body: snapshot });
    const response = await route.fetch();
    snapshot = await response.text();
    await route.fulfill({ response });
  });
  await openCanvas(page, server);
  await page.getByTestId("design-tokens-open").click();
  await type(page.getByTestId("design-token-new-path"), "color.new");
  await type(page.getByTestId("design-token-new-value"), "#112233");
  await expect(page.getByTestId("design-token-row-color.new")).toBeVisible();
  await type(page.getByTestId("design-token-description-color.new"), "Immediately editable");
  await type(page.getByTestId("design-mode-contexts"), "light, dark");
  await expect(page.getByTestId("design-token-mode-color.new-dark")).toBeVisible();
  await type(page.getByTestId("design-token-mode-color.new-dark"), "#445566");
  await expect.poll(async () => (await json(project.content, "tokens-canvas.tokens.json"))?.color?.new?.$description).toBe("Immediately editable");
  await expect.poll(async () => (await json(project.content, "tokens-canvas.resolver.json"))?.modifiers?.theme?.contexts?.dark?.[0]?.color?.new?.$value?.hex).toBe("#445566");
  await expect.poll(async () => (await canvas(project.content)).tokens).toEqual({
    files: ["tokens-canvas.tokens.json"], resolver: "tokens-canvas.resolver.json"
  });
  await expect(page.getByTestId("design-reloaded")).toHaveCount(0);
});

test.describe("external token conflict", () => {
  test.use({ allowedErrors: [/Failed to load resource: the server responded with a status of 409/] });
  test("a real external token update still rejects the stale PUT @DESIGN-C02", async ({ page, server, project }) => {
    page.on("dialog", dialog => dialog.accept());
    await openCanvas(page, server);
    await page.getByTestId("design-tokens-open").click();
    await type(page.getByTestId("design-token-new-path"), "color.brand");
    await type(page.getByTestId("design-token-new-value"), "#112233");
    await expect(page.getByTestId("design-token-row-color.brand")).toBeVisible();
    let external: unknown;
    await page.route("**/api/v1/plugins/files", async route => {
      const body = route.request().postDataJSON();
      external = { ...await json(project.content, "tokens-canvas.tokens.json"), external: { $type: "number", $value: 42 } };
      await writeFile(path.join(project.content, body.relativePath), JSON.stringify(external));
      // Send the actual captured baseHash to the real server after the external write.
      const response = await route.fetch();
      expect(response.status()).toBe(409);
      await route.fulfill({ response });
    });
    const conflict = page.waitForResponse(response => response.url().endsWith("/api/v1/plugins/files") && response.status() === 409);
    const reloaded = page.waitForEvent("load");
    await openToken(page, "color.brand");
    await page.getByTestId("design-token-description-color.brand").fill("Must not overwrite");
    await page.getByTestId("design-tokens-close").focus();
    await conflict;
    await reloaded;
    await expect.poll(() => json(project.content, "tokens-canvas.tokens.json")).toEqual(external);
  });
});

test("the add form: Enter or the button, the forms each type takes, and why a value is refused @DESIGN-C02", async ({ page, server, project }) => {
  await openCanvas(page, server);
  await page.getByTestId("design-tokens-open").click();
  const name = page.getByTestId("design-token-new-path"), kind = page.getByTestId("design-token-new-type"), value = page.getByTestId("design-token-new-value");
  // Name, Enter (goes on to the value; never disabled), value, Enter adds.
  await expect(value).toBeEnabled();
  await name.fill("color.accent");
  await name.press("Enter");
  await expect(value).toBeFocused();
  await value.fill("oklch(0.45 0.062 252)");
  await value.press("Enter");
  await expect(page.getByTestId("design-token-row-color.accent")).toBeVisible();
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("");
  // The button adds too; units, numbers and font lists as Vellym's CSS writes them.
  const add = async (path: string, type: string, text: string) => {
    await name.fill(path); await kind.selectOption(type); await value.fill(text);
    await page.getByTestId("design-token-add").click();
    await expect(page.getByTestId(`design-token-row-${path}`)).toBeVisible();
  };
  await add("space.4", "dimension", "16px");
  await add("size.ui", "dimension", "1.5rem");
  await add("leading.body", "number", "1.95");
  await add("font.heading", "fontFamily", "Hiragino Mincho ProN, \"Yu Mincho\", serif");
  await add("color.short", "color", "#fff");
  await settle(page);
  await expect.poll(async () => {
    const doc = await json(project.content, "tokens-canvas.tokens.json");
    return [doc?.color?.accent?.$value, doc?.space?.["4"]?.$value, doc?.size?.ui?.$value, doc?.leading?.body?.$value, doc?.font?.heading?.$value, doc?.color?.short?.$value?.hex];
  }).toEqual([{ colorSpace: "oklch", components: [0.45, 0.062, 252] }, { value: 16, unit: "px" }, { value: 1.5, unit: "rem" }, 1.95,
    ["Hiragino Mincho ProN", "Yu Mincho", "serif"], "#ffffff"]);
  // Refused: a value the type does not take, a name that is taken, a broken name. Nothing is added.
  await name.fill("color.bad"); await kind.selectOption("color"); await value.fill("red");
  await page.getByTestId("design-token-add").click();
  await expect(page.getByTestId("design-token-add-error")).toContainText("#rgb");
  await expect(value).toBeFocused();
  await expect(page.getByTestId("design-token-row-color.bad")).toHaveCount(0);
  await name.fill("color.accent"); await value.fill("#000000");
  await page.getByTestId("design-token-add").click();
  await expect(page.getByTestId("design-token-add-error")).toContainText("already exists");
  await name.fill("color..x");
  await page.getByTestId("design-token-add").click();
  await expect(page.getByTestId("design-token-add-error")).toContainText("dotted name");
  // A wrong value in the list says why and keeps the token.
  await openToken(page, "space.4");
  await page.getByTestId("design-token-value-space.4").fill("16em");
  await page.getByTestId("design-token-value-space.4").press("Enter");
  await expect(page.getByTestId("design-token-value-space.4-error")).toContainText("16px");
  // An OKLCH token shows as it was typed, and opening and closing keeps it.
  await openToken(page, "color.accent");
  await expect(page.getByTestId("design-token-value-color.accent")).toHaveValue("oklch(0.45 0.062 252)");
  await page.getByTestId("design-token-value-color.accent").focus();
  await page.getByTestId("design-token-value-color.accent").blur();
  await settle(page);
  expect((await json(project.content, "tokens-canvas.tokens.json")).color.accent.$value).toEqual({ colorSpace: "oklch", components: [0.45, 0.062, 252] });
  // The import field is the app's own button and file name.
  await expect(page.getByTestId("design-tokens-import-pick")).toHaveText("Choose a DTCG file");
  await expect(page.getByTestId("design-tokens-import-name")).toHaveText("No file chosen");
  await expect(page.getByTestId("design-tokens-import-file")).toBeHidden();
});

// Many tokens with long names: the list is not cut by the panel, stays in the window, rows stay readable.
const pickerTest = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const colour = (hex: string) => ({ $type: "color", $value: { colorSpace: "srgb", components: [1, 2, 3].map(i => parseInt(hex.slice(i * 2 - 1, i * 2 + 1), 16) / 255), hex } });
    const tokens: Record<string, unknown> = { color: { brand: colour("#3366cc"), "a-very-long-group-name-for-surfaces": Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`raised-surface-level-${i}`, colour(`#${(0x101010 * (i % 15 + 1)).toString(16).padStart(6, "0")}`)])) } };
    await writeFile(path.join(project.content, "design/picker.tokens.json"), JSON.stringify(tokens));
    await writeFile(path.join(project.content, "design/canvas.yaml"), stringify({ apiVersion: "vellym.tasclub.com/v1", kind: "DesignCanvas",
      metadata: { name: "picker-canvas", title: "picker-canvas" }, spec: { formatVersion: 1, tokens: { files: ["picker.tokens.json"] } } }));
    await writeFile(path.join(project.content, "design/+boards/board.yaml"), stringify({ apiVersion: "vellym.tasclub.com/v1", kind: "DesignBoard",
      metadata: { name: "board", title: "board" }, spec: { canvas: "picker-canvas", x: 40, y: 40,
        root: { id: "root", type: "frame", width: 300, height: 200, fills: [{ color: "#ffffff" }], children: [
          { id: "a", type: "rectangle", x: 20, y: 20, width: 60, height: 40, fills: [{ color: "#888888" }] }] } } }));
    await use(project);
  }
});
pickerTest.use({ plugins: ["design"] });
pickerTest("the token list opens over the page, inside the window, with names and values apart @DESIGN-C02", async ({ page, server, project }, info) => {
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.goto(server);
  await openTreeRow(page, { name: /picker-canvas/ });
  const a = (await page.getByTestId("design-node-a").boundingBox())!;
  await page.mouse.click(a.x + 5, a.y + 5);
  // The fill's token button at the bottom edge of the scrolling panel.
  const fill = page.getByTestId("design-fill-0");
  await fill.evaluate(element => element.scrollIntoView({ block: "end" }));
  const button = fill.getByTestId("design-token-button");
  await button.click();
  const list = page.getByTestId("design-token-list");
  await expect(list).toBeVisible();
  await page.screenshot({ path: info.outputPath("picker.png") });
  await list.screenshot({ path: info.outputPath("picker-list.png") });
  const box = (await list.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(760);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  // Not cut: the list is what is drawn at its own rows.
  const brand = page.getByTestId("design-token-color.brand");
  const row = (await list.getByRole("button").first().boundingBox())!;
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('[data-testid="design-token-list"]'),
    [row.x + row.width / 2, row.y + row.height / 2])).toBe(true);
  // sRGB shows as hex; a name and its value never overlap, even long ones.
  await expect(brand).toContainText("#3366cc");
  for (const option of await list.getByRole("button").all()) {
    const [name, value] = [(await option.locator(".design-token-name").boundingBox())!, (await option.locator(".design-token-value").boundingBox())!];
    expect(name.x + name.width).toBeLessThanOrEqual(value.x + 0.5);
  }
  const long = page.getByTestId("design-token-color.a-very-long-group-name-for-surfaces.raised-surface-level-39");
  await expect(long).toHaveAttribute("title", /raised-surface-level-39\n#/);
  // The token's own name is shown whole (the group shortens first), so rows can be told apart.
  await long.scrollIntoViewIfNeeded();
  // The text's own width (a Range), not scrollWidth (which an ellipsis can hide).
  const fits = (element: Element) => { const range = document.createRange(); range.selectNodeContents(element);
    return range.getBoundingClientRect().width <= element.getBoundingClientRect().width + 0.5; };
  for (const option of [long, list.getByRole("button").first()]) expect(await option.locator(".design-token-leaf").evaluate(fits)).toBe(true);
  // Keys: the first row has the focus, Escape gives it back to the button.
  await expect(list.getByRole("button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(button).toBeFocused();
  // Picking by keys saves the reference.
  await page.keyboard.press("Enter");
  await expect(list).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
  await expect.poll(async () => (parse(await readFile(path.join(project.content, "design/+boards/board.yaml"), "utf8")).spec.root.children[0].fills[0].color))
    .toMatch(/^\{color\./);
  // A click outside closes it.
  await button.click();
  await expect(list).toBeVisible();
  await page.mouse.click(5, 300);
  await expect(list).toHaveCount(0);
});

// Forty tokens with three modes: one line each, one row open at a time.
const listTest = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const tokens = { space: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`step-${i}`, { $type: "dimension", $value: { value: i * 4, unit: "px" } }])) };
    await writeFile(path.join(project.content, "design/list.tokens.json"), JSON.stringify(tokens));
    await writeFile(path.join(project.content, "design/list.resolver.json"), JSON.stringify({ version: "2025.10", sets: { base: { sources: [{ $ref: "list.tokens.json" }] } },
      modifiers: { surface: { default: "chrome", contexts: { chrome: [], paper: [], dense: [] } } }, resolutionOrder: [{ $ref: "#/sets/base" }, { $ref: "#/modifiers/surface" }] }));
    await writeFile(path.join(project.content, "design/canvas.yaml"), stringify({ apiVersion: "vellym.tasclub.com/v1", kind: "DesignCanvas",
      metadata: { name: "list-canvas", title: "list-canvas" }, spec: { formatVersion: 1, tokens: { files: ["list.tokens.json"], resolver: "list.resolver.json" } } }));
    await writeFile(path.join(project.content, "design/+boards/board.yaml"), stringify({ apiVersion: "vellym.tasclub.com/v1", kind: "DesignBoard",
      metadata: { name: "board", title: "board" }, spec: { canvas: "list-canvas", x: 40, y: 40, root: { id: "root", type: "frame", width: 200, height: 100, children: [] } } }));
    await use(project);
  }
});
listTest.use({ plugins: ["design"] });
listTest("forty tokens and three modes fit one line each; one row opens at a time @DESIGN-C02", async ({ page, server }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server);
  await openTreeRow(page, { name: /list-canvas/ });
  await page.getByTestId("design-tokens-open").click();
  const rows = page.getByTestId("design-tokens-dialog").locator(".design-token-summary");
  await expect(rows).toHaveCount(40);
  // Numbers in names in their order.
  expect((await rows.locator(".design-token-leaf-name").allTextContents()).slice(0, 12)).toEqual(Array.from({ length: 12 }, (_, i) => `step-${i}`));
  // Every row is one line; folded, the list is no taller than 40 rows and the group heading.
  const heights = await rows.evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
  expect(Math.max(...heights)).toBeLessThanOrEqual(32);
  const list = (await page.getByTestId("design-token-group-space").boundingBox())!;
  const heading = (await page.getByTestId("design-token-group-space").locator(".design-token-group").boundingBox())!;
  expect(list.height).toBeLessThanOrEqual(40 * 32 + heading.height + 8);
  // The fields are not there until a row opens; the row shows its value.
  await expect(page.getByTestId("design-token-value-space.step-3")).toHaveCount(0);
  await expect(page.getByTestId("design-token-toggle-space.step-3")).toContainText("12px");
  await page.getByTestId("design-token-toggle-space.step-3").click();
  await expect(page.getByTestId("design-token-toggle-space.step-3")).toHaveAttribute("aria-expanded", "true");
  await page.getByTestId("design-tokens-dialog").screenshot({ path: info.outputPath("token-list.png") });
  for (const mode of ["chrome", "paper", "dense"]) await expect(page.getByTestId(`design-token-mode-space.step-3-${mode}`)).toBeVisible();
  // Another row: the first closes.
  await page.getByTestId("design-token-toggle-space.step-5").click();
  await expect(page.getByTestId("design-token-value-space.step-3")).toHaveCount(0);
  await expect(page.getByTestId("design-token-value-space.step-5")).toBeVisible();
  // Escape closes the row and the focus goes back to it.
  await page.getByTestId("design-token-value-space.step-5").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-token-toggle-space.step-5")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("design-token-toggle-space.step-5")).toBeFocused();
  await expect(page.getByTestId("design-tokens-dialog")).toBeVisible();
  // A new token opens and comes into view.
  await page.getByTestId("design-token-new-path").fill("space.zz-last");
  await page.getByTestId("design-token-new-type").selectOption("dimension");
  await page.getByTestId("design-token-new-value").fill("99");
  await page.getByTestId("design-token-add").click();
  await expect(page.getByTestId("design-token-toggle-space.zz-last")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("design-token-value-space.zz-last")).toBeInViewport();
});
