import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parse, stringify } from "yaml";
import type { Page } from "@playwright/test";
import { test as base, expect } from "../fixtures.js";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "race-canvas", { formatVersion: 1 });
    await write("+boards/board", "DesignBoard", "board", {
      canvas: "race-canvas", x: 40, y: 40,
      root: { id: "root", type: "frame", width: 400, height: 200, children: [
        { id: "title", type: "text", x: 20, y: 20, width: 180, height: 40,
          text: "Initial", fontSize: 20, fills: [{ color: "#112233" }] }
      ] }
    });
    await use(project);
  }
});
test.use({ plugins: ["design"], trace: "on", allowedErrors: [/409 \(Conflict\)/] });
test.describe.configure({ retries: 0 });

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function provenance() {
  try {
    return {
      commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(),
      trackedDirtyPaths: execFileSync("git", ["diff", "--name-only"], { encoding: "utf8" }).trim().split("\n").filter(Boolean)
    };
  } catch {
    // git archive deliberately has no .git; the caller supplies its source commit.
    return { commit: process.env.VELLYM_TEST_COMMIT ?? "unknown (no git metadata)", trackedDirtyPaths: null };
  }
}

async function edit(page: Page, text: string) {
  const box = (await page.getByTestId("design-node-title").boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const editor = page.getByTestId("design-text-editor");
  await editor.fill(text);
  await editor.press("Control+Enter");
  await expect(editor).toHaveCount(0);
}

const orders = ["just-committed", "patch-in-flight", "view-before-post-response", "stale-view-after-post-response"] as const;
for (const order of orders) {
  test(`first text style: ${order}`, async ({ page, server, project }, info) => {
    // Keep the integrity expectations below intact. The parent owns the fix;
    // opt in to rerun the failing reproducer, never count its normal skip as PASS.
    test.fixme(order === "stale-view-after-post-response" && !process.env.VELLYM_RUN_STYLE_RACE_REPRO,
      "ticket-01m86duxstylesave00000000: stale pre-creation view reloads and loses following text (no 409)");
    test.setTimeout(60_000);
    const events: unknown[] = [];
    const mark = (event: string, detail: object = {}) => events.push({ sequence: events.length, event, ...detail });
    const postArrived = gate(), postRelease = gate(), postDelivered = gate();
    const patchArrived = gate(), patchRelease = gate(), patchDelivered = gate();
    let deliveredViews = 0;
    let holdPatch = order === "patch-in-flight";
    let forceOldView = false;
    let staleBody: string | undefined;
    let reloads = 0;
    let opened = false;
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame() && opened) { reloads++; mark("navigation", { url: frame.url() }); }
    });

    // Control notification delivery, not files or hashes. Every payload below comes from
    // the real server. Native watcher debounce must not choose the order for these tests.
    await page.addInitScript(() => {
      const sources: Array<{ onmessage: ((event: MessageEvent) => void) | null }> = [];
      class ControlledEvents {
        onmessage: ((event: MessageEvent) => void) | null = null;
        onopen: (() => void) | null = null;
        onerror = null;
        constructor() { sources.push(this); queueMicrotask(() => this.onopen?.()); }
        close() { const i = sources.indexOf(this); if (i >= 0) sources.splice(i, 1); }
      }
      Object.assign(window, {
        EventSource: ControlledEvents,
        __styleRaceNotify: () => sources.forEach(source => source.onmessage?.(new MessageEvent("message", {
          data: JSON.stringify({ version: 1, kind: "repository-change", watcher: "connected" })
        })))
      });
    });
    await page.route("**/api/v1/**", async route => {
      const request = route.request(), method = request.method(), url = request.url();
      const isPost = method === "POST" && url.endsWith("/plugins/resources");
      const isPatch = method === "PATCH";
      const isView = url.includes("/plugins/views/race-canvas");
      if (!isPost && !isPatch && !isView) { await route.continue(); return; }
      const body = request.postDataJSON();
      mark("request", { method, url, body, baseHash: body?.baseHash ?? null });
      if (isPatch && holdPatch) {
        holdPatch = false;
        mark("patch-held-before-server");
        patchArrived.resolve();
        await patchRelease.promise;
      }
      const response = await route.fetch();
      const text = await response.text();
      const json = JSON.parse(text);
      mark("server-response", { method, url, status: response.status(), hash: json.data?.hash ?? null, body: json });
      if (isView && !staleBody) staleBody = text;
      if (isPost) {
        postArrived.resolve();
        if (order === "view-before-post-response" || order === "stale-view-after-post-response") {
          mark("post-response-held");
          await postRelease.promise;
        }
      }
      const deliverOld = isView && forceOldView;
      if (deliverOld) forceOldView = false;
      await route.fulfill({ response, ...(deliverOld ? { body: staleBody! } : {}) });
      mark("delivered", { method, url, status: response.status(), stale: deliverOld });
      if (isPost) postDelivered.resolve();
      if (isPatch) patchDelivered.resolve();
      if (isView) deliveredViews++;
    });

    const yaml = async () => Object.fromEntries(await Promise.all(
      ["canvas", "race-canvas-styles", "+boards/board"].map(async file => [
        file, await readFile(path.join(project.content, `design/${file}.yaml`), "utf8").catch(() => null)
      ])
    ));
    let beforeReload: Awaited<ReturnType<typeof yaml>> | undefined;
    let afterReload: Awaited<ReturnType<typeof yaml>> | undefined;
    try {
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.goto(server);
      await page.getByRole("treegrid").getByRole("row", { name: /race-canvas/ }).click();
      await expect(page.getByTestId("design-node-title")).toBeVisible();
      opened = true;
      await edit(page, "Committed");
      mark("text-committed");
      if (order === "patch-in-flight") await patchArrived.promise;
      const create = page.getByTestId("design-style-create");
      await create.fill("brand");
      await create.press("Enter");
      await postArrived.promise;
      mark("post-arrived");
      if (order === "view-before-post-response") {
        // Let the committed text reach disk while POST is held: this refresh
        // must represent an actual updated board, not just the initial view.
        await patchDelivered.promise;
        await expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
        const count = deliveredViews;
        await page.evaluate(() => (window as unknown as { __styleRaceNotify(): void }).__styleRaceNotify());
        await expect.poll(() => deliveredViews).toBeGreaterThan(count);
        await page.evaluate(() => new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        mark("view-before-post-confirmed");
      }
      postRelease.resolve();
      await postDelivered.promise;
      patchRelease.resolve();
      await expect(create).toHaveValue("");
      if (order === "stale-view-after-post-response") {
        await expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
      }
      await edit(page, "Following");
      mark("following-text-committed");
      if (order === "stale-view-after-post-response") {
        // Deliver the genuine pre-edit snapshot only after POST and its linking
        // PATCHes completed, while the following text edit is still dirty.
        // Its board/canvas hashes really are obsolete.
        // This reorders a self view, without an external writer or fake 409.
        forceOldView = true;
        mark("old-view-queued");
        const count = deliveredViews;
        await page.evaluate(() => (window as unknown as { __styleRaceNotify(): void }).__styleRaceNotify());
        await expect.poll(() => deliveredViews).toBeGreaterThan(count);
        await page.evaluate(() => new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        mark("old-view-after-post-confirmed");
        await expect(page.getByTestId("design-node-title")).toBeVisible();
      } else await expect(page.getByTestId("design-save-status")).toHaveAttribute("data-state", "saved");
      beforeReload = await yaml();
      const automaticReloads = reloads;
      mark("before-explicit-reload", { automaticReloads });
      opened = false;
      await page.reload();
      await expect(page.getByTestId("design-node-title")).toBeVisible();
      afterReload = await yaml();
      const canvas = parse(afterReload.canvas!).spec;
      const styles = afterReload["race-canvas-styles"] && parse(afterReload["race-canvas-styles"]!).spec;
      const node = parse(afterReload["+boards/board"]!).spec.root.children[0];
      expect.soft(automaticReloads, "no self-triggered reload").toBe(0);
      expect.soft(events.filter((event: any) => event.event === "server-response" && event.status === 409), "no self 409").toEqual([]);
      expect.soft(canvas.styles).toBe("race-canvas-styles");
      expect.soft(styles?.styles.brand).toMatchObject({ fontSize: 20 });
      expect.soft(node).toMatchObject({ text: "Following", styles: ["brand"] });
      await expect.soft(page.getByTestId("design-node-title")).toHaveText("Following");
      await expect.soft(page.getByTestId("design-node-title")).toHaveCSS("font-size", "20px");
      const requests = events.filter((event: any) => event.event === "request") as Array<{ method: string }>;
      expect.soft(requests.filter(event => event.method === "POST")).toHaveLength(1);
      if (order === "just-committed") {
        expect(requests.findIndex(event => event.method === "POST"), "POST precedes debounce PATCH")
          .toBeLessThan(requests.findIndex(event => event.method === "PATCH"));
      }
    } finally {
      postRelease.resolve();
      patchRelease.resolve();
      beforeReload ??= await yaml();
      if (!afterReload && !page.isClosed()) {
        opened = false;
        try {
          await page.reload({ timeout: 10_000 });
          await page.getByTestId("design-node-title").waitFor({ timeout: 10_000 });
        } catch (error) { mark("diagnostic-reload-error", { message: String(error) }); }
        afterReload = await yaml();
      }
      // Files are copied even when a reload interrupts the UI. Fixture cleanup removes
      // the project, so raw YAML must be part of the durable test attachments.
      const evidence = JSON.stringify({
        order, ...provenance(),
        postResponseHash: "not provided by POST /plugins/resources",
        reloads, events, beforeReload, afterReload
      }, null, 2);
      const evidencePath = info.outputPath("style-race-evidence.json");
      await writeFile(evidencePath, evidence);
      await info.attach("style-race-evidence", { contentType: "application/json", path: evidencePath });
    }
  });
}
