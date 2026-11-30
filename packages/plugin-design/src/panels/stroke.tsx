import { useEffect, useState } from "react";
import type { DesignNode } from "../model/types.js";
import { designText } from "../i18n.js";
import { MIXED, NumberField } from "./fields/number-field.js";
import { PaintListEditor } from "./paint.js";
import { registerSection, shared, type InspectorContext } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];
const ids = (context: InspectorContext) => context.targets.map(target => `${target.board}/${target.node.id}`).sort().join(",");

/** Parse "4 2" or "4, 2" into a dash array; empty clears it. */
export function parseDash(text: string): number[] | undefined | null {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (!parts.length) return undefined;
  const values = parts.map(Number);
  return values.every(value => Number.isFinite(value) && value >= 0) ? values : null;
}

function Choice<T extends string>({ context, id, label, value, options, write }: {
  context: InspectorContext; id: string; label: keyof typeof designText; value: T | typeof MIXED;
  options: readonly [T, keyof typeof designText][]; write: (value: T) => void;
}) {
  return <div className="design-field">
    <label htmlFor={`design-field-${id}`}>{t(context, label)}</label>
    <select id={`design-field-${id}`} data-testid={`design-field-${id}`} disabled={!context.editable}
      value={value === MIXED ? "" : value} onChange={event => { if (event.target.value) write(event.target.value as T); }}>
      {value === MIXED && <option value="">{t(context, "mixed")}</option>}
      {options.map(([option, text]) => <option key={option} value={option}>{t(context, text)}</option>)}
    </select>
  </div>;
}

function DashField({ context }: { context: InspectorContext }) {
  const value = shared(context.targets, node => node.strokeDash ?? []);
  const shown = value === MIXED ? "" : value.join(" ");
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const parsed = parseDash(text);
    if (parsed === null || text.trim() === shown) { setText(shown); return; }
    context.update(() => ({ strokeDash: parsed }));
  };
  return <div className="design-field">
    <label htmlFor="design-field-dash">{t(context, "strokeDash")}</label>
    <input id="design-field-dash" data-testid="design-field-dash" type="text" value={text} disabled={!context.editable}
      placeholder={value === MIXED ? t(context, "mixed") : t(context, "strokeDashHint")}
      onChange={event => setText(event.target.value)} onBlur={commit}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commit(); } if (event.key === "Escape") setText(shown); }} />
  </div>;
}

type Side = "top" | "right" | "bottom" | "left";
const SIDES: readonly Side[] = ["top", "right", "bottom", "left"];
const SIDE_LABEL = { top: "strokeSideTop", right: "strokeSideRight", bottom: "strokeSideBottom", left: "strokeSideLeft" } as const;
/** Which sides a node's line is on: all (no `strokeWidths`), one side, or its own widths. */
function sidesOf(node: DesignNode): "all" | Side | "custom" {
  const widths = node.strokeWidths;
  if (!widths) return "all";
  const drawn = SIDES.filter(side => widths[side] !== undefined && widths[side] !== 0);
  return drawn.length === 1 ? drawn[0]! : "custom";
}
const SIDED = new Set(["rectangle", "frame", "image", "instance"]);

registerSection({
  id: "stroke", tab: "design",
  when: context => context.targets.length > 0,
  render: context => {
    const set = (patch: Partial<DesignNode>) => context.update(() => patch);
    const hasStrokes = context.targets.some(target => target.node.strokes?.length);
    const sided = context.targets.every(target => SIDED.has(target.node.type));
    const sides = sided ? shared(context.targets, sidesOf) : "all";
    return <section className="design-inspector-section" aria-labelledby="design-section-strokes">
      <PaintListEditor context={context} list="strokes" allowImage={false} fallback="#000000" />
      {hasStrokes && <div className="design-field-grid">
        {sided && <Choice context={context} id="stroke-sides" label="strokeSides" value={sides}
          options={[["all", "strokeSidesAll"], ["top", "strokeSideTop"], ["bottom", "strokeSideBottom"], ["left", "strokeSideLeft"], ["right", "strokeSideRight"], ["custom", "strokeSidesCustom"]]}
          write={value => context.update(target => {
            const node = target.node, width = node.strokeWidth ?? 1;
            if (value === "all") return { strokeWidths: undefined };
            // One side: that side at the current width. Custom: every side starts at the current width.
            if (value === "custom") return { strokeWidths: { top: width, right: width, bottom: width, left: width } };
            const current = node.strokeWidths && sidesOf(node) !== "custom" ? node.strokeWidths[sidesOf(node) as Side] ?? width : width;
            return { strokeWidths: { top: 0, right: 0, bottom: 0, left: 0, [value]: current } };
          })} />}
        {sides !== "custom" && <NumberField label={t(context, "strokeWidth")}
          value={shared(context.targets, node => { const side = sidesOf(node); return side === "all" || side === "custom" ? node.strokeWidth ?? 1 : node.strokeWidths![side] ?? 0; })} min={0}
          testId="design-field-stroke-width" mixedLabel={t(context, "mixed")} disabled={!context.editable} tokens={context.lengthTokens}
          onCommit={(value, step) => context.update(target => {
            const side = sidesOf(target.node);
            if (side === "all" || side === "custom") return { strokeWidth: value as DesignNode["strokeWidth"] };
            return { strokeWidths: { ...target.node.strokeWidths, [side]: value as DesignNode["strokeWidth"] } };
          }, step ? `stroke-width:${ids(context)}` : undefined)} />}
        {sides === "custom" && SIDES.map(side => <NumberField key={side} label={t(context, SIDE_LABEL[side])}
          value={shared(context.targets, node => node.strokeWidths?.[side] ?? 0)} min={0}
          testId={`design-field-stroke-${side}`} mixedLabel={t(context, "mixed")} disabled={!context.editable} tokens={context.lengthTokens}
          onCommit={(value, step) => context.update(target => ({ strokeWidths: { ...target.node.strokeWidths, [side]: value as DesignNode["strokeWidth"] } }),
            step ? `stroke-${side}:${ids(context)}` : undefined)} />)}
        <Choice context={context} id="stroke-align" label="strokeAlign" value={shared(context.targets, node => node.strokeAlign ?? "inside")}
          options={[["inside", "strokeInside"], ["center", "strokeCenter"], ["outside", "strokeOutside"]]}
          write={value => set({ strokeAlign: value === "inside" ? undefined : value })} />
        <DashField context={context} />
        <Choice context={context} id="stroke-cap" label="strokeCap" value={shared(context.targets, node => node.strokeCap ?? "butt")}
          options={[["butt", "capButt"], ["round", "capRound"], ["square", "capSquare"]]}
          write={value => set({ strokeCap: value === "butt" ? undefined : value })} />
        <Choice context={context} id="stroke-join" label="strokeJoin" value={shared(context.targets, node => node.strokeJoin ?? "miter")}
          options={[["miter", "joinMiter"], ["round", "joinRound"], ["bevel", "joinBevel"]]}
          write={value => set({ strokeJoin: value === "miter" ? undefined : value })} />
      </div>}
    </section>;
  }
});
