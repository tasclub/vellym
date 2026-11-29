import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";
import type { BoardIndex, Selection } from "../edit/selection.js";
import { scaleOf, type Bounds } from "./viewport.js";
import { rotate, type Handle } from "../edit/transform.js";
import { stopOffset, type Gradient } from "../panels/gradient-axis.js";
import { gridRects, type Distance, type Gap, type Guide } from "../edit/snap.js";
import type { FrameNode, LayoutGrid } from "../model/types.js";
import { inFlow, type LayoutBox, type Side } from "../edit/autolayout.js";
import type { GridTracks } from "../edit/grid.js";
import { toD, type PenPoint, type Point } from "../edit/path-edit.js";

/**
 * The pen's layer: the path, a line to the pointer while drawing, the points (squares) and curve
 * handles (dots). While editing, the outline itself can be pressed to add a point.
 */
function PenLayer({ pen }: { pen: NonNullable<Parameters<typeof Overlay>[0]["pen"]> }) {
  const d = toD({ points: [...pen.points], closed: pen.closed });
  const last = pen.points.at(-1);
  return <svg className="design-pen" data-testid="design-pen" style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, overflow: "visible" }}>
    <path className="design-pen-path" d={d} />
    {pen.editing && <path className="design-pen-segment" data-pen-segment="true" data-testid="design-pen-segment" d={d} />}
    {pen.preview && last && <line className="design-pen-path" x1={last.x} y1={last.y} x2={pen.preview.x} y2={pen.preview.y} />}
    {pen.points.map((point, i) => <g key={i}>
      {(["in", "out"] as const).map(side => point[side] && <g key={side}>
        <line className="design-pen-handle-line" x1={point.x} y1={point.y} x2={point[side]!.x} y2={point[side]!.y} />
        <circle className="design-pen-handle" data-pen-handle={`${i}:${side}`} data-testid={`design-pen-handle-${i}-${side}`}
          cx={point[side]!.x} cy={point[side]!.y} style={{ r: "calc(4px / var(--design-scale, 1))" } as CSSProperties} />
      </g>)}
      <rect className={`design-pen-point${pen.selected === i ? " design-pen-point-selected" : ""}`} data-pen-point={i} data-testid={`design-pen-point-${i}`}
        x={point.x} y={point.y} style={{ width: "calc(8px / var(--design-scale, 1))", height: "calc(8px / var(--design-scale, 1))" }} />
    </g>)}
  </svg>;
}

export interface BoardGeometry { name: string; x: number; y: number; index: BoardIndex }
export interface NodeBox extends Bounds { rotation: number }

export function boardElement(world: HTMLElement, name: string): HTMLElement | undefined {
  return [...world.children].find(element => element.getAttribute("data-testid") === `design-board-${name}`) as HTMLElement | undefined;
}

export function nodeElement(world: HTMLElement, board: string, id: string): HTMLElement | undefined {
  return [...(boardElement(world, board)?.shadowRoot?.querySelectorAll<HTMLElement>("[data-node-id]") ?? [])]
    .find(element => element.dataset.nodeId === id);
}

/** Where the browser laid a node out in its parent (unrotated, in the parent's units). */
export function measureLayout(world: HTMLElement, board: string, id: string): LayoutBox | undefined {
  const node = nodeElement(world, board, id);
  if (!node || !node.getClientRects().length) return;
  const parent = node.offsetParent as HTMLElement | null;
  let turned = false;
  for (let current: HTMLElement | null = node; current && !turned; current = current.parentElement)
    turned = !!current.style.rotate && current.style.rotate !== "0deg";
  if (turned || !parent) return { x: node.offsetLeft, y: node.offsetTop, width: node.offsetWidth, height: node.offsetHeight };
  // Unrotated: the bounding boxes keep the fractions that offsetLeft/offsetWidth round away.
  const rect = node.getBoundingClientRect(), outer = parent.getBoundingClientRect();
  // The computed width is the unscaled layout width with its fractions (box-sizing: border-box).
  const scale = outer.width / (parseFloat(getComputedStyle(parent).width) || parent.offsetWidth || 1) || 1;
  const r = (value: number) => Math.round(value * 100) / 100;
  return { x: r((rect.x - outer.x) / scale - parent.clientLeft), y: r((rect.y - outer.y) / scale - parent.clientTop),
    width: r(rect.width / scale), height: r(rect.height / scale) };
}

