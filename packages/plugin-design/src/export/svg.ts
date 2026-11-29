import type { DesignFont, DesignNode, Paint, Shadow } from "../model/types.js";
import { resolveValue, type ResolveContext } from "../render/resolve.js";
import { fontFaceCss } from "../render/fonts.js";

/**
 * SVG export (decision-design-rendering: SVG first). The tree drawn on the canvas (instances
 * expanded) is walked with its DOM: where each node is and how big comes from the browser's
 * layout, its look from the model. Boxes become `rect`, shapes `path` (as drawn, booleans
 * included), texts `text` with one `tspan` per drawn line (Range.getClientRects), images
 * `image`, masks `mask`. Conic gradients are drawn with their first colour (SVG has none).
 */
export interface SvgOptions {
  /** Images as data URIs (else their URLs). */
  embedImages: boolean;
  /** The canvas's fonts as `@font-face` data URIs (else none: the viewer's fonts are used). */
  embedFonts: boolean;
  fonts?: readonly DesignFont[];
  /** Width and height are multiplied by this (the drawing is the same). */
  scale: number;
  assetUrl?: (path: string) => string | undefined;
}
export interface SvgTarget { element: HTMLElement; node: DesignNode }

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (value: number) => String(Math.round(value * 100) / 100);
const VECTOR = new Set(["ellipse", "line", "polygon", "star", "path", "boolean"]);

/** Where an element is inside its parent element and its size (unscaled CSS px, unrotated). */
function boxOf(element: HTMLElement, parent: HTMLElement | undefined) {
  const style = getComputedStyle(element);
  const width = parseFloat(style.width) || element.offsetWidth, height = parseFloat(style.height) || element.offsetHeight;
  if (!parent) return { x: 0, y: 0, width, height };
  let turned = false;
  for (let current: HTMLElement | null = element; current && current !== parent && !turned; current = current.parentElement)
    turned = !!current.style.rotate && current.style.rotate !== "0deg";
  if (parent.style.rotate && parent.style.rotate !== "0deg") turned = true;
  if (turned) {
    // offsetLeft/Top skip transforms: walk up to the parent through positioned wrappers (masks).
    let x = 0, y = 0;
    for (let current: HTMLElement | null = element; current && current !== parent; current = current.offsetParent as HTMLElement | null) {
      x += current.offsetLeft; y += current.offsetTop;
    }
    return { x, y, width, height };
  }
  const rect = element.getBoundingClientRect(), outer = parent.getBoundingClientRect();
  const scale = outer.width / (parseFloat(getComputedStyle(parent).width) || parent.offsetWidth || 1) || 1;
  return { x: (rect.x - outer.x) / scale - parent.clientLeft, y: (rect.y - outer.y) / scale - parent.clientTop, width, height };
}

