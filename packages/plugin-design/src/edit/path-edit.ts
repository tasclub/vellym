/**
 * Paths as points with handles (Figma's vector network, kept to one open or closed contour).
 * Saved as SVG `d` with absolute M, L, C and Z commands, in the node's own coordinates.
 */
export interface Point { x: number; y: number }
export interface PenPoint extends Point { in?: Point; out?: Point }
export interface PenPath { points: PenPoint[]; closed: boolean }

const r = (value: number) => Math.round(value * 100) / 100;
const xy = (p: Point) => `${r(p.x)} ${r(p.y)}`;
const same = (a: Point | undefined, b: Point) => !a || (Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6);

/** One segment: straight when neither end has a handle on that side. */
function segment(from: PenPoint, to: PenPoint): string {
  if (same(from.out, from) && same(to.in, to)) return `L${xy(to)}`;
  return `C${xy(from.out ?? from)} ${xy(to.in ?? to)} ${xy(to)}`;
}
export function toD(path: PenPath): string {
  const [first, ...rest] = path.points;
  if (!first) return "";
  let d = `M${xy(first)}`, previous = first;
  for (const point of rest) { d += segment(previous, point); previous = point; }
  if (path.closed && path.points.length > 2) {
    if (!(same(previous.out, previous) && same(first.in, first))) d += segment(previous, first);
    d += "Z";
  }
  return d;
}

/** Read a `d` written with absolute M, L, C and Z (one contour). Other commands: undefined. */
export function fromD(d: string): PenPath | undefined {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
  const points: PenPoint[] = [];
  let closed = false, i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    const command = tokens[i++]!;
    if (command === "M") { if (points.length) return; points.push({ x: num(), y: num() }); }
    else if (command === "L") points.push({ x: num(), y: num() });
    else if (command === "C") {
      const out = { x: num(), y: num() }, into = { x: num(), y: num() }, end = { x: num(), y: num() };
      const last = points.at(-1);
      if (!last) return;
      // A closing curve back to the first point puts its handles on the ends.
      if (Math.abs(end.x - points[0]!.x) < 1e-6 && Math.abs(end.y - points[0]!.y) < 1e-6 && tokens[i] === "Z") {
        last.out = out; points[0]!.in = into;
      } else { last.out = out; points.push({ ...end, in: into }); }
    } else if (command === "Z" || command === "z") { closed = true; }
    else return;
    if ([...points].some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return;
  }
  return points.length ? { points, closed } : undefined;
}

const shift = (p: Point | undefined, dx: number, dy: number) => p && { x: p.x + dx, y: p.y + dy };
export function translate(path: PenPath, dx: number, dy: number): PenPath {
  return { ...path, points: path.points.map(point => ({ x: point.x + dx, y: point.y + dy,
    ...(point.in ? { in: shift(point.in, dx, dy) } : {}), ...(point.out ? { out: shift(point.out, dx, dy) } : {}) })) };
}
/** The box around the points and handles. */
export function bounds(path: PenPath): { x: number; y: number; width: number; height: number } {
  const all = path.points.flatMap(point => [point, point.in, point.out].filter((p): p is Point => !!p));
  if (!all.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...all.map(p => p.x)), y = Math.min(...all.map(p => p.y));
  return { x, y, width: Math.max(...all.map(p => p.x)) - x, height: Math.max(...all.map(p => p.y)) - y };
}
/**
 * The node for a path given in its parent's coordinates: x/y at the box's corner, `d` relative to
 * it (so the node's box always holds the whole path).
 */
export function placePath(path: PenPath): { x: number; y: number; width: number; height: number; d: string } {
  const box = bounds(path);
  return { x: r(box.x), y: r(box.y), width: r(Math.max(1, box.width)), height: r(Math.max(1, box.height)), d: toD(translate(path, -box.x, -box.y)) };
}

/** Move a point (with its handles), one handle (the opposite one mirrors unless `alone`). */
export function movePoint(path: PenPath, index: number, to: Point): PenPath {
  const point = path.points[index];
  if (!point) return path;
  const dx = to.x - point.x, dy = to.y - point.y;
  const points = [...path.points];
  points[index] = { x: to.x, y: to.y, ...(point.in ? { in: shift(point.in, dx, dy) } : {}), ...(point.out ? { out: shift(point.out, dx, dy) } : {}) };
  return { ...path, points };
}
export function moveHandle(path: PenPath, index: number, side: "in" | "out", to: Point, alone: boolean): PenPath {
  const point = path.points[index];
  if (!point) return path;
  const other = side === "in" ? "out" : "in";
  const next: PenPoint = { ...point, [side]: to };
  if (!alone) next[other] = { x: 2 * point.x - to.x, y: 2 * point.y - to.y };
  const points = [...path.points];
  points[index] = next;
  return { ...path, points };
}
export function removePoint(path: PenPath, index: number): PenPath | undefined {
  if (path.points.length <= 2) return;
  const points = path.points.filter((_, i) => i !== index);
  return { points, closed: path.closed && points.length > 2 };
}

/* Segment geometry for adding a point on a line or curve. */
const lerp = (a: Point, b: Point, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
function controls(path: PenPath, index: number): [Point, Point, Point, Point] | undefined {
  const from = path.points[index], to = path.points[(index + 1) % path.points.length];
  if (!from || !to || (index === path.points.length - 1 && !path.closed)) return;
  return [from, from.out ?? from, to.in ?? to, to];
}
function at([p0, p1, p2, p3]: [Point, Point, Point, Point], t: number): Point {
  const a = lerp(p0, p1, t), b = lerp(p1, p2, t), c = lerp(p2, p3, t);
  return lerp(lerp(a, b, t), lerp(b, c, t), t);
}
/** The nearest place on the path to a point: segment and parameter, and how far (sampled). */
export function nearest(path: PenPath, target: Point): { segment: number; t: number; distance: number } | undefined {
  let best: { segment: number; t: number; distance: number } | undefined;
  const count = path.closed ? path.points.length : path.points.length - 1;
  for (let s = 0; s < count; s++) {
    const c = controls(path, s)!;
    for (let k = 1; k < 64; k++) {
      const t = k / 64, p = at(c, t), distance = Math.hypot(p.x - target.x, p.y - target.y);
      if (!best || distance < best.distance) best = { segment: s, t, distance };
    }
  }
  return best;
}
/** Split a segment at `t` (de Casteljau): the curve keeps its shape, with a new point between. */
export function insertPoint(path: PenPath, segmentIndex: number, t: number): PenPath {
  const c = controls(path, segmentIndex);
  if (!c) return path;
  const [p0, p1, p2, p3] = c;
  const a = lerp(p0, p1, t), b = lerp(p1, p2, t), cc = lerp(p2, p3, t), d = lerp(a, b, t), e = lerp(b, cc, t), mid = lerp(d, e, t);
  const straight = same(path.points[segmentIndex]!.out, p0) && same(path.points[(segmentIndex + 1) % path.points.length]!.in, p3);
  const points = path.points.map(point => ({ ...point }));
  const next = (segmentIndex + 1) % points.length;
  if (!straight) { points[segmentIndex]!.out = a; points[next]!.in = cc; }
  const inserted: PenPoint = straight ? { x: mid.x, y: mid.y } : { x: mid.x, y: mid.y, in: d, out: e };
  points.splice(segmentIndex + 1, 0, inserted);
  return { ...path, points };
}