export function measureNode(world: HTMLElement, board: BoardGeometry, id: string): NodeBox | undefined {
  const host = boardElement(world, board.name);
  const node = nodeElement(world, board.name, id);
  if (!host || !node || !node.getClientRects().length) return;
  const rect = node.getBoundingClientRect(), boardRect = host.getBoundingClientRect();
  const scale = boardRect.width / host.offsetWidth;
  if (!scale) return;
  let rotation = 0, current: string | undefined = id;
  while (current !== undefined) {
    const item = board.index.get(current);
    rotation += item?.node.rotation ?? 0;
    current = item?.parentId;
  }
  return { x: board.x + (rect.x + rect.width / 2 - boardRect.x) / scale - node.offsetWidth / 2,
    y: board.y + (rect.y + rect.height / 2 - boardRect.y) / scale - node.offsetHeight / 2,
    width: node.offsetWidth, height: node.offsetHeight, rotation };
}

export function enclosing(box: NodeBox): Bounds {
  const angle = box.rotation * Math.PI / 180, c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const width = box.width * c + box.height * s, height = box.width * s + box.height * c;
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}

/** Handles around the whole selection: one node keeps its rotation, several use their enclosing box. */
export function selectionFrame(boxes: readonly NodeBox[]): NodeBox | undefined {
  if (boxes.length === 1) return boxes[0];
  if (!boxes.length) return;
  const outer = boxes.map(enclosing);
  const x = Math.min(...outer.map(box => box.x)), y = Math.min(...outer.map(box => box.y));
  return { x, y, width: Math.max(...outer.map(box => box.x + box.width)) - x,
    height: Math.max(...outer.map(box => box.y + box.height)) - y, rotation: 0 };
}

const corners = ["nw", "ne", "se", "sw"] as const;
const place: Record<Handle, [number, number]> = {
  nw: [0, 0], n: [50, 0], ne: [100, 0], e: [100, 50], se: [100, 100], s: [50, 100], sw: [0, 100], w: [0, 50]
};

/**
 * The tracks of an unrotated grid frame in world units, from the browser: the computed
 * `grid-template-columns`/`-rows` are the used track sizes in px, placed after the padding with
 * the computed gaps between them.
 */
export function gridTracks(world: HTMLElement, board: BoardGeometry, frameId: string): GridTracks | undefined {
  const box = measureNode(world, board, frameId), element = nodeElement(world, board.name, frameId);
  if (!box || !element || Math.abs(box.rotation) > 0.01) return;
  const style = getComputedStyle(element);
  const sizes = (value: string) => value.replace(/\[[^\]]*\]/g, " ").split(/\s+/).filter(Boolean).map(part => parseFloat(part)).filter(Number.isFinite);
  const place = (list: number[], from: number, gap: number) => {
    let at = from;
    return list.map(size => { const track = { start: at, size }; at += size + gap; return track; });
  };
  return {
    columns: place(sizes(style.gridTemplateColumns), box.x + (parseFloat(style.paddingLeft) || 0), parseFloat(style.columnGap) || 0),
    rows: place(sizes(style.gridTemplateRows), box.y + (parseFloat(style.paddingTop) || 0), parseFloat(style.rowGap) || 0)
  };
}

/** One spacing handle of an auto layout frame: a padding side or the gap between two children. */
export interface SpacingHandle { kind: Side | "gap"; x: number; y: number; axis: "x" | "y"; index: number }

