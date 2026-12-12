import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { parse, stringify } from "yaml";
import { test as base, expect, openTreeRow } from "../fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "review"));
    await writeFile(path.join(project.content, "review/_index.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Folder",
      metadata: { title: "Review" }, spec: { locale: "en", order: [] }
    }));
    await use(project);
  }
});
test.use({ plugins: ["tickets", "design"] });

test("one create action opens a blank page for editing at the displayed path", async ({ page, server, project }) => {
  await page.goto(server);
  await page.getByRole("button", { name: "Create in Review", exact: true }).click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio", { name: "Blank", exact: true })).toBeChecked();
  await expect(page.getByTestId("create-language")).toHaveValue("en");
  const name = dialog.getByRole("textbox", { name: "Name Required", exact: true });
  const file = dialog.getByRole("textbox", { name: "File name", exact: true });
  await name.fill("QA 設計");
  await expect(file).toHaveValue("QA-設計");
  await expect(page.getByTestId("create-path")).toHaveText("review/QA-設計.yaml");
  await file.fill("Chosen!");
  await expect(page.getByTestId("create-path")).toHaveText("review/chosen.yaml");
  await name.fill("Changed title");
  await expect(file).toHaveValue("chosen");
  await dialog.getByLabel("Create in").selectOption("");
  await expect(page.getByTestId("create-path")).toHaveText("chosen.yaml");
  await dialog.getByLabel("Create in").selectOption("review");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("create-page.png") });
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Page title", exact: true })).toHaveValue("Changed title");
  expect(parse(await readFile(path.join(project.content, "review/chosen.yaml"), "utf8")).metadata.title).toBe("Changed title");
});

test("template names only fill an empty name; existing paths block creation and edits recover", async ({ page, server }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(server);
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByRole("textbox", { name: "Name Required", exact: true });
  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds).toMatchObject({ width: 560, height: 536 });
  await page.getByTestId("create-option-decision").check();
  expect(await dialog.boundingBox()).toEqual(bounds);
  await expect(name).not.toBeEmpty();
  await name.fill("Keep this");
  expect(await dialog.boundingBox()).toEqual(bounds);
  await page.getByTestId("create-option-roadmap").check();
  expect(await dialog.boundingBox()).toEqual(bounds);
  await expect(name).toHaveValue("Keep this");
  await dialog.getByRole("textbox", { name: "File name", exact: true }).fill("topic");
  await expect(dialog.getByRole("alert")).toHaveText("A file with the same name already exists.");
  expect(await dialog.boundingBox()).toEqual(bounds);
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "File name", exact: true }).fill("new-topic");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
  const heading = dialog.getByRole("heading");
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  const submit = dialog.getByRole("button", { name: "Create", exact: true });
  const fixedBounds = await Promise.all([heading.boundingBox(), close.boundingBox(), submit.boundingBox()]);
  const scrollTop = await page.getByTestId("create-dialog").evaluate(form => {
    const body = form.parentElement!;
    body.scrollTop = body.scrollHeight;
    return body.scrollTop;
  });
  expect(scrollTop).toBeGreaterThan(0);
  expect(await Promise.all([heading.boundingBox(), close.boundingBox(), submit.boundingBox()])).toEqual(fixedBounds);
  expect(await dialog.boundingBox()).toEqual(bounds);
  await page.screenshot({ path: testInfo.outputPath("fixed-dialog.png") });
});

test("server conflicts stay under the file name without closing the dialog", async ({ context, server, project }) => {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() !== "error") return;
    if (message.location().url === `${server}/api/v1/structure/apply` &&
      message.text() === "Failed to load resource: the server responded with a status of 409 (Conflict)") return;
    errors.push(message.text());
  });
  await page.goto(server);
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Race");
  await page.route("**/api/v1/structure/apply", async route => {
    await writeFile(path.join(project.content, "race.yaml"), "Existing file\n");
    const response = await route.fetch();
    expect(response.status()).toBe(409);
    await route.fulfill({ response });
  });
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("A file with the same name already exists.");
  await expect(dialog.locator("#create-file-hint")).toContainText("A file with the same name already exists.");
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
  expect(await readFile(path.join(project.content, "race.yaml"), "utf8")).toBe("Existing file\n");
  await page.close();
  expect(errors).toEqual([]);
});