class Writer {
  defs: string[] = [];
  private count = 0;
  constructor(readonly ctx: ResolveContext, readonly options: SvgOptions, readonly images: Map<string, string>) {}
  id(kind: string) { return `${kind}-${++this.count}`; }
  color(value: string | undefined): string | undefined {
    if (value === undefined) return;
    const resolved = resolveValue(value, this.ctx);
    return resolved === undefined ? undefined : String(resolved);
  }
  length(value: unknown): number | undefined {
    if (value === undefined) return;
    const resolved = resolveValue(value as string | number, this.ctx);
    return typeof resolved === "number" ? resolved : Number.isFinite(parseFloat(String(resolved))) ? parseFloat(String(resolved)) : undefined;
  }
  /** One paint as an SVG fill value (a gradient or pattern goes into defs). */
  paint(paint: Paint, width: number, height: number): string | undefined {
    if (paint.visible === false) return;
    if (paint.type === "image") {
      const href = this.images.get(paint.asset) ?? this.options.assetUrl?.(paint.asset);
      if (!href) return;
      const id = this.id("pattern");
      const aspect = paint.fit === "fill" ? "none" : paint.fit === "contain" ? "xMidYMid meet" : "xMidYMid slice";
      this.defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${n(width)}" height="${n(height)}"><image href="${esc(href)}" width="${n(width)}" height="${n(height)}" preserveAspectRatio="${aspect}"/></pattern>`);
      return `url(#${id})`;
    }
    if ("stops" in paint && Array.isArray(paint.stops)) {
      const stops = paint.stops.map(stop => `<stop offset="${n(stop.position * 100)}%" stop-color="${esc(this.color(stop.color) ?? "transparent")}"/>`).join("");
      if (paint.type === "conicGradient") return this.color(paint.stops[0]?.color);
      const id = this.id("gradient");
      // CSS 0deg points up; the same rotation of a bottom→top line about the centre.
      this.defs.push(paint.type === "linearGradient"
        ? `<linearGradient id="${id}" x1="50%" y1="100%" x2="50%" y2="0%" gradientTransform="rotate(${n(paint.angle ?? 0)} .5 .5)">${stops}</linearGradient>`
        : `<radialGradient id="${id}" cx="50%" cy="50%" r="70.71%">${stops}</radialGradient>`);
      return `url(#${id})`;
    }
    return this.color((paint as { color?: string }).color);
  }
  opacity(paint: Paint) { return paint.opacity !== undefined && paint.opacity !== 1 ? ` fill-opacity="${n(paint.opacity)}"` : ""; }
  /** Drop shadows as one filter (inner shadows are not exported). */
  shadows(shadows: readonly Shadow[] | undefined): string {
    const list = (shadows ?? []).filter(shadow => !shadow.inset);
    if (!list.length) return "";
    const id = this.id("shadow");
    this.defs.push(`<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%">${list.map(shadow =>
      `<feDropShadow dx="${n(this.length(shadow.x) ?? 0)}" dy="${n(this.length(shadow.y) ?? 0)}" stdDeviation="${n((this.length(shadow.blur) ?? 0) / 2)}" flood-color="${esc(this.color(shadow.color) ?? "#000")}"/>`).join("")}</filter>`);
    return ` filter="url(#${id})"`;
  }
}

/** The outline of a box (rounded) or of a drawn shape (the path the canvas drew). */
function outline(node: DesignNode, element: HTMLElement, width: number, height: number, w: Writer): string {
  if (VECTOR.has(node.type)) {
    const path = element.querySelector(":scope > svg path");
    return path?.getAttribute("d") ? `<path d="${esc(path.getAttribute("d")!)}"${path.getAttribute("fill-rule") ? ` fill-rule="${path.getAttribute("fill-rule")}"` : ""}` : "";
  }
  if (node.type === "ellipse") return `<ellipse cx="${n(width / 2)}" cy="${n(height / 2)}" rx="${n(width / 2)}" ry="${n(height / 2)}"`;
  const radius = Array.isArray(node.radius) ? node.radius.map(value => w.length(value) ?? 0) : [w.length(node.radius) ?? 0];
  if (radius.length === 4 && !radius.every(value => value === radius[0])) {
    const [a, b, c, d] = radius as [number, number, number, number];
    return `<path d="M${n(a)} 0H${n(width - b)}A${n(b)} ${n(b)} 0 0 1 ${n(width)} ${n(b)}V${n(height - c)}A${n(c)} ${n(c)} 0 0 1 ${n(width - c)} ${n(height)}H${n(d)}A${n(d)} ${n(d)} 0 0 1 0 ${n(height - d)}V${n(a)}A${n(a)} ${n(a)} 0 0 1 ${n(a)} 0Z"`;
  }
  return `<rect width="${n(width)}" height="${n(height)}"${radius[0] ? ` rx="${n(radius[0])}"` : ""}`;
}

/** A text as `text` with one `tspan` per drawn line and run (positions from the DOM ranges). */
function textOf(element: HTMLElement, w: Writer): string {
  const origin = element.getBoundingClientRect(), scale = origin.width / (element.offsetWidth || 1) || 1;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const canvas = document.createElement("canvas").getContext("2d")!;
  const spans: string[] = [];
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    const owner = text.parentElement!, style = getComputedStyle(owner);
    canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const metrics = canvas.measureText("Hg");
    const ascent = metrics.fontBoundingBoxAscent, descent = metrics.fontBoundingBoxDescent;
    // Group the characters by the line they were drawn on.
    let line: { top: number; height: number; left: number; text: string } | undefined;
    const flush = () => {
      if (!line || !line.text) return;
      const baseline = line.top + ascent * (line.height / (ascent + descent || 1));
      spans.push(`<tspan x="${n(line.left)}" y="${n(baseline)}" fill="${esc(style.color)}" font-family="${esc(style.fontFamily)}" font-size="${esc(style.fontSize)}" font-weight="${esc(style.fontWeight)}"${style.fontStyle !== "normal" ? ` font-style="${esc(style.fontStyle)}"` : ""}${style.letterSpacing !== "normal" ? ` letter-spacing="${esc(style.letterSpacing)}"` : ""}${style.textDecorationLine !== "none" ? ` text-decoration="${esc(style.textDecorationLine)}"` : ""}>${esc(line.text)}</tspan>`);
    };
    const range = document.createRange();
    for (let i = 0; i < text.length; i++) {
      range.setStart(text, i); range.setEnd(text, i + 1);
      const rect = range.getClientRects()[0];
      const char = text.data[i]!;
      if (!rect) { if (line) line.text += char; continue; }
      const top = (rect.top - origin.top) / scale, left = (rect.left - origin.left) / scale, height = rect.height / scale;
      if (!line || Math.abs(top - line.top) > height / 2) { flush(); line = { top, height, left, text: char === "\n" ? "" : char }; }
      else if (char !== "\n") line.text += char;
    }
    flush();
  }
  return spans.length ? `<text xml:space="preserve">${spans.join("")}</text>` : "";
}

