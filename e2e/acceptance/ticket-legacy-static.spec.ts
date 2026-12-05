import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { test as base, expect, cliPath } from "../fixtures.js";

const apiVersion = "vellym.tasclub.com/v1";
const test = base.extend({
  project: async ({ project }, use) => {
    await writeFile(project.config, stringify({
      schemaVersion: "1.0", contentRoot: "content", outputDir: "dist/site",
      ui: { language: "ja" }, i18n: { defaultLocale: "ja" },
      plugins: ["@vellym/tickets", "@vellym/kanban"]
    }));
    await mkdir(path.join(project.content, "work/+tickets"), { recursive: true });
    await writeFile(path.join(project.content, "work/tracker.yaml"), stringify({
      apiVersion, kind: "TicketTracker", metadata: { name: "work", title: "受入の作業" },
      spec: {
        statuses: [{ id: "open", label: "未着手", category: "open" }, { id: "done", label: "完了", category: "closed" }],
        fields: [{ id: "priority", label: "優先度", type: "select", listColumn: true,
          options: [{ value: "high", label: "高" }, { value: "low", label: "低" }] }]
      }
    }));
    for (const [name, title, status] of [["one", "通知を見直す", "open"], ["two", "検索を速くする", "done"]]) {
      await writeFile(path.join(project.content, `work/+tickets/${name}.yaml`), stringify({
        apiVersion, kind: "Ticket", metadata: { name, title },
        spec: { status, fields: { priority: "high" }, blocks: [{ id: "body", type: "rich-text", content: `${title}の本文` }] }
      }));
    }
    await use(project);
  }
});
test.use({ plugins: ["tickets", "kanban"] });

for (const prefix of ["", "/sub"]) {
  test(`plugin static HTTP ${prefix || "root"} @TICKET-MANUAL-E01`, async ({ project, staticServer, page }) => {
    test.setTimeout(120_000);
    const build = JSON.parse(execFileSync(process.execPath, [cliPath, "build", "--json", "--config", project.config], {
      cwd: project.root, encoding: "utf8", timeout: 120_000
    }));
    const origin = await staticServer(build.data.outputDir, prefix);
    await page.goto(`${origin}${prefix}/pages/work/`, { waitUntil: "networkidle" });
    await test.step("list, filter and sort stay available", async () => {
      await page.getByRole("button", { name: "チケット一覧", exact: true }).click();
      const table = page.getByRole("table").first();
      await expect(table).toContainText("通知を見直す");
      await page.getByRole("button", { name: /^絞り込み/ }).click();
      await expect(page.getByRole("dialog").or(page.locator("[role=group]")).first()).toBeVisible();
      await page.keyboard.press("Escape");
      await table.locator("thead").getByRole("button").first().click();
      await expect(table).toBeVisible();
    });
    await test.step("both views are read-only; plugin renders without card dragging", async () => {
      for (const view of ["チケット一覧", "カンバン"]) {
        await page.getByRole("button", { name: view, exact: true }).click();
        await page.waitForLoadState("networkidle");
        const names = await page.getByRole("button").evaluateAll(buttons => buttons.map(button =>
          (button.getAttribute("aria-label") || button.textContent || "").trim()));
        expect(names.filter(name => /チケットを作成|このチケット管理の設定|アーカイブ|一括|^編集$|^保存$/.test(name))).toEqual([]);
        await expect(page.getByRole("checkbox", { name: /選択/ })).toHaveCount(0);
      }
      const board = page.getByRole("region", { name: /カンバン/ });
      await expect(board).toBeVisible();
      await expect(board.locator('[draggable="true"]')).toHaveCount(0);
    });
    await test.step("ticket detail remains readable without editing", async () => {
      await page.goto(`${origin}${prefix}/pages/one/`, { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { level: 1, name: "通知を見直す" })).toBeVisible();
      await expect(page.getByRole("button", { name: "編集", exact: true })).toHaveCount(0);
    });
    // Shared page fixture asserts pageerror + console.error after both views and detail.
    // file:// is deliberately unsupported; this is a real HTTP deployment.
  });
}
