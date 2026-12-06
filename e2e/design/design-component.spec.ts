import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, openTreeRow } from "../fixtures.js";
import type { Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "parts-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "parts-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 600, height: 400, fills: [{ color: "#fff" }], children: [
        { id: "card", type: "frame", name: "Card", x: 20, y: 20, width: 160, height: 60, fills: [{ color: "#ddd" }], children: [
          { id: "title", type: "text", x: 10, y: 10, text: "Card", fontSize: 16, fontFamily: "sans-serif" },
          { id: "dot", type: "rectangle", x: 120, y: 20, width: 20, height: 20, fills: [{ color: "#36c" }] }
        ] }
      ] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string; children?: Saved[]; overrides?: Record<string, Record<string, unknown>> };
const boardFile = (content: string) => path.join(content, "design/+boards/board.yaml");
const children = async (content: string) => (parse(await readFile(boardFile(content), "utf8")).spec.root.children as Saved[]);
const instance = async (content: string, id: string) => (await children(content)).find(child => child.id === id);
const components = async (content: string) => {
  const folder = path.join(content, "design/+components");
  const files = await readdir(folder).catch(() => [] as string[]);
  // Not the temporary files of a save in progress (`.<name>.yaml.vellym-….tmp`).
  return Promise.all(files.filter(file => file.endsWith(".yaml") && !file.startsWith("."))
    .map(async file => parse(await readFile(path.join(folder, file), "utf8"))));
};
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function open(page: Page, server: string) {
  await page.setViewportSize({ width: 1700, height: 1100 });
  await page.goto(server);
  await openTreeRow(page, { name: /parts-canvas/ });
  await expect(page.getByTestId("design-node-card")).toBeVisible();
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();
}
const board = (page: Page, name = "board") => page.getByTestId(`design-board-${name}`);
async function click(page: Page, locator: ReturnType<Page["getByTestId"]>, modifier?: "Control") {
  const b = (await locator.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.down(); await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}

test("make a component, place instances, follow it, override, reset, go to it and delete it @DESIGN-C01", async ({ page, server, project }) => {
  await open(page, server);
  // Ctrl+Alt+K: the card becomes a component next to the board; an instance takes its place.
  await click(page, board(page).getByTestId("design-node-card"));
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/card");
  await page.keyboard.press("Control+Alt+KeyK");
  await expect.poll(async () => (await components(project.content)).length).toBe(1);
  const [made] = await components(project.content);
  const name = made.metadata.name as string;
  expect(made).toMatchObject({ kind: "DesignComponent", metadata: { title: "Card" },
    spec: { canvas: "parts-canvas", x: 720, y: 40, root: { id: "card", type: "frame", width: 160, height: 60 } } });
  expect(made.spec.root.x).toBeUndefined();
  await settle(page);
  await expect.poll(() => instance(project.content, "card")).toEqual({ id: "card", type: "instance", component: name, name: "Card", x: 20, y: 20 });
  await expect(page.getByTestId(`design-board-label-${name}`)).toBeVisible();
  await expect(board(page).getByTestId("design-node-card/title")).toHaveText("Card");

  // Place one from the Components tab with Enter (centred in the board), and drag another in.
  await page.getByTestId("design-left-tab-components").click();
  await page.getByTestId(`design-component-${name}`).press("Enter");
  await settle(page);
  await expect.poll(() => instance(project.content, "instance-1")).toMatchObject({ type: "instance", component: name, x: 220, y: 170 });
  const root = (await board(page).getByTestId("design-node-root").boundingBox())!;
  const viewport = (await page.getByTestId("design-viewport").boundingBox())!;
  await page.getByTestId(`design-component-${name}`).dragTo(page.getByTestId("design-viewport"), {
    targetPosition: { x: root.x + 420 - viewport.x, y: root.y + 320 - viewport.y } });
  await settle(page);
  await expect.poll(() => instance(project.content, "instance-2")).toMatchObject({ component: name, x: 340, y: 290 });
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);

  expect((await children(project.content)).map(child => child.id)).toEqual(["card", "instance-1", "instance-2"]);
  // Everything in view (the main component is to the right of the board).
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-fit").click();
  // Changing the main component changes every instance at once.
  await click(page, board(page, name).getByTestId("design-node-dot"), "Control");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", `${name}/dot`);
  const opacity = page.getByTestId("design-field-opacity");
  await opacity.fill("50"); await opacity.press("Enter");
  for (const id of ["card", "instance-1", "instance-2"]) await expect(board(page).getByTestId(`design-node-${id}/dot`)).toHaveCSS("opacity", "0.5");
  await settle(page);
  await expect.poll(async () => (await components(project.content))[0].spec.root.children[1].opacity).toBe(0.5);

  // Inside an instance, the look and the text go into its overrides.
  await click(page, board(page).getByTestId("design-node-card/dot"), "Control");
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/card/dot");
  await expect(page.getByTestId("design-instance-component")).toContainText("Card");
  await opacity.fill("20"); await opacity.press("Enter");
  await settle(page);
  await expect.poll(async () => (await instance(project.content, "card"))!.overrides).toEqual({ dot: { opacity: 0.2 } });
  const title = (await board(page).getByTestId("design-node-card/title").boundingBox())!;
  await page.mouse.dblclick(title.x + title.width / 2, title.y + title.height / 2);
  const editor = page.getByTestId("design-text-editor");
  await expect(editor).toBeFocused();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Hello");
  await page.keyboard.press("Control+Enter");
  await settle(page);
  await expect.poll(async () => (await instance(project.content, "card"))!.overrides).toEqual({ dot: { opacity: 0.2 }, title: { text: "Hello" } });
  await expect(board(page).getByTestId("design-node-card/title")).toHaveText("Hello");
  await expect(board(page).getByTestId("design-node-instance-1/title")).toHaveText("Card");
  // The main component did not change.
  expect((await components(project.content))[0].spec.root.children[0].text).toBe("Card");

  // Put overrides back: one, then all.
  await page.keyboard.press("Escape");
  await click(page, board(page).getByTestId("design-node-card/dot"));
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", "board/card");
  await expect(page.getByTestId("design-override-dot")).toBeVisible();
  await page.getByTestId("design-override-dot-reset").click();
  await settle(page);
  await expect.poll(async () => (await instance(project.content, "card"))!.overrides).toEqual({ title: { text: "Hello" } });
  await page.getByTestId("design-instance-reset-all").click();
  await settle(page);
  await expect.poll(async () => (await instance(project.content, "card"))!.overrides).toBeUndefined();
  await expect(board(page).getByTestId("design-node-card/title")).toHaveText("Card");

  // Go to the main component; deleting it says how many instances use it.
  await page.getByTestId("design-instance-go").click();
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", `${name}/card`);
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("design-confirm-delete")).toContainText("3");
  await page.getByTestId("design-confirm-ok").click();
  await expect.poll(async () => (await components(project.content)).length).toBe(0);
  await expect(board(page).getByTestId("design-node-card").getByRole("alert")).toBeVisible();
});

