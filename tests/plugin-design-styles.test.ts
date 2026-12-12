import { describe, expect, it } from "vitest";
import type { DesignNode, FrameNode } from "../packages/plugin-design/src/model/types.js";
import { absorb, extractStyle, freshStyleName, inlineInTree, renameInTree, styleUsage } from "../packages/plugin-design/src/edit/styles.js";

const card: DesignNode = { id: "card", type: "frame", x: 4, width: 100, fills: [{ color: "#f00" }], radius: 8, padding: 12,
  layout: { display: "flex", gap: 8, flexDirection: "column" }, children: [
    { id: "t", type: "text", text: "Hi", fontSize: 14, styles: ["body"] }] };

describe("shared styles", () => {
  it("take only appearance from a node, which keeps its place and structure", () => {
    const { style, rest } = extractStyle(card);
    expect(style).toEqual({ fills: [{ color: "#f00" }], radius: 8, padding: 12, layout: { gap: 8 } });
    expect(rest).toMatchObject({ id: "card", x: 4, width: 100, layout: { display: "flex", flexDirection: "column" } });
    expect(rest).not.toHaveProperty("fills");
    expect((rest as FrameNode).layout).not.toHaveProperty("gap");
  });
  it("absorb a node's own values into a style (the node's win)", () => {
    const merged = absorb({ fills: [{ color: "#000" }], opacity: 0.5, layout: { alignItems: "center" } }, { id: "n", type: "frame", children: [], fills: [{ color: "#fff" }], layout: { gap: 2 } });
    expect(merged.style).toEqual({ fills: [{ color: "#fff" }], opacity: 0.5, layout: { alignItems: "center", gap: 2 } });
    expect(merged.rest).not.toHaveProperty("fills");
  });
  it("rename and count references, and a deleted style leaves its look on its users", () => {
    expect(styleUsage([card], "body")).toBe(1);
    const renamed = renameInTree(card, "body", "text-m") as FrameNode;
    expect(renamed.children[0]!.styles).toEqual(["text-m"]);
    const inlined = inlineInTree(card, "body", { fontSize: 20, fills: [{ color: "#333" }], padding: 4 }) as FrameNode;
    // The node's own fontSize wins; padding is not written into a text.
    expect(inlined.children[0]).toEqual({ id: "t", type: "text", text: "Hi", fontSize: 14, fills: [{ color: "#333" }] });
    expect(inlineInTree(card, "other", {})).toBe(card);
    expect(freshStyleName("brand", new Set(["brand", "brand-2"]))).toBe("brand-3");
  });
});
