import { describe, expect, it } from "vitest";
import { fromD, insertPoint, moveHandle, movePoint, nearest, placePath, removePoint, toD, type PenPath } from "../packages/plugin-design/src/edit/path-edit.js";

const curve: PenPath = { closed: false, points: [
  { x: 0, y: 0 }, { x: 50, y: 50, in: { x: 30, y: 60 }, out: { x: 70, y: 40 } }, { x: 100, y: 0 }] };

describe("pen paths", () => {
  it("write absolute M/L/C/Z and read them back", () => {
    expect(toD(curve)).toBe("M0 0C0 0 30 60 50 50C70 40 100 0 100 0");
    expect(toD({ closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] })).toBe("M0 0L10 0L10 10Z");
    const round: PenPath = { closed: true, points: [{ x: 0, y: 0, in: { x: -5, y: 5 } }, { x: 10, y: 0 }, { x: 10, y: 10, out: { x: 5, y: 15 } }] };
    expect(fromD(toD(round))).toEqual(round);
    expect(fromD(toD(curve))!.points[1]).toEqual(curve.points[1]);
    expect(fromD("M0 0 Q 5 5 10 10")).toBeUndefined();
    expect(fromD("m0 0l10 10")).toBeUndefined();
  });
  it("place the node at the path's box, and edit points and handles", () => {
    expect(placePath({ closed: false, points: [{ x: 10, y: 20 }, { x: 40, y: 60 }] })).toEqual({ x: 10, y: 20, width: 30, height: 40, d: "M0 0L30 40" });
    const moved = movePoint(curve, 1, { x: 60, y: 50 });
    expect(moved.points[1]).toEqual({ x: 60, y: 50, in: { x: 40, y: 60 }, out: { x: 80, y: 40 } });
    expect(moveHandle(curve, 1, "out", { x: 80, y: 50 }, false).points[1]!.in).toEqual({ x: 20, y: 50 });
    expect(moveHandle(curve, 1, "out", { x: 80, y: 50 }, true).points[1]!.in).toEqual({ x: 30, y: 60 });
    expect(removePoint(curve, 1)!.points).toHaveLength(2);
    expect(removePoint(removePoint(curve, 1)!, 0)).toBeUndefined();
  });
  it("add a point on a line at the nearest place, keeping a curve's shape", () => {
    const line: PenPath = { closed: false, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };
    const found = nearest(line, { x: 25, y: 3 })!;
    expect(found.segment).toBe(0);
    // The point lands where the line is nearest (t is the curve's own parameter, not the length).
    expect(insertPoint(line, 0, found.t).points[1]!.x).toBeCloseTo(25, 0);
    expect(insertPoint(line, 0, 0.5).points[1]).toEqual({ x: 50, y: 0 });
    const split = insertPoint(curve, 0, 0.5);
    expect(split.points).toHaveLength(4);
    expect(split.points[1]!.in).toBeDefined();
  });
});
