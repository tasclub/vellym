import { useState } from "react";
import type { DesignNode, SharedStyle } from "../model/types.js";
import { DESIGN_STYLES_KIND } from "../model/index.js";
import { folderOf } from "../model/names.js";
import type { DesignChange } from "../edit/operations.js";
import { indexBoard } from "../edit/selection.js";
import { updateNodes } from "../edit/transform.js";
import { absorb, extractStyle, freshStyleName, inlineInTree, renameInTree, styleUsage } from "../edit/styles.js";
import type { CanvasModel } from "./model.js";
import { everyTree as trees } from "./trees.js";

/** Shared styles of the canvas: creating, updating from a node, renaming and deleting (one undo step each). */
export function useStyles(m: CanvasModel) {
  const { store, context, data, t } = m;
  const [open, setOpen] = useState(false);
  // The store's state first: a DesignStyles made a moment ago is linked and known there before the
  // refreshed view data shows it (making a second style then joins it, instead of creating it again).
  const ref = data.canvas ? store.stylesRef(data.canvas.name) : null;
  const resource = ref === null ? data.canvas?.spec.styles : ref;
  const styles: Record<string, SharedStyle> = (resource
    ? store.styles(resource) ?? data.styles.find(row => row.name === resource)?.spec.styles : undefined) ?? {};
  const names = Object.keys(styles).sort((a, b) => a.localeCompare(b));

  const everyTree = (edit: (root: DesignNode) => DesignNode) => trees(store, data, edit);
  /** How many nodes use a style. */
  const count = (name: string) => {
    let total = 0;
    everyTree(root => { total += styleUsage([root], name); return root; });
    return total;
  };
  /** One node's change, as a change of the tree that holds it. */
  const nodeChange = (board: string, id: string, patch: (node: DesignNode) => Partial<DesignNode>): DesignChange | undefined => {
    const before = m.currentRoot(board), node = before && indexBoard(before).get(id)?.node;
    if (!before || !node) return;
    return { targetName: board, before, after: updateNodes(before, new Map([[id, patch(node)]])) };
  };
  /** A patch that turns `node` into `rest`: keys `rest` no longer has are cleared (a merge alone keeps them). */
  const replace = (node: DesignNode, rest: DesignNode): Partial<DesignNode> =>
    ({ ...Object.fromEntries(Object.keys(node).filter(key => !(key in rest)).map(key => [key, undefined])), ...rest } as Partial<DesignNode>);
  const setStyles = (after: Record<string, SharedStyle>): DesignChange | undefined =>
    resource && store.styles(resource) ? { targetName: resource, field: "styles", before: store.styles(resource)!, after } : undefined;

  /** A new style from the node's current look; the node then uses it instead of its own values. */
  const create = async (board: string, id: string, wanted: string) => {
    // A DesignStyles still being created (the first style): wait, then join it.
    while (store.stylesCreation) await store.stylesCreation.catch(() => undefined);
    const canvas = data.canvas;
    if (!canvas || !store.editable) return;
    // Read the state now (not this render's): the wait above may have linked a new DesignStyles.
    const ref = store.stylesRef(canvas.name);
    const current = ref === null ? canvas.spec.styles : ref;
    const known = current ? store.styles(current) ?? data.styles.find(row => row.name === current)?.spec.styles : undefined;
    const root = m.currentRoot(board), node = root && indexBoard(root).get(id)?.node;
    if (!node) return;
    const name = freshStyleName(wanted, new Set(Object.keys(known ?? {})));
    const { style, rest } = extractStyle(node);
    const use = (now: DesignNode) => ({ ...replace(now, rest), styles: [...now.styles ?? [], name] } as Partial<DesignNode>);
    if (current && known) {
      const change = nodeChange(board, id, use);
      const own: DesignChange = { targetName: current, field: "styles", before: known, after: { ...known, [name]: style } };
      store.apply({ changes: change ? [own, change] : [own] });
      return;
    }
    // No DesignStyles yet: make one with this style, then link it from the canvas with the node's change.
    if (!context.createResourceNow) return;
    const creating = context.createResourceNow({ kind: DESIGN_STYLES_KIND, name: `${canvas.name}-styles`,
      title: t("stylesResourceTitle"), folder: folderOf(canvas.relativePath), spec: { styles: { [name]: style } } });
    const linked = creating.then(created => {
      if (!created.ok) { m.setStatus(created.message); return; }
      if (created.hash) store.adoptCreatedStyles(created.name, { [name]: style }, created.hash);
      const link: DesignChange = { targetName: canvas.name, field: "stylesRef", before: store.stylesRef(canvas.name) ?? undefined, after: created.name };
      const change = nodeChange(board, id, use);
      store.apply({ changes: change ? [link, change] : [link] });
    });
    store.stylesCreation = linked;
    try { await linked; } finally { if (store.stylesCreation === linked) store.stylesCreation = undefined; }
  };
  /** The node's own values go into the style (every user then shows them). */
  const update = (board: string, id: string, name: string) => {
    const root = m.currentRoot(board), node = root && indexBoard(root).get(id)?.node, style = styles[name];
    if (!node || !style) return;
    const merged = absorb(style, node), own = setStyles({ ...styles, [name]: merged.style }), change = nodeChange(board, id, current => replace(current, merged.rest));
    if (own && change) store.apply({ changes: [own, change] });
  };
  const rename = (from: string, to: string) => {
    const target = to.trim();
    if (!target || target === from || styles[target] || !styles[from]) return false;
    const next = Object.fromEntries(Object.entries(styles).map(([key, value]) => [key === from ? target : key, value]));
    const own = setStyles(next);
    return !!own && store.apply({ changes: [own, ...everyTree(root => renameInTree(root, from, target))] });
  };
  const remove = (name: string) => {
    const style = styles[name];
    if (!style) return;
    const next = { ...styles };
    delete next[name];
    const own = setStyles(next);
    if (own) store.apply({ changes: [own, ...everyTree(root => inlineInTree(root, name, style))] });
  };
  return { open, setOpen, names, styles, usage: count, create, update, rename, remove, editable: store.editable && (!!resource || !!context.createResourceNow) };
}
