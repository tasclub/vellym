import { useEffect, useState } from "react";
import type { DesignFont } from "../model/types.js";
import type { CanvasModel } from "./model.js";
import { designAssetUrl } from "../render/fonts.js";

const TYPES: Readonly<Record<string, string>> = { woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf" };
async function post<T>(url: string, init: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  try {
    const response = await fetch(url, { ...init, method: "POST" });
    const body = await response.json().catch(() => undefined) as { data?: T; diagnostics?: { message?: string }[]; error?: { message?: string } } | undefined;
    if (!response.ok || !body?.data) return { ok: false, message: body?.error?.message ?? body?.diagnostics?.[0]?.message ?? `HTTP ${response.status}` };
    return { ok: true, data: body.data };
  } catch (error) { return { ok: false, message: String(error) }; }
}

/**
 * The canvas's fonts (decision-design-fonts): adding Google Fonts (the server fetches them, the
 * only time Vellym connects out) or a font file of one's own, and which saved files are missing.
 */
export function useFonts(m: CanvasModel) {
  const { store, context, data } = m;
  const fonts = data.canvas?.spec.fonts ?? [];
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState(false);
  const key = JSON.stringify(fonts.map(font => font.path));
  useEffect(() => {
    let active = true;
    // A saved file the assets no longer have: drawn with the fallback font, and marked.
    void Promise.all([...new Set(fonts.map(font => font.path))].map(async path => {
      const url = designAssetUrl(path);
      if (!url) return path;
      try { const response = await fetch(url, { cache: "no-store" }); return response.ok ? undefined : path; } catch { return path; }
    })).then(results => { if (active) setMissing(new Set(results.filter((path): path is string => !!path))); });
    return () => { active = false; };
  }, [key]);
  const missingFamilies = new Set(fonts.filter(font => missing.has(font.path)).map(font => font.family));
  const families = [...new Set(fonts.map(font => font.family))].sort((a, b) => a.localeCompare(b));
  const editable = store.editable && !context.isStatic && !!data.canvas;

  const add = (entries: DesignFont[]) => {
    const canvas = data.canvas;
    if (!canvas || !entries.length) return false;
    const before = store.fonts(canvas.name) ?? [];
    const paths = new Set(before.map(font => font.path));
    const after = [...before, ...entries.filter(font => !paths.has(font.path))];
    return store.apply({ changes: [{ targetName: canvas.name, field: "fonts", before, after }] });
  };
  /** The total size of a Google family's chosen weights, before anything is saved. */
  const googleSize = async (family: string, weights: number[]) =>
    post<{ totalBytes: number }>("/api/v1/fonts/google", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ family, weights, dryRun: true }) });
  const addGoogle = async (family: string, weights: number[]) => {
    const result = await post<{ files: { path: string; weight: number; unicodeRange: string }[] }>("/api/v1/fonts/google",
      { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ family, weights, dryRun: false }) });
    if (!result.ok) return result;
    add(result.data.files.map(file => ({ family, source: "google", weights: [file.weight], path: file.path,
      ...(file.unicodeRange && file.unicodeRange !== "U+0-10FFFF" ? { unicodeRange: file.unicodeRange } : {}) })));
    return { ok: true as const };
  };
  const addLocal = async (file: File, family: string, weight: number) => {
    const type = TYPES[file.name.split(".").at(-1)?.toLowerCase() ?? ""] ?? file.type;
    const result = await post<{ path: string }>(`/api/v1/assets?family=${encodeURIComponent(family)}`, { headers: { "Content-Type": type }, body: file });
    if (!result.ok) return result;
    add([{ family, source: "local", weights: [weight], path: result.data.path }]);
    return { ok: true as const };
  };
  return { fonts, families, missing, missingFamilies, editable, open, setOpen, googleSize, addGoogle, addLocal };
}
export type FontsApi = ReturnType<typeof useFonts>;
