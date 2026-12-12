import { execFileSync } from "node:child_process";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { cliPath, test as base, expect, openTreeRow } from "../fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await writeFile(project.pageFile, stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Page",
      metadata: { name: "topic", title: "Fixture topic", slug: "topic" },
      spec: { locale: "en", blocks: [{ id: "body", type: "rich-text", format: "commonmark",
        content: '<script>window.__xss=1</script>\n\n<img src=x onerror="window.__xss=1">\n\n[a](javascript:window.__xss=1)' }] }
    }));
    await writeFile(path.join(project.content, "tracker.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
      metadata: { name: "tracker", title: "Fixture tracker" },
      spec: { statuses: [{ id: "todo", label: "Todo", category: "open" }],
        fields: [{ id: "parent", label: "Parent", type: "reference" }], hierarchy: { parentField: "parent" } }
    }));
    await mkdir(path.join(project.content, "+tickets"));
    await writeFile(path.join(project.content, "+tickets", "one.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Ticket",
      metadata: { name: "one", title: "Fixture ticket" }, spec: { status: "todo", fields: {}, blocks: [] }
    }));
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    await mkdir(path.join(project.content, "target"));
    await writeFile(path.join(project.content, "target/_index.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Folder",
      metadata: { title: "Target folder" }, spec: { locale: "en", order: [] }
    }));
    for (const [file, kind, name, spec] of [
      ["canvas", "DesignCanvas", "csp-canvas", { formatVersion: 1 }],
      ["+boards/board", "DesignBoard", "board", { canvas: "csp-canvas", x: 40, y: 40,
        root: { id: "root", type: "frame", width: 420, height: 260, fills: [{ color: "#ffffff" }], children: [
          { id: "a", type: "rectangle", x: 20, y: 20, width: 80, height: 60, fills: [{ color: "#cc3333" }] },
          { id: "b", type: "ellipse", x: 60, y: 50, width: 80, height: 60, fills: [{ color: "#3333cc" }] }
        ] } }]
    ] as const) await writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
    }));
    await use(project);
  }
});
test.use({ plugins: ["tickets", "kanban", "wbs", "design"] });

test("document content cannot execute and navigation has no CSP violations", async ({ page, server }) => {
  await page.addInitScript(() => {
    (window as any).__violations = [];
    document.addEventListener("securitypolicyviolation", event => (window as any).__violations.push(event.violatedDirective));
  });
  await page.goto(server);
  // The first resource can be the design canvas, which opens as a workspace without the tree.
  await openTreeRow(page, { name: /Fixture topic/ });
  await expect(page.getByRole("heading", { name: "Fixture topic", exact: true })).toBeVisible();
  await page.getByRole("main").getByText("a", { exact: true }).click();
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  await page.getByTestId("document-edit").click();
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  await openTreeRow(page, { name: /Fixture tracker/ });
  await expect(page.getByTestId("plugin-list")).toBeVisible();
  const modes = page.getByRole("group").filter({ has: page.getByRole("button", { pressed: true }) }).first();
  for (const index of [1, 2, 3]) await modes.getByRole("button").nth(index).click();
  await openTreeRow(page, { name: /csp-canvas/ });
  await expect(page.getByTestId("design-viewport")).toBeVisible();
  await page.getByTestId("design-zoom-trigger").click();
  await page.getByTestId("design-zoom-reset").click();
  const a = (await page.getByTestId("design-node-a").boundingBox())!;
  const b = (await page.getByTestId("design-node-b").boundingBox())!;
  await page.mouse.click(a.x + 10, a.y + 10);
  await page.keyboard.down("Shift");
  await page.mouse.click(b.x + 70, b.y + 50);
  await page.keyboard.up("Shift");
  await page.getByTestId("design-tool-boolean").selectOption("subtract");
  await expect.poll(() => page.getByTestId("design-node-boolean-1").locator("path").first().getAttribute("d")).toMatch(/\d/);
  await page.getByTestId("design-present").click();
  await expect(page.getByTestId("design-presentation")).toBeVisible();
  await page.getByTestId("design-presentation-close").click();
  await page.getByTestId("design-fonts-open").click();
  await expect(page.getByTestId("design-fonts-search")).toBeVisible();
  await page.getByTestId("design-font-file").setInputFiles({ name: "brand.woff2", mimeType: "font/woff2", buffer: Buffer.from("wOF2-own-font") });
  await page.getByTestId("design-font-family").fill("Brand Sans");
  await page.getByTestId("design-font-upload").click();
  await expect(page.getByTestId("design-font-saved-Brand Sans")).toBeVisible();
  await page.getByTestId("design-fonts-close").click();
  await page.getByTestId("design-export-open").click();
  for (const format of ["png", "pdf"]) {
    await page.getByTestId("design-export-format").selectOption(format);
    const download = page.waitForEvent("download");
    await page.getByTestId("design-export-run").click();
    await download;
  }
  await page.getByTestId("design-export-close").click();
  // Wait for the actual autosave state before navigating away.
  await expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
  await openTreeRow(page, { name: /Target folder/ });
  await page.getByTestId("folder-add").click();
  await page.getByRole("menuitem", { name: "Page", exact: true }).click();
  await page.getByTestId("create-option-decision").check();
  await page.getByRole("textbox", { name: "Name Required", exact: true }).fill("Our decision");
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Page title", exact: true })).toHaveValue("Our decision");
  expect(await page.evaluate(() => (window as any).__violations)).toEqual([]);
});

const setupTest = base.extend({
  project: async ({ project }, use) => {
    await unlink(project.config);
    await use(project);
  }
});
setupTest("initial setup has no CSP violations", async ({ page, server }) => {
  await page.addInitScript(() => {
    (window as any).__violations = [];
    document.addEventListener("securitypolicyviolation", event => (window as any).__violations.push(event.violatedDirective));
  });
  await page.goto(server);
  for (let i = 0; i < 2; i++) await page.getByTestId("setup-next").click();
  await page.getByTestId("setup-create").click();
  await expect(page.getByTestId("setup-wizard")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__violations)).toEqual([]);
});

test("static build loads under its CSP", async ({ project, staticServer, page }) => {
  execFileSync(process.execPath, [cliPath, "build", "--config", project.config], { cwd: project.root });
  const [build] = await readdir(path.join(project.root, "dist"));
  const origin = await staticServer(path.join(project.root, "dist", build!), "/site");
  await page.addInitScript(() => {
    (window as any).__violations = [];
    document.addEventListener("securitypolicyviolation", event => (window as any).__violations.push(event.violatedDirective));
  });
  await page.goto(`${origin}/site/`, { waitUntil: "networkidle" });
  await openTreeRow(page, { name: /Fixture topic/ });
  await expect(page.getByRole("heading", { name: "Fixture topic", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__violations)).toEqual([]);
});
