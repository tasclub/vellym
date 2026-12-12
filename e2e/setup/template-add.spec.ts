import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { parse, stringify } from "yaml";
import { cliPath, test as base, expect } from "../fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "target"));
    await writeFile(path.join(project.content, "target/_index.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Folder",
      metadata: { title: "Target folder" }, spec: { locale: "en", order: [] }
    }));
    await writeFile(path.join(project.root, "VELLYM.md"), "Original guide\n");
    await use(project);
  }
});

const treeTest = test.extend({
  project: async ({ project }, use) => {
    await writeFile(path.join(project.content, "target/child.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Page",
      metadata: { name: "tree-child", title: "Tree child" },
      spec: { locale: "en", blocks: [] }
    }));
    await use(project);
  }
});

treeTest.describe("tree creation", () => {
  treeTest.use({ plugins: ["tickets"] });
  treeTest("starts at root from an open nested page and can change template destination", async ({ page, server, project }) => {
    await page.goto(`${server}/en/pages/tree-child/`);
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("menuitem", { name: "Ticket tracker", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Create in")).toHaveValue("");
    await expect(dialog.getByLabel("Create in").locator("option:checked")).toHaveText("Document root");
    await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Root tracker");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("button", { name: "Save and create", exact: true }).click();
    await expect.poll(async () => (await readdir(project.content)).some(name => name.startsWith("root-tracker") && name.endsWith(".yaml"))).toBe(true);
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("menuitem", { name: "Page", exact: true }).click();
    await expect(page.getByTestId("create-dialog")).toBeVisible();
    await page.getByTestId("create-option-decision").check();
    await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Tree decision");
    await expect(page.getByTestId("create-path")).toContainText("tree-decision.yaml");
    await dialog.getByLabel("Create in").selectOption("target");
    await expect(page.getByTestId("create-path")).toContainText("target/tree-decision.yaml");
    await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
  });
});

test("creates and opens a named document in the current folder @CORE-MANUAL-E01", async ({ page, server, project }, testInfo) => {
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await expect(page.getByTestId("folder-add")).toHaveText("+ New");
  await page.getByTestId("folder-add").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Page", "Folder", "Create a set…"]);
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  const destination = dialog.getByLabel("Create in");
  expect(await destination.evaluate(node => {
    const input = node.getBoundingClientRect();
    const label = node.parentElement!.getBoundingClientRect();
    return Math.abs(input.width - label.width) < 1;
  })).toBe(true);
  const option = page.getByTestId("create-option-decision");
  await expect(option.locator("xpath=..")).toHaveCSS("display", "grid");
  await expect(option.locator("xpath=..")).toHaveCSS("border-top-style", "solid");
  await page.getByTestId("create-option-decision").check();
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Our decision");
  await expect(page.getByTestId("create-path")).toContainText("target/our-decision.yaml");
  await expect(page.getByTestId("create-guide")).not.toBeChecked();
  expect(await readdir(path.join(project.content, "target"))).toEqual(["_index.yaml"]);
  await page.getByTestId("create-guide").check();
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("template-preview.png") });
  expect(await page.getByRole("dialog").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Page title", exact: true })).toHaveValue("Our decision");
  expect(await readFile(path.join(project.content, "target/our-decision.yaml"), "utf8")).toContain("Our decision");
  expect(await readFile(path.join(project.root, "VELLYM.md"), "utf8")).toContain("vellym:guide:add-template-decision");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Our decision" })).toBeVisible();
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await page.getByTestId("folder-add").click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  await page.getByTestId("create-option-decision").check();
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Another decision");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Page title", exact: true })).toHaveValue("Another decision");
  expect(await readFile(path.join(project.content, "target/another-decision.yaml"), "utf8")).toContain("Another decision");
});

