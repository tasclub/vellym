import type { DesignNode, InstanceNode, NodeOverride } from "../model/types.js";
import { resolveNode, type ResolveContext } from "../render/resolve.js";
import { indexBoard, type BoardIndex } from "./selection.js";
import { isContainer } from "./tree.js";
import { updateNodes } from "./transform.js";
import type { LayoutBox, MeasureLayout } from "./autolayout.js";

/**
 * Components and instances. A node inside an instance is addressed as `<instance id>/<path>`,
 * where the path is the component-local id path `overrides` uses (node ids never contain "/").
 */
export const isInside = (id: string) => id.includes("/");
export function splitInside(id: string): { instance: string; path: string } | undefined {
  const at = id.indexOf("/");
  return at < 0 ? undefined : { instance: id.slice(0, at), path: id.slice(at + 1) };
}

/** What an override may change: appearance, text and visibility (never structure or place). */
const OVERRIDABLE = new Set(["opacity", "blendMode", "fills", "strokes", "strokeWidth", "strokeAlign", "strokeDash", "strokeCap",
  "strokeJoin", "radius", "shadows", "blur", "backgroundBlur", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight",
  "letterSpacing", "textAlign", "textDecoration", "textTransform", "text", "spans", "visible"]);
export function overridable(patch: Partial<DesignNode>): Partial<NodeOverride> {
  return Object.fromEntries(Object.entries(patch).filter(([key]) => OVERRIDABLE.has(key))) as Partial<NodeOverride>;
}

/**
 * The board's index plus the nodes drawn inside its instances (resolved, with overrides), so the
 * canvas can hit, select and measure them. Their entries carry the resolved node.
 */
export function indexWithInstances(root: DesignNode, ctx: ResolveContext): BoardIndex {
  const index = indexBoard(root);
  if (![...index.values()].some(item => item.node.type === "instance")) return index;
  const resolved = resolveNode(root, { ...ctx, onDiagnostic: undefined }, { instancePaths: true });
  const visit = (node: DesignNode, parentId: string | undefined, depth: number) => {
    if (parentId !== undefined && isInside(node.id) && !index.has(node.id)) index.set(node.id, { node, parentId, depth });
    if (isContainer(node)) node.children.forEach(child => visit(child, node.id, depth + 1));
  };
  visit(resolved, undefined, 0);
  return index;
}

/** Merge a change into the instance's override for one inside node; undefined values clear keys. */
export function writeOverride(root: DesignNode, id: string, patch: Partial<DesignNode>): DesignNode {
  const at = splitInside(id), instance = at && indexBoard(root).get(at.instance)?.node;
  if (!at || instance?.type !== "instance") return root;
  const change = overridable(patch);
  if (!Object.keys(change).length) return root;
  const next: Record<string, unknown> = { ...instance.overrides?.[at.path] };
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) delete next[key]; else next[key] = value;
  }
  // A text written as one string replaces runs, and runs replace a string.
  if ("text" in change && change.text !== undefined) delete next.spans;
  if ("spans" in change && change.spans !== undefined) delete next.text;
  const overrides = { ...instance.overrides };
  if (Object.keys(next).length) overrides[at.path] = next as NodeOverride; else delete overrides[at.path];
  return updateNodes(root, new Map([[at.instance, { overrides: Object.keys(overrides).length ? overrides : undefined } as Partial<DesignNode>]]));
}

/** Put overrides back: the given paths (and everything under them), or all of them. */
export function resetOverrides(root: DesignNode, instanceId: string, paths?: readonly string[]): DesignNode {
  const instance = indexBoard(root).get(instanceId)?.node;
  if (instance?.type !== "instance" || !instance.overrides) return root;
  const kept = Object.fromEntries(Object.entries(instance.overrides).filter(([path]) =>
    paths !== undefined && !paths.some(reset => path === reset || path.startsWith(`${reset}/`))));
  if (Object.keys(kept).length === Object.keys(instance.overrides).length) return root;
  return updateNodes(root, new Map([[instanceId, { overrides: Object.keys(kept).length ? kept : undefined } as Partial<DesignNode>]]));
}

