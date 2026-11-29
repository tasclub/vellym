import { describe, expect, it } from "vitest";
import type { DesignNode, FrameNode } from "../packages/plugin-design/src/model/types.js";
import { followConstraints, resizeNodes } from "../packages/plugin-design/src/edit/transform.js";

const rect = (id: string, x: number, y: number, width: number, height: number, constraints?: DesignNode["constraints"]): DesignNode =>
  ({ id, type: "rectangle", x, y, width, height, ...(constraints ? { constraints } : {}) });
const card: FrameNode = { id: "card", type: "frame", x: 20, y: 20, width: 300, height: 200, children: [
  rect("a", 10, 10, 40, 30),
  rect("b", 250, 160, 40, 30, { horizontal: "right", vertical: "bottom" }),
  rect("c", 130, 85, 40, 30, { horizontal: "center", vertical: "center" }),
  rect("d", 10, 50, 280, 20, { horizontal: "leftRight", vertical: "topBottom" }),
  rect("e", 60, 100, 60, 40, { horizontal: "scale", vertical: "scale" }),
  { id: "inner", type: "frame", x: 0, y: 0, width: 100, height: 100, constraints: { horizontal: "leftRight" },
    children: [rect("f", 80, 0, 10, 10, { horizontal: "right" })] }
] };

describe("children following their constraints", () => {
  it("moves, stretches or scales each child by the parent's change, and passes it into free frames", () => {
    const after = followConstraints(card, { width: 300, height: 200 }, { width: 400, height: 250 })!;
    const by = (id: string) => after.find(child => child.id === id)!;
    expect(by("a")).toBe(card.children[0]);
    expect(by("b")).toMatchObject({ x: 350, y: 210 });
    expect(by("c")).toMatchObject({ x: 180, y: 110 });
    expect(by("d")).toMatchObject({ x: 10, y: 50, width: 380, height: 70 });
    expect(by("e")).toMatchObject({ x: 80, y: 125, width: 80, height: 50 });
    expect(by("inner")).toMatchObject({ width: 200 });
    expect((by("inner") as FrameNode).children[0]).toMatchObject({ x: 180 });
  });
  it("leaves auto layout frames, groups and an unchanged size alone", () => {
    expect(followConstraints(card, { width: 300, height: 200 }, { width: 300, height: 200 })).toBeUndefined();
    expect(followConstraints({ ...card, layout: { display: "flex" } }, { width: 300, height: 200 }, { width: 400, height: 200 })).toBeUndefined();
    expect(followConstraints({ id: "g", type: "group", children: card.children }, { width: 1, height: 1 }, { width: 2, height: 2 })).toBeUndefined();
  });
  it("follows during a handle resize unless constraints are turned off", () => {
    const root: DesignNode = { id: "root", type: "frame", width: 600, height: 400, children: [card] };
    const box = new Map([["card", { cx: 170, cy: 120, width: 300, height: 200, rotation: 0 }]]);
    const followed = resizeNodes(root, box, "se", 100, 50, { keepRatio: false, fromCenter: false }) as FrameNode;
    expect((followed.children[0] as FrameNode).children[1]).toMatchObject({ x: 350, y: 210 });
    const kept = resizeNodes(root, box, "se", 100, 50, { keepRatio: false, fromCenter: false, constrain: false }) as FrameNode;
    expect((kept.children[0] as FrameNode)).toMatchObject({ width: 400, height: 250 });
    expect((kept.children[0] as FrameNode).children[1]).toMatchObject({ x: 250, y: 160 });
  });
});
