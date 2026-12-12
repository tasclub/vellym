import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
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
  const command = page.getByRole("menuitem", { name: "Ticket tracker", exact: true });
  await expect(command).toHaveCount(1);
  await command.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Name");
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  const requiredInput = dialog.getByRole("textbox").first();
  await expect(requiredInput).toHaveAttribute("aria-required", "true");
  await expect(requiredInput).toHaveAccessibleName("Name Required");
  const [fieldDisplay, inputWidth, fieldWidth] = await requiredInput.evaluate(input => [
    getComputedStyle(input.parentElement!).display,
    input.getBoundingClientRect().width,
    input.parentElement!.getBoundingClientRect().width
  ]);
  expect(fieldDisplay).toBe("grid");
  expect(Math.abs(inputWidth - fieldWidth)).toBeLessThan(1);
  const requiredMark = requiredInput.locator("xpath=..").locator('[aria-hidden="true"]');
  await expect(requiredMark).toHaveText("*");
  await expect(requiredMark).toHaveCSS("color", "rgb(26, 24, 21)");
  const [markSize, labelSize] = await requiredMark.evaluate(mark => [
    Number.parseFloat(getComputedStyle(mark).fontSize),
    Number.parseFloat(getComputedStyle(mark.parentElement!.parentElement!).fontSize)
  ]);
  expect(markSize).toBeLessThan(labelSize);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(requiredInput).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("alert")).toHaveText("Please enter a value.");
  await requiredInput.fill("Cancelled tracker");
  await expect(requiredInput).not.toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await readdir(project.content, { recursive: true })).toEqual(before);
  await page.getByRole("button", { name: "Create in review", exact: true }).click();
  await command.click();
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Unsaved tracker");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator('[data-plugin="tickets"][data-view="tracker-settings"]')).toBeVisible();
  await expect(page.locator('[data-view="tracker-settings"]')).toContainText("not saved yet");
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Unsaved tracker");
  await expect(page.locator('[data-view="tracker-settings"]')).toContainText("* indicates a required field");
  await expect(page.locator('[data-view="tracker-settings"]')).toContainText("three initial statuses later");
  await page.getByRole("button", { name: "Add field", exact: true }).click();
  const fieldRows = page.locator('[data-row="field"]');
  const japaneseField = fieldRows.nth(0);
  await japaneseField.getByRole("textbox").nth(0).fill("文章");
  await expect(japaneseField.getByRole("textbox").nth(1)).toHaveValue("field-1");
  await page.getByRole("button", { name: "Add field", exact: true }).click();
  const englishField = fieldRows.nth(1);
  await englishField.getByRole("textbox").nth(0).fill("Due date");
  await expect(englishField.getByRole("textbox").nth(1)).toHaveValue("due-date");
  await englishField.getByRole("textbox").nth(1).fill("manual-id");
  await englishField.getByRole("textbox").nth(0).fill("Revised due date");
  await expect(englishField.getByRole("textbox").nth(1)).toHaveValue("manual-id");
  await expect(japaneseField.getByRole("textbox").nth(0)).toHaveAccessibleName("Label");
  await expect(japaneseField.getByRole("textbox").nth(1)).toHaveAccessibleName("ID");
  const firstStatus = page.locator('[data-row="status"]').first();
  await expect(firstStatus.getByRole("textbox").nth(0)).toHaveAccessibleName("Label");
  await expect(firstStatus.getByRole("textbox").nth(1)).toHaveAccessibleName("ID");
  await page.getByRole("button", { name: "Add status", exact: true }).click();
  const newStatus = page.locator('[data-row="status"]').last();
  await newStatus.getByRole("textbox").nth(0).fill("保留");
  await expect(newStatus.getByRole("textbox").nth(1)).toHaveValue("status-1");
  await japaneseField.getByRole("textbox").nth(1).fill("manual-id");
  await expect(japaneseField.getByRole("alert")).toContainText("This ID is duplicated");
  await japaneseField.getByRole("textbox").nth(1).fill("文");
  await expect(japaneseField.getByRole("alert")).toContainText("Lowercase letters, digits, - and _");
  await expect(page.getByRole("button", { name: "Save and create", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save and create" })).toBeVisible();
  expect(await readdir(project.content, { recursive: true })).toEqual(before);
  await page.goto(`${server}/en/pages/topic/`);
  expect(await readdir(project.content, { recursive: true })).toEqual(before);
  await page.getByRole("button", { name: "Create in review", exact: true }).click();
  await command.click();
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Saved tracker");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "Save and create", exact: true }).click();
  await expect.poll(async () => (await readdir(path.join(project.content, "review"))).filter(f => f !== "topic.yaml").length).toBe(1);
  const trackerFile = (await readdir(path.join(project.content, "review"))).find(f => f !== "topic.yaml")!;
  const tracker = parse(await readFile(path.join(project.content, "review", trackerFile), "utf8"));
  expect(tracker.spec.ticketFolder).toBe("+saved-tracker");
  await page.locator('button[class*="_segment_"]').getByText("Settings", { exact: true }).click();
  await expect(page.locator('[data-view="tracker-settings"]')).toBeVisible();
  const trackerName = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(trackerName).toHaveValue("Saved tracker");
  await trackerName.fill("");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Enter a name.");
  await trackerName.fill("Renamed tracker");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Renamed tracker", exact: true })).toBeVisible();
  await expect.poll(async () => parse(await readFile(path.join(project.content, "review", trackerFile), "utf8")).metadata.title).toBe("Renamed tracker");
  const savedStatusRow = page.locator('[data-row="status"]').first();
  await expect(savedStatusRow.getByRole("textbox").nth(0)).toHaveAccessibleName("Label");
  await expect(savedStatusRow.getByRole("textbox").nth(1)).toHaveAccessibleName("ID");
  // A saved ID stays editable without a per-row warning (UT-060-02 follow-up).
  await expect(savedStatusRow).not.toContainText("Changing this ID");
  await savedStatusRow.getByRole("textbox", { name: "ID" }).fill("todo-renamed");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("static build with all ticket plugins offers no tracker command", async ({ project, staticServer, page }) => {
  test.setTimeout(120_000);
  execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { timeout: 90_000 });
  const [build] = await readdir(path.join(project.root, "dist"));
  const origin = await staticServer(path.join(project.root, "dist", build!), "/site");
  await page.goto(`${origin}/site/`);
  await expect(page.getByRole("menuitem", { name: "Ticket tracker", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Create in review/i })).toHaveCount(0);
});

test("template trackers create tickets in their own folders @UT-060-031", async ({ page, server, project }) => {
  await page.goto(server);
  for (const name of ["bug", "risk"]) {
    await page.goto(server);
    await page.getByRole("button", { name: "Create in review", exact: true }).click();
    await page.getByRole("menuitem", { name: "Ticket tracker", exact: true }).click();
    await page.getByTestId(`create-option-tickets:${name}`).check();
    await page.getByRole("textbox", { name: "Name Required", exact: true }).fill(name);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("plugin-list")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
    const tracker = parse(await readFile(path.join(project.content, "review", `${name}.yaml`), "utf8"));
    expect(tracker.spec.ticketFolder).toBe(`+${name}`);
    await page.getByTestId("plugin-list").getByRole("button", { name: /create|new|add/i }).first().click();
    await page.getByRole("textbox", { name: "Page title", exact: true }).fill(`${name} ticket`);
    await page.getByTestId("document-save").click();
    const folder = path.join(project.content, "review", `+${name}`);
    await expect.poll(async () => (await readdir(folder).catch(() => [])).length).toBe(1);
    const [file] = await readdir(folder);
    const ticket = parse(await readFile(path.join(folder, file!), "utf8"));
    expect(ticket.spec.status).toBe(tracker.spec.statuses[0].id);
  }
});

const ownershipTest = test.extend({
  project: async ({ project }, use) => {
    const files: Record<string, unknown> = {};
    for (const [name, folder, status, field] of [
      ["bugs", "bugs", "new", "priority"], ["risks", "risks", "triage", "severity"]
    ]) {
      files[`review/${name}.yaml`] = {
        apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
        metadata: { name, title: `${name} tracker` },
        spec: { ticketFolder: folder, statuses: [{ id: status, label: status, category: "open" }],
          fields: [{ id: field, label: field, type: "select", required: true, listColumn: true,
            options: [{ value: "high", label: "High" }] }] }
      };
      files[`review/${folder}/example.yaml`] = {
        apiVersion: "vellym.tasclub.com/v1", kind: "Ticket",
        metadata: { name: `${name}-example`, title: `${name} example` },
        spec: { status, fields: { [field!]: "high" }, blocks: [] }
      };
    }
    // A genuinely nested ticket folder must not leak into the ancestor's views.
    files["review/nested.yaml"] = {
      apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
      metadata: { name: "nested", title: "Nested tracker" },
      spec: { ticketFolder: "bugs/nested", statuses: [{ id: "new", label: "new", category: "open" }], fields: [] }
    };
    files["review/bugs/nested/child.yaml"] = {
      apiVersion: "vellym.tasclub.com/v1", kind: "Ticket",
      metadata: { name: "nested-child", title: "Nested child" }, spec: { status: "new", blocks: [] }
    };
    for (const [file, resource] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(project.content, file)), { recursive: true });
      await writeFile(path.join(project.content, file), stringify(resource));
    }
    await use(project);
  }
});

