import { describe, expect, it } from "vitest";
import type { DesignComponentSpec, DesignNode, FrameNode, InstanceNode } from "../packages/plugin-design/src/model/types.js";
import { resolveNode } from "../packages/plugin-design/src/render/resolve.js";
import { children } from "../packages/plugin-design/src/edit/selection.js";
import { movable } from "../packages/plugin-design/src/edit/transform.js";
import {
  componentFrom, countInstances, indexWithInstances, newInstance, replaceWithInstance, resetOverrides, writeOverride
} from "../packages/plugin-design/src/edit/components.js";

const card: DesignComponentSpec = { canvas: "app", root: { id: "root", type: "frame", width: 100, height: 40, children: [
  { id: "row", type: "frame", children: [{ id: "title", type: "text", text: "Hi" }] },
  { id: "icon", type: "instance", component: "dot" }
] } };
const dot: DesignComponentSpec = { canvas: "app", root: { id: "dot-root", type: "frame", children: [{ id: "glyph", type: "ellipse", width: 4, height: 4 }] } };
const ctx = { components: { card, dot } };
const board: DesignNode = { id: "root", type: "frame", children: [
  { id: "a", type: "instance", component: "card", x: 10, y: 10, overrides: { "row/title": { text: "Hello" } } },
  { id: "b", type: "rectangle", x: 0, y: 0, width: 5, height: 5 }
] };
const instance = (root: DesignNode, id: string) => (root as FrameNode).children.find(child => child.id === id) as InstanceNode;

describe("nodes inside instances", () => {
  it("are drawn and indexed as <instance>/<override path>, nested instances included", () => {
    const resolved = resolveNode(board, ctx, { instancePaths: true }) as FrameNode;
    const a = resolved.children[0] as FrameNode;
    expect(a.id).toBe("a");
    expect((a.children[0] as FrameNode).children[0]).toMatchObject({ id: "a/row/title", text: "Hello" });
    expect((a.children[1] as FrameNode).children[0]!.id).toBe("a/icon/glyph");
    // Without the option, ids stay component-local (as stored).
    expect(((resolveNode(board, ctx) as FrameNode).children[0] as FrameNode).children[0]!.id).toBe("row");
    const index = indexWithInstances(board, ctx);
    expect(index.get("a/row/title")).toMatchObject({ parentId: "a/row", depth: 3 });
    expect(index.get("a/icon/glyph")?.parentId).toBe("a/icon");
    expect(children(index, ["a"])).toEqual(["a/row", "a/icon"]);
    expect(movable(index, ["a/row"])).toEqual([]);
  });
  it("write their look into the instance's overrides, and put them back", () => {
    let root = writeOverride(board, "a/row/title", { opacity: 0.5, x: 99 } as Partial<DesignNode>);
    expect(instance(root, "a").overrides).toEqual({ "row/title": { text: "Hello", opacity: 0.5 } });
    root = writeOverride(root, "a/icon/glyph", { fills: [{ color: "#f00" }] });
    root = writeOverride(root, "a/row/title", { spans: [{ text: "A" }, { text: "B", fontWeight: 700 }] } as Partial<DesignNode>);
    expect(instance(root, "a").overrides!["row/title"]).toEqual({ opacity: 0.5, spans: [{ text: "A" }, { text: "B", fontWeight: 700 }] });
    expect(writeOverride(root, "a/row/title", { x: 1 } as Partial<DesignNode>)).toBe(root);
    expect(instance(resetOverrides(root, "a", ["icon"]), "a").overrides).toEqual({ "row/title": expect.anything() });
    expect(instance(resetOverrides(root, "a"), "a").overrides).toBeUndefined();
    // Clearing the last key of an override removes the override.
    expect(instance(writeOverride(board, "a/row/title", { text: undefined } as Partial<DesignNode>), "a").overrides).toBeUndefined();
  });
});

describe("making components and instances", () => {
  it("makes one node the root (without its place) and leaves an instance with that place", () => {
    const made = componentFrom(board, ["b"], () => undefined)!;
    expect(made.component).toEqual({ id: "b", type: "rectangle", width: 5, height: 5 });
    expect(made.instance).toEqual({ id: "b", type: "instance", component: "", x: 0, y: 0 });
    const after = replaceWithInstance(board, made.parentId, ["b"], { ...made.instance, component: "box" });
    expect((after as FrameNode).children.map(child => [child.id, child.type])).toEqual([["a", "instance"], ["b", "instance"]]);
  });
  it("keeps hugging as the component's own shape; filling the parent stays with the instance", () => {
    const chip: DesignNode = { id: "root", type: "frame", layout: { display: "flex" }, children: [
      { id: "c", type: "frame", x: 4, y: 4, width: 60, height: 26, layout: { display: "flex" }, sizing: { width: "hug", height: "fill" }, children: [] }] };
    const made = componentFrom(chip, ["c"], () => undefined)!;
    expect(made.component).toMatchObject({ id: "c", sizing: { width: "hug" } });
    expect(made.instance).toEqual({ id: "c", type: "instance", component: "", x: 4, y: 4, sizing: { height: "fill" } });
    const hugging = componentFrom({ ...chip, children: [{ ...(chip as FrameNode).children[0]!, sizing: { width: "hug", height: "hug" } } as DesignNode] }, ["c"], () => undefined)!;
    expect(hugging.component).toMatchObject({ sizing: { width: "hug", height: "hug" } });
    expect(hugging.instance).not.toHaveProperty("sizing");
  });
  it("wraps several nodes in a frame at the box around them", () => {
    const tree: DesignNode = { id: "root", type: "frame", children: [
      { id: "p", type: "rectangle", x: 20, y: 30, width: 10, height: 10 }, { id: "q", type: "rectangle", x: 40, y: 35, width: 10, height: 20 }] };
    const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {
      p: { x: 20, y: 30, width: 10, height: 10 }, q: { x: 40, y: 35, width: 10, height: 20 } };
    const made = componentFrom(tree, ["q", "p"], id => boxes[id])!;
    expect(made.component).toMatchObject({ id: "root", type: "frame", width: 30, height: 25,
      children: [{ id: "p", x: 0, y: 0 }, { id: "q", x: 20, y: 5 }] });
    expect(made.instance).toMatchObject({ id: "instance-1", x: 20, y: 30 });
    expect(componentFrom(tree, ["p", "a/row"], id => boxes[id])).toBeUndefined();
  });
  it("counts instances, nested ones too, and names new instances freshly", () => {
    expect(countInstances([board, card.root!], "card")).toBe(1);
    expect(countInstances([board, card.root!], "dot")).toBe(1);
    expect(newInstance(indexWithInstances(board, ctx), "card", { x: 1.234, y: 2 })).toEqual({ id: "instance-1", type: "instance", component: "card", x: 1.23, y: 2 });
  });
});
