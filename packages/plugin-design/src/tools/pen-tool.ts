import { useRef, useState } from "react";
import type { DesignNode, PathNode } from "../model/types.js";
import { indexBoard } from "../edit/selection.js";
import { updateNodes } from "../edit/transform.js";
import {
  fromD, insertPoint, moveHandle, movePoint, nearest, placePath, removePoint, translate, type PenPath, type PenPoint, type Point
} from "../edit/path-edit.js";
import { insertChild, newNodeId, parentFrame } from "./shape-tools.js";
import { measureNode } from "../canvas/overlay.js";
import type { CanvasModel } from "../canvas/model.js";
import { scaleOf } from "../canvas/viewport.js";

/** Pressing within this many screen pixels of the first point closes the path. */
const CLOSE = 8;

interface Drawing { board: string; parentId: string; origin: Point; points: PenPoint[]; dragging?: number; hover?: Point }
interface Editing { board: string; id: string; origin: Point; path: PenPath; selected?: number;
  drag?: { pointer: number; kind: "point" | "handle"; index: number; side?: "in" | "out"; alone: boolean; changed: boolean } }

/**
 * The pen (P): clicks add corner points, drags pull curve handles, the first point closes, Enter or
 * Escape ends. A path's double-click edits its points: drag points and handles (Alt: one handle),
 * click the outline to add a point, Delete removes the selected one. Points are kept in the parent's
 * coordinates; `origin` is the parent's top-left in world units (rotation is not followed).
 */
