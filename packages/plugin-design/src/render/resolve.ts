import type { DesignComponentSpec, DesignNode, NodeOverride, SharedStyle } from "../model/types.js";

/** Token file loading/mode selection belongs to the caller; values here are CSS-ready. */
export interface ResolveContext {
  styles?: Readonly<Record<string, SharedStyle>>;
  components?: Readonly<Record<string, DesignComponentSpec>>;
  tokens?: Readonly<Record<string, string | number>>;
  /** Each token's DTCG `$type` (a `number` line height is a ratio, a `dimension` one a length). */
  tokenTypes?: Readonly<Record<string, string>>;
  resolveToken?: (path: string) => string | number | undefined;
  tokenMode?: "value" | "variable";
  assetUrl?: (asset: string) => string | undefined;
  onDiagnostic?: (diagnostic: ResolveDiagnostic) => void;
}
export interface ResolveDiagnostic {
  code: "missing-token" | "cyclic-token" | "missing-style" | "missing-component" | "cyclic-component" | "missing-variant";
  reference: string;
}
function report(ctx: ResolveContext, code: ResolveDiagnostic["code"], reference: string): void {
  ctx.onDiagnostic?.({ code, reference });
}

/** Undefined means omit this declaration, not emit an invalid token reference. */
export function resolveValue(value: string | number, ctx: ResolveContext = {}, seen = new Set<string>()): string | number | undefined {
  if (typeof value !== "string" || !/^\{[^{}\s]+\}$/.test(value)) return value;
  const path = value.slice(1, -1);
  if (ctx.tokenMode === "variable") return `var(--${path.replaceAll(".", "-")})`;
  if (seen.has(path)) {
    report(ctx, "cyclic-token", path);
    return undefined;
  }
  const result = ctx.resolveToken?.(path) ?? ctx.tokens?.[path];
  if (result === undefined) {
    report(ctx, "missing-token", path);
    return undefined;
  }
  return resolveValue(result, ctx, new Set([...seen, path]));
}

/**
 * Merge only the nested layout object; paint arrays and other values replace. A key set to
 * `undefined` (an edit clears it in memory before it is saved) does not hide the base's value.
 */
function merge<T extends object>(base: T, extra: object): T {
  const result = { ...base } as T & { layout?: object };
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) (result as Record<string, unknown>)[key] = value;
  const a = (base as { layout?: object }).layout;
  const b = (extra as { layout?: object }).layout;
  if (a || b) result.layout = { ...a, ...b };
  return result;
}

export function resolveStyles(node: DesignNode, ctx: ResolveContext = {}): DesignNode {
  // Most nodes have no styles: the same object back (renderers can keep their work for it).
  if (!node.styles?.length) return node;
  let appearance: object = {};
  for (const name of node.styles ?? []) {
    const style = ctx.styles?.[name];
    if (style) appearance = merge(appearance, style);
    else report(ctx, "missing-style", name);
  }
  return merge(appearance, node) as DesignNode;
}

function applyOverride(node: DesignNode, override: NodeOverride | undefined): DesignNode {
  if (!override) return node;
  // Even when called with untrusted JS, an override must never replace the tree.
  const { children: _children, ...appearance } = override;
  const result = { ...node, ...appearance } as DesignNode;
  if (result.type === "text") {
    if (override.text !== undefined) delete result.spans;
    else if (override.spans !== undefined) delete result.text;
  }
  return result;
}

/**
 * The variant an instance shows. A combination that does not exist shows the default variant
 * (every axis at its default; else the first one), not the nearest: `exact` is then false.
 */
