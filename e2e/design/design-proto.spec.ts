import { mkdir, readFile, writeFile } from "node:fs/promises";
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
    await write("canvas", "DesignCanvas", "proto-canvas", { formatVersion: 1 });
    const board = (name: string, x: number, color: string, children: unknown[]) => write(`+boards/${name}`, "DesignBoard", name,
      { canvas: "proto-canvas", x, y: 40, root: { id: "root", type: "frame", width: 300, height: 220, fills: [{ color }], children } });
    await board("home", 40, "#ffffff", [
      { id: "go", type: "rectangle", x: 20, y: 20, width: 100, height: 40, fills: [{ color: "#3366cc" }] },
      { id: "link", type: "rectangle", x: 20, y: 120, width: 100, height: 40, fills: [{ color: "#33aa66" }] }]);
    await board("next", 500, "#ffeecc", [{ id: "title", type: "rectangle", x: 20, y: 20, width: 80, height: 30, fills: [{ color: "#cc3333" }] }]);
    await use(project);
  }
});
test.use({ plugins: ["design"] });

type Saved = Record<string, unknown> & { id: string };
const spec = async (content: string, name: string) => parse(await readFile(path.join(content, `design/+boards/${name}.yaml`), "utf8")).spec;
const node = async (content: string, id: string) => ((await spec(content, "home")).root.children as Saved[]).find(child => child.id === id)!;
const settle = (page: Page) => expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
async function select(page: Page, id: string) {
  const b = (await page.getByTestId("design-board-home").getByTestId(`design-node-${id}`).boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("design-selection")).toHaveAttribute("data-node", `home/${id}`);
}

test("interactions from the panel and by dragging to a board, the starting point, and playing them @DESIGN-E01", async ({ page, server, project }) => {
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.goto(server);
  await openTreeRow(page, { name: /proto-canvas/ });
  await expect(page.getByTestId("design-board-home")).toBeVisible();
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();

  // On click, navigate to "next" with a 200ms ease-in dissolve.
  await select(page, "go");
  await page.getByTestId("design-tab-prototype").click();
  await page.getByTestId("design-reaction-add").click();
  await page.getByTestId("design-reaction-0-transition").selectOption("dissolve");
  const duration = page.getByTestId("design-reaction-0-duration");
  await duration.fill("200"); await duration.press("Enter");
  await page.getByTestId("design-reaction-0-easing").selectOption("ease-in");
  await settle(page);
  await expect.poll(async () => (await node(project.content, "go")).reactions).toEqual([{ trigger: "click", action: "navigate", destination: "next",
    transition: { type: "dissolve", duration: 200, easing: "ease-in" } }]);
  await expect(page.getByTestId("design-proto-link")).toHaveCount(1);
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);

  // Drag the dot on link's edge onto the "next" board.
  await select(page, "link");
  const dot = (await page.getByTestId("design-proto-handle").boundingBox())!;
  const next = (await page.getByTestId("design-board-next").boundingBox())!;
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await page.mouse.down();
  await page.mouse.move(next.x + 150, next.y + 150, { steps: 6 });
  await expect(page.getByTestId("design-proto-drag")).toBeVisible();
  await page.mouse.up();
  await settle(page);
  await expect.poll(async () => (await node(project.content, "link")).reactions).toEqual([{ trigger: "click", action: "navigate", destination: "next",
    transition: { type: "instant" } }]);
  await expect(page.getByTestId("design-proto-link")).toHaveCount(2);

  // "home" is where the presentation starts.
  await page.getByTestId("design-board-label-home").click();
  await page.getByTestId("design-starting-point").check();
  await settle(page);
  await expect.poll(async () => (await spec(project.content, "home")).startingPoint).toBe(true);

  // Playing: a click on "go" moves to "next".
  await page.getByTestId("design-present").click();
  const show = page.getByTestId("design-presentation");
  await expect(show.getByTestId("design-board-home")).toBeVisible();
  // Clicked once the presentation has settled (the locator waits for a stable box).
  await show.getByTestId("design-node-go").click();
  await expect(show.getByTestId("design-board-next")).toBeVisible();
  await show.getByTestId("design-presentation-close").click();
  // The Design tab hides the connections again.
  await page.getByTestId("design-tab-design").click();
  await expect(page.getByTestId("design-proto-link")).toHaveCount(0);
});
