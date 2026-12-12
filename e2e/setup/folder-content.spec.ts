import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { test, expect } from "../fixtures.js";

for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
  test(`folder contents precede collapsed creation at ${size.width}x${size.height}`, async ({ page, server, project }) => {
    await mkdir(path.join(project.content, "target"));
    await writeFile(path.join(project.content, "target/_index.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Folder",
      metadata: { title: "Target folder" }, spec: { locale: "en", order: [] }
    }));
    await writeFile(path.join(project.content, "target/child.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Page",
      metadata: { name: "folder-child", title: "First child" },
      spec: { locale: "en", blocks: [] }
    }));
    await mkdir(path.join(project.content, "empty"));
    await writeFile(path.join(project.content, "empty/_index.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Folder",
      metadata: { title: "Empty folder" }, spec: { locale: "en", order: [] }
    }));
    await page.route("**/api/v1/setup/catalog?*", async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.resources = ["A".repeat(200), "Second group", "Third group"].map((group, i) =>
        ({ id: `custom:${i}`, group, title: "Item", description: "Description" }));
      await route.fulfill({ response, json: body });
    });
    await page.goto(server);
    await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
    await page.setViewportSize(size);
    const heading = page.getByRole("heading", { level: 1, name: "Target folder" });
    const add = page.getByTestId("folder-add");
    const child = page.getByRole("button", { name: "First child Document", exact: true });
    await expect(child).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    const h = (await heading.boundingBox())!;
    const a = (await add.boundingBox())!;
    const c = (await child.boundingBox())!;
    console.log(JSON.stringify({ size, heading: h, add: a, child: c, scroll: await child.evaluate(el => {
      const result: number[] = [];
      for (let p: Element | null = el; p; p = p.parentElement) result.push(p.scrollTop);
      return result;
    }) }));
    expect(c.y).toBeGreaterThan(h.y);
    expect(c.y + c.height).toBeLessThanOrEqual(size.height);
    expect(a.height).toBeLessThan(54);
    await add.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem")).toHaveText(["Page", "Folder", "A".repeat(200), "Second group", "Third group", "Create a set…"]);
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    if (size.width === 768) await page.setViewportSize({ width: 1024, height: 768 });
    await page.getByRole("treegrid").getByRole("row", { name: /Empty folder/ }).click();
    await page.setViewportSize(size);
    const emptyHeading = page.getByRole("heading", { level: 1, name: "Empty folder" });
    await expect(emptyHeading).toBeVisible();
    await expect(add).toBeVisible();
    const emptyH = (await emptyHeading.boundingBox())!;
    const emptyA = (await add.boundingBox())!;
    console.log(JSON.stringify({ size, emptyHeading: emptyH, emptyAdd: emptyA }));
    expect(emptyA.y + emptyA.height).toBeLessThan(size.height);
  });
}