test("adds two distinct sprint folders with a required name @CORE-MANUAL-E03", async ({ page, server, project }) => {
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  for (let index = 0; index < 2; index++) {
    await page.getByTestId("folder-add").click();
    await page.getByRole("menuitem", { name: "Create a set…", exact: true }).click();
    await page.getByTestId("template-add-option-sprint").check();
    await expect(page.getByTestId("template-add-create")).toBeDisabled();
    await page.getByTestId("template-add-name").fill("Iteration");
    await expect(page.getByTestId("template-add-preview")).toContainText(index ? "target/iteration-2/" : "target/iteration/");
    await expect(page.getByTestId("template-add-create")).toBeEnabled();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByTestId("template-add-create").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  expect(await readdir(path.join(project.content, "target"))).toEqual(["_index.yaml", "iteration", "iteration-2"]);
  expect(await readFile(path.join(project.root, "VELLYM.md"), "utf8")).toBe("Original guide\n");
});

test("keeps the set preview stable while updating its name", async ({ page, server, project }) => {
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await page.getByTestId("folder-add").click();
  await page.getByRole("menuitem", { name: "Create a set…", exact: true }).click();
  await page.getByTestId("template-add-option-sprint").check();

  const name = page.getByTestId("template-add-name");
  const preview = page.getByTestId("template-add-preview");
  const dialog = page.getByRole("dialog");
  await name.fill("Iteration");
  await expect(preview).toContainText("target/iteration/");
  const initialHeight = await dialog.evaluate(node => node.getBoundingClientRect().height);

  await name.fill("");
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute("aria-busy", "true");
  await expect(preview).toHaveCSS("opacity", "0.5");
  await expect(page.getByTestId("template-add-create")).toBeDisabled();
  expect(await dialog.evaluate(node => node.getBoundingClientRect().height)).toBe(initialHeight);

  for (const character of "Planning") {
    await name.press(character);
    await expect(preview).toBeVisible();
    expect(await dialog.evaluate(node => node.getBoundingClientRect().height)).toBe(initialHeight);
  }

  await expect(preview).toContainText("target/planning/");
  await expect(preview).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("template-add-create")).toBeEnabled();
  await page.getByTestId("template-add-create").click();
  await expect(dialog).toHaveCount(0);
  expect(await readdir(path.join(project.content, "target"))).toContain("planning");
});

test("previews existing files and unavailable contributions as skips", async ({ page, server, project }) => {
  await writeFile(path.join(project.content, "target/roadmap.yaml"), "Existing user file\n");
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await page.getByTestId("folder-add").click();
  await page.getByRole("menuitem", { name: "Create a set…", exact: true }).click();
  await page.getByTestId("template-add-option-planning").check();
  const preview = page.getByTestId("template-add-preview");
  await expect(preview).toContainText("target/roadmap.yaml");
  await expect(preview).toContainText("Plugin is not enabled");
  await expect(preview).toContainText("Skip");
  await expect(page.getByTestId("template-add-create")).toBeEnabled();
  expect(await readdir(path.join(project.content, "target"))).toEqual(["_index.yaml", "roadmap.yaml"]);
  await page.getByTestId("template-add-create").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await readFile(path.join(project.content, "target/roadmap.yaml"), "utf8")).toBe("Existing user file\n");
});

test("hides the guide opt-in when absent and refuses a stale preview without creating @CORE-MANUAL-E01", async ({ context, server, project }) => {
  // This scenario intentionally causes a browser network error. Use a separate
  // context-owned page and exclude only that exact, asserted 409 console entry.
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() !== "error") return;
    if (message.location().url === `${server}/api/v1/templates/apply` &&
        message.text() === "Failed to load resource: the server responded with a status of 409 (Conflict)") return;
    errors.push(message.text());
  });
  await unlink(path.join(project.root, "VELLYM.md"));
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await page.getByTestId("folder-add").click();
  await page.getByRole("menuitem", { name: "Create a set…", exact: true }).click();
  await page.getByTestId("template-add-option-sprint").check();
  await page.getByTestId("template-add-name").fill("Stale decision");
  await expect(page.getByTestId("template-add-create")).toBeEnabled();
  await expect(page.getByTestId("template-add-guide")).toHaveCount(0);
  await writeFile(project.config, (await readFile(project.config, "utf8")) + "\n# External edit\n");
  const rejected = page.waitForResponse(response => response.url() === `${server}/api/v1/templates/apply`);
  await page.getByTestId("template-add-create").click();
  expect((await rejected).status()).toBe(409);
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("template-add-create")).toBeDisabled();
  expect(await readdir(path.join(project.content, "target"))).toEqual(["_index.yaml"]);
  await page.close();
  expect(errors).toEqual([]);
});

