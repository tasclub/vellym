import { execFileSync } from "node:child_process";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { stringify } from "yaml";
import { test, expect, cliPath } from "../fixtures.js";

// Preserve the legacy checks, not merely the screens they happened to visit.
const pageYaml = (name: string, title: string, content: string) => stringify({
  apiVersion: "vellym.tasclub.com/v1", kind: "Page", metadata: { name, title },
  spec: { locale: "en", blocks: [{ id: "body", type: "rich-text", content }] }
});
const interaction = test.extend({
  plugins: ["tickets", "kanban", "wbs"],
  project: async ({ project }, use) => {
    await unlink(project.pageFile);
    await mkdir(path.join(project.content, "+tickets"));
    await mkdir(path.join(project.content, "manual-destination"));
    await mkdir(path.join(project.content, "docs"));
    await writeFile(path.join(project.content, "docs/_index.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "Folder",
      metadata: { title: "Documents" }, spec: { locale: "en" }
    }));
    for (const [name, title, body] of [
      ["guide", "Guide", "alpha omega"],
      ["notes", "Notes", "Second body"],
      ["other", "Other page", "Original other content"],
      ["reading", "Reading test", ["## Reading anchor", ...Array.from({ length: 60 },
        (_, i) => `Paragraph ${i + 1}: This long document keeps enough content below the fold.`)].join("\n\n")]
    ] as const) await writeFile(path.join(project.content, `${name}.yaml`), pageYaml(name, title, body));
    const paragraphs = Array.from({ length: 16 }, (_, i) => `Paragraph ${i + 1}`).join("\n");
    for (const name of ["one", "two"]) {
      await writeFile(path.join(project.content, `docs/${name}.yaml`), pageYaml(name, name === "one" ? "One" : "Two", paragraphs));
    }
    await writeFile(path.join(project.content, "tracker.yaml"), stringify({
      apiVersion: "vellym.tasclub.com/v1", kind: "TicketTracker",
      metadata: { name: "tracker", title: "Work" },
      spec: { statuses: [
        { id: "open", label: "Open", category: "open" },
        { id: "done", label: "Done", category: "closed" }
      ], fields: [
        { id: "priority", label: "Priority", type: "select", options: [{ value: "high", label: "High" }] },
        { id: "owner", label: "Owner", type: "text", listColumn: true }
      ] }
    }));
    for (const [name, title] of [["ticket-one", "First ticket"], ["ticket-two", "Second ticket"]]) {
      await writeFile(path.join(project.content, `+tickets/${name}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind: "Ticket", metadata: { name, title },
        spec: { status: "open", fields: { priority: "high", owner: "Alice" },
          blocks: [{ id: "body", type: "rich-text", content: "alpha omega" }] }
      }));
    }
    await use(project);
  }
});

async function noNativeButtons(page: Page, screen: string) {
  const native = await page.locator("button").evaluateAll(buttons => buttons.flatMap(button => {
    const style = getComputedStyle(button), rect = button.getBoundingClientRect();
    return button.getAttribute("aria-label") !== "Dismiss" && rect.width > 1 && rect.height > 1 &&
      (style.borderStyle === "outset" || style.backgroundColor === "rgb(239, 239, 239)")
      ? [button.getAttribute("aria-label") || button.textContent?.trim() || "(unlabelled)"] : [];
  }));
  expect(native, `${screen}: native buttons`).toEqual([]);
}
const gitAt = (root: string) => (...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
function initGit(root: string) {
  const git = gitAt(root);
  git("init", "-q");
  git("config", "user.name", "Interaction test");
  git("config", "user.email", "interaction@example.invalid");
  git("config", "commit.gpgSign", "false");
  git("add", "content");
  git("commit", "-qm", "Fixture");
  return git;
}

const nativeTest = interaction.extend({
  project: async ({ project }, use) => {
    initGit(project.root);
    for (const [name, number] of [["one", 8], ["two", 9]] as const) {
      const file = path.join(project.content, `docs/${name}.yaml`);
      await writeFile(file, (await readFile(file, "utf8")).replace(`Paragraph ${number}`, `Edited paragraph ${number}`));
    }
    await use(project);
  }
});
nativeTest("native-buttons: every legacy surface and selected Git row", async ({ page, server }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${server}/en/pages/one/`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "One" })).toBeVisible();
  await noNativeButtons(page, "document display");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByRole("heading", { name: /One.*History/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Diff", exact: true }).locator("table")).toBeVisible();
  await noNativeButtons(page, "document history");
  await page.getByRole("option").filter({ hasText: "Fixture" }).click();
  await expect(page.getByRole("button", { name: "Show this version", exact: true })).toBeVisible();
  await noNativeButtons(page, "selected commit and diff controls");
  await page.getByRole("button", { name: "Back to document", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await noNativeButtons(page, "document editor");
  await page.getByRole("button", { name: "Page settings", exact: true }).click();
  await noNativeButtons(page, "page settings");
  await page.getByRole("button", { name: "Add language", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Add a language to this page" })).toBeVisible();
  await noNativeButtons(page, "page language dialog");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await page.locator('[contenteditable="true"]').first().click();
  await page.keyboard.type(" draft");
  await expect(page.getByText("Unsaved", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: "Unsaved changes" })).toBeVisible();
  await noNativeButtons(page, "unsaved changes");
  await page.getByRole("dialog").getByRole("button", { name: "Discard changes" }).click();
  await page.getByRole("treegrid").getByText("Documents", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Documents", level: 1 })).toBeVisible();
  await noNativeButtons(page, "folder display");
  await page.getByRole("button", { name: "Actions for Documents" }).click();
  await page.getByRole("menuitem", { name: "Edit display info" }).click();
  await expect(page.getByRole("tablist", { name: "Folder language to edit" })).toBeVisible();
  await noNativeButtons(page, "folder editor");
  await page.getByRole("button", { name: "Add language", exact: true }).click();
  const language = page.getByRole("dialog", { name: "Add a language to this folder" });
  await expect(language).toBeVisible();
  await noNativeButtons(page, "folder language dialog");
  await language.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("dialog", { name: "Edit folder info" }).getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Expand all", exact: true }).click();
  await page.getByRole("button", { name: "Create in Documents", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await noNativeButtons(page, "document tree");
  await page.goto(`${server}/en/pages/tracker/`, { waitUntil: "networkidle" });
  await page.locator('button[class*="_segment_"]').getByText("Settings", { exact: true }).click();
  await noNativeButtons(page, "settings");
  await page.goto(`${server}/en/pages/one/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Open full-text search" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await noNativeButtons(page, "search dialog");
  await page.keyboard.press("Escape");
  await page.goto(`${server}/en/pages/tracker/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Ticket list", exact: true }).click();
  await page.getByRole("button", { name: /Filters/ }).click();
  await noNativeButtons(page, "ticket list");
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await noNativeButtons(page, "kanban");
  await page.getByRole("button", { name: "WBS", exact: true }).click();
  const actions = page.getByRole("button", { name: /: Row actions$/ }).first();
  await actions.focus();
  await actions.press("Enter");
  await expect(page.getByRole("group", { name: "Row actions" })).toBeVisible();
  await noNativeButtons(page, "WBS");
  await page.goto(`${server}/en/pages/one/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /^Changes \(/ }).first().click();
  await expect(page.getByRole("heading", { name: "Uncommitted changes", exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /unchanged lines/ }).first()).toBeVisible();
  await noNativeButtons(page, "git changes");
  const rowStyle = await page.locator('section[aria-labelledby="uncommitted-heading"] ul button[aria-pressed="true"]').evaluate(button => {
    const style = getComputedStyle(button);
    return { background: style.backgroundColor, border: style.borderTopWidth };
  });
  const selectedBackground = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--selected-bg)";
    document.body.append(probe);
    const background = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return background;
  });
  expect(rowStyle).toEqual({ background: selectedBackground, border: "0px" });
});
const setupTest = test.extend({
  project: async ({ project }, use) => {
    await unlink(project.config);
    await use(project);
  }
});
setupTest("native-buttons: setup without config", async ({ page, server }) => {
  await page.goto(server, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await noNativeButtons(page, "setup without config");
});

const railTest = test.extend({
  project: async ({ project }, use) => {
    const remote = path.join(project.root, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    const git = initGit(project.root);
    git("branch", "-M", "main");
    git("remote", "add", "origin", remote);
    // Local bare fixture only; never contacts or pushes to an external repository.
    git("push", "-qu", "origin", "main");
    await use(project);
  }
});
railTest("rail-icons: clean/untracked/ahead markers on desktop and mobile", async ({ page, project, server }, info) => {
  const git = gitAt(project.root);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server}/en/pages/topic/`, { waitUntil: "networkidle" });
  const changes = async (uncommitted: number, ahead: number, dot: boolean) => {
    const button = page.getByRole("button", { name: `Changes (${uncommitted} uncommitted · ${ahead} unpushed)`, exact: true });
    await expect(button).toBeVisible();
    await expect(button.locator("svg")).toHaveCount(1);
    await expect(button.locator("svg")).toHaveAttribute("viewBox", "0 0 16 16");
    await expect(button.locator("svg")).toHaveAttribute("stroke", "currentColor");
    await expect(button.locator("svg circle")).toHaveCount(3);
    expect(await button.innerText()).not.toMatch(/[⇅•]/);
    await expect(button.locator('span[aria-hidden="true"]')).toHaveCount(dot ? 1 : 0);
  };
  await changes(0, 0, false);
  // The rail's global Settings button (the tracker view of the same name is not on this page).
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await expect(settings.locator("svg")).toHaveCount(1);
  await expect(settings.locator("svg")).toHaveAttribute("viewBox", "0 0 16 16");
  await expect(settings.locator("svg")).toHaveAttribute("stroke", "currentColor");
  await expect(settings.locator("svg circle")).toHaveCount(1);
  await writeFile(path.join(project.content, "pending.txt"), "pending\n");
  await page.reload({ waitUntil: "networkidle" });
  await changes(1, 0, true);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: info.outputPath("rail-icons-1440.png") });
  git("add", "content/pending.txt");
  git("commit", "-qm", "pending change");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: "networkidle" });
  await changes(0, 1, true);
  await page.screenshot({ path: info.outputPath("rail-icons-390.png") });
  git("push", "-q", "origin", "main");
  await page.reload({ waitUntil: "networkidle" });
  await changes(0, 0, false);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload({ waitUntil: "networkidle" });
  await changes(0, 0, false);
});

interaction("save-conflict: compare, keep draft, use YAML and reload confirmation", async ({ page, project, server, allowedErrors }) => {
  allowedErrors.push(/Failed to load resource:.*status of 409 .*\/api\/v1\/pages\/guide(?:\?[^)]*)?\)$/);
  const file = path.join(project.content, "guide.yaml");
  await page.goto(`${server}/en/pages/guide/`, { waitUntil: "networkidle" });
  const button = (name: string) => page.getByRole("button", { name, exact: true }).first();
  const edit = async (text: string) => {
    await button("Edit").click();
    const editor = page.locator('[contenteditable="true"]').first();
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(text);
    await expect(editor).toContainText(text.trim());
    await expect(page.getByText("Unsaved", { exact: true }).first()).toBeVisible();
    return editor;
  };
  let editor = await edit(" draft one");
  await writeFile(file, pageYaml("guide", "Guide", "external one"));
  await expect(page.getByText("The YAML file changed externally.")).toBeVisible({ timeout: 15000 });
  await button("Reload").click();
  const dialog = page.getByRole("dialog", { name: "Unsaved changes" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await button("Save").click();
  await page.getByText("Compare versions", { exact: true }).click();
  const comparison = page.locator("details").filter({ hasText: "Compare versions" });
  await expect(comparison).toContainText("draft one");
  await expect(comparison).toContainText("external one");
  expect(await readFile(file, "utf8")).toContain("external one");
  await button("Keep your draft").click();
  await expect(page.getByText("Unsaved", { exact: true }).first()).toBeVisible();
  await expect(editor).toContainText("draft one");
  await button("Save").click();
  await expect(button("Edit")).toBeVisible();
  expect(await readFile(file, "utf8")).toContain("draft one");
  editor = await edit(" draft two");
  await writeFile(file, pageYaml("guide", "Guide", "external two"));
  await expect(page.getByText("The YAML file changed externally.")).toBeVisible({ timeout: 15000 });
  await button("Save").click();
  await expect(button("Use the YAML version")).toBeVisible();
  await button("Use the YAML version").click();
  await expect(dialog).toBeHidden();
  await expect(button("Edit")).toBeVisible();
  await expect(page.locator("#document-content")).toContainText("external two");
  expect(await readFile(file, "utf8")).toContain("external two");
  await page.reload();
  await expect(page.locator("#document-content")).toContainText("external two");
});

interaction("shortcuts: editing, save, navigation, search, view bounds, help and IME", async ({ page, project, server }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${server}/en/pages/guide/`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { level: 1, name: "Guide" }).waitFor();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("e");
  const editor = page.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" e[?");
  await expect(editor).toContainText("alpha omega e[?");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Wait for the editor's debounced model, not just its painted DOM.
  await expect(page.getByText("Unsaved", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  expect(await readFile(path.join(project.content, "guide.yaml"), "utf8")).toMatch(/alpha omega e\\?\[\?/);
  const closeTree = page.getByRole("button", { name: "Close document navigation" });
  await expect(closeTree).toBeVisible();
  await page.keyboard.press("Control+\\");
  await expect(page.getByRole("button", { name: "Open document navigation" })).toBeVisible();
  await page.keyboard.press("Control+\\");
  await expect(closeTree).toBeVisible();
  await page.keyboard.press("/");
  const search = page.getByRole("dialog");
  await expect(search).toBeVisible();
  await page.keyboard.type("a/b");
  await expect(search.getByRole("searchbox").or(search.getByRole("combobox")).or(search.getByRole("textbox")).first()).toHaveValue("a/b");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await page.keyboard.press("Control+k");
  await expect(search).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto(`${server}/en/pages/tracker/`, { waitUntil: "networkidle" });
  // Only the tracker's view switch: the rail also has a global "Settings" button.
  const views = page.locator('button[class*="_segment_"]').filter({ hasText: /^(Kanban|Ticket list|WBS|Settings)$/ });
  const pressed = () => views.evaluateAll(buttons => buttons.filter(button => button.getAttribute("aria-pressed") === "true").map(button => button.textContent)[0]);
  await expect(views.first()).toBeVisible();
  const order = await views.allInnerTexts();
  await views.filter({ hasText: new RegExp(`^${order[0]}$`) }).click();
  await expect.poll(pressed).toBe(order[0]);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("]");
  await expect.poll(pressed).not.toBe(order[0]);
  await page.keyboard.press("[");
  await expect.poll(pressed).toBe(order[0]);
  await page.keyboard.press("[");
  await page.waitForTimeout(300);
  expect(await pressed()).toBe(order[0]);
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeVisible();
  await expect(help.getByRole("table")).toContainText("Ctrl+K");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await page.goto(`${server}/en/pages/notes/`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { level: 1, name: "Notes" }).waitFor();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", isComposing: true, bubbles: true })));
  await page.waitForTimeout(300);
  await expect(page.locator('[contenteditable="true"]')).toHaveCount(0);
});

interaction("unsaved-focus: caret, navigation, folder and plugin dismiss paths", async ({ page, project, server }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${server}/en/pages/guide/`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Guide" })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" draft");
  await expect(editor).toContainText("alpha draft omega");
  await expect(page.getByText("Unsaved", { exact: true }).first()).toBeVisible();
  const cancel = page.getByRole("button", { name: "Cancel", exact: true }).first();
  const dialog = page.getByRole("dialog", { name: "Unsaved changes" });
  await cancel.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.type("X");
  await expect(editor).toContainText("alpha draftX omega");
  const tree = page.getByRole("treegrid");
  await tree.getByText("Other page", { exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(editor).toBeFocused();
  await expect(editor).toContainText("alpha draftX omega");
  await tree.getByText("Other page", { exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Other page" })).toBeVisible();
  expect(await readFile(path.join(project.content, "guide.yaml"), "utf8")).not.toContain("draft");
  await page.goto(`${server}/en/pages/guide/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" draft");
  await expect(editor).toContainText("alpha omega draft");
  await expect(page.getByText("Unsaved", { exact: true }).first()).toBeVisible();
  await tree.getByText("manual-destination", { exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.type("Y");
  await expect(editor).toContainText("alpha omega draftY");
  // Reuse the error-observed fixture page for the plugin field checks.
  await page.goto(`${server}/en/pages/ticket-one/`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "First ticket" })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const status = page.locator("#plugin-field-status");
  await status.focus();
  await status.selectOption("done");
  await cancel.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(status).toBeFocused();
  await expect(status).toHaveValue("done");
  const owner = page.locator("#plugin-field-owner");
  await owner.fill("Alice Draft");
  await cancel.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(owner).toBeFocused();
  await expect(owner).toHaveValue("Alice Draft");
  await owner.fill("Alice Outside");
  await cancel.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(dialog).toBeHidden();
  await expect(owner).toBeFocused();
  await expect(owner).toHaveValue("Alice Outside");
});

interaction("watch-keeps-focus: same bytes, other document, typed result and reading position", async ({ page, project, server }) => {
  const guideFile = path.join(project.content, "guide.yaml");
  const original = pageYaml("guide", "Guide", "");
  await writeFile(guideFile, original);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${server}/en/pages/guide/`, { waitUntil: "networkidle" });
  const editor = page.locator('[contenteditable="true"]').first();
  const refresh = async (file: string, data: string, pageName?: string) => {
    const request = page.waitForRequest(candidate => new URL(candidate.url()).pathname === "/api/v1/repository", { timeout: 15000 });
    const response = page.waitForResponse(candidate => new URL(candidate.url()).pathname === "/api/v1/repository", { timeout: 15000 });
    const document = pageName ? page.waitForResponse(candidate =>
      new URL(candidate.url()).pathname === `/api/v1/pages/${pageName}`, { timeout: 15000 }) : undefined;
    await writeFile(file, data);
    await request;
    const repository = await response;
    expect(repository.ok()).toBe(true);
    await repository.finished();
    if (document) {
      const result = await document;
      expect(result.ok()).toBe(true);
      await result.finished();
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const focused = () => editor.evaluate(node => node.contains(document.activeElement));
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await editor.click();
  await page.keyboard.type("abc");
  await expect(editor).toContainText("abc");
  await refresh(guideFile, original);
  await expect.poll(focused).toBe(true);
  const other = path.join(project.content, "other.yaml");
  await refresh(other, pageYaml("other", "Other page", "Changed other-page content"));
  await expect.poll(focused).toBe(true);
  await page.keyboard.type("def");
  await expect(editor).toContainText("abcdef");
  await expect.poll(focused).toBe(true);
  await page.goto(`${server}/en/pages/reading/`, { waitUntil: "networkidle" });
  const main = page.locator("#document-content");
  await expect(page.getByRole("heading", { name: "Reading anchor", exact: true })).toBeVisible();
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  await edit.focus();
  await expect(edit).toBeFocused();
  const scrollTop = await main.evaluate(node => { node.scrollTo({ top: 400 }); return node.scrollTop; });
  expect(scrollTop).toBeGreaterThan(0);
  await refresh(other, pageYaml("other", "Other page", "Changed other-page content again"), "reading");
  await expect.poll(() => main.evaluate(node => node.scrollTop)).toBe(scrollTop);
  await expect(edit).toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("MAIN");
});

const images = test.extend({
  project: async ({ project }, use) => {
    await writeFile(project.pageFile, pageYaml("topic", "Images",
      "![Wide](asset:wide.png)\n\n![Small](asset:small.png)\n\n[![Linked](asset:wide.png)](https://example.com)"));
    await mkdir(path.join(project.root, "assets"));
    await use(project);
  }
});
images("wide-image: reader/editor/static bounds, aspect, links, zoom and focus", async ({ page, project, server, staticServer }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [name, width, height] of [["wide", 3000, 1000], ["small", 200, 100]] as const) {
    const data = await page.evaluate(({ w, h }) => {
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      canvas.getContext("2d")!.fillRect(0, 0, w, h);
      return canvas.toDataURL("image/png").split(",")[1]!;
    }, { w: width, h: height });
    await writeFile(path.join(project.root, `assets/${name}.png`), Buffer.from(data, "base64"));
  }
  const reader = async (url: string) => {
    await page.goto(url, { waitUntil: "networkidle" });
    const zoom = page.getByRole("button", { name: "Zoom image: Wide" });
    await expect(zoom).toBeVisible();
    const metrics = await zoom.locator("img").evaluate((img: HTMLImageElement) => ({
      width: img.clientWidth, height: img.clientHeight, natural: img.naturalWidth,
      naturalHeight: img.naturalHeight, parent: img.closest("section")!.clientWidth,
      scroll: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth
    }));
    expect(metrics.natural).toBe(3000);
    expect(metrics.width).toBeLessThanOrEqual(metrics.parent);
    expect(metrics.scroll).toBeLessThanOrEqual(metrics.viewport);
    expect(Math.abs(metrics.width / metrics.height / (metrics.natural / metrics.naturalHeight) - 1)).toBeLessThan(.01);
    expect(await page.getByRole("img", { name: "Small" }).evaluate(img => img.clientWidth)).toBe(200);
    await expect(page.getByRole("button", { name: "Zoom image: Small" })).toHaveCount(0);
    await expect(page.locator("a").filter({ has: page.getByRole("img", { name: "Linked" }) })).toHaveAttribute("href", "https://example.com");
    await expect(page.getByRole("button", { name: "Zoom image: Linked" })).toHaveCount(0);
    await zoom.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.locator("img").evaluate(img => img.clientWidth)).toBe(3000);
    expect(await dialog.locator('[class*="image-full-scroll"]').evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(zoom).toBeFocused();
    await zoom.click();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(zoom).toBeFocused();
  };
  await reader(`${server}/en/pages/topic/`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const image = page.locator('.ProseMirror img[alt="Wide"]');
  await expect(image).toBeVisible();
  expect(await image.evaluate(img => img.getBoundingClientRect().width <= img.closest(".ProseMirror")!.getBoundingClientRect().width)).toBe(true);
  const result = execFileSync(process.execPath, [cliPath, "build", "--config", project.config, "--json"], { encoding: "utf8" });
  const origin = await staticServer(JSON.parse(result).data.outputDir, "");
  await reader(`${origin}/pages/topic/`);
});

const tables = test.extend({
  project: async ({ project }, use) => {
    const headers = Array.from({ length: 12 }, (_, i) => `見出し${String(i + 1).padStart(2, "0")}項目名称`);
    const values = Array.from({ length: 12 }, (_, i) => `内容${String(i + 1).padStart(2, "0")}説明文字列`);
    const long = Array.from({ length: 80 }, () => "This is a long sentence that should wrap inside a bounded table cell").join(" ");
    const table = (rows: string[][]) => rows.map(row => `| ${row.join(" | ")} |`).join("\n");
    await writeFile(project.pageFile, pageYaml("topic", "Wide table", [
      table([headers, headers.map(() => "---"), values, [long, ...values.slice(1)]]), "",
      table([["Name", "Status", "Owner"], ["---", "---", "---"], ["Short page", "Ready", "Ari"]])
    ].join("\n")));
    await use(project);
  }
});
tables("wide-table: horizontal scroll, one-line headings, bounded wrap and short width", async ({ page, server }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server}/en/pages/topic/`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Wide table" })).toBeVisible();
  const areas = page.locator('[class*="table-scroll"]');
  await expect(areas).toHaveCount(2);
  const wide = areas.first();
  const dimensions = await wide.evaluate(node => ({ client: node.clientWidth, scroll: node.scrollWidth }));
  expect(dimensions.scroll).toBeGreaterThan(dimensions.client);
  const headings = await wide.locator("thead th").evaluateAll(cells => cells.map(cell => ({
    height: cell.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(cell).lineHeight)
  })));
  expect(headings).toHaveLength(12);
  for (const heading of headings) expect(heading.height).toBeLessThanOrEqual(heading.lineHeight * 1.6);
  const cell = await wide.locator("tbody tr").nth(1).locator("td").first().evaluate(node => ({
    width: node.getBoundingClientRect().width, maxWidth: parseFloat(getComputedStyle(node).maxWidth),
    fontSize: parseFloat(getComputedStyle(node).fontSize), height: node.getBoundingClientRect().height,
    lineHeight: parseFloat(getComputedStyle(node).lineHeight)
  }));
  expect(cell.width).toBeLessThanOrEqual(32 * cell.fontSize + 1);
  expect(cell.height).toBeGreaterThan(cell.lineHeight * 1.6);
  expect(cell.maxWidth).toBeLessThanOrEqual(32 * cell.fontSize);
  // Beyond the old dimensional check, actually reach the rightmost column.
  await wide.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  expect(await wide.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  const last = await wide.locator("thead th").last().boundingBox();
  const bounds = await wide.boundingBox();
  expect(last!.x + last!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1);
  const short = await areas.nth(1).evaluate(node => ({
    client: node.clientWidth, scroll: node.scrollWidth, table: node.querySelector("table")!.getBoundingClientRect().width
  }));
  expect(short.scroll).toBeLessThanOrEqual(short.client);
  expect(short.table).toBeCloseTo(short.client, 0);
});
