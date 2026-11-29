import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PluginFileRecord, PluginRenderContext, PluginSaveResult } from "@vellym/plugin-api";
import { TokenFileState } from "../packages/plugin-design/src/canvas/token-file-state.js";
import { useTokens, type TokensApi } from "../packages/plugin-design/src/canvas/use-tokens.js";
import { DesignStore } from "../packages/plugin-design/src/edit/store.js";
import type { CanvasRendererData } from "../packages/plugin-design/src/render/board-view.js";
import { newResolver } from "../packages/plugin-design/src/tokens/edit.js";

const file = (hash: string, value: unknown = {}) => ({ relativePath: "base.tokens.json", hash, value }) as PluginFileRecord;
function setup(tokenFiles: PluginFileRecord[] = [file("h0")], linked = true,
  saveFile = vi.fn<NonNullable<PluginRenderContext["saveFile"]>>(async () => ({ ok: true, hash: "h1" }))) {
  const data: CanvasRendererData = {
    canvas: { name: "canvas", relativePath: "canvas.yaml", hash: "c0",
      spec: { formatVersion: 1, ...(linked ? { tokens: { files: ["base.tokens.json"], resolver: "base.resolver.json" } } : {}) } },
    boards: [], components: [], styles: [], tokenFiles, notices: []
  };
  const context = { saveFile, save: vi.fn(async () => ({ ok: true, hash: "c1" })) } as unknown as PluginRenderContext;
  const reload = vi.fn(), status = vi.fn();
  const store = new DesignStore(data, context, reload);
  let api!: TokensApi;
  function Harness() { api = useTokens({ context, data, store, locale: "en", setStatus: status }); return null; }
  renderToStaticMarkup(createElement(Harness));
  return { api, store, reload, status, data, saveFile };
}

