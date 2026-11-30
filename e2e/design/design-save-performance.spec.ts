import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { Locator, Page, Request } from "@playwright/test";
import { parse, stringify } from "yaml";
import { test as base, expect, repositoryRoot } from "../fixtures.js";
import type { DesignNode } from "../../packages/plugin-design/src/model/types.js";

// Run alone: npx playwright test e2e/design/design-save-performance.spec.ts --workers=1
// No time threshold: these are reproducible observations, not an approved performance budget.
const root = (x: number): DesignNode => ({
  id: "root", type: "frame", width: 300, height: 200, children: [
    { id: "rect", type: "rectangle", x, y: 20, width: 60, height: 40, fills: [{ color: "{color.t0}" }] }
  ]
});
const document = (kind: string, name: string, spec: unknown) => stringify({
  apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
});
const color = (hex: string) => ({
  $type: "color", $value: { colorSpace: "srgb",
    components: [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255), hex }
});
const test = base.extend<{ pageCount: number; linked: boolean }>({
  pageCount: [5, { option: true }],
  linked: [false, { option: true }],
  project: async ({ project, pageCount, linked }, use) => {
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, file), document(kind, name, spec));
    // topic.yaml supplied by the shared fixture counts as one Page.
    for (let i = 1; i < pageCount; i++) {
      const refs = Array.from({ length: 12 }, (_, j) => `[[page-${(i + j) % (pageCount - 1) + 1}]]`).join(" ");
      await write(`page-${i}.yaml`, "Page", `page-${i}`, { locale: "en", blocks: [
        { id: "body", type: "rich-text", format: "commonmark",
          content: linked ? Array.from({ length: 6 }, () => `Synthetic linked paragraph ${refs}.`).join("\n\n") : "Synthetic body." }
      ] });
    }
    if (linked) {
      await mkdir(path.join(project.content, "+tickets"));
      await write("tracker.yaml", "TicketTracker", "tracker", {
        statuses: [{ id: "todo", label: "Todo", category: "open" }],
        fields: [{ id: "parent", label: "Parent", type: "reference" }], hierarchy: { parentField: "parent" }
      });
      for (let i = 0; i < Math.max(5, pageCount / 10); i++) {
        await write(`+tickets/ticket-${i}.yaml`, "Ticket", `ticket-${i}`, {
          status: "todo", fields: i ? { parent: "ticket-0" } : {},
          blocks: [{ id: "body", type: "rich-text", format: "commonmark", content: `[[page-1]] [[topic]] Ticket ${i}` }]
        });
      }
    }
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    await write("design/canvas.yaml", "DesignCanvas", "perf-canvas", {
      formatVersion: 1, tokens: { files: ["base.tokens.json"], resolver: "base.resolver.json" }
    });
    for (const [i, name] of ["board", "second"].entries()) {
      await write(`design/+boards/${name}.yaml`, "DesignBoard", name, {
        canvas: "perf-canvas", x: i * 400, y: 0, root: root(10)
      });
    }
    await writeFile(path.join(project.content, "design/base.tokens.json"),
      JSON.stringify({ color: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`t${i}`, color("#3366cc")])) }));
    await writeFile(path.join(project.content, "design/base.resolver.json"), JSON.stringify({
      version: "2025.10", sets: { base: { sources: [{ $ref: "base.tokens.json" }] } },
      modifiers: { theme: { contexts: { light: [], dark: [], contrast: [] }, default: "light" } },
      resolutionOrder: [{ $ref: "#/sets/base" }, { $ref: "#/modifiers/theme" }]
    }));
    // The base fixture owns server shutdown and recursive removal, including assertion failures.
    await use(project);
  }
});
test.use({ plugins: ["design", "tickets"] });

