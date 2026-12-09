import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { parse, stringify } from "yaml";
import { test as base, expect } from "./fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "review"));
    await writeFile(path.join(project.content, "review", "topic.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1",
      kind: "Page",
      metadata: { name: "review-topic", title: "Review topic" },
      spec: {
        locale: "en",
        blocks: [{ id: "body", type: "rich-text", format: "commonmark", content: "Review folder" }]
      }
    }));
    await use(project);
  }
});
test.use({ plugins: ["tickets", "design"] });

const englishLabels = ["To do", "In progress", "Done"];
const japaneseLabels = ["未着手", "対応中", "完了"];
const customLabels = ["Awaiting review", "Under review", "Resolved"];
const statusIds = ["todo", "doing", "done"];
const statusCategories = ["open", "open", "closed"];

async function yamlFiles(content: string): Promise<string[]> {
  return (await readdir(content, { recursive: true }))
    .filter((entry) => entry.endsWith(".yaml"))
    .sort();
}

function expectedStatuses(labels: string[]) {
  return labels.map((label, index) => ({
    id: statusIds[index],
    label,
    category: statusCategories[index]
  }));
}

async function expectSettingsLabels(settings: Locator, labels: string[]) {
  const rows = settings.locator(".tickets-settings-status-grid.tickets-settings-row");
  await expect(rows).toHaveCount(3);
  for (let index = 0; index < labels.length; index += 1) {
    await expect(rows.nth(index).getByRole("textbox", { name: "Label" })).toHaveValue(labels[index]!);
  }
}

test("creates trackers with the requested locale and preserves custom labels through first save and reload", async ({
  page,
  server,
  project
}) => {
  const before = await yamlFiles(project.content);

  const canvas = await page.request.post(`${server}/api/v1/plugins/commands/design.create-canvas`, {
    data: { pluginId: "design", input: { title: "画面 設計", fileName: "画面-設計", folder: "review" } }
  });
  expect(canvas.status()).toBe(200);
  const canvasDraft = (await canvas.json()).data;
  expect(canvasDraft).toMatchObject({ relativePath: "review/画面-設計.yaml", draft: { fileName: "画面-設計" } });
  expect((await page.request.post(`${server}/api/v1/plugins/resources`, {
    data: { baseHash: null, draft: canvasDraft.draft }
  })).status()).toBe(201);
  before.push("review/画面-設計.yaml");
  before.sort();

  const japanese = await page.request.post(`${server}/api/v1/plugins/commands/ticket.create-tracker?locale=ja`, {
    data: { pluginId: "tickets", input: { title: "QA 設計", fileName: "QA-設計", folder: "review" } }
  });
  expect(japanese.status()).toBe(200);
  const pending = (await japanese.json()).data;
  expect(pending).toMatchObject({ relativePath: "review/QA-設計.yaml", draft: {
    fileName: "QA-設計", spec: { ticketFolder: "+QA-設計" }
  } });
  expect(await yamlFiles(project.content)).toEqual(before);
  const savedJapanese = await page.request.post(`${server}/api/v1/plugins/resources`, { data: { baseHash: null, draft: pending.draft } });
  expect(savedJapanese.status()).toBe(201);
  expect(parse(await readFile(path.join(project.content, "review/QA-設計.yaml"), "utf8")).spec.ticketFolder).toBe("+QA-設計");
  before.push("review/QA-設計.yaml");
  before.sort();

  for (const [locale, labels] of [
    ["en", englishLabels],
    ["ja", japaneseLabels],
    [undefined, englishLabels]
  ] as const) {
    const url = `${server}/api/v1/plugins/commands/ticket.create-tracker${locale ? `?locale=${locale}` : ""}`;
    const response = await page.request.post(url, {
      data: {
        pluginId: "tickets",
        input: { title: `API ${locale ?? "default"} tracker`, folder: "review" }
      }
    });
    expect(response.status()).toBe(200);
    const envelope = await response.json();
    expect(envelope.data).toMatchObject({
      ok: true,
      openView: "ticket-tracker-settings",
      relativePath: expect.stringMatching(/^review\/.+\.yaml$/),
      draft: {
        kind: "TicketTracker",
        folder: "review",
        spec: { statuses: expectedStatuses([...labels]), fields: [] }
      }
    });
    expect(await yamlFiles(project.content), "command drafts must not write YAML").toEqual(before);
  }

  await page.goto(`${server}/en/pages/topic/`);
  await page.getByRole("button", { name: "Create in review", exact: true }).click();
  await page.getByRole("menuitem", { name: "Ticket tracker", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("English review tracker");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();

  await expect(page).toHaveURL(/\/en\/pages\/english-review-tracker-[a-z0-9]+\/$/);
  const trackerName = new URL(page.url()).pathname.match(/\/pages\/([^/]+)\/$/)?.[1];
  if (!trackerName) throw new Error(`Created tracker URL has no name: ${page.url()}`);
  const settings = page.locator('[data-plugin="tickets"][data-view="tracker-settings"]');
  await expect(settings).toBeVisible();
  await expectSettingsLabels(settings, englishLabels);
  expect(await yamlFiles(project.content), "opening a command draft must not write YAML").toEqual(before);

  const rows = settings.locator(".tickets-settings-status-grid.tickets-settings-row");
  for (let index = 0; index < customLabels.length; index += 1) {
    await rows.nth(index).getByRole("textbox", { name: "Label" }).fill(customLabels[index]!);
  }
  expect(await yamlFiles(project.content), "editing an unsaved draft must not write YAML").toEqual(before);

  const firstSave = page.waitForResponse((response) =>
    response.request().method() === "POST" &&
    new URL(response.url()).pathname === "/api/v1/plugins/resources"
  );
  await settings.getByRole("button", { name: "Save and create", exact: true }).click();
  expect((await firstSave).status()).toBe(201);

  const trackerPath = path.join(project.content, "review", "english-review-tracker.yaml");
  const saved = parse(await readFile(trackerPath, "utf8")) as {
    kind: string;
    spec: { statuses: Array<{ id: string; label: string; category: string }> };
  };
  expect(saved.kind).toBe("TicketTracker");
  expect(saved.spec.statuses).toEqual(expectedStatuses(customLabels));

  await page.reload({ waitUntil: "networkidle" });
  const settingsButton = page.locator('button[class*="_segment_"]').getByText("Settings", { exact: true });
  await expect(settingsButton).toBeVisible();
  await settingsButton.click();
  await expectSettingsLabels(settings, customLabels);

  // Reopen the same saved tracker under the Japanese locale. Its user-defined
  // labels are data, not defaults to be translated when a locale changes.
  await page.goto(`${server}/ja/pages/${trackerName}/`);
  const japaneseSettingsButton = page.locator('button[class*="_segment_"]').getByText("Settings", { exact: true });
  await expect(japaneseSettingsButton).toBeVisible();
  await japaneseSettingsButton.click();
  await expectSettingsLabels(settings, customLabels);
  expect(await yamlFiles(project.content)).toContain("review/english-review-tracker.yaml");
  const afterLocaleChange = parse(await readFile(trackerPath, "utf8")) as typeof saved;
  expect(afterLocaleChange.spec.statuses).toEqual(expectedStatuses(customLabels));
});
