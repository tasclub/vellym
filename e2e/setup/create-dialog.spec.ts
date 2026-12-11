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
    await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill(title);
    await expect(page.getByTestId("create-path")).toHaveText(`review/${title.replace(" ", "-")}.yaml`);
    await expect(dialog).toContainText(`review/+${title.replace(" ", "-")}/`);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByTestId("plugin-list")).toBeVisible();
    await page.getByTestId("plugin-list").getByRole("button", { name: /create|new|add/i }).first().click();
    await page.getByRole("textbox", { name: "Page title", exact: true }).fill(`${title} ticket`);
    await page.getByTestId("document-save").click();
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
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Canvas title");
  await dialog.getByRole("textbox", { name: "File name", exact: true }).fill("my-canvas");
  await expect(page.getByTestId("create-path")).toHaveText("review/my-canvas.yaml");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Canvas", exact: true })).toBeVisible();
  expect(parse(await readFile(path.join(project.content, "review/my-canvas.yaml"), "utf8")).kind).toBe("DesignCanvas");
});
