import type { DesignNode } from "../model/types.js";
import { booleanOf, frameAround, group, maskWith, ungroup, unmask, type BooleanOperation } from "../edit/structure-ops.js";
import { updateNodes } from "../edit/transform.js";
import { byBoard, type CanvasModel } from "./model.js";
import { measureLayout } from "./overlay.js";

/** Group, frame, boolean and mask wrappers, ungrouping and boolean operations (one undo step each). */
export function useStructure(m: CanvasModel) {
  const one = () => {
    const groups = [...byBoard(m.selected)];
    return groups.length === 1 ? groups[0]! : undefined;
  };
  const measure = (board: string) => (id: string) => m.world.current ? measureLayout(m.world.current, board, id) : undefined;
  const apply = (board: string, before: DesignNode, after: DesignNode | undefined, select?: string[]) => {
    if (!after || after === before || !m.store.apply({ changes: [{ targetName: board, before, after }] })) return false;
    if (select) m.setSelected(select.map(id => ({ board, id })));
    return true;
  };
  const wrap = (make: (root: DesignNode, ids: string[]) => { root: DesignNode; id: string } | undefined) => {
    const found = one(), before = found && m.currentRoot(found[0]);
    const made = found && before && make(before, found[1]);
    if (!found || !before || !made) { m.setStatus(m.t("structureOneParent")); return false; }
    return apply(found[0], before, made.root, [made.id]);
  };
  const ungroupSelection = () => {
    const found = one();
    if (!found) return false;
    let root = m.currentRoot(found[0]);
    if (!root) return false;
    const before = root, ids: string[] = [];
    for (const id of found[1]) {
      const made = ungroup(root, id);
      if (made) { root = made.root; ids.push(...made.ids); }
    }
    return ids.length ? apply(found[0], before, root, ids) : false;
  };
  const setOperation = (board: string, id: string, operation: BooleanOperation) => {
    const before = m.currentRoot(board);
    if (before) apply(board, before, updateNodes(before, new Map([[id, { operation } as Partial<DesignNode>]])));
  };
  const clearMask = (board: string, id: string) => {
    const before = m.currentRoot(board);
    if (before) apply(board, before, unmask(before, id));
  };
  return {
    group: () => wrap((root, ids) => group(root, ids, measure(one()![0]))),
    frame: () => wrap((root, ids) => frameAround(root, ids, measure(one()![0]))),
    boolean: (operation: BooleanOperation) => wrap((root, ids) => booleanOf(root, ids, operation, measure(one()![0]))),
    mask: () => wrap((root, ids) => maskWith(root, ids, measure(one()![0]))),
    ungroup: ungroupSelection, setOperation, clearMask
  };
}
