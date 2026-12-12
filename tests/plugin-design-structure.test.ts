import { describe, expect, it } from "vitest";
import type { DesignNode, FrameNode } from "../packages/plugin-design/src/model/types.js";
import { booleanOf, frameAround, group, maskWith, ungroup, unmask } from "../packages/plugin-design/src/edit/structure-ops.js";

const rect = (id: string, x: number, y: number, fills = [{ color: "#000" }]): DesignNode => ({ id, type: "rectangle", x, y, width: 20, height: 10, fills });
const root: DesignNode = { id: "root", type: "frame", children: [rect("a", 10, 10, [{ color: "#f00" }]), rect("b", 40, 30), rect("c", 0, 0)] };
const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {
  a: { x: 10, y: 10, width: 20, height: 10 }, b: { x: 40, y: 30, width: 20, height: 10 }, c: { x: 0, y: 0, width: 20, height: 10 } };
const measure = (id: string) => boxes[id];
const kids = (node: DesignNode) => (node as FrameNode).children;

describe("structure", () => {
  it("groups at the top-most place with children relative to the group, and ungroups back", () => {
    const made = group(root, ["b", "a"], measure)!;
    expect(kids(made.root).map(child => child.id)).toEqual(["group-1", "c"]);
    expect(kids(made.root)[0]).toMatchObject({ type: "group", x: 10, y: 10, width: 50, height: 30,
      children: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 30, y: 20 }] });
    const back = ungroup(made.root, "group-1")!;
    expect(back.ids).toEqual(["a", "b"]);
    expect(kids(back.root)).toEqual([rect("a", 10, 10, [{ color: "#f00" }]), rect("b", 40, 30), rect("c", 0, 0)]);
    expect(group(root, ["a", "missing/x"], measure)).toBeUndefined();
  });
  it("frames, booleans (the bottom shape's look) and masks", () => {
    expect(kids(frameAround(root, ["a"], measure)!.root)[0]).toMatchObject({ id: "frame-1", type: "frame", x: 10, y: 10 });
    const bool = kids(booleanOf(root, ["a", "b"], "subtract", measure)!.root)[0]!;
    expect(bool).toMatchObject({ id: "boolean-1", type: "boolean", operation: "subtract", fills: [{ color: "#f00" }] });
    expect(booleanOf(root, ["a"], "union", measure)).toBeUndefined();
    const masked = maskWith(root, ["a", "b"], measure)!;
    const wrapper = kids(masked.root)[0]!;
    expect(kids(wrapper).map(child => [child.id, child.mask])).toEqual([["a", true], ["b", undefined]]);
    expect(kids(kids(unmask(masked.root, "a"))[0]!)[0]!.mask).toBeUndefined();
  });
});
