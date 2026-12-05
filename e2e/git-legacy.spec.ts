import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect } from "./fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    const write = async (file: string, text: string) => {
      const target = path.join(project.root, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text);
    };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project.root, stdio: "pipe" });
    const ticket = (name: string, title: string) => `apiVersion: vellym.tasclub.com/v1
kind: Ticket
metadata: { name: ${name}, title: ${title} }
spec:
  status: open
  blocks:
    - { id: body, type: rich-text, content: "Body" }
`;
    await write("content/tracker.yaml", `apiVersion: vellym.tasclub.com/v1
kind: TicketTracker
metadata: { name: tracker, title: Work }
spec:
  statuses:
    - { id: open, label: Open, category: open }
  fields: []
`);
    await write("content/+tickets/ticket-01aaaa.yaml", ticket("ticket-01aaaa", "Write the notes"));
    await write("content/+tickets/ticket-01bbbb.yaml", ticket("ticket-01bbbb", "Quiet ticket"));
    git("init", "-q");
    git("config", "user.name", "Related commits test");
    git("config", "user.email", "related@example.invalid");
    git("config", "commit.gpgSign", "false");
    git("add", "content"); git("commit", "-qm", "Add tickets");
    await write("src/notes.txt", "one\n");
    git("add", "src"); git("commit", "-qm", "Draft notes for ticket-01aaaa");
    await write("src/notes.txt", "two\n");
    git("add", "src"); git("commit", "-qm", "Polish notes", "-m", "Refs: ticket-01aaaa");
    await write("src/notes.txt", "three\n");
    git("add", "src"); git("commit", "-qm", "Mention ticket-01aaaab, which is another name");
    await use(project);
  }
});

const gitAt = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
const initGit = (root: string) => {
  gitAt(root, "init", "-q");
  gitAt(root, "config", "user.name", "Git fixture tester");
  gitAt(root, "config", "user.email", "test@example.invalid");
  gitAt(root, "config", "commit.gpgSign", "false");
};
const source = 'apiVersion: vellym.tasclub.com/v1\nkind: Page\nmetadata:\n  name: page\n  title: Change test\nspec:\n  locale: en\n  blocks:\n    - id: body\n      type: rich-text\n      content: Before\n';
const changesTest = base.extend({
  // Committing removes the open working-tree diff; its final refresh is then a 404.
  allowedErrors: [/status of 404.*\/api\/v1\/git\/change-diff\?path=topic\.yaml\)/],
  project: async ({ project }, use) => {
    await writeFile(project.pageFile, source);
    initGit(project.root);
    gitAt(project.root, "add", "content");
    gitAt(project.root, "commit", "-qm", "Initial document");
    const remote = path.join(project.root, "remote.git");
    gitAt(project.root, "init", "--bare", "-q", remote);
    gitAt(project.root, "remote", "add", "origin", remote);
    // Only a temporary local bare repository is ever pushed to.
    gitAt(project.root, "push", "-u", "origin", "HEAD");
    await writeFile(project.pageFile, source.replace("content: Before", `content: After ${"longword".repeat(60)}`));
    await writeFile(path.join(project.content, "new.yaml"), source.replace("name: page", "name: new").replace("Change test", "New document"));
    await use(project);
  }
});

