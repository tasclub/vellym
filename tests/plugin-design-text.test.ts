import { describe, expect, it } from "vitest";
import type { TextNode } from "../packages/plugin-design/src/model/types.js";
import { newText, normalizeSpans, styleRange, styleWhole, textOf, withSpans } from "../packages/plugin-design/src/tools/text-tool.js";
import { nodeCss } from "../packages/plugin-design/src/render/css.js";
import { familiesOf, missingFamily } from "../packages/plugin-design/src/render/font-families.js";
import type { ResolveContext } from "../packages/plugin-design/src/render/resolve.js";

const plain: TextNode = { id: "t", type: "text", text: "こんにちは世界", fontSize: 16 };

describe("runs", () => {
  it("splits a range into its own run and merges back when styles match", () => {
    const bold = styleRange(plain, 5, 7, { fontWeight: 700 });
    expect(bold).toEqual({ id: "t", type: "text", fontSize: 16, spans: [{ text: "こんにちは" }, { text: "世界", fontWeight: 700 }] });
    expect(textOf(bold)).toBe("こんにちは世界");
    // Removing the style again goes back to plain text.
    expect(styleRange(bold, 0, 7, { fontWeight: undefined })).toEqual(plain);
    const middle = styleRange(plain, 2, 4, { fontSize: 24 });
    expect(middle.spans!.map(span => span.text)).toEqual(["こん", "にち", "は世界"]);
  });
  it("sets whole-text styles on the node and clears them from runs", () => {
    const mixed = styleRange(plain, 0, 2, { fontSize: 30 });
    expect(styleWhole(mixed, { fontSize: 12 })).toEqual({ id: "t", type: "text", fontSize: 12, text: "こんにちは世界" });
    expect(styleWhole(plain, { textAlign: "center" })).toMatchObject({ textAlign: "center", text: "こんにちは世界" });
  });
  it("drops empty runs and writes one unstyled run as text", () => {
    expect(normalizeSpans([{ text: "" }, { text: "a" }, { text: "b" }, { text: "c", fontWeight: 700 }]))
      .toEqual([{ text: "ab" }, { text: "c", fontWeight: 700 }]);
    expect(withSpans({ id: "t", type: "text", spans: [{ text: "x" }] }, [{ text: "x" }, { text: "y" }])).toEqual({ id: "t", type: "text", text: "xy" });
  });
  it("creates growing text on click and fixed-width text on drag", () => {
    expect(newText("text-1", { x: 10, y: 20, width: 0, height: 0 }, false, true)).toMatchObject({ autoResize: "widthAndHeight", x: 10, y: 20, text: "" });
    expect(newText("text-1", { x: 10, y: 20, width: 150, height: 40 }, true, true)).toMatchObject({ autoResize: "height", width: 150 });
  });
});


describe("text tokens", () => {
  const ctx: ResolveContext = {
    tokens: { "leading.body": 1.95, "leading.fixed": "24px", "font.heading": "\"Hiragino Mincho ProN\", serif", "font.brand": "\"Brand Sans\", sans-serif" },
    tokenTypes: { "leading.body": "number", "leading.fixed": "dimension", "font.heading": "fontFamily", "font.brand": "fontFamily" },
    styles: { heading: { fontFamily: "{font.brand}" } }
  };
  const text = (extra: Partial<TextNode>): TextNode => ({ id: "t", type: "text", text: "a", ...extra }) as TextNode;
  const lineHeight = (value: TextNode["lineHeight"]) => nodeCss(text({ lineHeight: value }), undefined, ctx).declarations.lineHeight;
  it("draws a number token line height as a ratio, a dimension token and a typed number as lengths", () => {
    expect(lineHeight("{leading.body}")).toBe("1.95");
    expect(lineHeight("{leading.fixed}")).toBe("24px");
    expect(lineHeight(24)).toBe("24px");
    expect(lineHeight("150%")).toBe("150%");
    expect(lineHeight("auto")).toBe("normal");
    // The code view keeps the variable.
    expect(nodeCss(text({ lineHeight: "{leading.body}" }), undefined, { ...ctx, tokenMode: "variable" }).declarations.lineHeight)
      .toBe("var(--leading-body)");
  });
  it("names a font-family value's families after tokens", () => {
    expect(familiesOf("{font.heading}", ctx)).toEqual(["Hiragino Mincho ProN", "serif"]);
    expect(familiesOf("Noto Sans JP", ctx)).toEqual(["Noto Sans JP"]);
    expect(familiesOf(undefined, ctx)).toEqual([]);
  });
  it("finds a missing font family through tokens, runs and shared styles", () => {
    const missing = new Set(["Brand Sans"]);
    expect(missingFamily(text({ fontFamily: "{font.brand}" }), ctx, missing)).toBe("Brand Sans");
    expect(missingFamily(text({ styles: ["heading"] }), ctx, missing)).toBe("Brand Sans");
    expect(missingFamily(text({ spans: [{ text: "a", fontFamily: "Brand Sans" }] }), ctx, missing)).toBe("Brand Sans");
    expect(missingFamily(text({ fontFamily: "{font.heading}" }), ctx, missing)).toBeUndefined();
    expect(missingFamily({ id: "r", type: "rectangle" }, ctx, missing)).toBeUndefined();
  });
});
