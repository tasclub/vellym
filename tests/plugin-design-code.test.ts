import { describe, expect, it } from "vitest";
import type { DesignNode } from "../packages/plugin-design/src/model/types.js";
import { cssName, cssText, nodeCss } from "../packages/plugin-design/src/render/css.js";
import { canvasCode, nodeCode, variableName } from "../packages/plugin-design/src/render/code.js";

const ctx = { tokens: { "color.brand": "#3366cc", "space.gap": "12px" }, styles: { card: { radius: 8, fills: [{ color: "#eeeeee" }] } } };

describe("code view", () => {
  it("shows the declarations the canvas draws with, tokens as variables and styles as classes", () => {
    const node: DesignNode = { id: "button", type: "rectangle", x: 10, y: 20, width: 120, height: 40, fills: [{ color: "{color.brand}" }], styles: ["card"], opacity: 0.5 };
    const code = nodeCode(node, { width: 400, height: 300 }, ctx);
    // The same function as the canvas, with tokens as var(): identical declarations.
    const drawn = nodeCss({ ...node, styles: undefined } as DesignNode, { width: 400, height: 300 }, { ...ctx, styles: undefined, tokenMode: "variable" });
    expect(code.css).toBe(cssText(drawn.declarations));
    expect(code.css).toContain("var(--color-brand)");
    expect(code.css).not.toContain("border-radius");
    expect(code.classes).toEqual(["card"]);
    expect(code.selector).toBe(".button");
  });
  it("says when a stroke is not CSS: dashed as border with a note, gradients as SVG", () => {
    const dashed = nodeCode({ id: "d", type: "rectangle", width: 10, height: 10, strokes: [{ color: "#000" }], strokeWidth: 2, strokeDash: [4, 2] }, undefined, {});
    expect(dashed.notes).toEqual(["dashed"]);
    expect(dashed.css).toContain("border: 2px dashed #000;");
    const gradient = nodeCode({ id: "g", type: "rectangle", width: 10, height: 10,
      strokes: [{ type: "linearGradient", angle: 90, stops: [{ position: 0, color: "#f00" }, { position: 1, color: "#00f" }] }] }, undefined, {});
    expect(gradient.notes).toEqual(["svgStroke"]);
    expect(gradient.svg).toMatch(/^<svg .*<linearGradient id="stroke-g-0".*<rect /);
  });
  it("writes the canvas CSS: token variables and one class per shared style", () => {
    expect(variableName("color.brand")).toBe("--color-brand");
    expect(cssName("WebkitBackgroundClip")).toBe("-webkit-background-clip");
    const css = canvasCode(ctx.tokens, ctx.styles, ctx);
    expect(css).toContain(":root {\n  --color-brand: #3366cc;\n  --space-gap: 12px;\n}");
    expect(css).toContain(".card {\n");
    expect(css).toContain("border-radius: 8px;");
    expect(css).not.toContain("box-sizing");
  });
});
