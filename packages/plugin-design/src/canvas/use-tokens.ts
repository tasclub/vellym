import { useEffect, useRef, useState } from "react";
import type { PluginFileRecord, PluginRenderContext } from "@vellym/plugin-api";
import type { DesignNode } from "../model/types.js";
import { folderOf } from "../model/names.js";
import type { CanvasRendererData } from "../render/board-view.js";
import type { DesignStore } from "../edit/store.js";
import type { CanvasTokens, DesignChange } from "../edit/operations.js";
import { mapTree } from "../edit/styles.js";
import { everyTree } from "./trees.js";
import {
  addContext, countAlias, newResolver, removeToken, renameInResolver, renameToken, replaceAlias, setModeValue, setToken, type Doc
} from "../tokens/edit.js";
import { designText } from "../i18n.js";
import { TokenFileState } from "./token-file-state.js";

const join = (folder: string, file: string) => [folder, file].filter(Boolean).join("/");
/** A path written in the canvas (relative to its file), as the registered file's path. */
function relativeTo(canvas: string, reference: string): string {
  const parts = canvas.split("/").slice(0, -1);
  for (const part of reference.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/**
 * The canvas's token file and Resolver (modes), edited as DTCG JSON and saved at once with
 * `saveFile` and the hash they were read with. A conflict (409) reloads the canvas. The token
 * file and Resolver are made and linked from the canvas (`spec.tokens`) when first needed.
 * Renaming or deleting a token also changes the nodes and styles that refer to it (one undo step
 * there; the files themselves are not part of undo).
 */
export function useTokens({ context, data, store, locale, setStatus }: {
  context: PluginRenderContext; data: CanvasRendererData; store: DesignStore; locale: "ja" | "en"; setStatus(text: string): void;
}) {
  const state = useRef(new TokenFileState()).current;
  state.observe(data.tokenFiles ?? []);
  // Queued callbacks must read the current renderer context, not the render that enqueued them.
  const latest = useRef({ data, context, locale, setStatus });
  latest.current = { data, context, locale, setStatus };
  const [, setVersion] = useState(0);
  const [open, setOpen] = useState(false);
  const currentCanvas = () => latest.current.data.canvas;
  const currentSettings = () => {
    const canvas = currentCanvas();
    return canvas ? store.tokensRef(canvas.name) ?? undefined : undefined;
  };
  const filePath = (kind: "token" | "resolver") => {
    const canvas = currentCanvas(), settings = currentSettings();
    const reference = kind === "token" ? settings?.files?.[0] : settings?.resolver;
    return canvas && reference ? relativeTo(canvas.relativePath, reference) : undefined;
  };
  const current = (path: string) => state.get(path);
  const canvas = data.canvas;
  const files: PluginFileRecord[] = state.files();
  const tokenPath = filePath("token"), resolverPath = filePath("resolver");
  const tokenDoc = (tokenPath ? current(tokenPath)?.value : undefined) as Doc | undefined;
  const resolverDoc = (resolverPath ? current(resolverPath)?.value : undefined) as Doc | undefined;
  const editable = store.editable && !!context.saveFile && !!canvas;

  /** File saves run one after another, each on the hash the previous one left. */
  const pending = useRef({
    count: 0, stopped: false, failed: new Map<string, unknown>(),
    retries: new Set<() => Promise<unknown>>(),
    queue: Promise.resolve() as Promise<unknown>, listeners: new Set<() => void>()
  }).current;
  const notify = () => pending.listeners.forEach(listener => listener());
  useEffect(() => () => { pending.stopped = true; pending.listeners.clear(); }, [pending]);
  const serial = <T>(task: () => Promise<T>): Promise<T | undefined> => {
    pending.count++;
    notify();
    const run = pending.queue.then(async () => {
      if (pending.stopped) return undefined;
      // Preserve operation order after a failure. Do not let a later successful edit
      // overtake work that "save and leave" still has to retry.
      if (pending.retries.size) { pending.retries.add(task); return undefined; }
      try {
        const result = await task();
        if (result === false && pending.failed.size) pending.retries.add(task);
        else pending.retries.delete(task);
        return result;
      } catch (error) { pending.retries.add(task); throw error; }
    });
    pending.queue = run.catch(() => undefined).finally(() => { pending.count--; notify(); });
    return run;
  };
  const save = async (path: string, value: unknown) => {
    if (!latest.current.context.saveFile || !store.editable) return false;
    const baseHash = current(path)?.hash ?? null;
    let result;
    try { result = await store.saveFile(path, value, baseHash || null); }
    catch (error) {
      pending.failed.set(path, value); notify();
      if (!pending.stopped) latest.current.setStatus(String(error));
      return false;
    }
    if (pending.stopped) return false;
    if (!result.ok) {
      if (result.reason === "conflict") {
        latest.current.setStatus(designText.tokensConflict[latest.current.locale]);
        store.reloadExternal();
      } else { pending.failed.set(path, value); notify(); latest.current.setStatus(result.message); }
      return false;
    }
    if (!result.hash) { pending.failed.set(path, value); notify(); latest.current.setStatus("Missing saved token file hash"); return false; }
    pending.failed.delete(path);
    notify();
    state.acknowledge(path, value, result.hash);
    setVersion(version => version + 1);
    return true;
  };
  /** Link the canvas to its token files (one store change). */
  const link = (next: CanvasTokens) => {
    const canvas = currentCanvas();
    if (!canvas) return;
    const before = store.tokensRef(canvas.name);
    store.apply({ changes: [{ targetName: canvas.name, field: "tokensRef", before: before ?? undefined, after: next }] });
  };
  /** The token file, made (empty) and linked when the canvas has none. */
  const ensureFile = async (): Promise<string | undefined> => {
    const tokenPath = filePath("token"), canvas = currentCanvas(), settings = currentSettings();
    if (tokenPath) return tokenPath;
    if (!canvas) return;
    const name = `${canvas.name}.tokens.json`, path = join(folderOf(canvas.relativePath), name);
    if (!current(path) && !await save(path, {})) return;
    link({ ...settings, files: [name] });
    return path;
  };
  const writeTokens = (change: (doc: Doc) => Doc | undefined) => serial(async () => {
    const path = await ensureFile();
    if (!path) return false;
    const next = change((current(path)?.value ?? {}) as Doc);
    return !!next && await save(path, next);
  });
  /** The Resolver as saved last (read when the queued save runs). */
  const writeResolver = (change: (doc: Doc) => Doc | undefined) => serial(async () => {
    const path = filePath("resolver"), doc = path ? current(path)?.value as Doc | undefined : undefined;
    const next = doc && change(doc);
    return !!path && !!next && await save(path, next);
  });

  /** Uses of `{path}` in nodes, styles and other tokens. */
  const usage = (path: string) => {
    let count = 0;
    everyTree(store, data, root => { count += countAlias(root, path); return root; });
    for (const row of data.styles) count += countAlias(row.spec.styles, path);
    return count + countAlias(tokenDoc, path);
  };
  /** Change references in every tree and style (one undo step). */
  const references = (path: string, by: unknown) => {
    const changes: DesignChange[] = [...everyTree(store, data, root => mapTree(root, node => {
      const next = replaceAlias(node, path, by) as DesignNode;
      return JSON.stringify(next) === JSON.stringify(node) ? node : { ...next, ...("children" in node ? { children: (node as { children: DesignNode[] }).children } : {}) } as DesignNode;
    }))];
    for (const row of data.styles) {
      const before = store.styles(row.name), after = before && replaceAlias(before, path, by) as typeof before;
      if (before && after && JSON.stringify(after) !== JSON.stringify(before)) changes.push({ targetName: row.name, field: "styles", before, after });
    }
    if (changes.length) store.apply({ changes });
  };

  const add = (path: string, token: Doc) => writeTokens(doc => setToken(doc, path, token));
  const update = (path: string, patch: Doc) => writeTokens(doc => setToken(doc, path, patch));
  const rename = async (from: string, to: string) => {
    if (!await writeTokens(doc => renameToken(doc, from, to))) return false;
    // The modes' own values move with it.
    if (filePath("resolver")) await writeResolver(doc => renameInResolver(doc, from, to));
    references(from, `{${to}}`);
    return true;
  };
  /** Delete; what referred to it keeps the value it showed (written in as a CSS value). */
  const remove = async (path: string, resolved: string | number | undefined) => {
    if (!await writeTokens(doc => removeToken(doc, path))) return;
    if (resolved !== undefined) references(path, resolved);
  };

  const modes = () => {
    const modifiers = (resolverDoc?.modifiers ?? {}) as Doc;
    return Object.entries(modifiers).flatMap(([modifier, value]) => typeof value === "object" && value && "contexts" in value
      ? [{ modifier, contexts: Object.keys((value as Doc).contexts as Doc) }] : []);
  };
  /** The first mode axis: a Resolver over the token file, linked from the canvas. */
  const createModes = (modifier: string, contexts: string[]) => serial(async () => {
    const canvas = currentCanvas();
    if (!canvas || filePath("resolver") || !contexts.length) return false;
    const file = await ensureFile();
    if (!file) return false;
    const name = `${canvas.name}.resolver.json`, path = join(folderOf(canvas.relativePath), name);
    // The Resolver sits next to the token file, so it refers to it by its name.
    if (!await save(path, newResolver(file.split("/").at(-1)!, modifier, contexts))) return false;
    link({ ...(currentSettings() ?? { files: [file.split("/").at(-1)!] }), resolver: name });
    return true;
  });
  const addMode = (modifier: string, context: string) => writeResolver(doc => addContext(doc, modifier, context));
  const setModeToken = (modifier: string, context: string, path: string, token: Doc | undefined) =>
    writeResolver(doc => setModeValue(doc, modifier, context, path, token));
  /** Replace the token file with an imported result (one save). */
  const importTokens = (next: Doc) => writeTokens(() => next);
  const guard = useRef({
    hasChanges: () => !pending.stopped && (pending.count > 0 || pending.failed.size > 0 || pending.retries.size > 0),
    subscribe: (listener: () => void) => { pending.listeners.add(listener); return () => { pending.listeners.delete(listener); }; },
    save: async () => {
      // Include work appended by an already running callback.
      do { const queue = pending.queue; await queue; if (queue === pending.queue) break; } while (!pending.stopped);
      for (const task of pending.retries) {
        if (pending.stopped) return false;
        if (await task() === false && pending.failed.size) return false;
        pending.retries.delete(task);
        notify();
      }
      for (const [path, value] of pending.failed) if (!await save(path, value)) return false;
      return !pending.stopped && !pending.count && !pending.failed.size;
    },
    discard: () => { pending.stopped = true; pending.failed.clear(); pending.retries.clear(); notify(); }
  }).current;
  return { guard, open, setOpen, files, tokenDoc, resolverDoc, resolverPath, tokenPath, importTokens, editable, usage, add, update, rename, remove, modes: modes(), createModes, addMode, setModeToken };
}
export type TokensApi = ReturnType<typeof useTokens>;