/**
 * The padding and gap handles of one unrotated auto layout frame, placed from the browser's
 * layout: each padding pill in the middle of its band, each gap pill between two neighbours.
 */
export function spacingHandles(world: HTMLElement, board: BoardGeometry, frame: FrameNode): SpacingHandle[] {
  const box = measureNode(world, board, frame.id), element = nodeElement(world, board.name, frame.id);
  if (!box || !element || Math.abs(box.rotation) > 0.01) return [];
  const style = getComputedStyle(element);
  const [top, right, bottom, left] = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(v => parseFloat(v) || 0) as [number, number, number, number];
  const midX = box.x + left + (box.width - left - right) / 2, midY = box.y + top + (box.height - top - bottom) / 2;
  // A thin padding still keeps its pill clear of the frame's resize handle on the edge.
  const clear = 10 / scaleOf(world);
  const inset = (value: number) => Math.max(value / 2, clear);
  const handles: SpacingHandle[] = [
    { kind: "top", x: midX, y: box.y + inset(top), axis: "y", index: 0 },
    { kind: "right", x: box.x + box.width - inset(right), y: midY, axis: "x", index: 0 },
    { kind: "bottom", x: midX, y: box.y + box.height - inset(bottom), axis: "y", index: 0 },
    { kind: "left", x: box.x + inset(left), y: midY, axis: "x", index: 0 }
  ];
  if (frame.layout?.justifyContent === "space-between") return handles;
  const row = frame.layout?.flexDirection !== "column";
  const boxes = frame.children.filter(child => child.visible !== false && inFlow(frame, child))
    .flatMap(child => { const b = measureNode(world, board, child.id); return b ? [b] : []; });
  for (let i = 1; i < boxes.length; i++) {
    const a = boxes[i - 1]!, b = boxes[i]!;
    const end = row ? a.x + a.width : a.y + a.height, next = row ? b.x : b.y;
    // Only neighbours on one line (a wrapped row starts again at the left).
    if (next < end - 0.5) continue;
    const crossStart = row ? Math.min(a.y, b.y) : Math.min(a.x, b.x);
    const crossEnd = row ? Math.max(a.y + a.height, b.y + b.height) : Math.max(a.x + a.width, b.x + b.width);
    const at = (end + next) / 2, across = (crossStart + crossEnd) / 2;
    handles.push(row ? { kind: "gap", x: at, y: across, axis: "x", index: i - 1 } : { kind: "gap", x: across, y: at, axis: "y", index: i - 1 });
  }
  return handles;
}

