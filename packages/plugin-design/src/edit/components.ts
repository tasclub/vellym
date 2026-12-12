import type { ComponentProperty, DesignComponentSpec, DesignNode, InstanceNode, NodeOverride } from "../model/types.js";
import { pickVariant, resolveNode, type ResolveContext } from "../render/resolve.js";
import type { ComponentShape } from "./operations.js";
import { indexBoard, type BoardIndex } from "./selection.js";
import { isContainer } from "./tree.js";
import { updateNodes } from "./transform.js";
import type { LayoutBox, MeasureLayout } from "./autolayout.js";

/**
 * Components and instances. A node inside an instance is addressed as `<instance id>/<path>`,
 * where the path is the component-local id path `overrides` uses (node ids never contain "/").
 */
export const isInside = (id: string) => id.includes("/");
export function splitInside(id: string): { instance: string; path: string } | undefined {
  const at = id.indexOf("/");
  return at < 0 ? undefined : { instance: id.slice(0, at), path: id.slice(at + 1) };
}

/** What an override may change: appearance, text and visibility (never structure or place). */
const OVERRIDABLE = new Set(["opacity", "blendMode", "fills", "strokes", "strokeWidth", "strokeAlign", "strokeDash", "strokeCap",
  "strokeJoin", "radius", "shadows", "blur", "backgroundBlur", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight",
  "letterSpacing", "textAlign", "textDecoration", "textTransform", "text", "spans", "visible"]);
export function overridable(patch: Partial<DesignNode>): Partial<NodeOverride> {
  return Object.fromEntries(Object.entries(patch).filter(([key]) => OVERRIDABLE.has(key))) as Partial<NodeOverride>;
}

/**
 * The board's index plus the nodes drawn inside its instances (resolved, with overrides), so the
 * canvas can hit, select and measure them. Their entries carry the resolved node.
 */
export function indexWithInstances(root: DesignNode, ctx: ResolveContext): BoardIndex {
  const index = indexBoard(root);
  if (![...index.values()].some(item => item.node.type === "instance")) return index;
  const resolved = resolveNode(root, { ...ctx, onDiagnostic: undefined }, { instancePaths: true });
  const visit = (node: DesignNode, parentId: string | undefined, depth: number) => {
    if (parentId !== undefined && isInside(node.id) && !index.has(node.id)) index.set(node.id, { node, parentId, depth });
    if (isContainer(node)) node.children.forEach(child => visit(child, node.id, depth + 1));
  };
  visit(resolved, undefined, 0);
  return index;
}

/** Merge a change into the instance's override for one inside node; undefined values clear keys. */
export function writeOverride(root: DesignNode, id: string, patch: Partial<DesignNode>): DesignNode {
  const at = splitInside(id), instance = at && indexBoard(root).get(at.instance)?.node;
  if (!at || instance?.type !== "instance") return root;
  const change = overridable(patch);
  if (!Object.keys(change).length) return root;
  const next: Record<string, unknown> = { ...instance.overrides?.[at.path] };
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) delete next[key]; else next[key] = value;
  }
  // A text written as one string replaces runs, and runs replace a string.
  if ("text" in change && change.text !== undefined) delete next.spans;
  if ("spans" in change && change.spans !== undefined) delete next.text;
  const overrides = { ...instance.overrides };
  if (Object.keys(next).length) overrides[at.path] = next as NodeOverride; else delete overrides[at.path];
  return updateNodes(root, new Map([[at.instance, { overrides: Object.keys(overrides).length ? overrides : undefined } as Partial<DesignNode>]]));
}

/** Put overrides back: the given paths (and everything under them), or all of them. */
export function resetOverrides(root: DesignNode, instanceId: string, paths?: readonly string[]): DesignNode {
  const instance = indexBoard(root).get(instanceId)?.node;
  if (instance?.type !== "instance" || !instance.overrides) return root;
  const kept = Object.fromEntries(Object.entries(instance.overrides).filter(([path]) =>
    paths !== undefined && !paths.some(reset => path === reset || path.startsWith(`${reset}/`))));
  if (Object.keys(kept).length === Object.keys(instance.overrides).length) return root;
  return updateNodes(root, new Map([[instanceId, { overrides: Object.keys(kept).length ? kept : undefined } as Partial<DesignNode>]]));
}

/** How many instances of a component the trees hold (nested ones included). */
export function countInstances(roots: readonly DesignNode[], component: string): number {
  let count = 0;
  const visit = (node: DesignNode) => {
    if (node.type === "instance" && node.component === component) count++;
    if (isContainer(node)) node.children.forEach(visit);
  };
  roots.forEach(visit);
  return count;
}

