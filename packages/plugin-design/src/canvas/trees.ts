import type { DesignNode } from "../model/types.js";
import type { DesignChange } from "../edit/operations.js";
import type { DesignStore } from "../edit/store.js";
import type { CanvasRendererData } from "../render/board-view.js";

/**
 * Every tree on the canvas (boards, components and their variants) changed by `edit`, as the
 * changes of one operation. Trees that do not change are left out.
 */
export function everyTree(store: DesignStore, data: CanvasRendererData, edit: (root: DesignNode) => DesignNode): DesignChange[] {
  return [
    ...data.boards.flatMap((row): DesignChange[] => {
      const before = store.root(row.name) ?? row.spec.root, after = before && edit(before);
      return before && after && after !== before ? [{ targetName: row.name, before, after }] : [];
    }),
    ...data.components.flatMap((row): DesignChange[] => {
      const shape = store.shape(row.name);
      if (!shape) return [];
      const root = shape.root && edit(shape.root);
      const variants = shape.variants?.map(variant => ({ ...variant, root: edit(variant.root) }));
      const changed = (root && root !== shape.root) || variants?.some((variant, i) => variant.root !== shape.variants![i]!.root);
      return changed ? [{ targetName: row.name, field: "component", before: shape,
        after: { ...shape, ...(root ? { root } : {}), ...(variants ? { variants } : {}) } }] : [];
    })
  ];
}
