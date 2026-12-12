import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, expect, cliPath, repositoryRoot } from "../fixtures.js";

test.use({ viewport: { width: 1440, height: 1000 }, locale: "ja-JP" });

// F01 is observation, not a timing gate. Run only in perf project, alone.
test("20,000 tickets and 1,000 pages: measurements only @perf @TICKET-MANUAL-F01", async ({
  project, resources, page
}, testInfo) => {
  test.setTimeout(600_000);
  execFileSync(process.execPath, [path.join(repositoryRoot, "scripts/bench-fixture.mjs"),
    "--out", project.root, "--tickets", "20000"], { cwd: repositoryRoot, timeout: 300_000 });
  await mkdir(path.join(project.content, "docs"), { recursive: true });
  for (let i = 0; i < 1000; i++) {
    await writeFile(path.join(project.content, `docs/page-${String(i).padStart(4, "0")}.yaml`),
      `apiVersion: vellym.tasclub.com/v1\nkind: Page\nmetadata: { name: page-${i}, title: "文書 ${i}" }\nspec:\n  locale: ja\n  blocks:\n    - { id: body, type: rich-text, content: "規模の確認のための本文 ${i}" }\n`);
  }
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("No allocated port");
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const origin = `http://127.0.0.1:${address.port}`;
  const started = performance.now();
  const child = spawn(process.execPath, [cliPath, "dev", "--config", project.config,
    "--host", "127.0.0.1", "--port", String(address.port)], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout?.on("data", chunk => { log = (log + chunk).slice(-16_384); });
  child.stderr?.on("data", chunk => { log = (log + chunk).slice(-16_384); });
  resources.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try { await exited; } finally { clearTimeout(timer); }
  });
  const rss = async () => {
    const status = await readFile(`/proc/${child.pid}/status`, "utf8").catch(() => "");
    const match = status.match(/^VmRSS:\s+(\d+) kB/m);
    return match ? Math.round(Number(match[1]) / 1024) : undefined;
  };
  const measured: Record<string, number | undefined> = { tickets: 20000, pages: 1000 };
  let stopped: string | undefined;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(`${origin}/api/v1/bootstrap`, { signal: AbortSignal.timeout(5_000) });
        if (response.ok && (await response.json()).data.state === "ready") break;
      } catch { /* Not ready yet. */ }
      // Operational timeout, not a performance acceptance threshold (same 120s as legacy).
      if (attempt > 1200 || child.exitCode !== null) throw new Error(`Startup unavailable: ${log}`);
      await delay(100);
    }
    measured.startupMs = Math.round(performance.now() - started);
    measured.rssAtStartMb = await rss();
    page.setDefaultTimeout(60_000);
    let t = performance.now();
    await page.goto(`${origin}/ja/pages/bench-tracker/`);
    await page.getByRole("button", { name: "チケット一覧", exact: true }).click();
    const table = page.getByRole("table").first();
    await table.locator("tbody tr").first().waitFor();
    measured.listFirstMs = Math.round(performance.now() - t);
    t = performance.now();
    await page.getByRole("button", { name: /^未完了のみ|^完了を含める/ }).first().click();
    await page.waitForLoadState("networkidle");
    await table.locator("tbody tr").first().waitFor();
    measured.filterMs = Math.round(performance.now() - t);
    t = performance.now();
    await table.locator("thead").getByRole("button").first().click();
    await table.locator("tbody tr").first().waitFor();
    measured.sortMs = Math.round(performance.now() - t);
    t = performance.now();
    const search = await fetch(`${origin}/api/v1/search?q=${encodeURIComponent("Benchmark ticket 12345")}`);
    await search.json();
    measured.searchMs = Math.round(performance.now() - t);
    await page.goto(`${origin}/ja/pages/bench-ticket-0001/`);
    await page.getByRole("button", { name: "編集", exact: true }).click();
    await page.locator('[contenteditable="true"]').first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" 規模の確認");
    await page.waitForTimeout(400); // Editor's markdown debounce, not part of save time.
    t = performance.now();
    await page.getByRole("button", { name: "保存", exact: true }).first().click();
    await page.getByRole("button", { name: "編集", exact: true }).waitFor();
    measured.saveMs = Math.round(performance.now() - t);
    expect(await readFile(path.join(project.content, "+tickets/bench-ticket-0001.yaml"), "utf8")).toContain("規模の確認");
    measured.rssAfterMb = await rss();
  } catch (error) {
    stopped = String(error);
    measured.rssAtStopMb = await rss();
    throw error; // Never silently pass an incomplete measurement.
  } finally {
    const output = testInfo.outputPath("ticket-f01-measurements.json");
    await writeFile(output, JSON.stringify({ ...measured, ...(stopped ? { stopped } : {}) }, null, 2) + "\n");
    await testInfo.attach("ticket-f01-measurements", { path: output, contentType: "application/json" });
    console.log(`F01 observations (no timing gate): ${JSON.stringify(measured)}`);
  }
});
