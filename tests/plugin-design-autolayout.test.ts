import { describe, expect, it } from "vitest";
import type { DesignNode, FrameNode } from "../packages/plugin-design/src/model/types.js";
import { indexBoard } from "../packages/plugin-design/src/edit/selection.js";
import {
  addAutoLayout, alignmentCell, alignTo, inferDirection, inferGap, insertionIndex, insertionLine, packPadding,
  paddingSides, removeAutoLayout, reorderInto, wrapInAutoLayout, type LayoutBox
} from "../packages/plugin-design/src/edit/autolayout.js";

const rect = (id: string, x: number, y: number, width = 40, height = 20): DesignNode =>
  ({ id, type: "rectangle", x, y, width, height });
const free: DesignNode = { id: "root", type: "frame", width: 400, height: 300, children: [
  rect("a", 100, 50), rect("c", 10, 50), rect("b", 60, 55, 30, 30)
] };
const boxesOf = (root: DesignNode): Record<string, LayoutBox> => Object.fromEntries([...indexBoard(root).values()]
  .map(({ node }) => [node.id, { x: node.x ?? 0, y: node.y ?? 0, width: node.width ?? 0, height: node.height ?? 0 }]));
const measureFrom = (boxes: Record<string, LayoutBox>) => (id: string) => boxes[id];
const node = (root: DesignNode, id: string) => indexBoard(root).get(id)!.node;

describe("inferring a layout from positions", () => {
  it("picks the axis the boxes spread along and the average space between them", () => {
    expect(inferDirection([{ x: 0, y: 0, width: 10, height: 10 }, { x: 50, y: 5, width: 10, height: 10 }])).toBe("row");
    expect(inferDirection([{ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 50, width: 10, height: 10 }])).toBe("column");
    expect(inferGap([{ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 0, width: 10, height: 10 }, { x: 44, y: 0, width: 10, height: 10 }], "row")).toBe(12);
    // Overlapping boxes do not make a negative gap; one box gets Figma's default.
    expect(inferGap([{ x: 0, y: 0, width: 30, height: 10 }, { x: 20, y: 0, width: 10, height: 10 }], "row")).toBe(0);
    expect(inferGap([{ x: 0, y: 0, width: 30, height: 10 }], "row")).toBe(10);
  });
});

describe("wrapping in an auto layout (Shift+A)", () => {
  it("wraps siblings in a hugging flex frame at their place, ordered by position, without x/y", () => {
    const made = wrapInAutoLayout(free, ["a", "b", "c"], measureFrom(boxesOf(free)))!;
    expect(made.id).toBe("frame-1");
    const frame = node(made.root, "frame-1") as FrameNode;
    expect(frame).toMatchObject({ x: 10, y: 50, width: 130, height: 35, sizing: { width: "hug", height: "hug" },
      layout: { display: "flex", flexDirection: "row", gap: 10 } });
    expect(frame.children.map(child => child.id)).toEqual(["c", "b", "a"]);
    expect(frame.children.every(child => child.x === undefined && child.y === undefined)).toBe(true);
    // The frame takes the top-most child's place among the remaining children.
    expect((made.root as FrameNode).children.map(child => child.id)).toEqual(["frame-1"]);
  });
  it("refuses nodes with different parents, and takes the first place inside a flow", () => {
    const nested: DesignNode = { id: "root", type: "frame", children: [rect("a", 0, 0),
      { id: "row", type: "frame", layout: { display: "flex" }, children: [rect("x", 0, 0), rect("y", 0, 0), rect("z", 0, 0)] }] };
    expect(wrapInAutoLayout(nested, ["a", "x"], () => ({ x: 0, y: 0, width: 1, height: 1 }))).toBeUndefined();
    const boxes = { y: { x: 50, y: 0, width: 40, height: 20 }, z: { x: 100, y: 0, width: 40, height: 20 } };
    const made = wrapInAutoLayout(nested, ["z", "y"], measureFrom(boxes as Record<string, LayoutBox>))!;
    const row = node(made.root, "row") as FrameNode;
    expect(row.children.map(child => child.id)).toEqual(["x", "frame-1"]);
    expect(node(made.root, "frame-1")).not.toHaveProperty("x");
  });
});

