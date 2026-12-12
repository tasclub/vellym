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
    await write("canvas", "DesignCanvas", "focus-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", { canvas: "focus-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 400, height: 200, fills: [{ color: "#ffffff" }], children: [] } });
    await use(project);
  }
});
test.use({ plugins: ["design"] });

for (const width of [1440, 375]) {
  for (const name of ["export", "styles", "fonts", "tokens"]) {
    test(`${name} confines focus at ${width}px`, async ({ page, server }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(server);
      await openTreeRow(page, { name: /focus-canvas/ });
      await page.setViewportSize({ width, height: 900 });
      const opener = page.getByTestId(`design-${name}-open`);
      await opener.focus();
      await page.keyboard.press("Enter");
      const content = page.getByTestId(`design-${name}-dialog`);
      const dialog = page.getByRole("dialog");
      await expect(content).toBeVisible();
      await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
      await expect.poll(() => opener.evaluate(el => !!el.closest('[aria-hidden="true"], [inert]'))).toBe(true);
      // Query Chromium's accessibility tree, not just the aria-hidden attribute.
      const cdp = await page.context().newCDPSession(page);
      const backgroundIsExposed = async () => {
        const { root } = await cdp.send("DOM.getDocument");
        const { nodeId } = await cdp.send("DOM.querySelector", {
          nodeId: root.nodeId, selector: `[data-testid="design-${name}-open"]`
        });
        const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { nodeId });
        return nodes[0]?.ignored === false;
      };
      await expect.poll(backgroundIsExposed).toBe(false);
      await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);
      for (const key of ["Tab", "Shift+Tab"]) {
        const count = await dialog.locator("button, input, select, a[href]").count();
        for (let i = 0; i < count + 2; i++) {
          await page.keyboard.press(key);
          expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
        }
      }
      await opener.evaluate(el => (el as HTMLElement).focus());
      await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
      const close = page.getByTestId(`design-${name}-close`);
      await close.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(close).toBeFocused();
      expect(await close.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe("none");
      await page.keyboard.press("Escape");
      await expect(content).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect.poll(() => opener.evaluate(el => !!el.closest('[aria-hidden="true"], [inert]'))).toBe(false);
      await expect.poll(backgroundIsExposed).toBe(true);
      await cdp.detach();
      await opener.click();
      await page.getByTestId(`design-${name}-close`).click();
      await expect(opener).toBeFocused();
      await opener.click();
      await opener.evaluate(el => el.addEventListener("click", () => el.setAttribute("data-background-clicked", "yes"), { once: true }));
      const box = await opener.boundingBox();
      if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(opener).not.toHaveAttribute("data-background-clicked", "yes");
    });
  }
}

test("token detail and deletion confirmation handle Escape in stages", async ({ page, server }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server);
  await openTreeRow(page, { name: /focus-canvas/ });
  await page.getByTestId("design-tokens-open").click();
  await page.getByTestId("design-token-new-path").fill("sample");
  await page.getByTestId("design-token-new-value").fill("#123456");
  await page.getByTestId("design-token-add").click();
  const toggle = page.getByTestId("design-token-toggle-sample");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.getByTestId("design-token-delete-sample").click();
  await expect(page.getByTestId("design-token-confirm")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-token-confirm")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.getByTestId("design-token-delete-sample").focus();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await page.getByTestId("design-token-delete-sample").click();
  await page.getByTestId("design-token-confirm-ok").click();
  await expect(toggle).toHaveCount(0);
  await expect.poll(() => page.getByRole("dialog").evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-tokens-dialog")).toHaveCount(0);
});

test("shared style confirmation consumes Escape and keeps focus after deletion", async ({ page, server }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server);
  await openTreeRow(page, { name: /focus-canvas/ });
  await page.getByTestId("design-inspector-board-board").click();
  await page.getByTestId("design-style-create").fill("sample");
  await page.getByTestId("design-style-create").press("Enter");
  await page.getByTestId("design-styles-open").click();
  const remove = page.getByTestId("design-style-delete-sample");
  await remove.click();
  await expect(page.getByTestId("design-style-confirm")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-style-confirm")).toHaveCount(0);
  await expect(page.getByRole("dialog", { exact: true })).toBeVisible();
  await remove.click();
  await page.getByTestId("design-style-confirm-ok").click();
  await expect(remove).toHaveCount(0);
  await expect.poll(() => page.getByRole("dialog").evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("design-styles-dialog")).toHaveCount(0);
  await expect(page.getByTestId("design-styles-open")).toBeFocused();
});