describe("token file current versions", () => {
  it("does not roll back on delayed, repeated or reversed notifications, or adopt an external hash", () => {
    const state = new TokenFileState();
    state.observe([file("h0")]);
    state.acknowledge("base.tokens.json", { a: 1 }, "h1");
    state.acknowledge("base.tokens.json", { a: 1, b: 2 }, "h2");
    for (const hash of ["h2", "h0", "h1", "h2", "external"]) state.observe([file(hash)]);
    expect(state.get("base.tokens.json")).toMatchObject({ hash: "h2", value: { a: 1, b: 2 } });
    expect(["h0", "h1", "h2", "external"].map(hash => state.notification("base.tokens.json", hash)))
      .toEqual(["stale", "stale", "current", "external"]);
    expect(() => state.acknowledge("base.tokens.json", {}, "")).toThrow();
  });

  it("publishes a newly saved file immediately without any notification", () => {
    const state = new TokenFileState();
    state.acknowledge("new.json", { a: 1 }, "h1");
    state.observe([]);
    expect(state.files()).toEqual([{ relativePath: "new.json", value: { a: 1 }, hash: "h1" }]);
    expect(state.notification("new.json", undefined)).toBe("stale");
  });

  it("composes three edits enqueued from one render on the acknowledged versions", async () => {
    let release!: (result: PluginSaveResult) => void;
    const held = new Promise<PluginSaveResult>(resolve => { release = resolve; });
    let count = 0;
    const save = vi.fn<NonNullable<PluginRenderContext["saveFile"]>>(async () =>
      ++count === 1 ? held : { ok: true, hash: `h${count}` });
    const { api, store } = setup([file("h0")], true, save);
    const tasks = ["a", "b", "c"].map(path => api.add(path, { $type: "number", $value: 1 }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    release({ ok: true, hash: "h1" });
    expect(await Promise.all(tasks)).toEqual([true, true, true]);
    expect(save.mock.calls.map(call => call[2].baseHash)).toEqual(["h0", "h1", "h2"]);
    expect(Object.keys(save.mock.calls[2]![1] as object)).toEqual(["a", "b", "c"]);
    store.dispose();
  });

  it("creates tokens then modes using live store links, not the initially empty canvas", async () => {
    let count = 0;
    const save = vi.fn<NonNullable<PluginRenderContext["saveFile"]>>(async () => ({ ok: true, hash: `h${++count}` }));
    const { api, store } = setup([], false, save);
    const add = api.add("a", { $type: "number", $value: 1 });
    const modes = api.createModes("theme", ["light", "dark"]);
    const edit = api.setModeToken("theme", "dark", "a", { $type: "number", $value: 2 });
    await Promise.all([add, modes, edit]);
    expect(store.tokensRef("canvas")).toEqual({ files: ["canvas.tokens.json"], resolver: "canvas.resolver.json" });
    expect(save.mock.calls.map(call => [call[0], call[2].baseHash])).toEqual([
      ["canvas.tokens.json", null], ["canvas.tokens.json", "h1"], ["canvas.resolver.json", null], ["canvas.resolver.json", "h3"]
    ]);
    store.dispose();
  });

  it.each(["error", "throw", "missing-hash"] as const)("does not acknowledge a %s save, and retries it before subsequent edits", async failure => {
    let count = 0;
    const save = vi.fn<NonNullable<PluginRenderContext["saveFile"]>>(async () => {
      if (++count > 1) return { ok: true, hash: `h${count}` };
      if (failure === "throw") throw new Error("offline");
      return failure === "error" ? { ok: false, reason: "error", message: "offline" } : { ok: true };
    });
    const { api, store, status } = setup([file("h0")], true, save);
    expect(await api.add("lost", { $value: 1 })).toBe(false);
    expect(await api.add("kept", { $value: 2 })).toBeUndefined();
    expect(status).toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
    expect(api.guard.hasChanges()).toBe(true);
    expect(await api.guard.save()).toBe(true);
    expect(save.mock.calls[1]![2].baseHash).toBe("h0");
    expect(save.mock.calls[1]![1]).toEqual({ lost: { $value: 1 } });
    expect(save.mock.calls[2]![2].baseHash).toBe("h2");
    expect(save.mock.calls[2]![1]).toEqual({ lost: { $value: 1 }, kept: { $value: 2 } });
    expect(api.guard.hasChanges()).toBe(false);
    store.dispose();
  });

  it("keeps all replaced hashes in the store and detects an unknown external version", async () => {
    let count = 0;
    const save = vi.fn<NonNullable<PluginRenderContext["saveFile"]>>(async () => ({ ok: true, hash: `h${++count}` }));
    const { store, data, reload } = setup([file("h0")], true, save);
    await store.saveFile("base.tokens.json", {}, "h0");
    await store.saveFile("base.tokens.json", {}, "h1");
    store.observe({ ...data, tokenFiles: [file("h2")] });
    store.observe({ ...data, tokenFiles: [file("h1")] });
    store.observe(data); // h0 arrives after h2 and h1
    expect(reload).not.toHaveBeenCalled();
    store.observe({ ...data, tokenFiles: [file("external")] });
    expect(reload).toHaveBeenCalledOnce();
  });

  it("defers a notification during a file save and recognizes its stale hash after success", async () => {
    let release!: (result: PluginSaveResult) => void;
    const held = new Promise<PluginSaveResult>(resolve => { release = resolve; });
    const save = vi.fn<NonNullable<PluginRenderContext["saveFile"]>>(() => held);
    const { store, data, reload } = setup([file("h0")], true, save);
    const pending = store.saveFile("base.tokens.json", { a: 1 }, "h0");
    store.observe(data);
    release({ ok: true, hash: "h1" });
    await pending;
    expect(reload).not.toHaveBeenCalled();
    store.observe({ ...data, tokenFiles: [file("h1")] });
    expect(reload).not.toHaveBeenCalled();
    store.dispose();
  });

  it("does not hide an external update behind a different file's stale notification", async () => {
    const resolver = { ...file("r0", newResolver("base.tokens.json", "theme", ["dark"])), relativePath: "base.resolver.json" };
    const { store, data, reload } = setup([file("h0"), resolver]);
    await store.saveFile("base.tokens.json", {}, "h0");
    store.observe({ ...data, tokenFiles: [file("h0"), { ...resolver, hash: "external" }] });
    expect(reload).toHaveBeenCalledOnce();
  });
});
