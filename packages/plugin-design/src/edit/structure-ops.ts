import type { BooleanNode, DesignNode, FrameNode, GroupNode } from "../model/types.js";
import { indexBoard, type BoardIndex } from "./selection.js";
import { isContainer } from "./tree.js";
import { updateNodes } from "./transform.js";
import { flowsLayout, type LayoutBox, type MeasureLayout } from "./autolayout.js";

/**
 * Structure: group, frame and boolean wrappers, ungrouping, and masks. A wrapper sits where the
 * top-most wrapped node was; its children keep their place on the board (their x/y become
 * relative to the wrapper, which takes the box around them, measured from the browser).
 */
export type BooleanOperation = BooleanNode["operation"];
export const BOOLEAN_OPERATIONS: readonly BooleanOperation[] = ["union", "subtract", "intersect", "exclude"];
const round = (value: number) => Math.round(value * 100) / 100;
function freshId(index: BoardIndex, base: string): string {
  for (let n = 1; ; n++) if (!index.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** The selected nodes (one parent, never the board root), in tree order, with their boxes. */
function gather(root: DesignNode, ids: readonly string[], measure: MeasureLayout) {
  // Nodes inside an instance keep the component's structure: a selection with one is refused.
  if (ids.some(id => id.includes("/"))) return;
  const index = indexBoard(root), chosen = new Set(ids);
  const parentId = index.get([...chosen][0] ?? "")?.parentId;
  if (parentId === undefined || ![...chosen].every(id => index.get(id)?.parentId === parentId)) return;
  const parent = index.get(parentId)!.node;
  if (!isContainer(parent)) return;
  const nodes = parent.children.filter(child => chosen.has(child.id));
  const boxes = nodes.map(node => measure(node.id));
  if (!nodes.length || boxes.some(box => !box)) return;
  const all = boxes as LayoutBox[];
  const x = Math.min(...all.map(box => box.x)), y = Math.min(...all.map(box => box.y));
  const box = { x, y, width: Math.max(...all.map(b => b.x + b.width)) - x, height: Math.max(...all.map(b => b.y + b.height)) - y };
  return { index, parent, parentId, nodes, boxes: all, box, flow: flowsLayout(parent) };
}
type Gathered = NonNullable<ReturnType<typeof gather>>;

/** Replace the gathered nodes by `wrapper` (children relative to it) at the top-most one's place. */
function wrapWith(root: DesignNode, found: Gathered, make: (children: DesignNode[]) => DesignNode): DesignNode {
  const children = found.nodes.map((node, i) => {
    const { position: _position, constraints: _constraints, gridColumn: _c, gridRow: _r, ...rest } = node;
    return { ...rest, x: round(found.boxes[i]!.x - found.box.x), y: round(found.boxes[i]!.y - found.box.y) } as DesignNode;
  });
  const wrapper = make(children);
  const ids = new Set(found.nodes.map(node => node.id));
  const at = Math.max(...found.parent.children.flatMap((child, i) => ids.has(child.id) ? [i] : []));
  const list = found.parent.children.flatMap((child, i) => i === at ? [wrapper] : ids.has(child.id) ? [] : [child]);
  return updateNodes(root, new Map([[found.parentId, { children: list } as Partial<DesignNode>]]));
}
const place = (found: Gathered) => ({
  ...(found.flow ? {} : { x: round(found.box.x), y: round(found.box.y) }),
  width: round(found.box.width), height: round(found.box.height)
});

/** Ctrl/Cmd+G: a group around the selection. */
export function group(root: DesignNode, ids: readonly string[], measure: MeasureLayout): { root: DesignNode; id: string } | undefined {
  const found = gather(root, ids, measure);
  if (!found) return;
  const id = freshId(found.index, "group");
  return { id, root: wrapWith(root, found, children => ({ id, type: "group", ...place(found), children }) as GroupNode) };
}
/** Ctrl/Cmd+Alt+G: a frame around the selection (no fill, no clipping). */
export function frameAround(root: DesignNode, ids: readonly string[], measure: MeasureLayout): { root: DesignNode; id: string } | undefined {
  const found = gather(root, ids, measure);
  if (!found) return;
  const id = freshId(found.index, "frame");
  return { id, root: wrapWith(root, found, children => ({ id, type: "frame", ...place(found), children }) as FrameNode) };
}
/**
 * A boolean of two or more shapes. Like Figma, it takes the look (fills, strokes) of the
 * bottom-most shape, which then keeps only its geometry.
 */
export function booleanOf(root: DesignNode, ids: readonly string[], operation: BooleanOperation, measure: MeasureLayout):
  { root: DesignNode; id: string } | undefined {
  const found = gather(root, ids, measure);
  if (!found || found.nodes.length < 2) return;
  const id = freshId(found.index, "boolean"), bottom = found.nodes[0]!;
  const look = Object.fromEntries((["fills", "strokes", "strokeWidth", "strokeAlign"] as const)
    .filter(key => bottom[key] !== undefined).map(key => [key, structuredClone(bottom[key])]));
  return { id, root: wrapWith(root, found, children => ({ id, type: "boolean", operation, ...place(found), ...look, children }) as BooleanNode) };
}
/**
 * Use as mask: the selection is grouped and its bottom-most node becomes the mask, clipping the
 * nodes above it in the group.
 */
export function maskWith(root: DesignNode, ids: readonly string[], measure: MeasureLayout): { root: DesignNode; id: string } | undefined {
  const made = group(root, ids, measure);
  if (!made) return;
  const wrapper = indexBoard(made.root).get(made.id)!.node as GroupNode;
  if (wrapper.children.length < 2) return;
  const first = wrapper.children[0]!.id;
  return { id: made.id, root: updateNodes(made.root, new Map([[first, { mask: true } as Partial<DesignNode>]])) };
}
/** Stop using a node as a mask. */
export const unmask = (root: DesignNode, id: string) => updateNodes(root, new Map([[id, { mask: undefined } as Partial<DesignNode>]]));

/**
 * Shift+Ctrl/Cmd+G: a group or boolean gives its children back to its parent, at its place, each
 * keeping where it is on the board (rotation of the wrapper is not followed).
 */
export function ungroup(root: DesignNode, id: string): { root: DesignNode; ids: string[] } | undefined {
  const index = indexBoard(root), item = index.get(id), node = item?.node;
  if (!item || item.parentId === undefined || (node?.type !== "group" && node?.type !== "boolean")) return;
  const parent = index.get(item.parentId)!.node as DesignNode & { children: DesignNode[] };
  const flow = flowsLayout(parent);
  const children = node.children.map(child => flow
    ? (() => { const { x: _x, y: _y, ...rest } = child; return rest as DesignNode; })()
    : { ...child, x: round((child.x ?? 0) + (node.x ?? 0)), y: round((child.y ?? 0) + (node.y ?? 0)) } as DesignNode);
  const list = parent.children.flatMap(child => child.id === id ? children : [child]);
  return { ids: children.map(child => child.id), root: updateNodes(root, new Map([[item.parentId, { children: list } as Partial<DesignNode>]])) };
}
