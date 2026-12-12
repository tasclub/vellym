import { describe, expect, it } from "vitest";
import type { DesignNode, FrameNode } from "../packages/plugin-design/src/model/types.js";
import { addGrid, cellAt, cellBox, parseRepeat, placement, removeGrid, repeatTemplate, spanOf, trackSize } from "../packages/plugin-design/src/edit/grid.js";

const tracks = { columns: [{ start: 0, size: 100 }, { start: 110, size: 100 }, { start: 220, size: 100 }], rows: [{ start: 0, size: 50 }, { start: 60, size: 50 }] };

describe("grid templates", () => {
  it("read and write count × size, and accept fr, px, auto and plain numbers as sizes", () => {
    expect(parseRepeat("repeat(3, 1fr)")).toEqual({ count: 3, size: "1fr" });
    expect(parseRepeat("100px 100px")).toEqual({ count: 2, size: "100px" });
    expect(parseRepeat("1fr 2fr")).toBeUndefined();
    expect(parseRepeat("repeat(auto-fill, minmax(100px, 1fr))")).toBeUndefined();
    expect(repeatTemplate(2.4, "auto")).toBe("repeat(2, auto)");
    expect(["1fr", "120", "auto", "25%", "minmax(80px, 1fr)", "big"].map(trackSize)).toEqual(["1fr", "120px", "auto", "25%", "minmax(80px, 1fr)", undefined]);
  });
});

describe("cells", () => {
  it("find the cell under a point (the nearest outside), a box's span, and placements", () => {
    expect(cellAt(tracks, { x: 150, y: 70 })).toEqual({ column: 2, row: 2 });
    expect(cellAt(tracks, { x: 105, y: 400 })).toEqual({ column: 1, row: 2 });
    expect(["2 / 4", "1 / span 3", "span 2", "2", undefined, "a / b"].map(spanOf)).toEqual([2, 3, 2, 1, 1, 1]);
    expect(placement(2, 1)).toBe("2");
    expect(placement(2, 2)).toBe("2 / 4");
    expect(cellBox(tracks, 2, 1, { columns: 2, rows: 2 })).toEqual({ x: 110, y: 0, width: 210, height: 110 });
  });
});

describe("adding and removing a grid", () => {
  const tree: DesignNode = { id: "root", type: "frame", children: [{ id: "f", type: "frame", width: 300, height: 200, children: [
    { id: "a", type: "rectangle", x: 10, y: 10, width: 40, height: 40 }, { id: "p", type: "rectangle", position: "absolute", x: 5, y: 5 }] }] };
  it("puts the children into the flow, and back where the browser drew them", () => {
    const added = addGrid(tree, "f")!;
    const frame = (added as FrameNode).children[0] as FrameNode;
    expect(frame.layout).toEqual({ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", columnGap: 0, rowGap: 0 });
    expect(frame.children[0]).not.toHaveProperty("x");
    expect(frame.children[1]).toMatchObject({ x: 5, position: "absolute" });
    expect(addGrid(added, "f")).toBeUndefined();
    const placed = { ...frame, children: [{ ...frame.children[0]!, gridColumn: "2" }, frame.children[1]!] } as FrameNode;
    const removed = removeGrid({ ...tree, children: [placed] } as DesignNode, "f",
      id => ({ a: { x: 150, y: 0, width: 40, height: 40 }, f: { x: 0, y: 0, width: 300, height: 200 } } as Record<string, { x: number; y: number; width: number; height: number }>)[id])!;
    const after = (removed as FrameNode).children[0] as FrameNode;
    expect(after.layout).toBeUndefined();
    expect(after.children[0]).toMatchObject({ x: 150, y: 0 });
    expect(after.children[0]!.gridColumn).toBeUndefined();
  });
});
