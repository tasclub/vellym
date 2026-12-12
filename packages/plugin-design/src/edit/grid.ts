import type { DesignNode, FrameNode, Layout } from "../model/types.js";
import { indexBoard } from "./selection.js";
import { updateNodes } from "./transform.js";
import { removeAutoLayout, type LayoutBox, type MeasureLayout } from "./autolayout.js";

/**
 * Grid layout (CSS grid on a frame: `layout.display: grid`). Track sizes are saved as the CSS
 * template strings; where tracks and cells are is always read from the browser's layout.
 */

export function isGrid(node: DesignNode | undefined): node is FrameNode {
  return node?.type === "frame" && node.layout?.display === "grid";
}

/** `repeat(3, 1fr)` → count and size; a plain list of equal sizes (`1fr 1fr`) too. */
export function parseRepeat(template: string | undefined): { count: number; size: string } | undefined {
  const value = (template ?? "").trim();
  const repeat = /^repeat\(\s*(\d+)\s*,\s*([^,()]+?)\s*\)$/.exec(value);
  if (repeat) return { count: Number(repeat[1]), size: repeat[2]! };
  const parts = value.split(/\s+/).filter(Boolean);
  if (parts.length && parts.every(part => part === parts[0]) && !/[()[\]]/.test(value)) return { count: parts.length, size: parts[0]! };
  return undefined;
}
/** A track size as written: a number is px; `fr`, `px`, `%`, `auto` and `minmax()` are kept. */
export function trackSize(value: string): string | undefined {
  const text = value.trim();
  if (/^\d+(\.\d+)?$/.test(text)) return `${text}px`;
  if (/^(\d+(\.\d+)?(fr|px|%)|auto|min-content|max-content|minmax\([^()]+\))$/.test(text)) return text;
  return undefined;
}
export function repeatTemplate(count: number, size: string): string {
  return `repeat(${Math.max(1, Math.round(count))}, ${size})`;
}

/** Give a frame without a layout a 2-column grid; its children flow into the cells (no x/y). */
export function addGrid(root: DesignNode, frameId: string): DesignNode | undefined {
  const frame = indexBoard(root).get(frameId)?.node;
  if (frame?.type !== "frame" || frame.layout?.display === "flex" || frame.layout?.display === "grid") return;
  const layout: Layout = { ...frame.layout, display: "grid", gridTemplateColumns: "repeat(2, 1fr)", columnGap: 0, rowGap: 0 };
  const children = frame.children.map(child => {
    if (child.position === "absolute") return child;
    const { x: _x, y: _y, constraints: _constraints, ...rest } = child;
    return rest as DesignNode;
  });
  return updateNodes(root, new Map([[frameId, { layout, children } as Partial<DesignNode>]]));
}
/** Remove the grid; every child stays where the browser placed it (as for auto layout). */
export const removeGrid = (root: DesignNode, frameId: string, measure: MeasureLayout) =>
  isGrid(indexBoard(root).get(frameId)?.node) ? removeAutoLayout(root, frameId, measure) : undefined;

/** One track: where it starts and how big it is (world units). */
export interface Track { start: number; size: number }
export interface GridTracks { columns: Track[]; rows: Track[] }

/** The 1-based cell under a point (the nearest track when outside them). */
export function cellAt(tracks: GridTracks, point: { x: number; y: number }): { column: number; row: number } | undefined {
  const pick = (list: Track[], at: number) => {
    if (!list.length) return undefined;
    const inside = list.findIndex(track => at >= track.start && at <= track.start + track.size);
    if (inside >= 0) return inside + 1;
    let best = 0;
    list.forEach((track, i) => {
      const distance = Math.abs(at - (track.start + track.size / 2));
      if (distance < Math.abs(at - (list[best]!.start + list[best]!.size / 2))) best = i;
    });
    return best + 1;
  };
  const column = pick(tracks.columns, point.x), row = pick(tracks.rows, point.y);
  return column === undefined || row === undefined ? undefined : { column, row };
}
/**
 * How many tracks a placement spans (`2 / 4` → 2, `1 / span 3` and `span 3` → 3, else 1). Read from
 * the saved value: a fixed-size child does not fill its area, so its drawn box cannot tell.
 */
export function spanOf(value: string | undefined): number {
  const text = (value ?? "").trim();
  const span = /span\s+(\d+)/.exec(text);
  if (span) return Math.max(1, Number(span[1]));
  const lines = /^(\d+)\s*\/\s*(\d+)$/.exec(text);
  return lines ? Math.max(1, Number(lines[2]) - Number(lines[1])) : 1;
}
/** `gridColumn`/`gridRow` for a cell keeping a span: `2` for one track, `2 / 4` for two. */
export function placement(start: number, span: number): string {
  return span > 1 ? `${start} / ${start + span}` : String(start);
}
/** The box of a cell area (world units), for drawing where a drop lands. */
export function cellBox(tracks: GridTracks, column: number, row: number, span: { columns: number; rows: number }): LayoutBox | undefined {
  const c = tracks.columns.slice(column - 1, column - 1 + span.columns), r = tracks.rows.slice(row - 1, row - 1 + span.rows);
  if (!c.length || !r.length) return;
  return { x: c[0]!.start, y: r[0]!.start, width: c.at(-1)!.start + c.at(-1)!.size - c[0]!.start, height: r.at(-1)!.start + r.at(-1)!.size - r[0]!.start };
}
