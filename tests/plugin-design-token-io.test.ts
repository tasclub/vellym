import { describe, expect, it } from "vitest";
import { applyImport, checkImport, tokensCss } from "../packages/plugin-design/src/export/tokens.js";
import { colorFromHex, newResolver, setModeValue, setToken } from "../packages/plugin-design/src/tokens/edit.js";

const color = (hex: string) => ({ $type: "color", $value: colorFromHex(hex) });
let current = setToken({}, "color.brand", color("#3366cc"));
current = setToken(current, "color.text", color("#222222"));

describe("importing DTCG tokens", () => {
  const incoming = { color: { brand: color("#ff0000"), text: color("#222222"), link: { $type: "color", $value: "{color.brand}" } },
    space: { gap: { $type: "dimension", $value: { value: 8, unit: "px" } } } };
  it("compares each token: new ones are added, changed ones replaced, the same ones skipped", () => {
    const check = checkImport(JSON.stringify(incoming), current);
    if (!check.ok) throw new Error(check.reasons.join());
    expect(check.rows.map(row => [row.path, row.status, row.choice])).toEqual([
      ["color.brand", "different", "replace"], ["color.text", "same", "skip"], ["color.link", "new", "add"], ["space.gap", "new", "add"]]);
    const all = applyImport(current, check.document, check.rows);
    expect(all).toMatchObject({ color: { brand: color("#ff0000"), link: { $value: "{color.brand}" } }, space: { gap: { $value: { value: 8 } } } });
    // Skip a change and an addition: those stay as they were (or absent).
    const some = applyImport(current, check.document, check.rows.map(row =>
      row.path === "color.brand" || row.path === "space.gap" ? { ...row, choice: "skip" } : row));
    expect(some).toMatchObject({ color: { brand: color("#3366cc") } });
    expect(some).not.toHaveProperty("space");
  });
  it("refuses files that are not JSON, have no tokens, or have invalid values", () => {
    expect(checkImport("{ nope", current)).toMatchObject({ ok: false });
    expect(checkImport("[]", current)).toMatchObject({ ok: false });
    expect(checkImport("{}", current)).toMatchObject({ ok: false, reasons: ["The file has no tokens."] });
    const broken = checkImport(JSON.stringify({ color: { bad: { $type: "color", $value: 42 } } }), current);
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.reasons[0]).toContain("color.bad");
  });
});

describe("CSS variables", () => {
  it("write :root, and each mode's differences under [data-<axis>=…]", () => {
    expect(tokensCss(current, undefined, [])).toBe(":root {\n  --color-brand: color(srgb 0.2 0.4 0.8 / 1);\n  --color-text: color(srgb 0.133 0.133 0.133 / 1);\n}");
    const resolver = setModeValue(newResolver("app.tokens.json", "theme", ["light", "dark"]), "theme", "dark", "color.brand", color("#000000"))!;
    const files = [{ relativePath: "design/app.tokens.json", hash: "h", value: current }];
    const css = tokensCss(current, resolver, files as never, "design/app.resolver.json");
    expect(css).toContain(":root {\n  --color-brand: color(srgb 0.2 0.4 0.8 / 1);");
    expect(css).toContain('[data-theme="dark"] {\n  --color-brand: color(srgb 0 0 0 / 1);\n}');
    expect(css).not.toContain('[data-theme="light"]');
  });
});
