import { useRef, useState } from "react";
import type { DesignNode, Reaction } from "../model/types.js";
import type { Selection } from "../edit/selection.js";
import { indexBoard } from "../edit/selection.js";
import { updateNodes } from "../edit/transform.js";
import type { CanvasModel } from "./model.js";

/** What goes to a board: navigating, or opening or swapping an overlay. */
const toBoard = (reaction: Reaction) => reaction.action === "navigate" || reaction.action === "overlay" || reaction.action === "swapOverlay";

/**
 * Prototype on the canvas: starting points, the arrows from nodes to the boards they lead to, and
 * dragging the dot on a node's edge onto a board to add a click → navigate interaction.
 */
export function usePrototype(m: CanvasModel, isBoard: (name: string) => boolean) {
  const [drag, setDrag] = useState<{ from: Selection; to: { x: number; y: number } }>();
  const gesture = useRef<{ pointer: number; from: Selection } | undefined>(undefined);
  const start = (board: string) => {
    const edited = m.store.start(board);
    return edited === null ? m.saved.find(row => row.name === board)?.spec.startingPoint === true : edited === true;
  };
  const setStart = (board: string, value: boolean) => {
    const before = m.store.start(board);
    m.store.apply({ changes: [{ targetName: board, field: "start", before: before ?? undefined, after: value ? true : undefined }] });
  };
  /** Every interaction on the page leading to a board on the page. */
  const arrows = m.geometry.flatMap(board => [...board.index.values()].flatMap(({ node }) =>
    node.id.includes("/") ? [] : (node.reactions ?? []).filter(reaction => toBoard(reaction) && reaction.destination && reaction.destination !== board.name
      && m.geometry.some(row => row.name === reaction.destination)).map(reaction => ({ from: { board: board.name, id: node.id }, to: reaction.destination! }))));
  const begin = (pointer: number, from: Selection, at: { x: number; y: number }) => {
    gesture.current = { pointer, from };
    setDrag({ from, to: at });
  };
  const move = (pointer: number, at: { x: number; y: number }) => {
    if (gesture.current?.pointer !== pointer) return false;
    setDrag({ from: gesture.current.from, to: at });
    return true;
  };
  /** Dropped on a board (not its own): a click that navigates there, added to the node. */
  const end = (pointer: number, client?: { x: number; y: number }) => {
    const current = gesture.current;
    if (current?.pointer !== pointer) return false;
    gesture.current = undefined;
    setDrag(undefined);
    const hit = client && m.hitAt(client.x, client.y);
    if (!hit || hit.board === current.from.board || !isBoard(hit.board)) return true;
    const before = m.currentRoot(current.from.board), node = before && indexBoard(before).get(current.from.id)?.node;
    if (!before || !node) return true;
    const reaction: Reaction = { trigger: "click", action: "navigate", destination: hit.board, transition: { type: "instant" } };
    const after = updateNodes(before, new Map([[node.id, { reactions: [...node.reactions ?? [], reaction] } as Partial<DesignNode>]]));
    m.store.apply({ changes: [{ targetName: current.from.board, before, after }] });
    return true;
  };
  return { start, setStart, arrows, drag, begin, move, end, active: () => !!gesture.current };
}
