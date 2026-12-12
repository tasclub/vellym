import type { DesignNode, FrameNode, Layout, Length, Padding } from "../model/types.js";
import { indexBoard } from "./selection.js";
import { isContainer } from "./tree.js";
import { updateNodes } from "./transform.js";

/**
 * Auto layout (Figma's word) is saved as CSS flex on a frame (`layout.display: flex`). Where
 * things end up is never computed here: callers pass boxes measured from the browser's layout.
 */

/** A node's laid-out box in its parent's coordinates (the DOM's offsetLeft/Top/Width/Height). */
export interface LayoutBox { x: number; y: number; width: number; height: number }
export type MeasureLayout = (id: string) => LayoutBox | undefined;
export type Direction = "row" | "column";
export type Side = "top" | "right" | "bottom" | "left";
export const SIDES: readonly Side[] = ["top", "right", "bottom", "left"];

const round = (value: number) => Math.round(value * 100) / 100;
/** Figma's gap for a new auto layout with one child. */
export const DEFAULT_GAP = 10;

export function isAutoLayout(node: DesignNode | undefined): node is FrameNode {
  return node?.type === "frame" && node.layout?.display === "flex";
}
/** A child placed by the parent's flex flow (not taken out with `position: absolute`). */
export function inFlow(parent: DesignNode | undefined, child: DesignNode): boolean {
  return isAutoLayout(parent) && child.position !== "absolute";
}

/** Side by side → row; stacked → column (compare how far the centres spread). */
export function inferDirection(boxes: readonly LayoutBox[]): Direction {
  if (boxes.length < 2) return "row";
  const xs = boxes.map(box => box.x + box.width / 2), ys = boxes.map(box => box.y + box.height / 2);
  return Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys) ? "row" : "column";
}
const start = (box: LayoutBox, direction: Direction) => direction === "row" ? box.x : box.y;
const size = (box: LayoutBox, direction: Direction) => direction === "row" ? box.width : box.height;
/** The average space between neighbours along the direction (never negative). */
export function inferGap(sorted: readonly LayoutBox[], direction: Direction): number {
  if (sorted.length < 2) return DEFAULT_GAP;
  let total = 0;
  for (let i = 1; i < sorted.length; i++)
    total += start(sorted[i]!, direction) - start(sorted[i - 1]!, direction) - size(sorted[i - 1]!, direction);
  return Math.max(0, Math.round(total / (sorted.length - 1)));
}
function bounds(boxes: readonly LayoutBox[]): LayoutBox {
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  return { x, y, width: Math.max(...boxes.map(box => box.x + box.width)) - x, height: Math.max(...boxes.map(box => box.y + box.height)) - y };
}
/** A flow child does not keep x/y (the schema: they are not used inside a layout). */
function intoFlow(node: DesignNode): DesignNode {
  const { x: _x, y: _y, position: _position, constraints: _constraints, ...rest } = node;
  return rest as DesignNode;
}
function freshFrameId(taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) if (!taken.has(`frame-${n}`)) return `frame-${n}`;
}

/**
 * Shift+A on several nodes (or one that is not a frame): wrap them in a new hugging auto layout
 * frame at their place. Children are ordered by where they are; the gap is the space between
 * them. All nodes must share one parent. Returns the new root and the frame's id.
 */
export function wrapInAutoLayout(root: DesignNode, ids: readonly string[], measure: MeasureLayout): { root: DesignNode; id: string } | undefined {
  const index = indexBoard(root), chosen = [...new Set(ids)];
  const parentId = index.get(chosen[0] ?? "")?.parentId;
  if (parentId === undefined || !chosen.every(id => index.get(id)?.parentId === parentId)) return;
  const parent = index.get(parentId)!.node;
  if (!isContainer(parent)) return;
  const measured = chosen.map(id => ({ node: index.get(id)!.node, box: measure(id) }));
  if (measured.some(item => !item.box)) return;
  const boxes = measured.map(item => item.box!), direction = inferDirection(boxes);
  const sorted = [...measured].sort((a, b) => start(a.box!, direction) - start(b.box!, direction));
  const outer = bounds(boxes), flow = isAutoLayout(parent);
  const id = freshFrameId(new Set(index.keys()));
  const frame: FrameNode = {
    id, type: "frame",
    ...(flow ? {} : { x: round(outer.x), y: round(outer.y) }),
    width: round(outer.width), height: round(outer.height),
    sizing: { width: "hug", height: "hug" },
    layout: { display: "flex", flexDirection: direction, gap: inferGap(sorted.map(item => item.box!), direction) },
    children: sorted.map(item => intoFlow(item.node))
  };
  // In a flow the frame takes the first child's place; on a free frame, the top-most child's.
  const positions = parent.children.flatMap((child, i) => chosen.includes(child.id) ? [i] : []);
  const at = flow ? Math.min(...positions) : Math.max(...positions);
  const children = parent.children.flatMap((child, i) => i === at ? [frame] : chosen.includes(child.id) ? [] : [child]);
  return { root: updateNodes(root, new Map([[parentId, { children } as Partial<DesignNode>]])), id };
}