/** How many instances of a component the trees hold (nested ones included). */
export function countInstances(roots: readonly DesignNode[], component: string): number {
  let count = 0;
  const visit = (node: DesignNode) => {
    if (node.type === "instance" && node.component === component) count++;
    if (isContainer(node)) node.children.forEach(visit);
  };
  roots.forEach(visit);
  return count;
}

/** What an instance takes from the node it replaces: its place in the parent, not its look. */
const PLACE = ["x", "y", "rotation", "sizing", "position", "constraints", "gridColumn", "gridRow", "minWidth", "maxWidth", "minHeight", "maxHeight"] as const;
const round = (value: number) => Math.round(value * 100) / 100;
function freshId(index: BoardIndex, base: string): string {
  for (let n = 1; ; n++) if (!index.has(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * Ctrl/Cmd+Alt+K: the selected nodes (one parent) as a component root, and the instance that takes
 * their place. One node becomes the root itself (keeping its id, without its place); several are
 * wrapped in a frame the size of the box around them. Returns undefined when they cannot be.
 */
export function componentFrom(root: DesignNode, ids: readonly string[], measure: MeasureLayout):
  { component: DesignNode; instance: InstanceNode; parentId: string } | undefined {
  const index = indexBoard(root), chosen = [...new Set(ids)];
  const parentId = index.get(chosen[0] ?? "")?.parentId;
  if (parentId === undefined || chosen.some(id => isInside(id) || index.get(id)?.parentId !== parentId)) return;
  const parent = index.get(parentId)!.node;
  if (!isContainer(parent)) return;
  const nodes = parent.children.filter(child => chosen.includes(child.id));
  const strip = (node: DesignNode) => {
    const copy = structuredClone(node) as Record<string, unknown>;
    for (const key of PLACE) delete copy[key];
    return copy as unknown as DesignNode;
  };
  if (nodes.length === 1) {
    const node = nodes[0]!;
    const place = Object.fromEntries(PLACE.filter(key => node[key] !== undefined).map(key => [key, node[key]]));
    return { parentId, component: strip(node),
      instance: { id: node.id, type: "instance", component: "", ...(node.name ? { name: node.name } : {}), ...place } as InstanceNode };
  }
  const boxes = nodes.map(node => measure(node.id));
  if (boxes.some(box => !box)) return;
  const all = boxes as LayoutBox[];
  const x = Math.min(...all.map(box => box.x)), y = Math.min(...all.map(box => box.y));
  const width = Math.max(...all.map(box => box.x + box.width)) - x, height = Math.max(...all.map(box => box.y + box.height)) - y;
  const flow = parent.type === "frame" && (parent.layout?.display === "flex" || parent.layout?.display === "grid");
  const component: DesignNode = { id: "root", type: "frame", width: round(width), height: round(height),
    children: nodes.map((node, i) => ({ ...strip(node), x: round(all[i]!.x - x), y: round(all[i]!.y - y) }) as DesignNode) };
  return { parentId, component,
    instance: { id: freshId(index, "instance"), type: "instance", component: "", ...(flow ? {} : { x: round(x), y: round(y) }) } };
}

/** The tree with the selected nodes replaced by one instance, at the top-most one's place. */
export function replaceWithInstance(root: DesignNode, parentId: string, ids: readonly string[], instance: InstanceNode): DesignNode {
  const parent = indexBoard(root).get(parentId)?.node;
  if (!isContainer(parent)) return root;
  const at = Math.max(...parent.children.flatMap((child, i) => ids.includes(child.id) ? [i] : []));
  const children = parent.children.flatMap((child, i) => i === at ? [instance] : ids.includes(child.id) ? [] : [child]);
  return updateNodes(root, new Map([[parentId, { children } as Partial<DesignNode>]]));
}

/** A new instance of `component` for a parent (x/y only where the parent does not flow). */
export function newInstance(index: BoardIndex, component: string, place: { x: number; y: number } | undefined): InstanceNode {
  return { id: freshId(index, "instance"), type: "instance", component, ...(place ? { x: round(place.x), y: round(place.y) } : {}) };
}
