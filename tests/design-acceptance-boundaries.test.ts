import { describe, expect, it } from "vitest";
import type { DesignComponentSpec, DesignNode, FrameNode, InstanceNode } from "../packages/plugin-design/src/model/types.js";
import { booleanOf, ungroup } from "../packages/plugin-design/src/edit/structure-ops.js";
import { moveNodes } from "../packages/plugin-design/src/edit/transform.js";
import { resetOverrides } from "../packages/plugin-design/src/edit/components.js";
import { resolveNode } from "../packages/plugin-design/src/render/resolve.js";
import { applyImport, checkImport, tokensCss } from "../packages/plugin-design/src/export/tokens.js";
import { newResolver, setModeValue } from "../packages/plugin-design/src/tokens/edit.js";

// Complement A/C's interactive paths, not copies of individual helper tests.
describe("design acceptance composition boundaries", () => {
  it.each(["union", "subtract", "intersect", "exclude"] as const)(
    "A02/A03: %s wrapper and child selected together move only once and unwrap in world coordinates", operation => {
      const a: DesignNode = { id: "a", type: "rectangle", x: -20, y: 10, width: 40, height: 30 };
      const b: DesignNode = { id: "b", type: "ellipse", x: 10, y: 20, width: 20, height: 20 };
      const root: FrameNode = { id: "root", type: "frame", children: [a, b] };
      const boxes = { a: { x: -20, y: 10, width: 40, height: 30 }, b: { x: 10, y: 20, width: 20, height: 20 } };
      const made = booleanOf(root, ["b", "a"], operation, id => boxes[id as keyof typeof boxes])!;
      const moved = moveNodes(made.root, [made.id, "b"], -5, 10);
      const wrapper = (moved as FrameNode).children[0]!;
      expect(wrapper).toMatchObject({ type: "boolean", operation, x: -25, y: 20,
        children: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 30, y: 10 }] });
      expect((ungroup(moved, made.id)!.root as FrameNode).children).toEqual([
        { ...a, x: -25, y: 20 }, { ...b, x: 5, y: 30 }
      ]);
      expect(root.children).toEqual([a, b]);
    }
  );

  it("C01: missing variant fallback still applies text overrides, and resetting reveals the bound property", () => {
    const shape = (width: number): FrameNode => ({ id: "root", type: "frame", width, children: [
      { id: "label", type: "text", text: "source", bind: { text: "label" } }
    ] });
    const component: DesignComponentSpec = { canvas: "canvas", properties: {
      size: { type: "variant", options: ["small", "large"], default: "large" },
      tone: { type: "variant", options: ["light", "dark"], default: "light" },
      label: { type: "text", default: "既定" }
    }, variants: [
      { id: "small-dark", values: { size: "small", tone: "dark" }, root: shape(40) },
      { id: "large-light", values: { size: "large", tone: "light" }, root: shape(100) }
    ] };
    const instance: InstanceNode = { id: "i", type: "instance", component: "button",
      variant: { size: "small", tone: "light" }, properties: { label: "購入" },
      overrides: { label: { text: "上書き" } } };
    const board: FrameNode = { id: "board", type: "frame", children: [instance] };
    const diagnostics: unknown[] = [];
    const resolve = (root: DesignNode) => (resolveNode(root, {
      components: { button: component }, onDiagnostic: diagnostic => diagnostics.push(diagnostic)
    }, { instancePaths: true }) as FrameNode).children[0] as FrameNode;
    expect(resolve(board)).toMatchObject({ width: 100, children: [{ id: "i/label", text: "上書き" }] });
    expect(resolve(resetOverrides(board, "i"))).toMatchObject({ width: 100, children: [{ id: "i/label", text: "購入" }] });
    expect(diagnostics).toEqual(Array(2).fill({ code: "missing-variant", reference: "button" }));
    expect(instance.overrides).toEqual({ label: { text: "上書き" } });
  });

  it("C02: an imported alias to an existing token follows a mode override in exported CSS", () => {
    const base = { gap: { $type: "dimension", $value: { value: 8, unit: "px" } } };
    const check = checkImport(JSON.stringify({ space: { card: { $type: "dimension", $value: "{gap}" } } }), base);
    if (!check.ok) throw new Error(check.reasons.join());
    const imported = applyImport(base, check.document, check.rows);
    const resolver = setModeValue(newResolver("base.tokens.json", "density", ["normal", "compact"]),
      "density", "compact", "gap", { $type: "dimension", $value: { value: 4, unit: "px" } })!;
    const css = tokensCss(imported, resolver, [{ relativePath: "design/base.tokens.json", hash: "h", value: imported }],
      "design/base.resolver.json");
    expect(css).toBe(':root {\n  --gap: 8px;\n  --space-card: 8px;\n}\n\n[data-density="compact"] {\n  --gap: 4px;\n  --space-card: 4px;\n}');
    expect(base).not.toHaveProperty("space");
  });
});
