import { object, readTokens } from "./dtcg.js";
import { fontWeights } from "./validate.js";

/**
 * Editing DTCG 2025.10 documents (token files and the Resolver for modes). Every function returns
 * a new document and keeps what it does not touch (vendor `$extensions`, unknown keys).
 */
export type Doc = Record<string, unknown>;
/** Types the token list edits with their own inputs. Other types are kept and shown as JSON. */
export const EDITABLE_TYPES = ["color", "dimension", "number", "fontFamily", "fontWeight"] as const;
export type EditableType = typeof EDITABLE_TYPES[number];
/** Token names: DTCG forbids `{`, `}` and `.` inside a name, and names starting with `$`. */
export const validPath = (path: string) => /^[^{}.$\s][^{}.\s]*(\.[^{}.$\s][^{}.\s]*)*$/.test(path);

const clone = <T>(value: T): T => structuredClone(value);
function at(doc: Doc, path: string, create: boolean): { parent: Doc; key: string } | undefined {
  const parts = path.split(".");
  let current: Doc = doc;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (!object(next) || "$value" in next) {
      if (!create) return;
      current[part] = {};
    }
    current = current[part] as Doc;
  }
  return { parent: current, key: parts.at(-1)! };
}
export function getToken(doc: unknown, path: string): Doc | undefined {
  if (!object(doc)) return;
  const place = at(doc, path, false), token = place?.parent[place.key];
  return object(token) && "$value" in token ? token : undefined;
}
/** Put a token (its `$type`, `$value`, `$description`), merged over what was there. */
export function setToken(doc: unknown, path: string, patch: Doc): Doc {
  const next = clone(object(doc) ? doc : {}) as Doc, place = at(next, path, true)!;
  const before = object(place.parent[place.key]) ? place.parent[place.key] as Doc : {};
  const token: Doc = { ...before, ...patch };
  for (const [key, value] of Object.entries(patch)) if (value === undefined) delete token[key];
  place.parent[place.key] = token;
  return next;
}
/** Remove a token; groups left empty go too. */
export function removeToken(doc: unknown, path: string): Doc {
  const next = clone(object(doc) ? doc : {}) as Doc, parts = path.split(".");
  const prune = (node: Doc, depth: number): boolean => {
    const key = parts[depth]!;
    if (depth === parts.length - 1) delete node[key];
    else if (object(node[key]) && prune(node[key] as Doc, depth + 1)) delete node[key];
    return !Object.keys(node).some(name => !name.startsWith("$"));
  };
  prune(next, 0);
  return next;
}
/** Rename (or move) a token; aliases to it inside the document follow. */
export function renameToken(doc: unknown, from: string, to: string): Doc | undefined {
  const token = getToken(doc, from);
  if (!token || from === to || getToken(doc, to) || !validPath(to)) return;
  return replaceAlias(setToken(removeToken(doc, from), to, token), from, `{${to}}`) as Doc;
}

/** Every string `{path}` (exactly) in a value, replaced (by another reference or a CSS value). */
export function replaceAlias(value: unknown, path: string, by: unknown): unknown {
  const ref = `{${path}}`;
  if (value === ref) return by;
  if (Array.isArray(value)) return value.map(item => replaceAlias(item, path, by));
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceAlias(item, path, by)]));
  return value;
}
/** How many times `{path}` is used in a value (nodes, styles or other tokens). */
export function countAlias(value: unknown, path: string): number {
  const ref = `{${path}}`;
  if (value === ref) return 1;
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + countAlias(item, path), 0);
  if (object(value)) return Object.values(value).reduce((sum: number, item) => sum + countAlias(item, path), 0);
  return 0;
}

