import type { DesignNode } from "../model/types.js";
import { resolveValue, type ResolveContext } from "./resolve.js";

/** The families a `font-family` value names, after tokens: `"Noto Sans JP", sans-serif` → two names. */
export function familiesOf(value: string | undefined, ctx: ResolveContext): string[] {
  if (!value) return [];
  const resolved = resolveValue(value, { ...ctx, tokenMode: "value" });
  if (typeof resolved !== "string") return [];
  return resolved.split(",").map(name => name.trim().replace(/^(["'])(.*)\1$/, "$2").trim()).filter(Boolean);
}

/**
 * The first family of a text (its own, its runs', its shared styles') whose saved font file is
 * missing, after tokens. Undefined when none is, or the node is not a text.
 */
export function missingFamily(node: DesignNode, ctx: ResolveContext, missing: ReadonlySet<string>): string | undefined {
  if (node.type !== "text" || !missing.size) return;
  const values = [node.fontFamily, ...(node.spans ?? []).map(span => span.fontFamily),
    ...(node.styles ?? []).map(name => ctx.styles?.[name]?.fontFamily)];
  for (const value of values) {
    const found = familiesOf(typeof value === "string" ? value : undefined, ctx).find(name => missing.has(name));
    if (found) return found;
  }
  return;
}