function nodeSvg(node: DesignNode, element: HTMLElement, parent: HTMLElement | undefined, w: Writer, root = false): string {
  if (node.visible === false) return "";
  const box = boxOf(element, parent), width = box.width, height = box.height;
  const transform = root ? "" : ` transform="translate(${n(box.x)} ${n(box.y)})${node.rotation ? ` rotate(${n(node.rotation)} ${n(width / 2)} ${n(height / 2)})` : ""}"`;
  const parts: string[] = [];
  const shape = node.type === "text" ? "" : outline(node, element, width, height, w);
  const filter = w.shadows(node.shadows);
  if (shape) for (const paint of [...node.fills ?? []]) {
    const fill = w.paint(paint, width, height);
    if (fill) parts.push(`${shape} fill="${esc(fill)}"${w.opacity(paint)}${filter}/>`);
  }
  if (node.type === "image") {
    const href = w.images.get(node.asset) ?? w.options.assetUrl?.(node.asset);
    const aspect = node.fit === "fill" ? "none" : node.fit === "contain" ? "xMidYMid meet" : "xMidYMid slice";
    if (href) parts.push(`<image href="${esc(href)}" width="${n(width)}" height="${n(height)}" preserveAspectRatio="${aspect}"/>`);
  }
  if (node.type === "text") parts.push(textOf(element, w));
  // Children: their elements, in order; a mask clips the siblings after it.
  if ("children" in node && Array.isArray(node.children) && !VECTOR.has(node.type)) {
    const list = node.children as DesignNode[];
    const find = (id: string) => [...element.querySelectorAll<HTMLElement>(":scope [data-node-id]")].find(item => item.dataset.nodeId === id
      && item.parentElement?.closest("[data-node-id]") === element);
    let masked: string | undefined, inside: string[] = [];
    for (const child of list) {
      const childElement = find(child.id);
      if (!childElement) continue;
      if (child.mask && child.visible !== false && !masked) {
        masked = w.id("mask");
        const outlineOf = VECTOR.has(child.type) || child.type !== "text" ? outline(child, childElement, childElement.offsetWidth, childElement.offsetHeight, w) : "";
        const at = boxOf(childElement, element);
        w.defs.push(`<mask id="${masked}" maskUnits="userSpaceOnUse"><g transform="translate(${n(at.x)} ${n(at.y)})${child.rotation ? ` rotate(${n(child.rotation)} ${n(childElement.offsetWidth / 2)} ${n(childElement.offsetHeight / 2)})` : ""}">${outlineOf} fill="#fff"/></g></mask>`);
        continue;
      }
      const svg = nodeSvg(child, childElement, element, w);
      if (masked) inside.push(svg); else parts.push(svg);
    }
    if (masked && inside.length) parts.push(`<g mask="url(#${masked})">${inside.join("")}</g>`);
    inside = [];
  }
  // Strokes over the fill and children (one stroke, centred: SVG has no inside/outside).
  const stroke = (node.strokes ?? []).find(paint => paint.visible !== false);
  const strokeWidth = w.length(node.strokeWidth ?? 1) ?? 1;
  if (stroke && shape) {
    const paint = w.paint(stroke, width, height);
    if (paint) parts.push(`${shape} fill="none" stroke="${esc(paint)}" stroke-width="${n(strokeWidth)}"${node.strokeDash?.length ? ` stroke-dasharray="${node.strokeDash.join(" ")}"` : ""}${node.strokeCap ? ` stroke-linecap="${node.strokeCap}"` : ""}${node.strokeJoin ? ` stroke-linejoin="${node.strokeJoin}"` : ""}/>`);
  }
  let body = parts.join("");
  if (node.type === "frame" && node.clip) {
    const id = w.id("clip");
    w.defs.push(`<clipPath id="${id}">${outline(node, element, width, height, w)}/></clipPath>`);
    body = `<g clip-path="url(#${id})">${body}</g>`;
  }
  const opacity = node.opacity !== undefined && node.opacity !== 1 ? ` opacity="${n(node.opacity)}"` : "";
  const blend = node.blendMode && node.blendMode !== "normal" ? ` style="mix-blend-mode:${esc(node.blendMode)}"` : "";
  return `<g data-id="${esc(node.id)}"${transform}${opacity}${blend}>${body}</g>`;
}