changesTest("changes validation, responsive diff, isolated failures and real local commit/push", async ({ page, server, project }) => {
  const git = (...args: string[]) => gitAt(project.root, ...args);
  const initial = git("rev-parse", "HEAD");
  const changesEntry = () => page.getByRole("button", { name: /^Changes \(/ }).filter({ visible: true }).first();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${server}/pages/page/`);
  await changesEntry().click();
  await expect(page.getByRole("heading", { name: "Uncommitted changes", exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter a message.");
  await page.getByLabel("Commit message (first line is the subject)").fill("Browser commit");
  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Select files to commit.");
  await page.getByRole("button", { name: "Select all", exact: true }).click();
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(2);
  for (const width of [390, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("button", { name: /Modified · Change test/ }).click();
    await expect(page.locator("table").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const commit = page.getByRole("button", { name: "Commit", exact: true });
    if (width < 768) await expect(commit).toBeHidden();
    else await expect(commit).toBeVisible();
  }
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  await page.route("**/api/v1/git/commit", route => route.fulfill({ json: { apiSchemaVersion: "1.0", data: { ok: false, code: "author" }, diagnostics: [] } }));
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Git author isn't set");
  expect(git("rev-parse", "HEAD")).toBe(initial);
  expect(git("diff", "--name-only")).toBe("content/topic.yaml");
  await page.unroute("**/api/v1/git/commit");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/git/commit", async route => { await gate; await route.continue(); });
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await expect(page.getByRole("button", { name: "Committing…", exact: true })).toBeDisabled();
  release();
  await expect(page.getByRole("status").filter({ hasText: "Committed (" })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  const committed = git("rev-parse", "HEAD");
  expect(committed).not.toBe(initial);
  expect(git("log", "-1", "--format=%s")).toBe("Browser commit");
  expect(git("diff", "HEAD", "--", "content")).toBe("");
  expect(git("ls-tree", "-r", "--name-only", "HEAD")).toContain("content/new.yaml");
  expect(git("show", "HEAD:content/topic.yaml")).toContain("content: After");
  await expect(page.getByRole("button", { name: "Push", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.getByRole("button", { name: "Push", exact: true })).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 900 });
  const remoteHead = () => git("--git-dir", path.join(project.root, "remote.git"), "rev-parse", "HEAD");
  for (const [code, label] of [["rejected", "The remote has new commits"], ["authentication", "Authentication failed"], ["failed", "The Git operation failed"], ["noUpstream", "This branch has no upstream"]] as const) {
    await page.route("**/api/v1/git/push", route => route.fulfill({ json: { apiSchemaVersion: "1.0", data: { ok: false, code, details: "private Git error output" }, diagnostics: [] } }));
    await page.getByRole("button", { name: "Push", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(label);
    await expect(page.getByText("private Git error output", { exact: true })).toBeHidden();
    await page.getByText("Details", { exact: true }).click();
    await expect(page.getByText("private Git error output", { exact: true })).toBeVisible();
    await page.getByText("Details", { exact: true }).click();
    expect(remoteHead()).toBe(initial);
    expect(git("rev-parse", "HEAD")).toBe(committed);
    await page.unroute("**/api/v1/git/push");
  }
  await page.getByRole("button", { name: "Push", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Pushed." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Push", exact: true })).toHaveCount(0);
  expect(remoteHead()).toBe(committed);
  expect(git("rev-list", "--count", "@{upstream}..HEAD")).toBe("0");
  await page.locator("summary").filter({ hasText: "Initial document" }).click();
  await page.getByRole("button", { name: "Change test", exact: true }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(page.getByRole("option", { selected: true })).toContainText("Initial document");
  expect(new URL(page.url()).searchParams.get("commit")).toBe(initial);
  await page.reload();
  await expect(page.getByRole("option", { selected: true })).toContainText("Initial document");
  await page.getByRole("button", { name: "Back to document", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator('[contenteditable="true"]').click();
  await page.keyboard.type(" unsaved text");
  await changesEntry().click();
  await expect(page.getByText("You have unsaved edits. Only saved content will be committed.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Documents", exact: true }).click();
  await expect(page.locator('[contenteditable="true"]')).toContainText("unsaved text");
  expect(git("show", "HEAD:content/topic.yaml")).not.toContain("unsaved text");
  expect(git("diff", "HEAD", "--", "content")).toBe("");
});

const subject = `Latest revision ${"長い件名の表示を確認".repeat(15)}`;
const historyTest = base.extend({
  project: async ({ project }, use) => {
    initGit(project.root);
    for (let revision = 0; revision < 3; revision++) {
      await writeFile(project.pageFile, `apiVersion: vellym.tasclub.com/v1
kind: Page
metadata: { name: page, title: 履歴のレイアウト }
spec:
  locale: en
  blocks:
    - id: body
      type: rich-text
      content: |
        ## Heading
${Array.from({ length: 150 }, (_, n) => `        ${n}: 第${revision}版の日本語の文章 ${"長い行を折り返して表示する".repeat(5)}`).join("\n")}
`);
      gitAt(project.root, "add", "content");
      gitAt(project.root, "commit", "-qm", revision === 2 ? subject : `Revision ${revision}`);
    }
    await use(project);
  }
});

historyTest("history layout, selection, independent scrolling and persisted layout preferences", async ({ page, server }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${server}/en/pages/page/`);
  await page.getByRole("button", { name: "History", exact: true }).click();
  const history = page.locator("[data-git-history]");
  const diff = page.getByRole("region", { name: "Diff", exact: true });
  await expect(diff.locator("table")).toBeVisible();
  await expect(diff).toHaveAttribute("data-layout", "split");
  await expect(page.getByRole("option")).toHaveCount(3);
  await expect(page.getByRole("option", { selected: true })).toHaveAttribute("aria-current", "true");
  const dimensions = await history.evaluate(node => {
    const [list, panel] = [...node.lastElementChild!.children] as [Element, Element];
    const cells = panel.querySelector("table th")!.parentElement!.querySelectorAll("td");
    return {
      history: node.getBoundingClientRect().width,
      main: document.querySelector("main")!.getBoundingClientRect().width,
      list: list.getBoundingClientRect().width, diff: panel.getBoundingClientRect().width,
      text: [...cells].map(cell => cell.clientWidth - parseFloat(getComputedStyle(cell).paddingLeft) - parseFloat(getComputedStyle(cell).paddingRight)),
      listOverflow: getComputedStyle(list).overflowY, diffOverflow: getComputedStyle(panel).overflowY,
      paperPadding: getComputedStyle(node.parentElement!).padding, bottom: node.getBoundingClientRect().bottom
    };
  });
  expect(dimensions.history).toBe(dimensions.main);
  expect(dimensions.list).toBe(280);
  expect(dimensions.diff / dimensions.main).toBeGreaterThanOrEqual(.65);
  expect(dimensions.text).toHaveLength(2);
  for (const width of dimensions.text) expect(width).toBeGreaterThanOrEqual(400);
  expect(dimensions.listOverflow).toBe("auto");
  expect(dimensions.diffOverflow).toBe("auto");
  expect(dimensions.paperPadding).toBe("0px");
  expect(dimensions.bottom).toBeLessThanOrEqual(900);
  await expect(page.getByRole("navigation", { name: "Headings on this page" })).toHaveCount(0);
  const selected = page.getByRole("option", { selected: true });
  expect(await selected.getAttribute("title")).toContain(subject);
  expect(await selected.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(65);
  expect(await selected.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  expect(await selected.locator("[title]").first().evaluate(node => getComputedStyle(node).textOverflow)).toBe("ellipsis");
  const separator = page.getByRole("separator", { name: "Document navigation width" });
  await separator.focus();
  await page.keyboard.press("ArrowRight");
  await expect(diff).toHaveAttribute("data-layout", "unified");
  await page.keyboard.press("ArrowLeft");
  await expect(diff).toHaveAttribute("data-layout", "split");
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(diff).toHaveAttribute("data-layout", "unified");
  await page.getByRole("button", { name: "Side by side", exact: true }).click();
  await expect(diff).toHaveAttribute("data-layout", "split");
  await page.reload();
  await expect(diff).toHaveAttribute("data-layout", "split");
  await page.getByRole("button", { name: "One column", exact: true }).click();
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(diff).toHaveAttribute("data-layout", "unified");
  await page.reload();
  await expect(diff).toHaveAttribute("data-layout", "unified");
  await page.getByRole("option").nth(1).click();
  await expect(page.getByRole("option").nth(1)).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("option").first()).not.toHaveAttribute("aria-current", "true");
  await expect(diff).toContainText("第1版");
  await page.getByRole("button", { name: "Side by side", exact: true }).click();
  await expect(diff).toHaveAttribute("data-layout", "split");
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(diff).toHaveAttribute("data-layout", "unified");
  const mobile = await history.evaluate(node => {
    const [list, panel] = [...node.lastElementChild!.children] as [Element, Element];
    const a = list.getBoundingClientRect(), b = panel.getBoundingClientRect();
    return { listBottom: a.bottom, diffTop: b.top, listHeight: a.height, bottom: b.bottom, overflow: document.documentElement.scrollWidth > innerWidth };
  });
  expect(mobile.listBottom).toBeLessThanOrEqual(mobile.diffTop);
  expect(mobile.listHeight).toBeLessThan(250);
  expect(mobile.bottom).toBeLessThanOrEqual(900);
  expect(mobile.overflow).toBe(false);
  await page.setViewportSize({ width: 390, height: 600 });
  const scrolling = await history.evaluate(node => {
    const [list, panel] = [...node.lastElementChild!.children] as [Element, Element];
    const listBefore = list.scrollTop;
    panel.scrollTop = 300;
    const diffAfter = panel.scrollTop, listAfter = list.scrollTop;
    list.scrollTop = 100;
    return { listBefore, listAfter, listScrolled: list.scrollTop, diffAfter, diffFinal: panel.scrollTop };
  });
  expect(scrolling.diffAfter).toBeGreaterThan(0);
  expect(scrolling.listAfter).toBe(scrolling.listBefore);
  expect(scrolling.listScrolled).toBeGreaterThan(0);
  expect(scrolling.diffFinal).toBe(scrolling.diffAfter);
  await page.getByRole("button", { name: "Back to document", exact: true }).click();
  await expect(history).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "履歴のレイアウト", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(page.getByRole("navigation", { name: "Headings on this page" })).toBeVisible();
  expect(await page.locator(".document-paper").evaluate(node => parseFloat(getComputedStyle(node).paddingLeft))).toBeGreaterThan(0);
});

test.use({ plugins: ["tickets"] });

test("related commits match exact ticket names in subject and body", async ({ page, server }) => {
  await page.goto(`${server}/en/pages/ticket-01aaaa/`, { waitUntil: "networkidle" });
  const section = page.locator('section[aria-labelledby="plugin-related-commits"]');
  await expect(section.getByRole("heading")).toHaveText("Related commits");
  await expect(section.getByRole("listitem")).toHaveCount(2);
  await expect(section).toContainText("Polish notes");
  await expect(section).toContainText("Draft notes for ticket-01aaaa");
  await expect(section).not.toContainText("another name");
  await page.goto(`${server}/en/pages/ticket-01bbbb/`, { waitUntil: "networkidle" });
  await expect(section).toContainText("No commits contain this page's name.");
  expect((await fetch(`${server}/api/v1/git/mentions?name=ticket-unknown`)).status).toBe(404);
});
