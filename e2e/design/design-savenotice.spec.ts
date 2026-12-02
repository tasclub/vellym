import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, openTreeRow } from "../fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "notice-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "notice-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 300, height: 200, fills: [{ color: "#fff" }], children: [
        { id: "a", type: "rectangle", x: 20, y: 20, width: 40, height: 40, fills: [{ color: "#9ab" }] }] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

test("the saved notice comes and goes without moving the canvas below it", async ({ page, server }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.goto(server);
  await openTreeRow(page, { name: /notice-canvas/ });
  await expect(page.getByTestId("design-node-a")).toBeVisible();
  const top = async () => (await page.getByTestId("design-canvas").boundingBox())!.y;
  const before = await top();
  const a = (await page.getByTestId("design-node-a").boundingBox())!;
  await page.mouse.click(a.x + 10, a.y + 10);
  await page.keyboard.press("ArrowRight");
  const notice = page.locator(".notice.success");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("role", "status");
  expect(await top()).toBe(before);
  // It sits at the bottom of the work area, clear of the canvas toolbar.
  const box = (await notice.boundingBox())!, bar = (await page.getByRole("toolbar", { name: /Canvas toolbar|キャンバス/ }).boundingBox())!;
  expect(box.y).toBeGreaterThan(bar.y + bar.height);
  expect(box.y + box.height).toBeLessThanOrEqual(1000);
  expect((await new AxeBuilder({ page }).include(".notice.success").include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  // It goes 5s later; the canvas still has not moved.
  await expect(notice).toHaveCount(0, { timeout: 8000 });
  expect(await top()).toBe(before);
});
