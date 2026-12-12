import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import type { Page } from "@playwright/test";
import { test as base, expect, openTreeRow } from "../fixtures.js";

// The continuous authoring flow from the design dogfood (ticket-01m86duxtriage): tokens, mode values,
// a first text style and a new shape, one after another without waiting for each save, then a reload.
// Every change is kept, the app never conflicts with itself (409) and never reloads on its own.
const MODES = ["light", "dark", "dim"];
const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const tokens = { color: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`t${i}`, {
      $type: "color", $value: { colorSpace: "srgb", components: [i / 40, 0.5, 0.5], hex: `#${Math.round(i / 40 * 255).toString(16).padStart(2, "0")}8080` }
    }])) };
    await writeFile(path.join(project.content, "design/flow.tokens.json"), JSON.stringify(tokens, null, 2));
    await writeFile(path.join(project.content, "design/flow.resolver.json"), JSON.stringify({
      version: "2025.10", sets: { base: { sources: [{ $ref: "flow.tokens.json" }] } },
      modifiers: { theme: { default: "light", contexts: Object.fromEntries(MODES.map(mode => [mode, []])) } },
      resolutionOrder: [{ $ref: "#/sets/base" }, { $ref: "#/modifiers/theme" }]
    }, null, 2));
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({ apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec }));
    await write("canvas", "DesignCanvas", "flow-canvas", { formatVersion: 1, tokens: { files: ["flow.tokens.json"], resolver: "flow.resolver.json" } });
    await write("+boards/board", "DesignBoard", "board", { canvas: "flow-canvas", x: 40, y: 40, root: {
      id: "root", type: "frame", width: 600, height: 400, fills: [{ color: "#ffffff" }], children: [
        { id: "title", type: "text", x: 20, y: 20, width: 240, height: 40, text: "見出し", fontSize: 24, fills: [{ color: "#112233" }] }
      ] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const json = async (content: string, file: string) => JSON.parse(await readFile(path.join(content, "design", file), "utf8"));
const yaml = async (content: string, file: string) => parse(await readFile(path.join(content, "design", file), "utf8"));
/** A token's value in a mode of the resolver (the context's sets merged). */
async function modeValue(content: string, mode: string, token: string) {
  const sets = (await json(content, "flow.resolver.json")).modifiers.theme.contexts[mode] as Record<string, Record<string, { $value?: { hex?: string } }>>[];
  return sets.map(set => set.color?.[token]?.$value?.hex).find(Boolean);
}
async function openToken(page: Page, tokenPath: string) {
  const toggle = page.getByTestId(`design-token-toggle-${tokenPath}`);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}

test("tokens, mode values, a first text style and a shape in a row, then a reload, keep every change @DESIGN-D01", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const conflicts: string[] = [];
  page.on("response", response => { if (response.status() === 409) conflicts.push(response.url()); });
  await page.goto(server);
  await openTreeRow(page, { name: /flow-canvas/ });
  await expect(page.getByTestId("design-node-title")).toBeVisible();
  let reloads = 0;
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) reloads++; });

  // Three new tokens, one after another.
  await page.getByTestId("design-tokens-open").click();
  for (const [name, hex] of [["new-a", "#aa0000"], ["new-b", "#00bb00"], ["new-c", "#0000cc"]]) {
    await page.getByTestId("design-token-new-path").fill(`color.${name}`);
    await page.getByTestId("design-token-new-path").press("Enter");
    await page.getByTestId("design-token-new-value").fill(hex!);
    await page.getByTestId("design-token-new-value").press("Enter");
    await expect(page.getByTestId(`design-token-row-color.${name}`)).toBeVisible();
  }
  // Mode values of three different tokens: opening the next row commits the field before.
  const edits = [["t0", "dark", "#101010"], ["t1", "dim", "#202020"], ["t2", "dark", "#303030"]] as const;
  for (const [token, mode, hex] of edits) {
    await openToken(page, `color.${token}`);
    await page.getByTestId(`design-token-mode-color.${token}-${mode}`).fill(hex);
  }
  await page.getByTestId(`design-token-mode-color.t2-dark`).press("Enter");
  await page.getByTestId("design-tokens-close").click();

  // The canvas's first text style, from the text.
  const title = (await page.getByTestId("design-node-title").boundingBox())!;
  await page.mouse.click(title.x + title.width / 2, title.y + title.height / 2);
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/title");
  await page.getByTestId("design-style-create").fill("heading");
  await page.getByTestId("design-style-create").press("Enter");

  // A rectangle drawn on the board.
  await page.getByTestId("design-tool-rectangle").click();
  const board = (await page.getByTestId("design-board-board").boundingBox())!;
  await page.mouse.move(board.x + 300, board.y + 200);
  await page.mouse.down();
  await page.mouse.move(board.x + 360, board.y + 250, { steps: 3 });
  await page.mouse.move(board.x + 420, board.y + 300, { steps: 3 });
  await page.mouse.up();

  // Only now: every queued save done.
  await expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });
  expect(conflicts).toEqual([]);
  expect(reloads).toBe(0);
  await expect(page.getByTestId("design-reloaded")).toHaveCount(0);

  // The files hold every change.
  const tokens = (await json(project.content, "flow.tokens.json")).color;
  expect(Object.keys(tokens)).toHaveLength(43);
  expect([tokens["new-a"].$value.hex, tokens["new-b"].$value.hex, tokens["new-c"].$value.hex]).toEqual(["#aa0000", "#00bb00", "#0000cc"]);
  for (const [token, mode, hex] of edits) expect(await modeValue(project.content, mode, token)).toBe(hex);
  const canvas = await yaml(project.content, "canvas.yaml");
  expect(canvas.spec.tokens).toEqual({ files: ["flow.tokens.json"], resolver: "flow.resolver.json" });
  const styles = await yaml(project.content, `${canvas.spec.styles}.yaml`);
  expect(styles.spec.styles.heading).toMatchObject({ fontSize: 24 });
  const saved = (await yaml(project.content, "+boards/board.yaml")).spec.root.children as { id: string; type: string; styles?: string[] }[];
  expect(saved.find(child => child.id === "title")?.styles).toEqual(["heading"]);
  expect(saved.filter(child => child.type === "rectangle")).toHaveLength(1);

  // After a reload, the screen shows the same.
  await page.reload();
  await openTreeRow(page, { name: /flow-canvas/ });
  const rectangle = saved.find(child => child.type === "rectangle")!;
  await expect(page.getByTestId(`design-node-${rectangle.id}`)).toBeVisible();
  await page.getByTestId("design-tokens-open").click();
  await openToken(page, "color.t1");
  await expect(page.getByTestId("design-token-mode-color.t1-dim")).toHaveValue("#202020");
  await expect(page.getByTestId("design-token-row-color.new-c")).toBeVisible();
  expect(conflicts).toEqual([]);
});
