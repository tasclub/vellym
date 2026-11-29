import type { DesignNode, SharedStyle } from "../model/types.js";
import { isContainer } from "./tree.js";

/**
 * Shared styles (CSS classes). A style holds only appearance (the schema's section 6): fills,
 * strokes, radius, shadows, blurs, opacity, blend, text style, and a layout's gap, alignment and
 * padding. A node's own value wins over its styles, later styles over earlier ones.
 */
const STYLE_KEYS = ["fills", "strokes", "strokeWidth", "strokeAlign", "strokeDash", "strokeCap", "strokeJoin", "radius", "shadows",
  "blur", "backgroundBlur", "opacity", "blendMode", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight",
  "letterSpacing", "textAlign", "textDecoration", "textTransform", "padding"] as const;
const LAYOUT_KEYS = ["gap", "justifyContent", "alignItems"] as const;

/** What of a node a style can hold, and the node without it (its look now comes from the style). */
export function extractStyle(node: DesignNode): { style: SharedStyle; rest: DesignNode } {
  const style: Record<string, unknown> = {}, rest = { ...node } as Record<string, unknown>;
  for (const key of STYLE_KEYS) if (node[key as keyof DesignNode] !== undefined) { style[key] = structuredClone(node[key as keyof DesignNode]); delete rest[key]; }
  if (node.type === "frame" && node.layout) {
    const layout: Record<string, unknown> = {}, kept = { ...node.layout } as Record<string, unknown>;
    for (const key of LAYOUT_KEYS) if (node.layout[key] !== undefined) { layout[key] = node.layout[key]; delete kept[key]; }
    if (Object.keys(layout).length) { style.layout = layout; rest.layout = Object.keys(kept).length ? kept : undefined; }
  }
  return { style: style as SharedStyle, rest: rest as DesignNode };
}

/** Merge a node's own style values into a style (they win), and take them off the node. */
export function absorb(style: SharedStyle, node: DesignNode): { style: SharedStyle; rest: DesignNode } {
  const own = extractStyle(node);
  const merged = { ...style, ...own.style } as SharedStyle & { layout?: object };
  if (style.layout || own.style.layout) merged.layout = { ...style.layout, ...own.style.layout };
  return { style: merged as SharedStyle, rest: own.rest };
}

/** Apply a change to every node of a tree; the same tree back when nothing changes. */
export function mapTree(root: DesignNode, change: (node: DesignNode) => DesignNode): DesignNode {
  const visit = (node: DesignNode): DesignNode => {
    let next = change(node);
    if (isContainer(next)) {
      const list = next.children, children = list.map(visit);
      if (children.some((child, i) => child !== list[i])) next = { ...next, children } as DesignNode;
    }
    return next;
  };
  return visit(root);
}
const withStyles = (node: DesignNode, styles: string[]) => ({ ...node, styles: styles.length ? styles : undefined }) as DesignNode;

/** Nodes (in these trees) that use a style. */
export function styleUsage(roots: readonly DesignNode[], name: string): number {
  let count = 0;
  for (const root of roots) mapTree(root, node => { if (node.styles?.includes(name)) count++; return node; });
  return count;
}
/** A style renamed in every node that uses it. */
export function renameInTree(root: DesignNode, from: string, to: string): DesignNode {
  return mapTree(root, node => node.styles?.includes(from) ? withStyles(node, node.styles.map(item => item === from ? to : item)) : node);
}
/**
 * A deleted style leaves its nodes looking the same: its values are written into each node that
 * used it (where the node has none of its own), and the reference goes.
 */
export function inlineInTree(root: DesignNode, name: string, style: SharedStyle): DesignNode {
  return mapTree(root, node => {
    if (!node.styles?.includes(name)) return node;
    const own = node as Record<string, unknown>, next: Record<string, unknown> = { ...node };
    for (const [key, value] of Object.entries(style)) {
      if (key === "layout") {
        if (node.type !== "frame") continue;
        next.layout = { ...(value as object), ...node.layout };
      } else if (own[key] === undefined && (key !== "padding" || node.type === "frame")) next[key] = structuredClone(value);
    }
    return withStyles(next as unknown as DesignNode, node.styles.filter(item => item !== name));
  });
}
/** A name not taken yet: the base, then `base-2`, `base-3`… */
export function freshStyleName(base: string, taken: ReadonlySet<string>): string {
  const clean = base.trim() || "style";
  if (!taken.has(clean)) return clean;
  for (let n = 2; ; n++) if (!taken.has(`${clean}-${n}`)) return `${clean}-${n}`;
}