describe("adding and removing a frame's auto layout", () => {
  const card: DesignNode = { id: "root", type: "frame", children: [{ id: "card", type: "frame", x: 5, y: 5, width: 200, height: 100,
    children: [rect("p", 16, 40, 40, 20), rect("q", 16, 12, 60, 20)] }] };
  it("orders the children, infers gap and padding, and keeps the frame's size", () => {
    const after = addAutoLayout(card, "card", measureFrom({ ...boxesOf(card), card: { x: 5, y: 5, width: 200, height: 100 } }))!;
    const frame = node(after, "card") as FrameNode;
    expect(frame.layout).toEqual({ display: "flex", flexDirection: "column", gap: 8 });
    expect(frame.padding).toEqual([12, 124, 40, 16]);
    expect(frame.children.map(child => child.id)).toEqual(["q", "p"]);
    expect(frame).toMatchObject({ width: 200, height: 100 });
  });
  it("writes back where the browser placed each child, and makes Fill and Hug fixed", () => {
    const flow: DesignNode = { id: "root", type: "frame", children: [{ id: "card", type: "frame", x: 5, y: 5, width: 10, height: 10,
      sizing: { width: "hug", height: "hug" }, padding: 8, layout: { display: "flex", gap: 4, alignItems: "center" }, children: [
        { id: "p", type: "rectangle", width: 40, height: 20, sizing: { width: "fill" } },
        { id: "t", type: "text", text: "Hi" },
        { id: "abs", type: "rectangle", position: "absolute", x: 1, y: 2, width: 5, height: 5 }
      ] }] };
    const boxes: Record<string, LayoutBox> = { card: { x: 5, y: 5, width: 120, height: 36 },
      p: { x: 8, y: 8, width: 60.25, height: 20 }, t: { x: 72.25, y: 10, width: 20, height: 16 } };
    const after = removeAutoLayout(flow, "card", measureFrom(boxes))!;
    const frame = node(after, "card") as FrameNode;
    expect(frame.layout).toBeUndefined();
    expect(frame.padding).toBeUndefined();
    expect(frame.sizing).toBeUndefined();
    expect(frame).toMatchObject({ width: 120, height: 36 });
    expect(node(after, "p")).toMatchObject({ x: 8, y: 8, width: 60.25 });
    expect(node(after, "p").sizing).toBeUndefined();
    // Text keeps hugging; an absolute child keeps its place and leaves "absolute" behind.
    expect(node(after, "t")).toMatchObject({ x: 72.25, y: 10 });
    expect(node(after, "abs")).toMatchObject({ x: 1, y: 2 });
    expect(node(after, "abs").position).toBeUndefined();
  });
});

describe("reordering children", () => {
  const flow = (id: string): DesignNode => ({ id, type: "rectangle", width: 40, height: 20 });
  const tree: DesignNode = { id: "root", type: "frame", children: [
    { id: "row", type: "frame", layout: { display: "flex" }, children: [flow("a"), flow("b"), flow("c")] },
    { id: "col", type: "frame", layout: { display: "flex", flexDirection: "column" }, children: [flow("d")] },
    rect("free", 7, 8)
  ] };
  it("moves within one layout and into another, refusing a move into itself", () => {
    expect((node(reorderInto(tree, ["a"], "row", 2)!, "row") as FrameNode).children.map(child => child.id)).toEqual(["b", "c", "a"]);
    const moved = reorderInto(tree, ["c", "a"], "col", 0)!;
    expect((node(moved, "col") as FrameNode).children.map(child => child.id)).toEqual(["a", "c", "d"]);
    // A free node dragged into a flow loses its x/y.
    expect(node(reorderInto(tree, ["free"], "col", 1)!, "free")).not.toHaveProperty("x");
    expect(reorderInto(tree, ["a"], "row", 0)).toBeUndefined();
    expect(reorderInto(tree, ["row"], "row", 0)).toBeUndefined();
  });
  it("finds the place and its line along the row, line by line when wrapped", () => {
    const boxes = [{ x: 0, y: 0, width: 40, height: 20 }, { x: 50, y: 0, width: 40, height: 20 }, { x: 0, y: 30, width: 40, height: 20 }];
    expect(insertionIndex(boxes, { x: 10, y: 10 }, "row")).toBe(0);
    expect(insertionIndex(boxes, { x: 30, y: 10 }, "row")).toBe(1);
    expect(insertionIndex(boxes, { x: 80, y: 10 }, "row")).toBe(2);
    expect(insertionIndex(boxes, { x: 30, y: 40 }, "row")).toBe(3);
    const column = [{ x: 0, y: 0, width: 40, height: 20 }, { x: 0, y: 30, width: 40, height: 20 }];
    expect(insertionIndex(column, { x: 10, y: 22 }, "column")).toBe(1);
    expect(insertionLine(boxes, 1, "row", { x: 0, y: 0, width: 100, height: 60 })).toEqual({ x: 45, y: 0, width: 0, height: 20 });
    expect(insertionLine(boxes, 3, "row", { x: 0, y: 0, width: 100, height: 60 })).toEqual({ x: 42, y: 30, width: 0, height: 20 });
  });
});

describe("padding and the alignment grid", () => {
  it("keeps four sides and saves equal sides as one value", () => {
    expect(paddingSides(8)).toEqual([8, 8, 8, 8]);
    expect(paddingSides(undefined)).toEqual([0, 0, 0, 0]);
    expect(packPadding([4, 4, 4, 4])).toBe(4);
    expect(packPadding([0, 0, 0, 0])).toBeUndefined();
    expect(packPadding([1, 2, 1, 2])).toEqual([1, 2, 1, 2]);
  });
  it("maps the 3×3 grid onto justify and align, swapped for a column, keeping space-between", () => {
    expect(alignTo({ display: "flex" }, 2, 1)).toEqual({ justifyContent: "flex-end", alignItems: "center" });
    expect(alignTo({ display: "flex", flexDirection: "column" }, 2, 1)).toEqual({ justifyContent: "center", alignItems: "flex-end" });
    expect(alignTo({ display: "flex", justifyContent: "space-between" }, 0, 2)).toEqual({ justifyContent: "space-between", alignItems: "flex-end" });
    expect(alignmentCell({ display: "flex", flexDirection: "column", justifyContent: "flex-end", alignItems: "center" })).toEqual({ column: 1, row: 2 });
  });
});
