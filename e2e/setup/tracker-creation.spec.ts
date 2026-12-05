import { execFileSync } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { cliPath, test as base, expect } from "../fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "review"));
    await writeFile(path.join(project.content, "review", "topic.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Page",
      metadata: { name: "review-topic", title: "Review topic" },
      spec: { locale: "en", blocks: [{ id: "body", type: "rich-text", content: "Review" }] }
    }));
    await use(project);
  }
});
test.use({ plugins: ["tickets", "kanban", "wbs"] });

test("minimal tracker command is deduplicated and cancellation writes no file", async ({ page, server, project }) => {
  const before = await readdir(project.content, { recursive: true });
  await page.goto(`${server}/en/pages/topic/`);
  await page.getByRole("button", { name: "Create in review", exact: true }).click();
  const command = page.getByRole("menuitem", { name: "Create ticket management with minimal setup", exact: true });
  await expect(command).toHaveCount(1);
  await command.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("configure the three statuses and save to create");
  await dialog.getByRole("textbox").fill("Cancelled tracker");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await readdir(project.content, { recursive: true })).toEqual(before);
  await page.getByRole("button", { name: "Create in review", exact: true }).click();
  await command.click();
  await dialog.getByRole("textbox").fill("Unsaved tracker");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator('[data-plugin="tickets"][data-view="tracker-settings"]')).toBeVisible();
  expect(await readdir(project.content, { recursive: true })).toEqual(before);
  await page.goto(`${server}/en/pages/topic/`);
  expect(await readdir(project.content, { recursive: true })).toEqual(before);
});

test("static build with all ticket plugins offers no tracker command", async ({ project, staticServer, page }) => {
  test.setTimeout(120_000);
  execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { timeout: 90_000 });
  const [build] = await readdir(path.join(project.root, "dist"));
  const origin = await staticServer(path.join(project.root, "dist", build!), "/site");
  await page.goto(`${origin}/site/`);
  await expect(page.getByRole("menuitem", { name: /minimal setup/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Create in review/i })).toHaveCount(0);
});
