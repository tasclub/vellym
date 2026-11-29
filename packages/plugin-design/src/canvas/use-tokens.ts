import { useRef, useState } from "react";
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
  const t = (key: keyof typeof designText) => designText[key][locale];
  /** What we saved, until the host's next refresh shows it (keyed by path). */
  // A ref, so a save right after another (in the same handler) already builds on it; the state re-renders.
  const saved = useRef<Record<string, { value: unknown; hash?: string; before: string | null }>>({});
  const [, setVersion] = useState(0);
  const local = saved.current;
  const [open, setOpen] = useState(false);
  const canvas = data.canvas, settings = canvas?.spec.tokens as CanvasTokens | undefined;
  const incoming = new Map((data.tokenFiles ?? []).map(file => [file.relativePath, file]));
  /** Our saved copy wins while the host still shows the version it replaced. */
  const current = (path: string): PluginFileRecord | undefined => {
    const own = saved.current[path], file = incoming.get(path);
    if (own && (!file || file.hash === own.before || file.hash === own.hash)) return { relativePath: path, value: own.value, hash: own.hash ?? file?.hash ?? "" } as PluginFileRecord;
    return file;
  };
  const files: PluginFileRecord[] = [...new Set([...incoming.keys(), ...Object.keys(local)])].flatMap(path => {
    const file = current(path);
    return file ? [file] : [];
  });
  const tokenPath = canvas && settings?.files?.[0] ? relativeTo(canvas.relativePath, settings.files[0]) : undefined;
  const resolverPath = canvas && settings?.resolver ? relativeTo(canvas.relativePath, settings.resolver) : undefined;
  const tokenDoc = (tokenPath ? current(tokenPath)?.value : undefined) as Doc | undefined;
  const resolverDoc = (resolverPath ? current(resolverPath)?.value : undefined) as Doc | undefined;
  const editable = store.editable && !!context.saveFile && !!canvas;

  /** File saves run one after another, each on the hash the previous one left. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(task, task);
    queue.current = run.catch(() => undefined);
    return run;
  };
  const save = async (path: string, value: unknown) => {
    if (!context.saveFile) return false;
    const baseHash = current(path)?.hash ?? null;
    const result = await store.saveFile(path, value, baseHash || null);
    if (!result.ok) {
      if (result.reason === "conflict") { setStatus(t("tokensConflict")); window.location.reload(); }
      else setStatus(result.message);
      return false;
    }
    saved.current = { ...saved.current, [path]: { value, hash: result.hash, before: baseHash || null } };
    setVersion(version => version + 1);
    return true;
  };
  /** Link the canvas to its token files (one store change). */
  const link = (next: CanvasTokens) => {
    if (!canvas) return;
    const before = store.tokensRef(canvas.name);
    store.apply({ changes: [{ targetName: canvas.name, field: "tokensRef", before: before ?? undefined, after: next }] });
  };
  /** The token file, made (empty) and linked when the canvas has none. */
  const ensureFile = async (): Promise<string | undefined> => {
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
    const path = resolverPath, doc = path ? current(path)?.value as Doc | undefined : undefined;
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
    if (resolverPath) await writeResolver(doc => renameInResolver(doc, from, to));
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
    if (!canvas || resolverPath || !contexts.length) return;
    const file = await ensureFile();
    if (!file) return;
    const name = `${canvas.name}.resolver.json`, path = join(folderOf(canvas.relativePath), name);
    // The Resolver sits next to the token file, so it refers to it by its name.
    if (!await save(path, newResolver(file.split("/").at(-1)!, modifier, contexts))) return;
    link({ ...(store.tokensRef(canvas.name) ?? settings ?? { files: [file.split("/").at(-1)!] }), resolver: name });
  });
  const addMode = (modifier: string, context: string) => writeResolver(doc => addContext(doc, modifier, context));
  const setModeToken = (modifier: string, context: string, path: string, token: Doc | undefined) =>
    writeResolver(doc => setModeValue(doc, modifier, context, path, token));
  /** Replace the token file with an imported result (one save). */
  const importTokens = (next: Doc) => writeTokens(() => next);
  return { open, setOpen, files, tokenDoc, resolverDoc, resolverPath, tokenPath, importTokens, editable, usage, add, update, rename, remove, modes: modes(), createModes, addMode, setModeToken };
}
export type TokensApi = ReturnType<typeof useTokens>;
