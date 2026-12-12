import type { DesignNode } from "../model/types.js";
import { addAutoLayout, removeAutoLayout, wrapInAutoLayout, type MeasureLayout } from "../edit/autolayout.js";
import { byBoard, type CanvasModel } from "./model.js";
import { addGrid } from "../edit/grid.js";
import { measureLayout } from "./overlay.js";

/** Shift+A and the panel's add/remove: auto layout changes measured from the drawn board. */
export function useAutoLayout(m: CanvasModel) {
  const measure = (board: string): MeasureLayout => id => m.world.current ? measureLayout(m.world.current, board, id) : undefined;
  const change = (board: string, edit: (root: DesignNode) => DesignNode | undefined) => {
    const before = m.currentRoot(board), after = before && edit(before);
    if (!before || !after || after === before) return false;
    m.store.apply({ changes: [{ targetName: board, before, after }] });
    return true;
  };
  /**
   * Shift+A: one frame without a layout gets one; anything else (several nodes with one parent,
   * or one other node) is wrapped in a new auto layout frame, which is then selected.
   */
  const wrap = () => {
    const groups = [...byBoard(m.selected)];
    if (groups.length !== 1) { if (groups.length) m.setStatus(m.t("autoLayoutOneParent")); return; }
    const [name, ids] = groups[0]!;
    const board = m.geometry.find(row => row.name === name), root = m.currentRoot(name);
    if (!board || !root) return;
    const node = ids.length === 1 ? board.index.get(ids[0]!)?.node : undefined;
    if (node?.type === "frame" && node.layout?.display !== "flex" && node.layout?.display !== "grid") {
      change(name, before => addAutoLayout(before, node.id, measure(name)));
      return;
    }
    const made = wrapInAutoLayout(root, ids, measure(name));
    if (!made) { m.setStatus(m.t("autoLayoutOneParent")); return; }
    m.store.apply({ changes: [{ targetName: name, before: root, after: made.root }] });
    m.setSelected([{ board: name, id: made.id }]);
  };
  const add = (board: string, id: string) => change(board, root => addAutoLayout(root, id, measure(board)));
  const remove = (board: string, id: string) => change(board, root => removeAutoLayout(root, id, measure(board)));
  const grid = (board: string, id: string) => change(board, root => addGrid(root, id));
  return { wrap, add, remove, addGrid: grid, measure };
}