ownershipTest("separate ticket folders isolate list, kanban and WBS and use the opened tracker on creation @UT-060-028 @UT-060-032", async ({ page, server, project }) => {
  for (const name of ["bugs", "risks"]) {
    await page.goto(`${server}/en/pages/${name}/`, { waitUntil: "networkidle" });
    for (const view of ["Ticket list", "Kanban", "WBS"]) {
      await page.getByRole("button", { name: view, exact: true }).click();
      const main = page.getByRole("main");
      await expect(main.getByRole("button", { name: `${name} example`, exact: true })).toBeVisible();
      await expect(main.getByRole("button", { name: `${name === "bugs" ? "risks" : "bugs"} example`, exact: true })).toHaveCount(0);
      await expect(main.getByRole("button", { name: "Nested child", exact: true })).toHaveCount(0);
    }
  }
  await page.locator('button[class*="_segment_"]').getByText("Settings", { exact: true }).click();
  await expect(page.getByTestId("ticket-folder")).toContainText("review/risks");
  await expect(page.getByTestId("ticket-folder").getByRole("textbox")).toHaveCount(0);
  expect(await page.getByTestId("ticket-folder").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("ticket-location.png") });
  await page.goto(`${server}/en/pages/risks/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Ticket list", exact: true }).click();
  await page.getByRole("button", { name: "New ticket", exact: true }).click();
  await expect(page.locator("#plugin-field-status")).toHaveValue("triage");
  await expect(page.locator("#plugin-field-severity")).toHaveValue("high");
  await expect(page.locator("#plugin-field-priority")).toHaveCount(0);
  const name = new URL(page.url()).pathname.split("/").filter(Boolean).at(-1)!;
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  const saved = path.join(project.content, "review/risks", `${name}.yaml`);
  await expect.poll(async () => readFile(saved, "utf8").catch(() => "")).toContain("triage");
  expect(parse(await readFile(saved, "utf8"))).toMatchObject({
    kind: "Ticket", spec: { status: "triage", fields: { severity: "high" } }
  });
  expect(await readdir(path.join(project.content, "review/bugs"))).not.toContain(`${name}.yaml`);
  await page.reload();
  await expect(page.getByRole("main")).toContainText("triage");
});

const sharedTest = test.extend({
  project: async ({ project }, use) => {
    for (const name of ["shared-a", "shared-b"]) {
      await writeFile(path.join(project.content, "review", `${name}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
        metadata: { name, title: name },
        spec: { ...(name === "shared-b" ? { ticketFolder: "../invalid" } : {}),
          statuses: [{ id: "todo", label: "To do", category: "open" }], fields: [] }
      }));
    }
    await use(project);
  }
});

sharedTest("CLI and screen diagnose shared and invalid Ticket folders", async ({ page, server, project }) => {
  const output = execFileSync(process.execPath, [cliPath, "validate", "--config", project.config, "--json"], { encoding: "utf8" });
  const diagnostics = JSON.parse(output).diagnostics;
  expect(diagnostics.filter((d: { code: string }) => d.code === "TICKET_TRACKER_FOLDER_SHARED")).toHaveLength(2);
  expect(diagnostics.filter((d: { code: string }) => d.code === "TICKET_TRACKER_FOLDER_INVALID")).toHaveLength(1);
  await page.goto(`${server}/en/pages/shared-a/`, { waitUntil: "networkidle" });
  await page.getByRole("complementary", { name: "Product" }).getByRole("button", { name: /^Settings/ }).click();
  // Diagnostics are part of the project settings, not just the command output.
  const shared = page.getByRole("listitem").filter({ hasText: "TICKET_TRACKER_FOLDER_SHARED" });
  await expect(shared).toHaveCount(2);
  await expect(shared.first()).toContainText("Set distinct ticketFolder values");
  await expect(page.getByRole("listitem").filter({ hasText: "TICKET_TRACKER_FOLDER_INVALID" })).toHaveCount(1);
});