/**
 * Turn an existing frame into an auto layout: children in the order they are placed, the gap
 * between them, and the padding they leave inside the frame. The frame keeps its size.
 */
export function addAutoLayout(root: DesignNode, frameId: string, measure: MeasureLayout): DesignNode | undefined {
  const index = indexBoard(root), frame = index.get(frameId)?.node;
  if (frame?.type !== "frame" || frame.layout?.display === "flex" || frame.layout?.display === "grid") return;
  const flowing = frame.children.filter(child => child.position !== "absolute" && child.visible !== false)
    .map(child => ({ child, box: measure(child.id) }));
  if (flowing.some(item => !item.box)) return;
  const own = measure(frameId) ?? { x: 0, y: 0, width: frame.width ?? 0, height: frame.height ?? 0 };
  const direction = inferDirection(flowing.map(item => item.box!));
  const sorted = [...flowing].sort((a, b) => start(a.box!, direction) - start(b.box!, direction));
  const order = new Map(sorted.map((item, i) => [item.child.id, i]));
  // Hidden and absolute children keep their array place relative to each other, after the flow.
  const children = [...sorted.map(item => intoFlow(item.child)),
    ...frame.children.filter(child => !order.has(child.id))];
  let padding: Padding | undefined;
  if (flowing.length) {
    const outer = bounds(flowing.map(item => item.box!));
    const sides = [outer.y, own.width - outer.x - outer.width, own.height - outer.y - outer.height, outer.x]
      .map(value => Math.max(0, Math.round(value))) as [number, number, number, number];
    padding = packPadding(sides);
  }
  const layout: Layout = { ...frame.layout, display: "flex", flexDirection: direction,
    gap: inferGap(sorted.map(item => item.box!), direction) };
  return updateNodes(root, new Map([[frameId, { layout, children, padding } as Partial<DesignNode>]]));
}

const FLEX_KEYS = ["display", "flexDirection", "gap", "justifyContent", "alignItems", "flexWrap", "rowGap", "columnGap",
  "gridTemplateColumns", "gridTemplateRows"] as const;
/** A frame whose children the browser places (flex or grid). */
export function flowsLayout(node: DesignNode | undefined): node is FrameNode {
  return node?.type === "frame" && (node.layout?.display === "flex" || node.layout?.display === "grid");
}
/** A node keeps hugging only where it still can: text, or a frame that keeps its own auto layout. */
const canHug = (node: DesignNode) => node.type === "text" || isAutoLayout(node);
function fixedSizing(node: DesignNode, box: LayoutBox | undefined, hug: boolean): Partial<DesignNode> {
  const patch: Partial<DesignNode> = {};
  const sizing = { ...node.sizing };
  for (const axis of ["width", "height"] as const) {
    const value = sizing[axis];
    if (value === "fill" || (value === "hug" && !hug)) {
      delete sizing[axis];
      if (box) patch[axis] = round(box[axis]);
    }
  }
  if (JSON.stringify(sizing) !== JSON.stringify(node.sizing ?? {}))
    patch.sizing = Object.keys(sizing).length ? sizing : undefined;
  return patch;
}

/**
 * Remove a frame's auto layout. Every child stays where the browser placed it (x/y and its size
 * are written from the measured boxes); the frame keeps its drawn size and loses its padding.
 */
export function removeAutoLayout(root: DesignNode, frameId: string, measure: MeasureLayout): DesignNode | undefined {
  const index = indexBoard(root), frame = index.get(frameId)?.node;
  if (!flowsLayout(frame)) return;
  const changes = new Map<string, Partial<DesignNode>>();
  for (const child of frame.children) {
    const box = measure(child.id);
    if (!box && child.visible !== false && child.position !== "absolute") return;
    const patch: Partial<DesignNode> = { ...fixedSizing(child, box, canHug(child)), position: undefined,
      ...(child.gridColumn !== undefined || child.gridRow !== undefined ? { gridColumn: undefined, gridRow: undefined } : {}) };
    if (child.position !== "absolute" && box) { patch.x = round(box.x); patch.y = round(box.y); }
    changes.set(child.id, patch);
  }
  const layout: Layout = { ...frame.layout };
  for (const key of FLEX_KEYS) delete layout[key];
  const own = measure(frameId);
  const sizing = { ...frame.sizing };
  delete sizing.width; delete sizing.height;
  // The frame keeps "fill" only where its own parent still flows.
  const parent = index.get(frameId)?.parentId === undefined ? undefined : index.get(index.get(frameId)!.parentId!)?.node;
  for (const axis of ["width", "height"] as const) if (frame.sizing?.[axis] === "fill" && inFlow(parent, frame)) sizing[axis] = "fill";
  changes.set(frameId, {
    layout: Object.keys(layout).length ? layout : undefined, padding: undefined,
    sizing: Object.keys(sizing).length ? sizing : undefined,
    ...(own ? { width: round(own.width), height: round(own.height) } : {})
  });
  return updateNodes(root, changes);
}

/**
 * Move nodes into an auto layout frame at `index` (counted among its children without the moved
 * ones), in their tree order. They leave their old parents. Moving a node into itself is refused.
 */