async function dataUri(url: string): Promise<string | undefined> {
  try {
    const response = await fetch(url);
    if (!response.ok) return;
    const blob = await response.blob();
    return await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(blob);
    });
  } catch { return; }
}
function assetsOf(node: DesignNode, out = new Set<string>()): Set<string> {
  if (node.type === "image") out.add(node.asset);
  for (const paint of [...node.fills ?? [], ...node.strokes ?? []]) if (paint.type === "image") out.add(paint.asset);
  if ("children" in node && Array.isArray(node.children)) for (const child of node.children as DesignNode[]) assetsOf(child, out);
  return out;
}

/** One SVG document for one drawn node (a board's root or any node), at its own size. */
export async function exportSvg(target: SvgTarget, ctx: ResolveContext, options: SvgOptions): Promise<string> {
  const images = new Map<string, string>();
  if (options.embedImages) for (const asset of assetsOf(target.node)) {
    const url = options.assetUrl?.(asset), data = url && await dataUri(url);
    if (data) images.set(asset, data);
  }
  const w = new Writer(ctx, options, images);
  const body = nodeSvg(target.node, target.element, undefined, w, true);
  const { width, height } = boxOf(target.element, undefined);
  let fonts = "";
  if (options.embedFonts && options.fonts?.length) {
    const embedded = await Promise.all(options.fonts.map(async font => {
      const url = options.assetUrl?.(font.path), data = url && await dataUri(url);
      return data ? { ...font, path: data } : undefined;
    }));
    fonts = fontFaceCss(embedded.filter((font): font is DesignFont => !!font), path => path);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width * options.scale)}" height="${n(height * options.scale)}" viewBox="0 0 ${n(width)} ${n(height)}">`
    + (fonts ? `<style>${esc(fonts).replace(/&quot;/g, "\"")}</style>` : "")
    + (w.defs.length ? `<defs>${w.defs.join("")}</defs>` : "") + body + `</svg>`;
}