test("the same QA template can create two isolated trackers in one folder", async ({ page, server, project }) => {
  await page.goto(server);
  for (const title of ["QA 設計", "QA テスト"]) {
    await openTreeRow(page, { name: /Review/ });
    await page.getByTestId("folder-add").click();
    await page.getByRole("menuitem", { name: "Ticket tracker", exact: true }).click();
    await page.getByTestId("create-option-tickets:qa").check();
    const dialog = page.getByRole("dialog");
    await expect(page.getByTestId("create-language")).toHaveCount(0);
    await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill(title);
    await expect(page.getByTestId("create-path")).toHaveText(`review/${title.replace(" ", "-")}.yaml`);
    await expect(dialog).toContainText(`review/+${title.replace(" ", "-")}/`);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByTestId("plugin-list")).toBeVisible();
    await page.getByTestId("plugin-list").getByRole("button", { name: /create|new|add/i }).first().click();
    await page.getByRole("textbox", { name: "Page title", exact: true }).fill(`${title} ticket`);
    await page.getByTestId("document-save").click();
    // The file is written before the screen hears back; leave only once the editor is closed.
    await expect(page.getByTestId("document-edit")).toBeVisible();
    await expect.poll(async () => (await readdir(path.join(project.content, `review/+${title.replace(" ", "-")}`)).catch(() => [])).length).toBe(1);
  }
  const trackers = await Promise.all(["QA-設計", "QA-テスト"].map(async stem =>
    parse(await readFile(path.join(project.content, `review/${stem}.yaml`), "utf8"))));
  for (let index = 0; index < trackers.length; index++) {
    await page.goto(`${server}/en/pages/${trackers[index].metadata.name}/`);
    await expect(page.getByTestId("plugin-list")).toContainText(index === 0 ? "QA 設計 ticket" : "QA テスト ticket");
    await expect(page.getByTestId("plugin-list")).not.toContainText(index === 0 ? "QA テスト ticket" : "QA 設計 ticket");
  }
});

test("canvas creation uses the same fields, no template list, and opens the canvas", async ({ page, server, project }) => {
  await page.goto(server);
  await page.getByRole("button", { name: "Create in Review", exact: true }).click();
  await page.getByRole("menuitem", { name: "Design canvas", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(page.getByTestId("create-language")).toHaveCount(0);
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Canvas title");
  await dialog.getByRole("textbox", { name: "File name", exact: true }).fill("my-canvas");
  await expect(page.getByTestId("create-path")).toHaveText("review/my-canvas.yaml");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Canvas", exact: true })).toBeVisible();
  expect(parse(await readFile(path.join(project.content, "review/my-canvas.yaml"), "utf8")).kind).toBe("DesignCanvas");
});

test("creation language localizes page templates, retains selection, caches catalogs and resets on reopen @UT-060-039", async ({ page, server, project }) => {
  let japaneseCatalogs = 0;
  page.on("request", request => {
    if (request.url().includes("/setup/catalog?") && new URL(request.url()).searchParams.get("language") === "ja") japaneseCatalogs++;
  });
  await page.goto(server);
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const language = page.getByTestId("create-language");
  await page.getByTestId("create-option-decision").check();
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Localized decision");
  await language.selectOption("ja");
  await expect(page.getByTestId("create-option-decision")).toBeChecked();
  await expect(page.getByTestId("create-option-decision").locator("..")).toContainText("決定");
  await language.selectOption("en");
  await expect(page.getByTestId("create-option-decision").locator("..")).toContainText("Decision");
  await language.selectOption("ja");
  await expect(page.getByTestId("create-option-decision")).toBeChecked();
  await expect(dialog.getByRole("textbox", { name: "Name Required", exact: true })).toHaveValue("Localized decision");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(japaneseCatalogs).toBe(1);
  const created = parse(await readFile(path.join(project.content, "localized-decision.yaml"), "utf8"));
  expect(created.spec.locale).toBe("ja");
  expect(created.spec.blocks[0].content).toContain("決定");

  await page.goto(server);
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  await expect(language).toHaveValue("en");
  await language.selectOption("ja");
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Japanese blank");
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(parse(await readFile(path.join(project.content, "japanese-blank.yaml"), "utf8")).spec.locale).toBe("ja");
});

test("folder creation records a non-display language and invalidates a reviewed plan @UT-060-039", async ({ page, server, project }) => {
  await page.goto(server);
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Folder", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(page.getByTestId("create-language")).toHaveValue("en");
  await dialog.getByRole("textbox", { name: "Folder name", exact: true }).fill("Japanese folder");
  await dialog.getByRole("button", { name: "Review", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Create with these settings", exact: true })).toBeVisible();
  await page.getByTestId("create-language").selectOption("ja");
  await expect(dialog.getByRole("button", { name: "Create with these settings", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Review", exact: true }).click();
  await dialog.getByRole("button", { name: "Create with these settings", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(parse(await readFile(path.join(project.content, "Japanese folder/_index.yaml"), "utf8")).spec.locale).toBe("ja");
});

test("late catalogs cannot replace the current language and missing template IDs reset to blank @UT-060-039", async ({ page, server }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const requestStarted = new Promise<void>(resolve => { started = resolve; });
  await page.route("**/api/v1/setup/catalog?*", async route => {
    const response = await route.fetch();
    if (new URL(route.request().url()).searchParams.get("language") !== "ja") {
      await route.fulfill({ response });
      return;
    }
    const body = await response.json();
    body.data.templates = body.data.templates.filter((entry: { id: string }) => entry.id !== "decision");
    started();
    await gate;
    await route.fulfill({ response, json: body });
  });
  await page.goto(server);
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  await page.getByTestId("create-option-decision").check();
  await page.getByTestId("create-language").selectOption("ja");
  await requestStarted;
  await expect(page.getByRole("dialog").getByRole("button", { name: "Create", exact: true })).toBeDisabled();
  await page.getByTestId("create-language").selectOption("en");
  release();
  await expect(page.getByTestId("create-option-decision")).toBeChecked();
  await page.getByTestId("create-language").selectOption("ja");
  await expect(page.getByTestId("create-option-decision")).toHaveCount(0);
  await expect(page.getByTestId("create-option-blank")).toBeChecked();
});