export function reorderInto(root: DesignNode, ids: readonly string[], parentId: string, at: number): DesignNode | undefined {
  const board = indexBoard(root), target = board.get(parentId)?.node;
  if (!isContainer(target)) return;
  const moving = new Set(ids.filter(id => board.get(id)?.parentId !== undefined));
  for (let current: string | undefined = parentId; current !== undefined; current = board.get(current)?.parentId)
    if (moving.has(current)) return;
  // Tree order (depth-first), so the moved nodes keep their order among themselves.
  const ordered = [...board.keys()].filter(id => moving.has(id));
  const nodes = ordered.map(id => isAutoLayout(target) ? intoFlow(board.get(id)!.node) : board.get(id)!.node);
  const visit = (node: DesignNode): DesignNode => {
    if (!isContainer(node)) return node;
    let list = node.children.filter(child => !moving.has(child.id)).map(visit);
    if (node.id === parentId) {
      const place = Math.max(0, Math.min(at, list.length));
      list = [...list.slice(0, place), ...nodes, ...list.slice(place)];
    }
    return { ...node, children: list } as DesignNode;
  };
  const next = visit(root);
  return JSON.stringify(next) === JSON.stringify(root) ? undefined : next;
}

/**
 * Where a dragged child would go among the others (their boxes in layout order): before the first
 * child that is on a later line than the pointer, or on the same line and past the pointer.
 */
export function insertionIndex(boxes: readonly LayoutBox[], point: { x: number; y: number }, direction: Direction): number {
  const main = direction === "row" ? "x" : "y", cross = direction === "row" ? "y" : "x";
  const mainSize = direction === "row" ? "width" : "height", crossSize = direction === "row" ? "height" : "width";
  const found = boxes.findIndex(box => point[cross] < box[cross]
    || (point[cross] <= box[cross] + box[crossSize] && point[main] < box[main] + box[mainSize] / 2));
  return found < 0 ? boxes.length : found;
}
/** The line drawn where the drop lands: in the middle of the gap before (or after) a child. */
export function insertionLine(boxes: readonly LayoutBox[], at: number, direction: Direction, frame: LayoutBox): LayoutBox {
  const row = direction === "row";
  if (!boxes.length) return row ? { x: frame.x + frame.width / 2, y: frame.y, width: 0, height: frame.height }
    : { x: frame.x, y: frame.y + frame.height / 2, width: frame.width, height: 0 };
  const before = boxes[at - 1], after = boxes[at];
  const sameLine = (a: LayoutBox, b: LayoutBox) => row ? a.y < b.y + b.height && b.y < a.y + a.height : a.x < b.x + b.width && b.x < a.x + a.width;
  const ref = after ?? before!;
  let position: number;
  if (before && after && sameLine(before, after)) position = row ? (before.x + before.width + after.x) / 2 : (before.y + before.height + after.y) / 2;
  else if (after) position = row ? after.x - 2 : after.y - 2;
  else position = row ? before!.x + before!.width + 2 : before!.y + before!.height + 2;
  return row ? { x: position, y: ref.y, width: 0, height: ref.height } : { x: ref.x, y: position, width: ref.width, height: 0 };
}

/** Padding as four sides (CSS order: top, right, bottom, left). */
export function paddingSides(padding: Padding | undefined): [Length, Length, Length, Length] {
  if (Array.isArray(padding)) return [...padding] as [Length, Length, Length, Length];
  const value = padding ?? 0;
  return [value, value, value, value];
}
/** Four equal sides are saved as one value; no padding at all is not saved. */
export function packPadding(sides: readonly [Length, Length, Length, Length]): Padding | undefined {
  const same = sides.every(side => JSON.stringify(side) === JSON.stringify(sides[0]));
  if (same) return sides[0] === 0 ? undefined : sides[0];
  return [...sides] as [Length, Length, Length, Length];
}

type Align = "flex-start" | "center" | "flex-end";
const ALIGNS: readonly Align[] = ["flex-start", "center", "flex-end"];
const step = (value: string | undefined) => Math.max(0, ALIGNS.indexOf((value ?? "flex-start") as Align));
/**
 * The 3×3 alignment grid: column (left → right) and row (top → bottom). A row maps the column to
 * `justifyContent` and the row to `alignItems`; a column the other way round. With
 * `space-between`, the main axis is spread and only the cross axis is picked.
 */
export function alignmentCell(layout: Layout | undefined): { column: number; row: number } {
  const across = layout?.flexDirection === "column";
  const justify = layout?.justifyContent === "space-between" ? 0 : step(layout?.justifyContent);
  const align = step(layout?.alignItems);
  return across ? { column: align, row: justify } : { column: justify, row: align };
}
export function alignTo(layout: Layout | undefined, column: number, row: number): Pick<Layout, "justifyContent" | "alignItems"> {
  const across = layout?.flexDirection === "column";
  const main = ALIGNS[across ? row : column]!, cross = ALIGNS[across ? column : row]!;
  return { justifyContent: layout?.justifyContent === "space-between" ? "space-between" : main, alignItems: cross };
}
