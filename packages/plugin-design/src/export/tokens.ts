import type { PluginFileRecord } from "@vellym/plugin-api";
import { object, readTokens } from "../tokens/dtcg.js";
import { resolveTokens, tokenToCss } from "../tokens/resolve.js";
import { resolveResolver } from "../tokens/resolver.js";
import { getToken, setToken, type Doc } from "../tokens/edit.js";
import { variableName } from "../render/code.js";

/**
 * Importing a DTCG file into the canvas's tokens (each token: add, replace or skip), and exporting
 * the token file, the Resolver, and CSS variables (`:root`, then each mode as `[data-<axis>=…]`).
 */
export type ImportChoice = "add" | "replace" | "skip";
export interface ImportRow { path: string; status: "new" | "same" | "different"; choice: ImportChoice }
export type ImportCheck = { ok: true; document: Doc; rows: ImportRow[] } | { ok: false; reasons: string[] };

/** Read and check a file; compare each token with the current ones (new → add, changed → replace). */
export function checkImport(text: string, current: unknown): ImportCheck {
  let value: unknown;
  try { value = JSON.parse(text); } catch (error) { return { ok: false, reasons: [`JSON: ${(error as Error).message}`] }; }
  if (!object(value)) return { ok: false, reasons: ["The file is not a DTCG token document (an object)."] };
  const tokens = readTokens(value);
  if (!tokens.length) return { ok: false, reasons: ["The file has no tokens."] };
  // Aliases may point at tokens the canvas already has.
  const { diagnostics } = resolveTokens(value, "import", { allowMissing: true });
  if (diagnostics.length) return { ok: false, reasons: diagnostics.map(d => `${d.path ? `${d.path}: ` : ""}${typeof d.message === "string" ? d.message : d.message.en}`) };
  const rows = tokens.map((token): ImportRow => {
    const existing = getToken(current, token.path);
    const status = !existing ? "new" : JSON.stringify(existing) === JSON.stringify(token.definition) ? "same" : "different";
    return { path: token.path, status, choice: status === "new" ? "add" : status === "different" ? "replace" : "skip" };
  });
  return { ok: true, document: value, rows };
}
/** The current document with the chosen tokens added or replaced (others untouched). */
export function applyImport(current: unknown, incoming: Doc, rows: readonly ImportRow[]): Doc {
  let next = (object(current) ? structuredClone(current) : {}) as Doc;
  for (const row of rows) {
    if (row.choice === "skip" || (row.choice === "add" && row.status !== "new")) continue;
    const token = getToken(incoming, row.path);
    if (token) next = setToken(removeFirst(next, row.path), row.path, structuredClone(token));
  }
  return next;
}
const removeFirst = (doc: Doc, path: string) => {
  // A replaced token loses its old fields (setToken merges), so it is written whole.
  const existing = getToken(doc, path);
  if (!existing) return doc;
  const next = structuredClone(doc), parts = path.split(".");
  let node = next as Doc;
  for (const part of parts.slice(0, -1)) node = node[part] as Doc;
  delete node[parts.at(-1)!];
  return next;
};

const block = (selector: string, tokens: readonly { path: string; type?: string; value: unknown }[]) => {
  const lines = tokens.flatMap(token => {
    const css = token.type ? tokenToCss(token.type, token.value) : undefined;
    return css === undefined ? [] : [`  ${variableName(token.path)}: ${css};`];
  });
  return lines.length ? `${selector} {\n${lines.join("\n")}\n}` : "";
};
/**
 * CSS variables: `:root` with the default values, and per mode the variables that differ there,
 * under `[data-<axis>="<mode>"]` (so `<html data-theme="dark">` switches them).
 */
export function tokensCss(tokenDoc: unknown, resolver: unknown, files: readonly PluginFileRecord[], resolverPath = "."): string {
  if (!resolver) return block(":root", resolveTokens(tokenDoc ?? {}).tokens);
  const base = resolveResolver(resolver, files, {}, resolverPath);
  const defaults = new Map(base.tokens.map(token => [token.path, JSON.stringify(token.value)]));
  const parts = [block(":root", base.tokens)];
  for (const [axis, contexts] of Object.entries(base.modifiers)) for (const context of contexts) {
    const mode = resolveResolver(resolver, files, { [axis]: context }, resolverPath);
    const changed = mode.tokens.filter(token => defaults.get(token.path) !== JSON.stringify(token.value));
    parts.push(block(`[data-${axis}="${context.replace(/"/g, "")}"]`, changed));
  }
  return parts.filter(Boolean).join("\n\n");
}