/** `#rgb` or `#rrggbb` ↔ the DTCG color object (sRGB components 0–1, with the hex fallback). */
export function colorFromHex(hex: string): Doc | undefined {
  const match = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!match) return;
  const short = match[1]!.toLowerCase();
  const value = short.length === 3 ? [...short].map(c => c + c).join("") : short;
  const components = [0, 2, 4].map(i => Math.round(parseInt(value.slice(i, i + 2), 16) / 255 * 1000) / 1000);
  return { colorSpace: "srgb", components, hex: `#${value}` };
}
export function hexFromColor(value: unknown): string | undefined {
  if (!object(value)) return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;
  if (typeof value.hex === "string") return value.hex.toLowerCase();
  if (value.colorSpace !== "srgb" || !Array.isArray(value.components)) return;
  return `#${value.components.map(c => Math.round(Number(c) * 255).toString(16).padStart(2, "0")).join("")}`;
}
/** `oklch(L C H)` (L 0–1 or a percentage, C ≥ 0, H 0–360) ↔ the DTCG color object in that space. */
export function colorFromOklch(text: string): Doc | undefined {
  const match = /^oklch\(\s*(-?\d*\.?\d+)(%?)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)(?:deg)?\s*\)$/i.exec(text.trim());
  if (!match) return;
  const lightness = Number(match[1]) / (match[2] ? 100 : 1), chroma = Number(match[3]), hue = Number(match[4]);
  if (!(lightness >= 0 && lightness <= 1) || !(chroma >= 0) || !(hue >= 0 && hue < 360)) return;
  return { colorSpace: "oklch", components: [lightness, chroma, hue] };
}
const NUMBER = /^-?\d*\.?\d+$/;
/** Why a typed value does not fit a type (an i18n key), or the value. */
export type ValueCheck = { value: unknown } | { error: "tokenValueColor" | "tokenValueDimension" | "tokenValueNumber" | "tokenValueFontFamily" | "tokenValueFontWeight" };
export function checkValue(type: EditableType, text: string, unit = "px"): ValueCheck {
  const value = text.trim();
  if (type === "color") {
    const color = colorFromHex(value) ?? colorFromOklch(value);
    return color ? { value: color } : { error: "tokenValueColor" };
  }
  if (type === "dimension") {
    const match = /^(-?\d*\.?\d+)(px|rem)?$/.exec(value);
    return match ? { value: { value: Number(match[1]), unit: match[2] ?? unit } } : { error: "tokenValueDimension" };
  }
  if (type === "number") return NUMBER.test(value) ? { value: Number(value) } : { error: "tokenValueNumber" };
  if (type === "fontWeight") {
    if (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 1000) return { value: Number(value) };
    return Object.hasOwn(fontWeights, value.toLowerCase()) ? { value: value.toLowerCase() } : { error: "tokenValueFontWeight" };
  }
  // fontFamily: names separated by commas, without their quotes; one name stays a string.
  const names = value.split(",").map(name => name.trim().replace(/^(["'])(.*)\1$/, "$2").trim()).filter(Boolean);
  return !names.length ? { error: "tokenValueFontFamily" } : { value: names.length === 1 ? names[0] : names };
}
/** A token value from what was typed for a type (undefined when it does not fit). */
export function valueOf(type: EditableType, text: string, unit = "px"): unknown {
  const checked = checkValue(type, text, unit);
  return "value" in checked ? checked.value : undefined;
}
/** The text an input shows for a token value. */
export function textOf(type: string | undefined, value: unknown): string {
  if (type === "color") {
    if (object(value) && value.colorSpace === "oklch" && Array.isArray(value.components)) return `oklch(${value.components.join(" ")})`;
    return hexFromColor(value) ?? "";
  }
  if (type === "dimension" && object(value)) return String(value.value ?? "");
  if (type === "fontFamily" && Array.isArray(value)) return value.join(", ");
  if (typeof value === "string" || typeof value === "number") return String(value);
  return JSON.stringify(value);
}

/* ---------- Modes: the DTCG Resolver ---------- */

/**
 * A Resolver with the token file as a set and one modifier (a mode axis such as `theme`) whose
 * contexts start empty: each context then only holds the values that differ in that mode.
 */
export function newResolver(tokenFile: string, modifier: string, contexts: readonly string[]): Doc {
  return {
    version: "2025.10",
    sets: { base: { sources: [{ $ref: tokenFile }] } },
    modifiers: { [modifier]: { contexts: Object.fromEntries(contexts.map(context => [context, []])), default: contexts[0] } },
    resolutionOrder: [{ $ref: "#/sets/base" }, { $ref: `#/modifiers/${modifier}` }]
  };
}
export function modesOf(resolver: unknown): { modifier: string; contexts: string[]; default?: string }[] {
  if (!object(resolver) || !object(resolver.modifiers)) return [];
  return Object.entries(resolver.modifiers).flatMap(([modifier, value]) => object(value) && object(value.contexts)
    ? [{ modifier, contexts: Object.keys(value.contexts), default: typeof value.default === "string" ? value.default : undefined }] : []);
}
/** One more context (mode) on a modifier, starting empty. */
export function addContext(resolver: unknown, modifier: string, context: string): Doc | undefined {
  const next = clone(resolver) as Doc, item = object(next.modifiers) ? (next.modifiers as Doc)[modifier] : undefined;
  if (!object(item) || !object(item.contexts) || !context || context in item.contexts) return;
  (item.contexts as Doc)[context] = [];
  return next;
}
/** The inline document a context holds its own values in (its first inline source). */
function contextDoc(resolver: Doc, modifier: string, context: string): Doc | undefined {
  const sources = (((resolver.modifiers as Doc)?.[modifier] as Doc)?.contexts as Doc)?.[context];
  if (!Array.isArray(sources)) return;
  return sources.find(source => object(source) && !("$ref" in source)) as Doc | undefined;
}
export function modeValue(resolver: unknown, modifier: string, context: string, path: string): Doc | undefined {
  if (!object(resolver)) return;
  const doc = contextDoc(resolver, modifier, context);
  return doc ? getToken(doc, path) : undefined;
}
/** A token's value in one mode (undefined removes it: the mode then uses the base value). */
export function setModeValue(resolver: unknown, modifier: string, context: string, path: string, token: Doc | undefined): Doc | undefined {
  if (!object(resolver)) return;
  const next = clone(resolver), sources = (((next.modifiers as Doc)?.[modifier] as Doc)?.contexts as Doc)?.[context];
  if (!Array.isArray(sources)) return;
  let index = sources.findIndex(source => object(source) && !("$ref" in source));
  if (index < 0) { sources.push({}); index = sources.length - 1; }
  sources[index] = token ? setToken(sources[index], path, token) : removeToken(sources[index], path);
  return next;
}
/** Every token path in a document, sorted (for the list and for checking names). */
export const tokenPaths = (doc: unknown) => readTokens(doc).map(token => token.path).sort((a, b) => a.localeCompare(b));

/** A renamed token in every mode's own values, and aliases to it. */
export function renameInResolver(resolver: unknown, from: string, to: string): Doc {
  const next = replaceAlias(clone(resolver), from, `{${to}}`) as Doc;
  for (const value of Object.values((next.modifiers ?? {}) as Doc)) {
    const contexts = object(value) && object(value.contexts) ? value.contexts as Doc : {};
    for (const [context, sources] of Object.entries(contexts)) {
      if (!Array.isArray(sources)) continue;
      contexts[context] = sources.map(source => object(source) && !("$ref" in source) ? renameToken(source, from, to) ?? source : source);
    }
  }
  return next;
}
