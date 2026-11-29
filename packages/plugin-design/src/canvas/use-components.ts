import { useState } from "react";
import type { DesignNode } from "../model/types.js";
import { DESIGN_COMPONENT_KIND } from "../model/index.js";
import { childResourceName, folderOf } from "../model/names.js";
import { componentFrom, countInstances, detach, duplicateVariant, newInstance, replaceWithInstance } from "../edit/components.js";
import { indexBoard } from "../edit/selection.js";
import { flows, insertChild, parentFrame, toParent } from "../tools/shape-tools.js";
import { byBoard, type CanvasModel } from "./model.js";
import { splitVariantRow, variantRowName, type ComponentShape } from "../edit/operations.js";
import { pickVariant } from "../render/resolve.js";
import { measureLayout, measureNode } from "./overlay.js";

/** Making components from the selection, placing instances, and going to a main component. */
export function useComponents(m: CanvasModel, goToPage: (page: string) => void, fit: () => void) {
  const { store, context, t } = m;
  const [busy, setBusy] = useState(false);
  const names = new Set(m.data.components.map(row => row.name));
  /** A component's row, or one of its variant rows. */
  const isComponent = (name: string) => names.has(splitVariantRow(name)?.component ?? name);
  /** A variant row whose component keeps other variants (deleting it removes only the variant). */
  const variantOnly = (name: string) => {
    const row = splitVariantRow(name);
    return !!row && (m.data.components.find(item => item.name === row.component)?.spec.variants?.length ?? 0) > 1;
  };
  /** Every tree on the canvas as edited now (boards and components). */
  const roots = () => [...m.data.boards, ...m.data.components].flatMap(row => {
    const root = m.currentRoot(row.name) ?? row.spec.root;
    return root ? [root] : [];
  });
  const usage = (component: string) => countInstances(roots(), component);

  /** Ctrl/Cmd+Alt+K: the selection becomes a new component on the canvas, and an instance in its place. */
  const create = async () => {
    const canvas = m.data.canvas, groups = [...byBoard(m.selected)];
    if (busy || !store.editable || !context.createResourceNow || !canvas) return;
    if (groups.length !== 1) { if (groups.length) m.setStatus(t("componentOneParent")); return; }
    const [board, ids] = groups[0]!;
    const root = m.currentRoot(board);
    const made = root && componentFrom(root, ids, id => m.world.current ? measureLayout(m.world.current, board, id) : undefined);
    if (!root || !made) { m.setStatus(t("componentOneParent")); return; }
    const source = m.saved.find(row => row.name === board);
    // To the right of everything drawn on the page, level with the board it came from.
    const x = Math.max(0, ...m.saved.map(row => row.spec.x + (row.spec.root.width ?? 0) + 80));
    const node = ids.length === 1 ? indexBoard(root).get(ids[0]!)?.node : undefined;
    setBusy(true);
    m.setStatus("");
    try {
      const result = await context.createResourceNow({
        kind: DESIGN_COMPONENT_KIND, name: childResourceName(canvas.name, "component"),
        title: node?.name ?? t("componentName").replace("{number}", String(m.data.components.length + 1)),
        folder: [folderOf(canvas.relativePath), "+components"].filter(Boolean).join("/"),
        spec: { canvas: canvas.name, ...(m.active ? { page: m.active } : {}), x, y: source?.spec.y ?? 0, root: made.component }
      });
      if (!result.ok) { m.setStatus(result.message); return; }
      // The board change is one undo step (the component itself stays, like a new board).
      const before = m.currentRoot(board)!;
      const after = replaceWithInstance(before, made.parentId, ids, { ...made.instance, component: result.name });
      if (store.apply({ changes: [{ targetName: board, before, after }] })) m.setSelected([{ board, id: made.instance.id }]);
    } catch {
      m.setStatus(t("createComponentFailed"));
    } finally {
      setBusy(false);
    }
  };

  /**
   * An instance of `component`: at a drop point, into the frame under it; otherwise into the one
   * selected frame (or the selection's parent, or the first board), centred there.
   */
  const place = (component: string, client?: { x: number; y: number }) => {
    const row = m.data.components.find(item => item.name === component), world = m.world.current;
    if (!row || !world || !store.editable) return;
    const shown = pickVariant(row.spec, {})?.root;
    const size = { width: shown?.width ?? 0, height: shown?.height ?? 0 };
    const hit = client && m.hitAt(client.x, client.y);
    let boardName = hit?.board, parentId = hit && m.geometry.find(item => item.name === hit.board) && parentFrame(m.geometry.find(item => item.name === hit.board)!.index, hit.chain.filter(id => !id.includes("/")));
    if (!hit) {
      const first = m.selected[0], geometry = m.geometry.find(item => item.name === (first?.board ?? m.saved.find(r => !isComponent(r.name))?.name));
      if (!geometry) { m.setStatus(t("drawOnBoard")); return; }
      boardName = geometry.name;
      const chosen = first && !first.id.includes("/") ? geometry.index.get(first.id) : undefined;
      parentId = chosen?.node.type === "frame" ? first!.id : chosen?.parentId ?? [...geometry.index.values()].find(item => item.depth === 0)!.node.id;
    }
    // A component cannot hold an instance of itself.
    const own = boardName !== undefined && (splitVariantRow(boardName)?.component ?? boardName) === component;
    if (!boardName || parentId === undefined || own) { if (own) m.setStatus(t("componentInItself")); return; }
    const geometry = m.geometry.find(item => item.name === boardName)!, box = measureNode(world, geometry, parentId);
    const before = m.currentRoot(boardName);
    if (!box || !before) return;
    const parent = { cx: box.x + box.width / 2, cy: box.y + box.height / 2, width: box.width, height: box.height, rotation: box.rotation };
    const centre = client ? m.worldPoint(client.x, client.y) : { x: parent.cx, y: parent.cy };
    const local = toParent({ x: centre.x - size.width / 2, y: centre.y - size.height / 2, width: size.width, height: size.height }, parent);
    const instance = newInstance(indexBoard(before), component,
      flows(geometry.index.get(parentId)?.node) ? undefined : { x: local.x, y: local.y });
    const after = insertChild(before, parentId, instance as DesignNode);
    if (after !== before && store.apply({ changes: [{ targetName: boardName, before, after }] }))
      m.setSelected([{ board: boardName, id: instance.id }]);
  };

  /** Show and select the main component (its page first). */
  const goTo = (component: string) => {
    const row = m.data.components.find(item => item.name === component);
    const first = row?.spec.variants?.[0];
    const target = row?.spec.root ? { board: component, id: row.spec.root.id } : first ? { board: variantRowName(component, first.id), id: first.root.id } : undefined;
    if (!row || !target || typeof row.spec.x !== "number" || typeof row.spec.y !== "number") { m.setStatus(t("componentNotOnCanvas")); return; }
    const page = row.spec.page ?? m.data.canvas?.spec.pages?.[0]?.id ?? "";
    if (page !== m.active) goToPage(page);
    m.setSelected([target]);
    requestAnimationFrame(() => fit());
  };
  /** One operation on a component's shape (variants, properties); false when nothing changes. */
  const change = (component: string, edit: (shape: ComponentShape) => ComponentShape | undefined) => {
    const before = store.shape(component), after = before && edit(before);
    return !!before && !!after && store.apply({ changes: [{ targetName: component, field: "component", before, after }] });
  };
  const duplicate = (board: string) => {
    const row = splitVariantRow(board), shape = row && store.shape(row.component);
    const made = row && shape && duplicateVariant(shape, row.variant);
    if (!row || !shape || !made) return;
    if (store.apply({ changes: [{ targetName: row.component, field: "component", before: shape, after: made.shape }] })) {
      const copy = made.shape.variants!.find(variant => variant.id === made.id)!;
      m.setSelected([{ board: variantRowName(row.component, made.id), id: copy.root.id }]);
    }
  };
  /** Detach: the instance becomes the tree it shows (one undo step). */
  const detachInstance = (board: string, id: string) => {
    const before = m.currentRoot(board);
    const components = Object.fromEntries(m.data.components.map(row => [row.name, row.spec]));
    const after = before && detach(before, id, components);
    if (before && after && store.apply({ changes: [{ targetName: board, before, after }] })) m.setSelected([{ board, id }]);
  };
  return { busy, isComponent, variantOnly, usage, create, place, goTo, change, duplicate, detachInstance };
}
