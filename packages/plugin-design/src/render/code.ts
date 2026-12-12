import type { DesignNode, SharedStyle } from "../model/types.js";
import { cssText, nodeCss, type CssDeclarations, type ParentLayout } from "./css.js";
import type { ResolveContext } from "./resolve.js";

/**
 * Code for developers (decision-design-rendering): the same declarations the canvas draws with,
 * written with token variables (`var(--group-token)`) and shared styles as class names. Strokes
 * CSS cannot draw are said so: a dash pattern as `border: dashed` with a note, gradient or image
 * strokes as "drawn with SVG" with the SVG fragment.
 */
export interface NodeCode { selector: string; classes: string[]; css: string; notes: ("dashed" | "svgStroke")[]; svg?: string }

const variables = (ctx: ResolveContext): ResolveContext => ({ ...ctx, styles: undefined, tokenMode: "variable", onDiagnostic: undefined });
const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function nodeCode(node: DesignNode, parent: ParentLayout | undefined, ctx: ResolveContext): NodeCode {
  // Without the styles: their values belong to the classes, not to this node.
  const own = nodeCss({ ...node, styles: undefined } as DesignNode, parent, variables(ctx));
  const declarations: CssDeclarations = { ...own.declarations };
  const notes: NodeCode["notes"] = [];
  let svg: string | undefined;
  const overlay = own.strokeOverlay;
  if (overlay) {
    const solid = (node.strokes ?? []).filter(paint => paint.visible !== false).every(paint => !paint.type || paint.type === "solid");
    const rect = overlay.rects[0];
    if (solid && node.strokeDash?.length && rect) {
      declarations.border = `${rect["stroke-width"]}${typeof rect["stroke-width"] === "number" ? "px" : ""} dashed ${rect.stroke}`;
      notes.push("dashed");
    } else {
      notes.push("svgStroke");
      const defs = overlay.definitions.map(definition => definition.type === "pattern"
        ? `<pattern id="${esc(definition.id)}" width="1" height="1" patternContentUnits="objectBoundingBox"/>`
        : `<${definition.type} id="${esc(definition.id)}"${Object.entries(definition.attributes).map(([key, value]) => ` ${key}="${esc(String(value))}"`).join("")}>${(definition.stops ?? []).map(stop => `<stop offset="${esc(stop.offset)}" stop-color="${esc(stop.color)}"/>`).join("")}</${definition.type}>`).join("");
      svg = `<svg width="100%" height="100%" style="position:absolute;inset:0;pointer-events:none;overflow:visible">${defs ? `<defs>${defs}</defs>` : ""}${overlay.rects.map(item =>
        `<rect x="${esc(String(item.x))}" y="${esc(String(item.y))}" width="${esc(String(item.width))}" height="${esc(String(item.height))}" rx="${esc(String(item.rx))}" fill="none" stroke="${esc(item.stroke)}" stroke-width="${esc(String(item["stroke-width"]))}"${item["stroke-dasharray"] ? ` stroke-dasharray="${esc(item["stroke-dasharray"])}"` : ""}/>`).join("")}</svg>`;
    }
  }
  return { selector: `.${node.id}`, classes: node.styles ?? [], css: cssText(declarations), notes, ...(svg ? { svg } : {}) };
}

/** A token path as its CSS variable name (`color.brand` → `--color-brand`). */
export const variableName = (path: string) => `--${path.replaceAll(".", "-")}`;

/**
 * The canvas's CSS: `:root` with every token as a variable, then one class rule per shared style
 * (appearance only; the same declarations the canvas draws a node with).
 */
export function canvasCode(tokens: Readonly<Record<string, string | number>>, styles: Readonly<Record<string, SharedStyle>>, ctx: ResolveContext): string {
  const root = Object.entries(tokens).sort(([a], [b]) => a.localeCompare(b))
    .map(([path, value]) => `  ${variableName(path)}: ${typeof value === "number" ? value : value};`).join("\n");
  const rules = Object.entries(styles).sort(([a], [b]) => a.localeCompare(b)).map(([name, style]) => {
    const { declarations } = nodeCss({ id: name, type: "frame", children: [], ...style } as DesignNode, undefined, variables(ctx));
    // A class carries only what the style sets: not the box every node gets.
    const { boxSizing: _b, position: _p, display: _d, ...rest } = declarations;
    return `.${name} {\n${cssText(rest)}\n}`;
  });
  return [root ? `:root {\n${root}\n}` : "", ...rules].filter(Boolean).join("\n\n");
}