export function Overlay({ world, boards, selection, hover, marquee, revision, onBounds, handles = [], rotatable = false, gradient,
  guides = [], gaps = [], measures = [], spacing, insertion, ghosts = [], gridFrame, cellTarget, pen, proto, drawTarget }: {
  /** While a drawing tool is on: the frame a new node would go into, and its label. */
  drawTarget?: { item: Selection; label: string };
  world: RefObject<HTMLDivElement | null>; boards: BoardGeometry[]; selection: Selection[];
  hover?: Selection; marquee?: Bounds; revision: unknown; onBounds: (bounds?: Bounds) => void;
  /** Resize handles to offer around the selection (none while editing is unavailable). */
  handles?: readonly Handle[]; rotatable?: boolean;
  /** Stop handles for one selected node's gradient, along the same axis the CSS draws. */
  gradient?: { item: Selection; paint: Gradient };
  /** Snapping guides and equal gaps while dragging; Alt+hover distances. */
  guides?: readonly Guide[]; gaps?: readonly Gap[]; measures?: readonly Distance[];
  /** The auto layout frame whose padding and gap can be dragged on the canvas. */
  spacing?: { board: string; frame: FrameNode };
  /** While reordering in an auto layout: where the drop lands, and the dragged boxes. */
  insertion?: Bounds; ghosts?: readonly Bounds[];
  /** The grid frame whose cells are drawn (the selected one, or the selection's grid parent). */
  gridFrame?: { board: string; id: string };
  /** While moving a grid child: the cells it would take. */
  cellTarget?: Bounds;
  /**
   * Prototype (while its tab is open): arrows from nodes to the boards they lead to, the dot on the
   * one selected node's edge that is dragged to a board, and the line while dragging it.
   */
  proto?: { arrows: readonly { from: Selection; to: string }[]; handle?: Selection; drag?: { from: Selection; to: Point } };
  /** The pen's path being drawn, or a path's points being edited (world units). */
  pen?: { points: readonly PenPoint[]; closed: boolean; editing: boolean; selected?: number; preview?: Point };
}) {
  const [cells, setCells] = useState<Bounds[]>([]);
  const [links, setLinks] = useState<{ key: string; x1: number; y1: number; x2: number; y2: number }[]>([]);
  const [dot, setDot] = useState<Point>();
  const [pills, setPills] = useState<SpacingHandle[]>([]);
  const [boxes, setBoxes] = useState<{ item: Selection; box: NodeBox; hover: boolean }[]>([]);
  const [grids, setGrids] = useState<{ key: string; rect: Bounds; color?: string; pattern: LayoutGrid["pattern"] }[]>([]);
  useLayoutEffect(() => {
    const measure = () => {
      if (!world.current) return;
      const next = [...selection.map(item => ({ item, hover: false })),
        ...(hover ? [{ item: hover, hover: true }] : [])].flatMap(entry => {
        const board = boards.find(board => board.name === entry.item.board);
        const box = board && measureNode(world.current!, board, entry.item.id);
        return box ? [{ ...entry, box }] : [];
      });
      setBoxes(next);
      const selected = next.filter(entry => !entry.hover).map(entry => enclosing(entry.box));
      if (!selected.length) onBounds(undefined);
      else {
        const x = Math.min(...selected.map(box => box.x)), y = Math.min(...selected.map(box => box.y));
        onBounds({ x, y, width: Math.max(...selected.map(box => box.x + box.width)) - x,
          height: Math.max(...selected.map(box => box.y + box.height)) - y });
      }
    };
    measure();
    // Layout grids of every frame on the page (unrotated frames only).
    const measureGrids = () => {
      if (!world.current) return;
      setGrids(boards.flatMap(board => [...board.index.values()].flatMap(({ node }) => {
        const list = node.type === "frame" ? node.layoutGrids?.filter(grid => grid.visible !== false) ?? [] : [];
        if (!list.length) return [];
        const box = measureNode(world.current!, board, node.id);
        if (!box || Math.abs(box.rotation) > 0.01) return [];
        return list.flatMap((grid, g) => gridRects(box, grid).map((rect, i) => ({ key: `${board.name}/${node.id}/${g}/${i}`, rect, color: grid.color, pattern: grid.pattern })));
      })));
    };
    measureGrids();
    const measureSpacing = () => {
      const board = spacing && boards.find(row => row.name === spacing.board);
      setPills(world.current && board && spacing ? spacingHandles(world.current, board, spacing.frame) : []);
    };
    measureSpacing();
    const measureCells = () => {
      const board = gridFrame && boards.find(row => row.name === gridFrame.board);
      const tracks = world.current && board && gridFrame ? gridTracks(world.current, board, gridFrame.id) : undefined;
      setCells(tracks ? tracks.rows.flatMap(row => tracks.columns.map(column =>
        ({ x: column.start, y: row.start, width: column.size, height: row.size }))) : []);
    };
    measureCells();
    const measureLinks = () => {
      const element = world.current;
      if (!element || !proto) { setLinks([]); setDot(undefined); return; }
      const edge = (item: Selection) => {
        const board = boards.find(row => row.name === item.board), box = board && measureNode(element, board, item.id);
        return box && enclosing(box);
      };
      const rootOf = (name: string) => {
        const board = boards.find(row => row.name === name), root = board && [...board.index.values()].find(entry => entry.depth === 0);
        const box = board && root && measureNode(element, board, root.node.id);
        return box && enclosing(box);
      };
      setLinks(proto.arrows.flatMap((arrow, i) => {
        const a = edge(arrow.from), b = rootOf(arrow.to);
        return a && b ? [{ key: `${i}`, x1: a.x + a.width, y1: a.y + a.height / 2, x2: b.x, y2: b.y + b.height / 2 }] : [];
      }));
      const own = proto.handle && edge(proto.handle);
      setDot(own ? { x: own.x + own.width, y: own.y + own.height / 2 } : undefined);
    };
    measureLinks();
    // Board portals mount in their own layout effect; measure once after that commit too.
    const frame = requestAnimationFrame(() => { measure(); measureSpacing(); measureCells(); measureLinks(); });
    return () => cancelAnimationFrame(frame);
  }, [world, boards, selection, hover, revision, onBounds, spacing, gridFrame?.board, gridFrame?.id, JSON.stringify(proto?.arrows), proto?.handle?.board, proto?.handle?.id, !!proto]);
  const frame = selectionFrame(boxes.filter(entry => !entry.hover).map(entry => entry.box));
  const target = gradient && boxes.find(entry => !entry.hover && entry.item.board === gradient.item.board && entry.item.id === gradient.item.id)?.box;
  const at = (t: number) => {
    if (!target || !gradient) return;
    const offset = stopOffset(gradient.paint, target.width, target.height, t);
    if (!offset) return;
    const turned = rotate(offset.x, offset.y, target.rotation);
    return { x: target.x + target.width / 2 + turned.x, y: target.y + target.height / 2 + turned.y };
  };
  const ends = [at(0), at(1)];
  // The zoom for the overlay's sizes (the viewport updates it without re-rendering; this keeps it on re-render).
  return <div className="design-overlay" aria-hidden="true" style={{ ["--design-scale" as string]: String(scaleOf(world.current)) }}>
    {boxes.map(({ item, box, hover }) => <div key={`${hover}/${item.board}/${item.id}`}
      className={hover ? "design-hover" : "design-selection"}
      data-testid={hover ? "design-hover" : "design-selection"} data-node={`${item.board}/${item.id}`}
      style={{ left: box.x, top: box.y, width: box.width, height: box.height, transform: `rotate(${box.rotation}deg)` }} />)}
    {frame && (handles.length > 0 || rotatable) && <div className="design-handles" data-testid="design-handles"
      style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height, transform: `rotate(${frame.rotation}deg)` }}>
      {rotatable && corners.map(corner => <div key={corner} className={`design-rotate design-rotate-${corner}`}
        data-handle={`rotate-${corner}`} data-testid={`design-rotate-${corner}`}
        style={{ left: `${place[corner][0]}%`, top: `${place[corner][1]}%` }} />)}
      {handles.map(handle => <div key={handle} className={`design-handle design-handle-${handle}`}
        data-handle={handle} data-testid={`design-handle-${handle}`}
        style={{ left: `${place[handle][0]}%`, top: `${place[handle][1]}%` }} />)}
    </div>}
    {gradient && ends[0] && ends[1] && <div className="design-gradient" data-testid="design-gradient-handles">
      <svg className="design-gradient-axis" style={{ overflow: "visible", position: "absolute", left: 0, top: 0, width: 1, height: 1 }}>
        <line x1={ends[0].x} y1={ends[0].y} x2={ends[1].x} y2={ends[1].y} />
      </svg>
      {gradient.paint.stops.map((stop, i) => {
        const p = at(stop.position)!;
        return <div key={i} className="design-gradient-stop" data-gradient-stop={i} data-testid={`design-gradient-stop-${i}`}
          style={{ left: p.x, top: p.y, background: stop.color }} />;
      })}
    </div>}
    {grids.map(({ key, rect, color, pattern }) => <div key={key} className={`design-grid design-grid-${pattern}`} data-testid="design-layout-grid"
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, ...(color ? { background: color } : {}) }} />)}
    {guides.map((guide, i) => <div key={`g${i}`} className="design-guide" data-testid="design-guide" data-axis={guide.axis}
      style={guide.axis === "x" ? { left: guide.at, top: guide.from, height: guide.to - guide.from }
        : { top: guide.at, left: guide.from, width: guide.to - guide.from }} />)}
    {[...gaps.map(gap => ({ ...gap, kind: "gap" })), ...measures.map(item => ({ ...item, kind: "measure" }))].map((item, i) =>
      <div key={`m${i}`} className={`design-measure design-measure-${item.axis}`} data-testid={item.kind === "gap" ? "design-gap" : "design-distance"}
        style={item.axis === "x" ? { left: item.from, top: item.at, width: item.to - item.from } : { top: item.from, left: item.at, height: item.to - item.from }}>
        <span>{item.size}</span>
      </div>)}
    {pills.map(pill => <div key={`${pill.kind}${pill.index}`} className={`design-spacing design-spacing-${pill.axis}`}
      data-layout-handle={pill.kind === "gap" ? "gap" : `padding-${pill.kind}`}
      data-testid={pill.kind === "gap" ? `design-spacing-gap-${pill.index}` : `design-spacing-${pill.kind}`}
      style={{ left: pill.x, top: pill.y }} />)}
    {cells.map((cell, i) => <div key={`cell${i}`} className="design-grid-cell" data-testid="design-grid-cell"
      style={{ left: cell.x, top: cell.y, width: cell.width, height: cell.height }} />)}
    {cellTarget && <div className="design-grid-cell-target" data-testid="design-grid-cell-target"
      style={{ left: cellTarget.x, top: cellTarget.y, width: cellTarget.width, height: cellTarget.height }} />}
    {ghosts.map((ghost, i) => <div key={`ghost${i}`} className="design-ghost" data-testid="design-drag-ghost"
      style={{ left: ghost.x, top: ghost.y, width: ghost.width, height: ghost.height }} />)}
    {drawTarget && (() => {
      const board = boards.find(row => row.name === drawTarget.item.board), box = board && world.current ? measureNode(world.current, board, drawTarget.item.id) : undefined;
      return box ? <div className="design-draw-target" data-testid="design-draw-target" data-node={`${drawTarget.item.board}/${drawTarget.item.id}`}
        style={{ left: box.x, top: box.y, width: box.width, height: box.height, transform: `rotate(${box.rotation}deg)` }}>
        <span className="design-draw-target-label" data-testid="design-draw-target-label">{drawTarget.label}</span>
      </div> : null;
    })()}
    {insertion && <div className="design-insertion" data-testid="design-insertion"
      style={{ left: insertion.x, top: insertion.y, width: insertion.width, height: insertion.height }} />}
    {pen && <PenLayer pen={pen} />}
    {proto && (links.length > 0 || proto.drag) && <svg className="design-proto" data-testid="design-proto-links"
      style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, overflow: "visible" }}>
      <defs><marker id="design-proto-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
        <path d="M0 0L10 5L0 10Z" fill="#7c3aed" /></marker></defs>
      {links.map(link => <path key={link.key} className="design-proto-link" data-testid="design-proto-link" markerEnd="url(#design-proto-arrow)"
        d={`M${link.x1} ${link.y1}C${(link.x1 + link.x2) / 2} ${link.y1} ${(link.x1 + link.x2) / 2} ${link.y2} ${link.x2} ${link.y2}`} />)}
      {proto.drag && dot && <line className="design-proto-link" data-testid="design-proto-drag" x1={dot.x} y1={dot.y} x2={proto.drag.to.x} y2={proto.drag.to.y} />}
    </svg>}
    {proto && dot && <div className="design-proto-handle" data-proto-handle="true" data-testid="design-proto-handle" style={{ left: dot.x, top: dot.y }} />}
    {marquee && <div className="design-marquee" data-testid="design-marquee"
      style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
  </div>;
}