/** What an instance takes from the node it replaces: its place in the parent, not its look. */
const PLACE = ["x", "y", "rotation", "sizing", "position", "constraints", "gridColumn", "gridRow", "minWidth", "maxWidth", "minHeight", "maxHeight"] as const;
const round = (value: number) => Math.round(value * 100) / 100;
function freshId(index: BoardIndex, base: string): string {
  for (let n = 1; ; n++) if (!index.has(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * Ctrl/Cmd+Alt+K: the selected nodes (one parent) as a component root, and the instance that takes
 * their place. One node becomes the root itself (keeping its id, without its place); several are
 * wrapped in a frame the size of the box around them. Returns undefined when they cannot be.
 */
export function componentFrom(root: DesignNode, ids: readonly string[], measure: MeasureLayout):
  { component: DesignNode; instance: InstanceNode; parentId: string } | undefined {
  const index = indexBoard(root), chosen = [...new Set(ids)];
  const parentId = index.get(chosen[0] ?? "")?.parentId;
  if (parentId === undefined || chosen.some(id => isInside(id) || index.get(id)?.parentId !== parentId)) return;
  const parent = index.get(parentId)!.node;
  if (!isContainer(parent)) return;
  const nodes = parent.children.filter(child => chosen.includes(child.id));
  const strip = (node: DesignNode) => {
    const copy = structuredClone(node) as Record<string, unknown>;
    for (const key of PLACE) delete copy[key];
    return copy as unknown as DesignNode;
  };
  if (nodes.length === 1) {
    const node = nodes[0]!;
    const place: Record<string, unknown> = Object.fromEntries(PLACE.filter(key => node[key] !== undefined).map(key => [key, node[key]]));
    // Hugging its content is the component's own shape (every instance hugs); filling the parent is
    // where this one instance sits. Only "fill" goes with the instance.
    const sizing = Object.entries(node.sizing ?? {});
    const own = Object.fromEntries(sizing.filter(([, value]) => value === "hug"));
    const placed = Object.fromEntries(sizing.filter(([, value]) => value !== "hug"));
    if (Object.keys(placed).length) place.sizing = placed; else delete place.sizing;
    return { parentId, component: { ...strip(node), ...(Object.keys(own).length ? { sizing: own } : {}) } as DesignNode,
      instance: { id: node.id, type: "instance", component: "", ...(node.name ? { name: node.name } : {}), ...place } as InstanceNode };
  }
  const boxes = nodes.map(node => measure(node.id));
  if (boxes.some(box => !box)) return;
  const all = boxes as LayoutBox[];
  const x = Math.min(...all.map(box => box.x)), y = Math.min(...all.map(box => box.y));
  const width = Math.max(...all.map(box => box.x + box.width)) - x, height = Math.max(...all.map(box => box.y + box.height)) - y;
  const flow = parent.type === "frame" && (parent.layout?.display === "flex" || parent.layout?.display === "grid");
  const component: DesignNode = { id: "root", type: "frame", width: round(width), height: round(height),
    children: nodes.map((node, i) => ({ ...strip(node), x: round(all[i]!.x - x), y: round(all[i]!.y - y) }) as DesignNode) };
  return { parentId, component,
    instance: { id: freshId(index, "instance"), type: "instance", component: "", ...(flow ? {} : { x: round(x), y: round(y) }) } };
}

/** The tree with the selected nodes replaced by one instance, at the top-most one's place. */
export function replaceWithInstance(root: DesignNode, parentId: string, ids: readonly string[], instance: InstanceNode): DesignNode {
  const parent = indexBoard(root).get(parentId)?.node;
  if (!isContainer(parent)) return root;
  const at = Math.max(...parent.children.flatMap((child, i) => ids.includes(child.id) ? [i] : []));
  const children = parent.children.flatMap((child, i) => i === at ? [instance] : ids.includes(child.id) ? [] : [child]);
  return updateNodes(root, new Map([[parentId, { children } as Partial<DesignNode>]]));
}

/** A new instance of `component` for a parent (x/y only where the parent does not flow). */
export function newInstance(index: BoardIndex, component: string, place: { x: number; y: number } | undefined): InstanceNode {
  return { id: freshId(index, "instance"), type: "instance", component, ...(place ? { x: round(place.x), y: round(place.y) } : {}) };
}

/* ---------- Variants, properties and detaching ---------- */

export type PropertyKind = "boolean" | "text" | "instanceSwap";
const slug = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "variant";
function variantId(values: Readonly<Record<string, string>>, taken: ReadonlySet<string>): string {
  const base = slug(Object.values(values).join("-"));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}
const axesOf = (shape: ComponentShape) => Object.entries(shape.properties ?? {}).filter(([, property]) => property.type === "variant") as
  [string, Extract<ComponentProperty, { type: "variant" }>][];

/**
 * A variant axis with its first value. A component with one root turns into a set whose one
 * variant is that root; every existing variant takes the value.
 */
export function addAxis(shape: ComponentShape, axis: string, value: string): ComponentShape | undefined {
  if (!axis || !value || shape.properties?.[axis]) return;
  const properties = { ...shape.properties, [axis]: { type: "variant", options: [value], default: value } as ComponentProperty };
  if (shape.root) {
    const values = { [axis]: value };
    return { properties, variants: [{ id: variantId(values, new Set()), values, root: shape.root }] };
  }
  return { ...shape, properties, variants: (shape.variants ?? []).map(variant => ({ ...variant, values: { ...variant.values, [axis]: value } })) };
}
/** Another value on an axis (the variants are made by duplicating). */
export function addOption(shape: ComponentShape, axis: string, value: string): ComponentShape | undefined {
  const property = shape.properties?.[axis];
  if (property?.type !== "variant" || !value || property.options.includes(value)) return;
  return { ...shape, properties: { ...shape.properties, [axis]: { ...property, options: [...property.options, value] } } };
}
/** One variant's value on an axis (a new value is added to the axis). */
export function setVariantValue(shape: ComponentShape, id: string, axis: string, value: string): ComponentShape | undefined {
  const property = shape.properties?.[axis];
  if (property?.type !== "variant" || !value || !shape.variants?.some(variant => variant.id === id)) return;
  const next = property.options.includes(value) ? shape : addOption(shape, axis, value)!;
  const previous = shape.variants!.find(variant => variant.id === id)!.values[axis];
  const variants = next.variants!.map(variant => variant.id === id ? { ...variant, values: { ...variant.values, [axis]: value } } : variant);
  // The value it had goes from the axis when no variant uses it any more (a duplicate's stand-in).
  const axisNow = next.properties![axis] as Extract<ComponentProperty, { type: "variant" }>;
  const unused = previous !== undefined && previous !== value && previous !== axisNow.default && !variants.some(variant => variant.values[axis] === previous);
  return { ...next, variants, ...(unused ? { properties: { ...next.properties, [axis]: { ...axisNow, options: axisNow.options.filter(option => option !== previous) } } } : {}) };
}
/**
 * Duplicate a variant next to it. The copy gets a new value on the first axis (`<value>-2`…),
 * so no two variants have the same combination; its tree keeps the same component-local ids.
 */
export function duplicateVariant(shape: ComponentShape, id: string): { shape: ComponentShape; id: string } | undefined {
  const list = shape.variants ?? [], at = list.findIndex(variant => variant.id === id), [axis, property] = axesOf(shape)[0] ?? [];
  if (at < 0 || !axis || !property) return;
  const source = list[at]!, base = source.values[axis] ?? property.default;
  let value = base;
  for (let n = 2; property.options.includes(value); n++) value = `${base}-${n}`;
  const values = { ...source.values, [axis]: value };
  const copy = { ...structuredClone(source), id: variantId(values, new Set(list.map(variant => variant.id))), values };
  const options = { ...shape.properties, [axis]: { ...property, options: [...property.options, value] } };
  return { id: copy.id, shape: { ...shape, properties: options, variants: [...list.slice(0, at + 1), copy, ...list.slice(at + 1)] } };
}
/** Remove one variant (never the last one). */
export function removeVariant(shape: ComponentShape, id: string): ComponentShape | undefined {
  const list = shape.variants ?? [];
  if (list.length < 2 || !list.some(variant => variant.id === id)) return;
  return { ...shape, variants: list.filter(variant => variant.id !== id) };
}
/** A boolean, text or instance-swap property with its default. */
export function addProperty(shape: ComponentShape, name: string, type: PropertyKind, fallback: string | boolean): ComponentShape | undefined {
  if (!name || shape.properties?.[name]) return;
  const property = (type === "boolean" ? { type, default: fallback === true } : { type, default: String(fallback) }) as ComponentProperty;
  return { ...shape, properties: { ...shape.properties, [name]: property } };
}
export function setPropertyDefault(shape: ComponentShape, name: string, value: string | boolean): ComponentShape | undefined {
  const property = shape.properties?.[name];
  if (!property) return;
  if (property.type === "variant" && !property.options.includes(String(value))) return;
  return { ...shape, properties: { ...shape.properties, [name]: { ...property, default: value } as ComponentProperty } };
}
/** Remove a boolean, text or swap property (binds to it are left and simply stop applying). */
export function removeProperty(shape: ComponentShape, name: string): ComponentShape | undefined {
  const property = shape.properties?.[name];
  if (!property || property.type === "variant") return;
  const properties = { ...shape.properties };
  delete properties[name];
  return { ...shape, properties: Object.keys(properties).length ? properties : undefined };
}

/** What an instance picks: only values that differ from the component's defaults are kept. */
export function instanceChoice(component: DesignComponentSpec, instance: InstanceNode, key: string, value: string | boolean): Partial<InstanceNode> {
  const property = component.properties?.[key];
  if (!property) return {};
  const list = property.type === "variant" ? { ...instance.variant } : { ...instance.properties } as Record<string, string | boolean>;
  if (value === property.default) delete list[key]; else list[key] = value as string;
  const empty = !Object.keys(list).length;
  return property.type === "variant" ? { variant: empty ? undefined : list as Record<string, string> }
    : { properties: empty ? undefined : list };
}

/**
 * Detach: the instance becomes the plain tree it shows (its variant, properties and overrides
 * written in), keeping its id and place. Instances nested in it stay instances (their part of the
 * overrides moves into their own). Ids clashing with the board get fresh ones.
 */
export function detach(root: DesignNode, instanceId: string, components: Readonly<Record<string, DesignComponentSpec>>): DesignNode | undefined {
  const index = indexBoard(root), instance = index.get(instanceId)?.node;
  if (instance?.type !== "instance") return;
  const component = components[instance.component];
  if (!component) return;
  const values: Record<string, string | boolean> = {}, variants: Record<string, string> = {};
  for (const [key, property] of Object.entries(component.properties ?? {})) {
    values[key] = property.default;
    if (property.type === "variant") variants[key] = property.default;
  }
  Object.assign(values, instance.properties); Object.assign(variants, instance.variant);
  const picked = pickVariant(component, variants);
  if (!picked) return;
  const overrides = instance.overrides ?? {}, taken = new Set(index.keys());
  const visit = (node: DesignNode, path: string): DesignNode => {
    let next = { ...structuredClone(node) } as DesignNode & Record<string, unknown>;
    const bind = node.bind;
    if (bind?.text && next.type === "text" && typeof values[bind.text] === "string") { next.text = values[bind.text] as string; delete next.spans; }
    if (bind?.visible && typeof values[bind.visible] === "boolean") next.visible = values[bind.visible] as boolean;
    if (bind?.component && next.type === "instance" && typeof values[bind.component] === "string") next.component = values[bind.component] as string;
    delete next.bind;
    const own = overrides[path];
    if (own) {
      next = { ...next, ...overridable(own as Partial<DesignNode>) } as typeof next;
      if (own.text !== undefined) delete next.spans; else if (own.spans !== undefined) delete next.text;
    }
    if (next.type === "instance") {
      // The overrides below a nested instance become that instance's own.
      const nested = Object.fromEntries(Object.entries(overrides).filter(([key]) => path && key.startsWith(`${path}/`))
        .map(([key, value]) => [key.slice(path.length + 1), value]));
      if (Object.keys(nested).length) next.overrides = { ...(next.overrides as Record<string, NodeOverride> | undefined), ...nested };
    } else if (isContainer(next)) {
      (next as { children: DesignNode[] }).children = next.children.map(child => visit(child, path ? `${path}/${child.id}` : child.id));
    }
    if (path && taken.has(next.id)) next.id = freshId(index, next.id.replace(/-\d+$/, ""));
    if (path) taken.add(next.id);
    return next as DesignNode;
  };
  const tree = visit(picked.root, "");
  const { type: _t, component: _c, variant: _v, properties: _p, overrides: _o, ...own } = instance;
  // The instance's own fields (place, size, look) win over the component root's, as when drawn.
  const detached = { ...tree, ...own, id: instance.id } as DesignNode;
  const parentId = index.get(instanceId)!.parentId;
  if (parentId === undefined) return;
  const parent = index.get(parentId)!.node as DesignNode & { children: DesignNode[] };
  return updateNodes(root, new Map([[parentId, { children: parent.children.map(child => child.id === instanceId ? detached : child) } as Partial<DesignNode>]]));
}
