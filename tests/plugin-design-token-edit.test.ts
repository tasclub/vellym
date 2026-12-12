import { describe, expect, it } from "vitest";
import { resolveResolver } from "../packages/plugin-design/src/tokens/resolver.js";
import {
  addContext, colorFromHex, countAlias, getToken, hexFromColor, modesOf, modeValue, newResolver, removeToken, renameInResolver,
  checkValue, renameToken, replaceAlias, setModeValue, setToken, textOf, validPath, valueOf
} from "../packages/plugin-design/src/tokens/edit.js";

describe("token documents", () => {
  it("set, rename (aliases follow) and remove tokens; empty groups go", () => {
    let doc = setToken({}, "color.brand", { $type: "color", $value: colorFromHex("#3366cc") });
    doc = setToken(doc, "color.link", { $type: "color", $value: "{color.brand}", $description: "Links" });
    expect(getToken(doc, "color.brand")).toEqual({ $type: "color", $value: { colorSpace: "srgb", components: [0.2, 0.4, 0.8], hex: "#3366cc" } });
    doc = setToken(doc, "color.link", { $description: undefined });
    expect(getToken(doc, "color.link")).toEqual({ $type: "color", $value: "{color.brand}" });
    const renamed = renameToken(doc, "color.brand", "brand.primary")!;
    expect(getToken(renamed, "brand.primary")).toBeDefined();
    expect(getToken(renamed, "color.link")!.$value).toBe("{brand.primary}");
    expect(renameToken(doc, "color.brand", "color.link")).toBeUndefined();
    expect(removeToken(removeToken(renamed, "color.link"), "brand.primary")).toEqual({});
  });
  it("count and replace references anywhere, convert values by type, and check names", () => {
    const node = { fills: [{ color: "{color.brand}" }], strokes: [{ color: "{color.brand}" }], gap: "{space.gap}" };
    expect(countAlias(node, "color.brand")).toBe(2);
    expect(replaceAlias(node, "color.brand", "#fff")).toEqual({ fills: [{ color: "#fff" }], strokes: [{ color: "#fff" }], gap: "{space.gap}" });
    expect(valueOf("dimension", "16", "rem")).toEqual({ value: 16, unit: "rem" });
    expect(valueOf("color", "red")).toBeUndefined();
    expect(textOf("color", colorFromHex("#AABBCC"))).toBe("#aabbcc");
    expect(hexFromColor({ colorSpace: "srgb", components: [1, 0, 0] })).toBe("#ff0000");
    expect(["color.brand", "a", "a..b", "{a}", "$x", "a.$b"].map(validPath)).toEqual([true, true, false, false, false, false]);
  });
});

describe("modes (a Resolver over the token file)", () => {
  it("resolve each mode's own values over the base, and rename with the token", () => {
    const base = setToken({}, "color.bg", { $type: "color", $value: colorFromHex("#ffffff") });
    let resolver = newResolver("app.tokens.json", "theme", ["light", "dark"]);
    resolver = addContext(resolver, "theme", "contrast")!;
    expect(modesOf(resolver)).toEqual([{ modifier: "theme", contexts: ["light", "dark", "contrast"], default: "light" }]);
    resolver = setModeValue(resolver, "theme", "dark", "color.bg", { $type: "color", $value: colorFromHex("#000000") })!;
    expect(modeValue(resolver, "theme", "dark", "color.bg")!.$value).toMatchObject({ hex: "#000000" });
    const files = [{ relativePath: "design/app.tokens.json", value: base, hash: "h" }];
    const value = (input: Record<string, string>) => resolveResolver(resolver, files as never, input, "design/app.resolver.json")
      .tokens.find(token => token.path === "color.bg")?.value;
    expect(value({ theme: "light" })).toMatchObject({ hex: "#ffffff" });
    expect(value({ theme: "dark" })).toMatchObject({ hex: "#000000" });
    const renamed = renameInResolver(resolver, "color.bg", "color.surface");
    expect(modeValue(renamed, "theme", "dark", "color.surface")).toBeDefined();
    expect(setModeValue(resolver, "theme", "dark", "color.bg", undefined)!.modifiers).toMatchObject({ theme: { contexts: { dark: [{}] } } });
  });
});

describe("typed token values", () => {
  it("reads each type's forms, and says why when a value does not fit", () => {
    expect(checkValue("color", "#fbfaf7")).toEqual({ value: { colorSpace: "srgb", components: [0.984, 0.98, 0.969], hex: "#fbfaf7" } });
    expect(checkValue("color", "#fff")).toEqual({ value: { colorSpace: "srgb", components: [1, 1, 1], hex: "#ffffff" } });
    expect(checkValue("color", "oklch(0.45 0.062 252)")).toEqual({ value: { colorSpace: "oklch", components: [0.45, 0.062, 252] } });
    expect(checkValue("color", "oklch(45% 0.062 252)")).toEqual({ value: { colorSpace: "oklch", components: [0.45, 0.062, 252] } });
    expect(checkValue("color", "oklch(1.5 0 0)")).toEqual({ error: "tokenValueColor" });
    expect(checkValue("color", "red")).toEqual({ error: "tokenValueColor" });
    expect(checkValue("dimension", "16")).toEqual({ value: { value: 16, unit: "px" } });
    expect(checkValue("dimension", "16px")).toEqual({ value: { value: 16, unit: "px" } });
    expect(checkValue("dimension", "1.5rem")).toEqual({ value: { value: 1.5, unit: "rem" } });
    expect(checkValue("dimension", "16", "rem")).toEqual({ value: { value: 16, unit: "rem" } });
    expect(checkValue("dimension", "16em")).toEqual({ error: "tokenValueDimension" });
    expect(checkValue("number", "1.95")).toEqual({ value: 1.95 });
    expect(checkValue("number", "1.95x")).toEqual({ error: "tokenValueNumber" });
    expect(checkValue("fontFamily", "Hiragino Mincho ProN, \"Yu Mincho\", serif")).toEqual({ value: ["Hiragino Mincho ProN", "Yu Mincho", "serif"] });
    expect(checkValue("fontFamily", "Inter")).toEqual({ value: "Inter" });
    expect(checkValue("fontFamily", " , ")).toEqual({ error: "tokenValueFontFamily" });
    expect(checkValue("fontWeight", "700")).toEqual({ value: 700 });
    expect(checkValue("fontWeight", "Bold")).toEqual({ value: "bold" });
    expect(checkValue("fontWeight", "1200")).toEqual({ error: "tokenValueFontWeight" });
  });
  it("shows OKLCH colours and font lists as they are typed", () => {
    expect(textOf("color", { colorSpace: "oklch", components: [0.45, 0.062, 252] })).toBe("oklch(0.45 0.062 252)");
    expect(textOf("color", { colorSpace: "srgb", components: [1, 1, 1], hex: "#ffffff" })).toBe("#ffffff");
    expect(textOf("fontFamily", ["Georgia", "serif"])).toBe("Georgia, serif");
  });
});
