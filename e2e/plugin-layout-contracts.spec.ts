import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { test as base, expect } from "./fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await writeFile(path.join(project.content, "tracker.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
      metadata: { name: "tracker", title: "Fixture tracker" },
      spec: { statuses: [{ id: "todo", label: "Todo", category: "open" }],
        fields: [{ id: "parent", label: "Parent", type: "reference" }],
        hierarchy: { parentField: "parent" } }
    }));
    await mkdir(path.join(project.content, "+tickets"));
    await writeFile(path.join(project.content, "+tickets", "one.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Ticket",
      metadata: { name: "one", title: "Fixture ticket" },
      spec: { status: "todo", fields: {}, blocks: [] }
    }));
    await use(project);
  }
});

test.use({ plugins: ["tickets", "kanban", "wbs"] });

test("tracker list and full-width plugin views fit their available paper", async ({ page, server }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Fixture tracker/ }).click();
  await expect(page.getByTestId("plugin-list")).toBeVisible();
  const paper = page.locator(".document-paper").filter({ has: page.getByTestId("plugin-list") });
  const listWidth = (await paper.boundingBox())!.width;
  expect(listWidth).toBeLessThanOrEqual(1101);
  const modes = page.getByRole("group").filter({ has: page.getByRole("button", { pressed: true }) }).first();
  for (const index of [1, 2]) {
    await modes.getByRole("button").nth(index).click();
    if (index === 1) await expect(page.getByTestId("kanban-board")).toBeVisible();
    else await expect(page.getByRole("main").getByRole("treegrid")).toBeVisible();
    const box = await page.locator(".document-paper").boundingBox();
    expect(box!.width).toBeGreaterThan(listWidth);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1601);
  }
});