export function usePen(m: CanvasModel, onDone: () => void) {
  const [drawing, setDrawingState] = useState<Drawing>();
  const [editing, setEditingState] = useState<Editing>();
  const draw = useRef<Drawing | undefined>(undefined), edit = useRef<Editing | undefined>(undefined);
  const setDrawing = (next: Drawing | undefined) => { draw.current = next; setDrawingState(next); };
  const setEditing = (next: Editing | undefined) => { edit.current = next; setEditingState(next); };
  const scale = () => scaleOf(m.world.current);

  /** The frame under a point and its top-left in world units. */
  const parentAt = (client: Point) => {
    const hit = m.hitAt(client.x, client.y), board = hit && m.geometry.find(row => row.name === hit.board);
    const parentId = board && parentFrame(board.index, hit!.chain.filter(id => !id.includes("/")));
    const box = board && parentId !== undefined && m.world.current ? measureNode(m.world.current, board, parentId) : undefined;
    return board && parentId !== undefined && box ? { board: board.name, parentId, origin: { x: box.x, y: box.y } } : undefined;
  };

  const finish = () => {
    const current = draw.current;
    setDrawing(undefined);
    onDone();
    if (!current || current.points.length < 2) return;
    commitNew(current, false);
  };
  const commitNew = (current: Drawing, closed: boolean) => {
    const local = translate({ points: current.points, closed }, -current.origin.x, -current.origin.y);
    const before = m.currentRoot(current.board), geometry = m.geometry.find(row => row.name === current.board);
    if (!before || !geometry) return;
    const placed = placePath(local);
    const node: PathNode = { id: newNodeId(geometry.index, "path"), type: "path", ...placed,
      strokes: [{ color: "#000000" }], strokeWidth: 1, strokeAlign: "center" };
    const after = insertChild(before, current.parentId, node as DesignNode);
    if (after !== before && m.store.apply({ changes: [{ targetName: current.board, before, after }] }))
      m.setSelected([{ board: current.board, id: node.id }]);
  };

  /** Pen tool pointer down (in world units). True when handled. */
  const press = (world: Point, client: Point) => {
    const current = draw.current;
    if (!current) {
      const parent = parentAt(client);
      if (!parent) { m.setStatus(m.t("drawOnBoard")); return true; }
      setDrawing({ ...parent, points: [{ ...world }], dragging: 0 });
      return true;
    }
    const first = current.points[0]!;
    if (current.points.length > 2 && Math.hypot(world.x - first.x, world.y - first.y) * scale() <= CLOSE) {
      setDrawing(undefined);
      onDone();
      commitNew(current, true);
      return true;
    }
    setDrawing({ ...current, points: [...current.points, { ...world }], dragging: current.points.length });
    return true;
  };
  const moveDrawing = (world: Point, buttons: number) => {
    const current = draw.current;
    if (!current) return false;
    if (current.dragging !== undefined && buttons) {
      // Dragging out of a new point pulls symmetric handles (a smooth curve point).
      const point = current.points[current.dragging]!;
      const far = Math.hypot(world.x - point.x, world.y - point.y) * scale() > 2;
      const points = [...current.points];
      points[current.dragging] = far ? { x: point.x, y: point.y, out: { ...world }, in: { x: 2 * point.x - world.x, y: 2 * point.y - world.y } }
        : { x: point.x, y: point.y };
      setDrawing({ ...current, points, hover: undefined });
    } else setDrawing({ ...current, hover: { ...world } });
    return true;
  };
  const release = () => { if (draw.current?.dragging !== undefined) setDrawing({ ...draw.current, dragging: undefined }); };

  /* Editing a path's points. */
  const startEditing = (board: string, id: string) => {
    const geometry = m.geometry.find(row => row.name === board), node = geometry?.index.get(id)?.node, world = m.world.current;
    if (node?.type !== "path" || !geometry || !world || node.locked) return false;
    const parsed = fromD(node.d);
    const box = measureNode(world, geometry, id);
    if (!parsed || !box) { m.setStatus(m.t("pathNotEditable")); return true; }
    m.setSelected([{ board, id }]);
    setEditing({ board, id, origin: { x: box.x - (node.x ?? 0), y: box.y - (node.y ?? 0) }, path: translate(parsed, node.x ?? 0, node.y ?? 0) });
    return true;
  };
  const toParent = (world: Point, current: Editing) => ({ x: world.x - current.origin.x, y: world.y - current.origin.y });
  /** Write the edited path to its node (one operation). */
  const commit = (current: Editing, path: PenPath) => {
    const before = m.currentRoot(current.board);
    if (!before || !indexBoard(before).get(current.id)) return;
    const placed = placePath(path);
    const after = updateNodes(before, new Map([[current.id, placed as Partial<DesignNode>]]));
    m.store.apply({ changes: [{ targetName: current.board, before, after }] });
  };
  /** A press on an edit handle (point, curve handle or the outline). */
  const pressEdit = (target: Element, pointer: number, world: Point, alt: boolean) => {
    const current = edit.current;
    if (!current) return false;
    const point = target.closest("[data-pen-point]")?.getAttribute("data-pen-point");
    const handle = target.closest("[data-pen-handle]")?.getAttribute("data-pen-handle");
    if (point !== null && point !== undefined) {
      setEditing({ ...current, selected: Number(point), drag: { pointer, kind: "point", index: Number(point), alone: alt, changed: false } });
      return true;
    }
    if (handle) {
      const [index, side] = handle.split(":") as [string, "in" | "out"];
      setEditing({ ...current, selected: Number(index), drag: { pointer, kind: "handle", index: Number(index), side, alone: alt, changed: false } });
      return true;
    }
    if (target.closest("[data-pen-segment]")) {
      const found = nearest(current.path, toParent(world, current));
      if (!found) return true;
      const path = insertPoint(current.path, found.segment, found.t);
      setEditing({ ...current, path, selected: found.segment + 1 });
      commit(current, path);
      return true;
    }
    return false;
  };
  const moveEdit = (pointer: number, world: Point) => {
    const current = edit.current, drag = current?.drag;
    if (!current || !drag || drag.pointer !== pointer) return false;
    const at = toParent(world, current);
    const path = drag.kind === "point" ? movePoint(current.path, drag.index, at) : moveHandle(current.path, drag.index, drag.side!, at, drag.alone);
    setEditing({ ...current, path, drag: { ...drag, changed: true } });
    return true;
  };
  const releaseEdit = (pointer: number) => {
    const current = edit.current;
    if (!current?.drag || current.drag.pointer !== pointer) return false;
    if (current.drag.changed) commit(current, current.path);
    setEditing({ ...current, drag: undefined });
    return true;
  };
  const deleteSelected = () => {
    const current = edit.current;
    if (!current || current.selected === undefined) return false;
    const path = removePoint(current.path, current.selected);
    if (!path) return true;
    setEditing({ ...current, path, selected: undefined });
    commit(current, path);
    return true;
  };
  const stopEditing = () => { if (!edit.current) return false; setEditing(undefined); return true; };
  const cancel = () => { setDrawing(undefined); };

  /** What the overlay draws (world units). */
  const shown = drawing ? { points: drawing.points, closed: false, editing: false, preview: drawing.hover }
    : editing ? { points: translate(editing.path, editing.origin.x, editing.origin.y).points, closed: editing.path.closed, editing: true, selected: editing.selected }
    : undefined;
  return { drawing: !!drawing, editing: editing ? { board: editing.board, id: editing.id } : undefined, shown,
    press, moveDrawing, release, finish, cancel, startEditing, pressEdit, moveEdit, releaseEdit, deleteSelected, stopEditing };
}