type Http = {
  method: string; url: string; startMs: number; responseMs?: number; finishedMs?: number;
  status?: number; failure?: string;
};
const now = () => performance.now();
async function filesBelow(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory()
    ? filesBelow(path.join(dir, entry.name)) : [path.join(dir, entry.name)]))).flat();
}
async function saved(page: Page) {
  await expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
}
type Observation = { observer: MutationObserver; events: { atMs: number; attribute: string | null }[] };
type ObservedElement = Element & { __savePerf?: Observation };
async function observeAttributes(locator: Locator) {
  await locator.evaluate(element => {
    const events: Observation["events"] = [];
    const start = performance.now();
    const observer = new MutationObserver(records => {
      for (const record of records) events.push({ atMs: performance.now() - start, attribute: record.attributeName });
    });
    observer.observe(element, { attributes: true, attributeFilter: ["style", "data-state"] });
    (element as ObservedElement).__savePerf = { observer, events };
  });
  return () => locator.evaluate(element => {
    const state = (element as ObservedElement).__savePerf!;
    state.observer.disconnect();
    delete (element as ObservedElement).__savePerf;
    return state.events;
  });
}

for (const pageCount of [5, 600]) for (const linked of [false, true]) {
  test.describe(`${pageCount} Pages / ${linked ? "linked+Tickets" : "simple"}`, () => {
    test.use({ pageCount, linked });
    test("measures token PUT, board PATCH and board POST three times", async ({ page, server, project }, info) => {
      test.setTimeout(180_000);
      expect(info.config.workers, "Timing tests must run alone with --workers=1").toBe(1);
      const initialFiles = await filesBelow(project.content);
      const kinds: Record<string, number> = {};
      for (const file of initialFiles.filter(file => file.endsWith(".yaml"))) {
        const kind = parse(await readFile(file, "utf8")).kind as string;
        kinds[kind] = (kinds[kind] ?? 0) + 1;
      }
      expect(kinds.Page).toBe(pageCount);
      expect(kinds.DesignBoard).toBe(2);
      expect(kinds.Ticket ?? 0).toBe(linked ? Math.max(5, pageCount / 10) : 0);
      const http: Http[] = [];
      const byRequest = new Map<Request, Http>();
      page.on("request", request => {
        if (!request.url().includes("/api/v1/")) return;
        const entry = { method: request.method(), url: request.url().slice(server.length), startMs: now() };
        byRequest.set(request, entry);
        http.push(entry);
      });
      page.on("response", response => {
        const entry = byRequest.get(response.request());
        if (entry) { entry.responseMs = now(); entry.status = response.status(); }
      });
      page.on("requestfinished", request => {
        const entry = byRequest.get(request);
        if (entry) entry.finishedMs = now();
      });
      page.on("requestfailed", request => {
        const entry = byRequest.get(request);
        if (entry) entry.failure = request.failure()?.errorText;
      });
      await page.addInitScript(() => { window.__vellymDesignTest = true; });
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.goto(`${server}/en/pages/topic/`);
      await expect(page.getByRole("heading", { name: "Fixture topic" })).toBeVisible();
      await page.getByRole("treegrid").getByRole("row", { name: /perf-canvas/ }).click({ timeout: 15_000 });
      const rect = page.getByTestId("design-board-board").getByTestId("design-node-rect");
      await expect(rect).toBeVisible();
      await expect.poll(() => page.evaluate(() => !!window.__vellymDesign)).toBe(true);
      await expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "");
      // Exclude initial bootstrap/navigation. The same fixed tail below observes late watcher GETs.
      await page.waitForTimeout(1_000);
      const samples: unknown[] = [];
      async function measure(operation: string, iteration: number, method: string, url: string,
        commit: () => Promise<unknown>, reflected: () => Promise<unknown>) {
        const finishStatus = await observeAttributes(page.getByTestId("design-save-status"));
        const finishRect = await observeAttributes(rect);
        const offset = http.length;
        const started = now();
        const response = page.waitForResponse(r => r.request().method() === method && new URL(r.url()).pathname === url, { timeout: 15_000 });
        await commit();
        const commitReturned = now();
        const write = await response;
        expect(write.status()).toBeGreaterThanOrEqual(200);
        expect(write.status()).toBeLessThan(300);
        await write.finished();
        await reflected();
        // Existing token-file updates and createResourceNow don't drive the board
        // autosave status machine. Only PATCH has a required "saved" transition.
        if (method === "PATCH") await saved(page);
        await expect(page.getByTestId("design-save-status")).not.toHaveAttribute("data-state", "saveFailed");
        const saveState = await page.getByTestId("design-save-status").getAttribute("data-state");
        // UI completion is an observation upper bound (Playwright assertion latency included).
        const uiObserved = now();
        // An explicit, bounded observation tail, not part of operation latency.
        await page.waitForTimeout(1_000);
        const observedUntil = now();
        const statusMutations = await finishStatus();
        const renderedRectMutations = await finishRect();
        const requests = http.slice(offset);
        const writes = requests.filter(r => r.method !== "GET");
        expect(writes).toHaveLength(1);
        const primary = writes[0]!;
        expect(primary.method).toBe(method);
        expect(primary.url).toBe(url);
        expect(primary.finishedMs).toBeDefined();
        expect(requests.filter(r => r.failure)).toEqual([]);
        expect(requests.every(r => r.status !== undefined && r.status < 400)).toBe(true);
        const gets = requests.filter(r => r.method === "GET");
        const getCounts: Record<string, number> = {};
        for (const get of gets) getCounts[get.url] = (getCounts[get.url] ?? 0) + 1;
        const views = gets.filter(r => r.url.startsWith("/api/v1/plugins/views/"));
        expect(views.length, "post-save view refresh is observed").toBeGreaterThan(0);
        expect(views.every(r => r.finishedMs !== undefined)).toBe(true);
        const lastViewFinished = Math.max(...views.map(r => r.finishedMs!));
        samples.push({
          operation, iteration, saveState, expectedDebounceMs: method === "PATCH" ? 800 : 0,
          uiObservations: {
            // DOM attribute changes, not React render counts or first-paint measurements.
            statusMutations, renderedRectMutations,
            visibleBoardCount: await page.locator('[data-testid^="design-board-label-"]').count()
          },
          commitActionReturnedMs: commitReturned - started,
          inputCommitToRequestMs: primary.startMs - started,
          requestToResponseHeadersMs: primary.responseMs! - primary.startMs,
          requestToResponseFinishedMs: primary.finishedMs! - primary.startMs,
          responseToUiObservedMs: uiObserved - primary.finishedMs!,
          inputCommitToUiObservedMs: uiObserved - started,
          inputCommitToLastViewFinishedMs: lastViewFinished - started,
          completionWithViewRefreshMs: Math.max(lastViewFinished, uiObserved) - started,
          observationTailMs: observedUntil - uiObserved,
          writeCount: writes.length, getCounts,
          repeatedGetUrls: Object.entries(getCounts).filter(([, count]) => count > 1),
          // Requests are unmodified: watcher vs onSaved provenance cannot be proven from URL alone.
          requests: requests.map(r => ({ ...r, startMs: r.startMs - started,
            responseMs: r.responseMs === undefined ? undefined : r.responseMs - started,
            finishedMs: r.finishedMs === undefined ? undefined : r.finishedMs - started }))
        });
      }
      try {
        await page.getByTestId("design-tokens-open").click();
        // The token list shows one line per token: open color.t0 to reach its value.
        await page.getByTestId("design-token-toggle-color.t0").click();
        for (let i = 1; i <= 3; i++) {
          const hex = ["#cc3333", "#33cc33", "#3333cc"][i - 1]!;
          const input = page.getByTestId("design-token-value-color.t0");
          await input.fill(hex); // typing is excluded; Enter commits the input
          await measure("token", i, "PUT", "/api/v1/plugins/files", () => input.press("Enter"), async () => {
            await expect(input).toHaveValue(hex);
            const components = color(hex).$value.components.join(" ");
            await expect(rect).toHaveCSS("background-image", new RegExp(`color\\(srgb ${components.replaceAll(".", "\\.")}\\)`));
          });
          const tokens = JSON.parse(await readFile(path.join(project.content, "design/base.tokens.json"), "utf8"));
          expect(Object.keys(tokens.color)).toHaveLength(40);
          expect(tokens.color.t0).toEqual(color(hex));
        }
        await page.getByTestId("design-tokens-close").click();
        for (let i = 1; i <= 3; i++) {
          const before = 10 + (i - 1) * 10, after = before + 10;
          await measure("board", i, "PATCH", "/api/v1/pages/board",
            async () => expect(await page.evaluate(op => window.__vellymDesign!.apply(op),
              { changes: [{ targetName: "board", before: root(before), after: root(after) }] })).toBe(true),
            () => expect(rect).toHaveCSS("left", `${after}px`));
          const board = parse(await readFile(path.join(project.content, "design/+boards/board.yaml"), "utf8"));
          expect(board.kind).toBe("DesignBoard");
          expect(board.spec.root.children[0].x).toBe(after);
        }
        for (let i = 1; i <= 3; i++) {
          await measure("create", i, "POST", "/api/v1/plugins/resources",
            () => page.getByTestId("design-add-board").click(), async () => {
              await expect(page.locator('[data-testid^="design-board-label-"]')).toHaveCount(2 + i);
              await expect(page.getByTestId("design-add-board")).toBeEnabled();
            });
          const files = await readdir(path.join(project.content, "design/+boards"));
          expect(files).toHaveLength(2 + i);
          for (const file of files) {
            const board = parse(await readFile(path.join(project.content, "design/+boards", file), "utf8"));
            expect(board.kind).toBe("DesignBoard");
            expect(board.spec.canvas).toBe("perf-canvas");
          }
        }
        expect(await filesBelow(project.content)).toHaveLength(initialFiles.length + 3);
        expect(samples).toHaveLength(9);
      } finally {
        const output = info.outputPath("save-performance.json");
        await writeFile(output, JSON.stringify({
            // git archive has no .git; its caller must identify the archived commit explicitly.
            commit: process.env.VELLYM_MEASUREMENT_COMMIT ??
              execFileSync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot, encoding: "utf8" }).trim(),
            dirtyFiles: process.env.VELLYM_MEASUREMENT_COMMIT ? "git archive (caller-supplied commit)" :
              execFileSync("git", ["status", "--short"], { cwd: repositoryRoot, encoding: "utf8" }).trim(),
            environment: { node: process.version, platform: process.platform, arch: process.arch, workers: info.config.workers },
            fixture: { pageCount, linked, kinds, initialFiles: initialFiles.length, tokens: 40, modes: 3, boards: 2,
              paragraphsPerLinkedPage: 6, referencesPerParagraph: 12, plugins: ["design", "tickets"] },
            methodology: "Node performance.now; commit starts before Enter/apply/click (includes automation dispatch); UI is assertion-observed rendered upper bound, not first paint. UI mutation times use browser performance.now relative to observer setup immediately before commit; only status/data-state and reference rect/style attributes are counted, not React renders. PATCH requires saved state; file PUT/POST don't drive board autosave status (state recorded, errors rejected). PATCH debounce 800ms stays separate from HTTP. 1000ms tail excluded from latency. GET repetition is observed, watcher/onSaved provenance uninstrumented. Base fixture stops OS-port server and removes disposable project.",
            unmeasured: ["filesystem write", "loadRepository", "plugin validation", "watcher vs onSaved causal attribution", "first paint"],
            samples
          }, null, 2));
        await info.attach("save-performance.json", { contentType: "application/json", path: output });
      }
    });
  });
}
