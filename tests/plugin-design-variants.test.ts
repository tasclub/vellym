import { describe, expect, it } from "vitest";
import type { DesignComponentSpec, DesignNode, FrameNode, InstanceNode } from "../packages/plugin-design/src/model/types.js";
import { pickVariant } from "../packages/plugin-design/src/render/resolve.js";
import {
  addAxis, addOption, addProperty, detach, duplicateVariant, instanceChoice, removeProperty, removeVariant, setVariantValue
} from "../packages/plugin-design/src/edit/components.js";
import { validateDesign } from "../packages/plugin-design/src/model/validate.js";

const root: DesignNode = { id: "root", type: "frame", width: 80, height: 30, children: [{ id: "label", type: "text", text: "Go" }] };

describe("variants", () => {
  it("turn a one-root component into a set, add values, duplicate and set a variant's values", () => {
    const set = addAxis({ root }, "size", "medium")!;
    expect(set).toEqual({ properties: { size: { type: "variant", options: ["medium"], default: "medium" } },
      variants: [{ id: "medium", values: { size: "medium" }, root }] });
    expect(addAxis(set, "size", "x")).toBeUndefined();
    const both = addAxis(set, "state", "default")!;
    expect(both.variants![0]!.values).toEqual({ size: "medium", state: "default" });
    const copy = duplicateVariant(both, "medium")!;
    expect(copy.id).toBe("medium-2-default");
    expect(copy.shape.variants!.map(variant => variant.values.size)).toEqual(["medium", "medium-2"]);
    // The copy keeps the node ids (overrides follow a variant switch), and the file stays valid.
    expect(copy.shape.variants![1]!.root).toEqual(copy.shape.variants![0]!.root);
    const record = { kind: "DesignComponent", name: "button", relativePath: "design/+components/button.yaml", spec: { canvas: "c", ...copy.shape } };
    expect(validateDesign({ records: kind => (kind === "DesignComponent" ? [record] : []) as never }).map(item => item.code)).not.toContain("DESIGN_NODE_ID_DUPLICATE");
    expect((copy.shape.properties!.size as { options: string[] }).options).toEqual(["medium", "medium-2"]);
    const small = setVariantValue(copy.shape, copy.id, "size", "small")!;
    expect(small.variants![1]!.values.size).toBe("small");
    // The duplicate's stand-in value goes once no variant uses it.
    expect((small.properties!.size as { options: string[] }).options).toEqual(["medium", "small"]);
    expect(addOption(small, "size", "small")).toBeUndefined();
    expect(removeVariant(small, copy.id)!.variants).toHaveLength(1);
    expect(removeVariant(removeVariant(small, copy.id)!, "medium-default")).toBeUndefined();
  });
  it("show the default variant (not the nearest) for a missing combination", () => {
    const spec: DesignComponentSpec = { canvas: "app", properties: {
      size: { type: "variant", options: ["s", "m"], default: "m" }, tone: { type: "variant", options: ["a", "b"], default: "a" } },
    variants: [
      { id: "s-b", values: { size: "s", tone: "b" }, root: { ...root, id: "sb" } },
      { id: "m-a", values: { size: "m", tone: "a" }, root: { ...root, id: "ma" } }] };
    expect(pickVariant(spec, { size: "s", tone: "b" })).toMatchObject({ id: "s-b", exact: true });
    expect(pickVariant(spec, { size: "s", tone: "a" })).toMatchObject({ id: "m-a", exact: false });
  });
});

describe("properties", () => {
  it("are added, removed, and only non-default picks are kept on an instance", () => {
    const spec = addProperty(addProperty({ root }, "label", "text", "Go")!, "icon", "boolean", true)!;
    expect(spec.properties).toEqual({ label: { type: "text", default: "Go" }, icon: { type: "boolean", default: true } });
    expect(removeProperty(spec, "icon")!.properties).toEqual({ label: { type: "text", default: "Go" } });
    const component = { canvas: "app", ...spec } as DesignComponentSpec;
    const instance: InstanceNode = { id: "i", type: "instance", component: "c" };
    expect(instanceChoice(component, instance, "label", "Start")).toEqual({ properties: { label: "Start" } });
    expect(instanceChoice(component, { ...instance, properties: { label: "Start" } }, "label", "Go")).toEqual({ properties: undefined });
  });
});

describe("detaching", () => {
  it("writes the variant, properties and overrides into a plain tree; nested instances keep theirs", () => {
    const button: DesignComponentSpec = { canvas: "app", properties: {
      size: { type: "variant", options: ["s", "m"], default: "m" }, label: { type: "text", default: "Go" }, icon: { type: "boolean", default: true } },
    variants: [
      { id: "m", values: { size: "m" }, root: { id: "root", type: "frame", width: 80, children: [
        { id: "label", type: "text", text: "Go", bind: { text: "label" } },
        { id: "dot", type: "instance", component: "dot", bind: { visible: "icon" } }] } },
      { id: "s", values: { size: "s" }, root: { id: "root", type: "frame", width: 40, children: [] } }] };
    const board: DesignNode = { id: "root", type: "frame", children: [
      { id: "label", type: "rectangle" },
      { id: "b", type: "instance", component: "button", x: 5, y: 6, properties: { label: "Start", icon: false },
        overrides: { label: { opacity: 0.5 }, "dot/glyph": { fills: [{ color: "#f00" }] } } }] };
    const after = detach(board, "b", { button, dot: { canvas: "app", root: { id: "g", type: "ellipse" } } }) as FrameNode;
    const b = after.children[1] as FrameNode;
    expect(b).toMatchObject({ id: "b", type: "frame", x: 5, y: 6, width: 80 });
    // "label" is taken on the board: the detached text gets a fresh id.
    expect(b.children[0]).toEqual({ id: "label-1", type: "text", text: "Start", opacity: 0.5 });
    expect(b.children[1]).toEqual({ id: "dot", type: "instance", component: "dot", visible: false, overrides: { glyph: { fills: [{ color: "#f00" }] } } });
  });
});
