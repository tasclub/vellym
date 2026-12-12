import type { DesignNode, FrameNode, Paint } from "../model/types.js";
import { loadPaper } from "../render/boolean.js";

/** Elements removed before anything reads the SVG: they can run code, load other files, or are not shapes. */
const REMOVED = new Set(["script", "foreignobject", "iframe", "style", "use", "image", "text", "filter",
  "animate", "animatemotion", "animatetransform", "set", "a", "audio", "video", "canvas"]);
/** Of those, what someone drew and will miss: counted as skipped. */
const DRAWN = new Set(["image", "text", "use", "foreignobject"]);
const round = (value: number) => Math.round(value * 100) / 100;

export interface CleanSvg { svg: Element; skipped: number }

/**
 * The SVG as an element safe to read: no scripts, no event attributes, no reference outside the file
 * (`href` other than `#…`), no `<foreignObject>`; `currentColor` (no colour outside an icon font) is black.
 * `undefined` when the text is not an SVG.
 */
export function sanitizeSvg(text: string): CleanSvg | undefined {
  const doc = new DOMParser().parseFromString(text.trim(), "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.localName !== "svg" || doc.getElementsByTagName("parsererror").length) return undefined;
  let skipped = 0;
  for (const element of [...root.querySelectorAll("*")]) {
    const name = element.localName.toLowerCase();
    if (!REMOVED.has(name) || !element.isConnected) continue;
    if (DRAWN.has(name)) skipped++;
    element.remove();
  }
  for (const element of [root, ...root.querySelectorAll("*")]) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || ((name === "href" || name.endsWith(":href")) && !attribute.value.trim().startsWith("#"))) {
        element.removeAttribute(attribute.name);
      } else if (/currentcolor/i.test(attribute.value)) {
        element.setAttribute(attribute.name, attribute.value.replace(/currentcolor/gi, "#000000"));
      }
    }
  }
  return { svg: root, skipped };
}

const length = (value: string | null) => {
  const match = value?.trim().match(/^(\d+(?:\.\d+)?)(px)?$/);
  return match ? Number(match[1]) : undefined;
};
/** The size the SVG asks for (`width`/`height`, else the `viewBox`), and how much the `viewBox` is scaled to it. */
export function svgSize(svg: Element): { width: number; height: number; scale: number } {
  const box = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const view = box?.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0 ? { width: box[2]!, height: box[3]! } : undefined;
  let width = length(svg.getAttribute("width")), height = length(svg.getAttribute("height"));
  if (width === undefined && height === undefined) { width = view?.width ?? 100; height = view?.height ?? 100; }
  else if (width === undefined) width = view ? height! * view.width / view.height : height;
  else if (height === undefined) height = view ? width * view.height / view.width : width;
  return { width: width!, height: height!, scale: view ? width! / view.width : 1 };
}

type PaperColor = { type?: string; alpha: number; toCSS(hex: boolean): string } | null;
/** A solid paint from paper's colour; `undefined` for none, `false` for what cannot be kept (a gradient). */
function paint(color: PaperColor): Paint | undefined | false {
  if (!color) return undefined;
  if (color.type === "gradient") return false;
  return { color: color.toCSS(true), ...(color.alpha < 1 ? { opacity: round(color.alpha) } : {}) } as Paint;
}

export interface ImportedSvg { node: FrameNode; skipped: number }

/**
 * An SVG as a frame of its size holding one path per drawn shape (groups flattened), each path's `d`
 * relative to its own top left. Transforms and the shape elements become paths through paper.js
 * (the core build, already loaded for boolean shapes). `newId` gives free node ids.
 */
export async function svgToFrame(text: string, name: string, newId: (base: "frame" | "path") => string): Promise<ImportedSvg | undefined> {
  const clean = sanitizeSvg(text);
  if (!clean) return undefined;
  const size = svgSize(clean.svg);
  const paper = await loadPaper();
  const scope = new paper.PaperScope();
  scope.setup(new scope.Size(1, 1));
  // The element, never the text: a text that does not start with "<" is fetched as a URL.
  const imported = scope.project.importSVG(clean.svg as unknown as SVGElement, { insert: false, expandShapes: true, applyMatrix: true });
  let skipped = clean.skipped;
  const children: DesignNode[] = [];
  const visit = (item: paper.Item) => {
    if (item.className === "Group" || item.className === "Layer") {
      for (const child of item.children ?? []) visit(child);
      return;
    }
    if (item.className === "Shape") item = (item as paper.Shape).toPath(false);
    if (item.className !== "Path" && item.className !== "CompoundPath") { skipped++; return; }
    if (item.clipMask || item.visible === false) return;
    const path = item as paper.PathItem, bounds = path.bounds;
    if (!(bounds.width > 0 || bounds.height > 0)) return;
    const fill = paint(path.fillColor as unknown as PaperColor), stroke = paint(path.strokeColor as unknown as PaperColor);
    if (fill === false || stroke === false) skipped++;
    const strokeWidth = stroke && path.strokeWidth > 0 ? round(path.strokeWidth * size.scale) : undefined;
    const local = path.clone({ insert: false }) as paper.PathItem;
    local.translate(new scope.Point(-bounds.x, -bounds.y));
    const d = local.pathData;
    if (!d) return;
    children.push({
      id: newId("path"), type: "path", d,
      ...(item.name ? { name: item.name } : {}),
      x: round(bounds.x), y: round(bounds.y), width: round(bounds.width), height: round(bounds.height),
      fills: fill ? [fill] : [],
      ...(stroke && strokeWidth ? { strokes: [stroke], strokeWidth, strokeAlign: "center" as const } : {}),
      ...(stroke && path.strokeCap && path.strokeCap !== "butt" ? { strokeCap: path.strokeCap as "round" | "square" } : {}),
      ...(stroke && path.strokeJoin && path.strokeJoin !== "miter" ? { strokeJoin: path.strokeJoin as "round" | "bevel" } : {}),
      ...(path.fillRule === "evenodd" ? { fillRule: "evenodd" as const } : {}),
      ...(item.opacity < 1 ? { opacity: round(item.opacity) } : {})
    } as DesignNode);
  };
  if (imported) visit(imported);
  return { node: { id: newId("frame"), type: "frame", name, width: round(size.width), height: round(size.height), fills: [], children }, skipped };
}

/** Text that looks like an SVG (pasted from an editor or a page). */
export function isSvgText(text: string): boolean {
  // Skip the prolog step by step: a regex with a repeated comment group backtracks
  // exponentially on text such as "<!--" followed by many "--><!--".
  let rest = text.trimStart().replace(/^<\?xml[^>]*>/i, "").trimStart();
  // Comments may come before and after the document type declaration.
  for (;;) {
    if (rest.startsWith("<!--")) {
      const end = rest.indexOf("-->", 4);
      if (end < 0) return false;
      rest = rest.slice(end + 3).trimStart();
    } else if (/^<!DOCTYPE/i.test(rest)) {
      const end = rest.indexOf(">");
      if (end < 0) return false;
      rest = rest.slice(end + 1).trimStart();
    } else break;
  }
  return /^<svg[\s>]/i.test(rest);
}
export const isSvgFile = (file: File) => file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
