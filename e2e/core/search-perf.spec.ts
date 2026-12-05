import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test as base, expect } from "../fixtures";

const test = base.extend({
  project: async ({ project }, use) => {
    await writeFile(project.pageFile, "apiVersion: vellym.tasclub.com/v1alpha1\nkind: Page\nmetadata: [\n");
    await writeFile(project.config, 'schemaVersion: "1.0"\ncontentRoot: content\noutputDir: dist\nui:\n  language: ja\nplugins: []\n');
    for (let folder = 0; folder < 10; folder++) await mkdir(path.join(project.content, `section-${folder}`));
    await Promise.all(Array.from({ length: 100 }, (_, i) => {
      const id = String(i).padStart(3, "0");
      return writeFile(path.join(project.content, `section-${Math.floor(i / 10)}/page-${id}.yaml`),
        `apiVersion: vellym.tasclub.com/v1alpha1\nkind: Page\nmetadata:\n  name: page-${id}\n  title: 検証ページ ${id}\nspec:\n  blocks:\n    - id: body\n      type: rich-text\n      format: commonmark\n      content: |\n        ## 概要\n\n        ${i === 99 ? "検証目印-099" : `検証本文-${id}`}\n\n        **太字**と*強調*、[リンク](https://example.com)、\`code\`。\n\n        - 項目1\n        - 項目2\n\n        > 引用\n\n        \`\`\`text\n        code block\n        \`\`\`\n\n        編集位置:\n`);
    }));
    await use(project);
  }
});
test.use({ viewport: { width: 1440, height: 900 } });

test("@perf 100 Page repository/search API and search dialog legacy budgets", async ({ page, server }, testInfo) => {
  // These are ONLY the pre-existing LIMITS in verify-core.mjs, not new CI gates.
  // Match its timer boundary: headers received, JSON decoding excluded.
  const timedJson = async (url: string) => {
    const start = performance.now();
    const response = await fetch(url);
    const elapsed = performance.now() - start;
    expect(response.ok).toBe(true);
    return { body: await response.json(), elapsed };
  };
  const repository = await timedJson(`${server}/api/v1/repository`);
  expect(repository.body.data.pages).toHaveLength(100);
  expect(repository.body.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ file: "topic.yaml" })]));
  expect(repository.elapsed).toBeLessThanOrEqual(2_000);
  const search = await timedJson(`${server}/api/v1/search?q=${encodeURIComponent("検証目印-099")}`);
  expect(search.body.data).toMatchObject({ total: 1, results: [{ pageId: "page-099" }] });
  expect(search.elapsed).toBeLessThanOrEqual(1_000);
  await page.goto(server);
  await expect(page.getByRole("button", { name: "編集", exact: true })).toBeVisible();
  const started = performance.now();
  await page.getByRole("button", { name: "全文検索を開く" }).click();
  await page.getByRole("textbox", { name: "文書を検索" }).fill("検証目印-099");
  await page.getByRole("option", { name: /検証ページ 099/ }).waitFor();
  const searchUiMs = performance.now() - started;
  expect(searchUiMs).toBeLessThanOrEqual(1_500);
  const metrics = { pages: 100, repositoryMs: repository.elapsed, searchApiMs: search.elapsed, searchUiMs, limits: { repositoryMs: 2_000, searchApiMs: 1_000, searchUiMs: 1_500 } };
  console.log(JSON.stringify(metrics));
  await testInfo.attach("search-metrics", { body: JSON.stringify(metrics), contentType: "application/json" });
});