export function pickVariant(component: DesignComponentSpec, chosen: Readonly<Record<string, string>>):
  { root: DesignNode; id?: string; exact: boolean } | undefined {
  if (component.root) return { root: component.root, exact: true };
  const list = component.variants ?? [];
  const matches = (values: Readonly<Record<string, string>>) => (variant: { values: Record<string, string> }) =>
    Object.entries(variant.values).every(([key, value]) => values[key] === value);
  const found = list.find(matches(chosen));
  if (found) return { root: found.root, id: found.id, exact: true };
  const defaults: Record<string, string> = {};
  for (const [key, property] of Object.entries(component.properties ?? {})) if (property.type === "variant") defaults[key] = property.default;
  const fallback = list.find(matches(defaults)) ?? list[0];
  return fallback ? { root: fallback.root, id: fallback.id, exact: false } : undefined;
}

/**
 * Expand instances without mutating the saved tree. IDs inside an instance remain
 * component-local, unless `instancePaths` is set: then a node inside an instance gets the id
 * `<instance id>/<path>` (the path is the one `overrides` uses), unique on the board.
 * A missing/cyclic component remains an instance for the renderer's error box.
 */
export function resolveNode(node: DesignNode, ctx: ResolveContext = {}, options: { instancePaths?: boolean } = {}): DesignNode {
  function visit(
    input: DesignNode,
    stack: readonly string[],
    properties: Readonly<Record<string, string | boolean>> = {},
    overrides: Readonly<Record<string, NodeOverride>> = {},
    path = "",
    prefix = "",
  ): DesignNode {
    // Nothing changes a node without binds, overrides, styles or instances: it stays the same object.
    let bound = input;
    if (input.bind?.text && bound.type === "text" && typeof properties[input.bind.text] === "string") {
      bound = { ...bound, text: properties[input.bind.text] as string } as DesignNode;
      delete (bound as { spans?: unknown }).spans;
    }
    if (input.bind?.visible && typeof properties[input.bind.visible] === "boolean") bound = { ...bound, visible: properties[input.bind.visible] as boolean } as DesignNode;
    if (input.bind?.component && bound.type === "instance" && typeof properties[input.bind.component] === "string") {
      bound = { ...bound, component: properties[input.bind.component] as string } as DesignNode;
    }
    let current = resolveStyles(applyOverride(bound, overrides[path]), ctx);
    if (prefix && path) current = { ...current, id: `${prefix}${path}` } as DesignNode;
    if (current.type === "instance") {
      const instance = current;
      const component = ctx.components?.[instance.component];
      if (!component || stack.includes(instance.component)) {
        report(ctx, component ? "cyclic-component" : "missing-component", instance.component);
        return current;
      }
      const values: Record<string, string | boolean> = {};
      const variants: Record<string, string> = {};
      for (const [key, property] of Object.entries(component.properties ?? {})) {
        values[key] = property.default;
        if (property.type === "variant") variants[key] = property.default;
      }
      Object.assign(values, instance.properties);
      Object.assign(variants, instance.variant);
      const chosen = pickVariant(component, variants);
      if (chosen && !chosen.exact) report(ctx, "missing-variant", instance.component);
      const root = chosen?.root;
      if (!root) return current;
      const nestedOverrides: Record<string, NodeOverride> = { ...instance.overrides };
      // Outer instance overrides win over the nested instance's own overrides.
      for (const [key, value] of Object.entries(overrides)) {
        if (key.startsWith(`${path}/`)) {
          const local = key.slice(path.length + 1);
          nestedOverrides[local] = { ...nestedOverrides[local], ...value };
        }
      }
      let expanded = visit(root, [...stack, instance.component], values, nestedOverrides, "",
        options.instancePaths ? `${current.id}/` : "");
      const { type: _type, component: _component, variant: _variant, properties: _properties,
        overrides: _overrides, styles: _styles, bind: _bind, ...instanceFields } = instance;
      expanded = merge(expanded, instanceFields);
      return expanded;
    }
    if ("children" in current && Array.isArray(current.children)) {
      const list = current.children as DesignNode[];
      const children = list.map(child => visit(child, stack, properties, overrides, path ? `${path}/${child.id}` : child.id, prefix));
      if (current !== input || children.some((child, i) => child !== list[i])) current = { ...current, children } as DesignNode;
    }
    return current;
  }
  return visit(node, []);
}