test("a component is renamed like a board: F2 on its label, or a double-click @DESIGN-C01", async ({ page, server, project }) => {
  await open(page, server);
  await click(page, board(page).getByTestId("design-node-card"));
  await page.keyboard.press("Control+Alt+KeyK");
  await expect.poll(async () => (await components(project.content)).length).toBe(1);
  const name = (await components(project.content))[0].metadata.name as string;
  await settle(page);
  // F2 with the component selected (by its label).
  await page.getByTestId(`design-board-label-${name}`).click();
  await page.keyboard.press("F2");
  await page.getByTestId("design-board-rename").fill("カード");
  await page.getByTestId("design-board-rename").press("Enter");
  await expect(page.getByTestId(`design-board-label-${name}`)).toContainText("カード");
  await expect.poll(async () => (await components(project.content))[0].metadata.title).toBe("カード");
  await page.getByTestId("design-left-tab-components").click();
  await expect(page.getByTestId(`design-component-${name}`)).toContainText("カード");
  // A double-click on the label.
  await page.getByTestId(`design-board-label-${name}`).dblclick();
  await page.getByTestId("design-board-rename").fill("カード（大）");
  await page.getByTestId("design-board-rename").press("Enter");
  await expect.poll(async () => (await components(project.content))[0].metadata.title).toBe("カード（大）");
});

test("long component names stay on one line and leave the go-to arrow visible @DESIGN-C01", async ({ page, server, project }) => {
  const folder = path.join(project.content, "design/+components");
  await mkdir(folder, { recursive: true });
  const longNames = [
    { name: "long-ja", title: "申請内容を確認してから提出するための長い名前のボタンコンポーネント" },
    { name: "long-en", title: "PrimarySubmitButtonWithVeryLongName" }
  ];
  for (const entry of longNames) {
    await writeFile(path.join(folder, `${entry.name}.yaml`), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "DesignComponent",
      metadata: { name: entry.name, title: entry.title },
      spec: { canvas: "parts-canvas", x: 720, y: 40, root: { id: "root", type: "frame", width: 160, height: 44, children: [] } }
    }));
  }
  await open(page, server);
  await page.getByTestId("design-left-tab-components").click();
  const listBox = (await page.locator(".design-board-list").first().boundingBox())!;
  for (const entry of longNames) {
    const button = page.getByTestId(`design-component-${entry.name}`);
    await expect(button).toHaveAttribute("title", entry.title);
    const box = (await button.boundingBox())!;
    expect(box.height).toBeLessThan(40);
    const go = (await page.getByTestId(`design-component-${entry.name}-go`).boundingBox())!;
    expect(go.x + go.width).toBeLessThanOrEqual(listBox.x + listBox.width + 1);
  }
});

test("a component that hugs its content: every instance hugs, the one made and new ones @DESIGN-C01", async ({ page, server, project }) => {
  await open(page, server);
  await click(page, board(page).getByTestId("design-node-card"));
  await page.getByTestId("design-autolayout-add").click();
  await page.getByTestId("design-sizing-width").selectOption("hug");
  await page.getByTestId("design-sizing-height").selectOption("hug");
  await settle(page);
  await page.getByTestId("design-viewport").focus();
  await page.keyboard.press("Control+Alt+KeyK");
  await expect.poll(async () => (await components(project.content)).length).toBe(1);
  await settle(page);
  const [made] = await components(project.content);
  expect(made.spec.root.sizing).toEqual({ width: "hug", height: "hug" });
  await expect.poll(async () => (await instance(project.content, "card"))?.type).toBe("instance");
  expect((await instance(project.content, "card"))?.sizing).toBeUndefined();
  // A new instance from the Components tab is as wide as the one made from the card.
  await page.getByTestId("design-left-tab-components").click();
  await page.getByTestId(`design-component-${made.metadata.name}`).press("Enter");
  await settle(page);
  const placed = (await children(project.content)).filter(child => child.type === "instance").map(child => child.id);
  expect(placed).toHaveLength(2);
  const widths = await Promise.all(placed.map(id => board(page).getByTestId(`design-node-${id}`).evaluate(element => element.getBoundingClientRect().width)));
  expect(Math.abs(widths[0]! - widths[1]!)).toBeLessThan(1);
});