test.describe("plugin contributions", () => {
  test.use({ plugins: ["tickets"] });
  test("creates a plugin management resource and one record @CORE-MANUAL-E02", async ({ page, server, project }) => {
    await page.goto(server);
    await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
    await page.getByTestId("folder-add").click();
    await page.getByRole("menuitem", { name: "Ticket tracker", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Create Ticket tracker", exact: true })).toBeVisible();
    await page.getByTestId("create-option-tickets:work").check();
    await page.getByRole("textbox", { name: "Name Required", exact: true }).fill("Work");
    await expect(page.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
    expect(await readdir(path.join(project.content, "target"))).toEqual(["_index.yaml"]);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByTestId("plugin-list")).toBeVisible();
    const trackerFile = (await readdir(path.join(project.content, "target"))).find(file => file !== "_index.yaml" && file.endsWith(".yaml"));
    expect(trackerFile).toBeTruthy();
    const tracker = parse(await readFile(path.join(project.content, "target", trackerFile!), "utf8"));
    expect(tracker.kind).toBe("TicketTracker");
    expect(tracker.spec.statuses.length).toBeGreaterThan(0);
    expect(tracker.spec.fields.length).toBeGreaterThan(0);
    await page.getByTestId("plugin-list").getByRole("button", { name: /create|new|add/i }).first().click();
    await expect(page.getByTestId("document-save")).toBeVisible();
    await page.getByRole("textbox", { name: "Page title", exact: true }).fill("New fixture task");
    await page.getByTestId("document-save").click();
    await expect.poll(async () => {
      const files = await readdir(path.join(project.content, "target/+work"));
      return files.length;
    }).toBe(1);
    await expect(page.getByRole("heading", { level: 1, name: "New fixture task" })).toBeVisible();
    await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
    await page.getByTestId("folder-add").click();
    await page.getByRole("menuitem", { name: "Ticket tracker", exact: true }).click();
    await page.getByTestId("create-option-tickets:work").check();
    await page.getByRole("textbox", { name: "Name Required", exact: true }).fill("Work");
    await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("A file with the same name already exists.");
    await expect(page.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
  });
});

const japanese = test.extend({
  project: async ({ project }, use) => {
    await writeFile(project.config, (await readFile(project.config, "utf8")).replace("language: en", "language: ja"));
    await use(project);
  }
});

japanese("Japanese template selection is accessible at 768px", async ({ page, server }, testInfo) => {
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByTestId("folder-add").click();
  await expect(page.getByRole("menuitem")).toHaveText(["ページ", "フォルダ", "まとめて作る…"]);
  await page.getByRole("menuitem", { name: "ページ", exact: true }).click();
  await expect(page.getByTestId("create-language")).toHaveValue("ja");
  await page.getByTestId("create-option-decision").check();
  await page.getByRole("textbox", { name: "名前 必須", exact: true }).fill("設計の決定");
  await expect(page.getByRole("button", { name: "作成", exact: true })).toBeEnabled();
  await expect(page.getByTestId("create-guide")).not.toBeChecked();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.getByRole("dialog").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("template-ja-768.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("folder-add")).toBeFocused();
});

test("set language invalidates old previews and localizes generated folders and documents @UT-060-039", async ({ page, server, project }) => {
  let releaseOld!: () => void;
  const oldGate = new Promise<void>(resolve => { releaseOld = resolve; });
  let oldStarted!: () => void;
  const oldRequest = new Promise<void>(resolve => { oldStarted = resolve; });
  await page.route("**/api/v1/templates/plan", async route => {
    const input = route.request().postDataJSON();
    if (input.id === "planning" && input.language === "en") {
      const response = await route.fetch();
      oldStarted();
      await oldGate;
      await route.fulfill({ response });
    } else await route.continue();
  });
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await page.getByTestId("folder-add").click();
  await page.getByRole("menuitem", { name: "Create a set…", exact: true }).click();
  await expect(page.getByTestId("create-language")).toHaveValue("en");
  await page.getByTestId("template-add-option-planning").check();
  await oldRequest;
  await page.getByTestId("create-language").selectOption("ja");
  await expect(page.getByTestId("template-add-create")).toBeDisabled();
  await expect(page.getByTestId("template-add-option-planning")).toBeChecked();
  await expect(page.getByTestId("template-add-preview")).toContainText("target/ロードマップ.yaml");
  const oldResponse = page.waitForResponse(response => response.url().endsWith("/templates/plan") &&
    response.request().postDataJSON().language === "en");
  releaseOld();
  await oldResponse;
  await expect(page.getByTestId("template-add-preview")).toContainText("target/ロードマップ.yaml");
  await expect(page.getByTestId("template-add-create")).toBeEnabled();
  await page.getByTestId("template-add-create").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const roadmap = parse(await readFile(path.join(project.content, "target/ロードマップ.yaml"), "utf8"));
  expect(roadmap.spec.locale).toBe("ja");
  expect(await readdir(path.join(project.content, "target"))).not.toContain("roadmap.yaml");

  // A repeated set creates its own localized Folder document.
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await page.getByTestId("folder-add").click();
  await page.getByRole("menuitem", { name: "Create a set…", exact: true }).click();
  await page.getByTestId("create-language").selectOption("ja");
  await page.getByTestId("template-add-option-sprint").check();
  await page.getByTestId("template-add-name").fill("反復");
  await expect(page.getByTestId("template-add-create")).toBeEnabled();
  await page.getByTestId("template-add-create").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(parse(await readFile(path.join(project.content, "target/反復/_index.yaml"), "utf8")).spec.locale).toBe("ja");
});

test("uses an arbitrary plugin group without ticket-specific classification", async ({ page, server }) => {
  // The synthetic catalog entry has no server-side resource contribution. Mock
  // its optional guide discovery as well, rather than racing a real 400 at teardown.
  await page.route("**/api/v1/templates/plan", async route => {
    const request = route.request().postDataJSON();
    if (request.id === "custom:thing") await route.fulfill({ json: {
      data: { request, files: [], identities: [], planHash: "", guide: { available: false } }
    } });
    else await route.continue();
  });
  await page.route("**/api/v1/setup/catalog?*", async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.resources = [{ id: "custom:thing", group: "Custom resources", title: "Thing", description: "Custom template" }];
    await route.fulfill({ response, json: body });
  });
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await page.getByTestId("folder-add").click();
  await page.getByRole("menuitem", { name: "Custom resources", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Create Custom resources" })).toBeVisible();
  await expect(page.getByTestId("create-option-custom:thing")).toBeVisible();
  await expect(page.getByTestId("create-option-blank")).toHaveCount(0);
  await expect(dialog).toContainText("Custom template");
  await dialog.getByRole("textbox", { name: "Name Required", exact: true }).fill("Thing");
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
  await page.getByTestId("create-option-custom:thing").check();
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
});

test("does not expose creation in a static build", async ({ project, staticServer, page }) => {
  test.setTimeout(120_000);
  execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { timeout: 90_000 });
  const [build] = await readdir(path.join(project.root, "dist"));
  const origin = await staticServer(path.join(project.root, "dist", build!), "/site");
  await page.goto(`${origin}/site/`);
  await page.getByRole("treegrid").getByRole("row", { name: /Target folder/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Target folder" })).toBeVisible();
  for (const id of ["folder-add"]) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
});
