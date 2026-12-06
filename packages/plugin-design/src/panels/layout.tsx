import type { DesignNode, FrameNode, Layout, Length } from "../model/types.js";
import { designText } from "../i18n.js";
import { alignmentCell, alignTo, flowsLayout, isAutoLayout, packPadding, paddingSides, SIDES } from "../edit/autolayout.js";
import { isGrid, parseRepeat, repeatTemplate, trackSize } from "../edit/grid.js";
import { TextInput } from "./component-properties.js";
import { resizable } from "../edit/transform.js";
import { MIXED, NumberField, type FieldValue } from "./fields/number-field.js";
import { registerSection, type InspectorContext, type InspectorTarget } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];
const PADDING: Readonly<Record<(typeof SIDES)[number], keyof typeof designText>> = {
  top: "paddingTop", right: "paddingRight", bottom: "paddingBottom", left: "paddingLeft"
};
const CELLS: readonly (keyof typeof designText)[] = [
  "alignTopLeft", "alignTopCenter", "alignTopRight", "alignMiddleLeft", "alignMiddleCenter", "alignMiddleRight",
  "alignBottomLeft", "alignBottomCenter", "alignBottomRight"
];
const key = (target: InspectorTarget) => `${target.board}/${target.node.id}`;
const parentOf = (target: InspectorTarget) => {
  const parentId = target.index.get(target.node.id)?.parentId;
  return parentId === undefined ? undefined : target.index.get(parentId)?.node;
};

/** A frame's auto layout (CSS flex): direction, wrap, gap, padding and the 3×3 alignment. */
registerSection({
  id: "autoLayout", tab: "design",
  when: context => context.targets.length === 1 && context.targets[0]!.node.type === "frame"
    && (context.targets[0]!.node as FrameNode).layout?.display !== "grid",
  render: context => {
    const target = context.targets[0]!, node = target.node as FrameNode, layout = node.layout;
    const on = layout?.display === "flex", row = layout?.flexDirection !== "column";
    const setLayout = (patch: Partial<Layout>, mergeKey?: string) => context.update(current =>
      ({ layout: { ...(current.node as FrameNode).layout, ...patch } } as Partial<DesignNode>), mergeKey);
    const sides = paddingSides(node.padding);
    const setPadding = (change: (sides: [Length, Length, Length, Length]) => void, mergeKey?: string) => context.update(current => {
      const next = paddingSides((current.node as FrameNode).padding);
      change(next);
      return { padding: packPadding(next) } as Partial<DesignNode>;
    }, mergeKey);
    const length = (value: number | string) => (typeof value === "number" ? Math.max(0, Math.round(value * 100) / 100) : value) as Length;
    const all: FieldValue = sides.every(side => JSON.stringify(side) === JSON.stringify(sides[0])) ? sides[0] : MIXED;
    const cell = alignmentCell(layout);
    const spread = layout?.justifyContent === "space-between";
    return <section className="design-inspector-section" aria-labelledby="design-section-autolayout">
      <div className="design-section-head">
        <h2 id="design-section-autolayout" title={t(context, "autoLayoutHint")}>{t(context, "sectionAutoLayout")}</h2>
        {context.editable && context.autoLayout && (on
          ? <button type="button" data-testid="design-autolayout-remove" aria-label={t(context, "removeAutoLayout")}
            title={t(context, "removeAutoLayout")} onClick={() => context.autoLayout!.remove(target.board, node.id)}>−</button>
          : <button type="button" data-testid="design-autolayout-add" aria-label={t(context, "addAutoLayout")}
            title={t(context, "addAutoLayout")} onClick={() => context.autoLayout!.add(target.board, node.id)}>＋</button>)}
      </div>
      {on && <>
        <div className="design-field-grid">
          <div className="design-field">
            <label htmlFor="design-layout-direction">{t(context, "layoutDirection")}</label>
            <select id="design-layout-direction" data-testid="design-layout-direction" disabled={!context.editable}
              value={row ? "row" : "column"} onChange={event => setLayout(event.target.value === "column"
                ? { flexDirection: "column", flexWrap: undefined, rowGap: undefined } : { flexDirection: "row" })}>
              <option value="row">{t(context, "directionRow")}</option>
              <option value="column">{t(context, "directionColumn")}</option>
            </select>
          </div>
          <NumberField testId="design-field-gap" label={t(context, "layoutGap")} value={layout?.gap ?? 0} min={0}
            mixedLabel={t(context, "mixed")} disabled={!context.editable} tokens={context.lengthTokens}
            onCommit={(value, step) => setLayout({ gap: length(value) }, step ? `layout:gap:${key(target)}` : undefined)} />
        </div>
        <div className="design-checks">
          <label><input type="checkbox" data-testid="design-layout-space-between" checked={spread} disabled={!context.editable}
            onChange={event => setLayout({ justifyContent: event.target.checked ? "space-between" : "flex-start" })} />
            {t(context, "layoutSpaceBetween")}</label>
          {row && <label><input type="checkbox" data-testid="design-layout-wrap" checked={layout?.flexWrap === "wrap"} disabled={!context.editable}
            onChange={event => setLayout(event.target.checked ? { flexWrap: "wrap" } : { flexWrap: undefined, rowGap: undefined })} />
            {t(context, "layoutWrap")}</label>}
        </div>
        {row && layout?.flexWrap === "wrap" && <div className="design-field-grid">
          <NumberField testId="design-field-row-gap" label={t(context, "layoutRowGap")} value={layout.rowGap ?? layout.gap ?? 0} min={0}
            mixedLabel={t(context, "mixed")} disabled={!context.editable} tokens={context.lengthTokens}
            onCommit={(value, step) => setLayout({ rowGap: length(value) }, step ? `layout:rowGap:${key(target)}` : undefined)} />
        </div>}
        <div className="design-field-grid">
          <NumberField testId="design-field-padding" label={t(context, "layoutPadding")} value={all} min={0}
            mixedLabel={t(context, "mixed")} disabled={!context.editable} tokens={context.lengthTokens}
            onCommit={(value, step) => setPadding(next => next.fill(length(value)), step ? `layout:padding:${key(target)}` : undefined)} />
          {SIDES.map((side, i) => <NumberField key={side} testId={`design-field-padding-${side}`} label={t(context, PADDING[side])}
            value={sides[i]} min={0} mixedLabel={t(context, "mixed")} disabled={!context.editable} tokens={context.lengthTokens}
            onCommit={(value, step) => setPadding(next => { next[i] = length(value); }, step ? `layout:padding-${side}:${key(target)}` : undefined)} />)}
        </div>
        <div className="design-field">
          <span id="design-layout-align-label">{t(context, "layoutAlign")}</span>
          <div className="design-align-grid" role="group" aria-labelledby="design-layout-align-label" data-testid="design-layout-align">
            {CELLS.map((label, i) => {
              const r = Math.floor(i / 3), c = i % 3;
              // With space-between only the cross axis is picked: the whole main-axis line is current.
              const pressed = spread ? (row ? r === cell.row : c === cell.column) : r === cell.row && c === cell.column;
              return <button key={label} type="button" data-testid={`design-layout-align-${r}-${c}`} aria-label={t(context, label)}
                title={t(context, label)} aria-pressed={pressed} disabled={!context.editable}
                onClick={() => setLayout(alignTo(layout, c, r))}><span aria-hidden="true" /></button>;
            })}
          </div>
        </div>
      </>}
    </section>;
  }
}, { before: "layer" });

type Sizing = "fixed" | "hug" | "fill";
function sizingOf(node: DesignNode, axis: "width" | "height"): Sizing {
  const own = node.sizing?.[axis];
  if (own) return own;
  if (node.type !== "text") return "fixed";
  return node.autoResize === "none" || (node.autoResize === "height" && axis === "width") ? "fixed" : "hug";
}
function sizingOptions(target: InspectorTarget): Sizing[] {
  return ["fixed", ...(target.node.type === "text" || isAutoLayout(target.node) ? ["hug" as const] : []),
    ...(flowsLayout(parentOf(target)) && target.node.position !== "absolute" ? ["fill" as const] : [])];
}

/** How a node takes its size (Fixed, Hug, Fill), and whether it leaves its parent's flow. */
registerSection({
  id: "resizing", tab: "design",
  when: context => context.targets.length === 1 && (sizingOptions(context.targets[0]!).length > 1 || flowsLayout(parentOf(context.targets[0]!))),
  render: context => {
    const target = context.targets[0]!, node = target.node, options = sizingOptions(target);
    const parentFlows = flowsLayout(parentOf(target)), absolute = node.position === "absolute";
    // A flow child has no size fields in "Position and size": show them here while fixed.
    const ownSize = !resizable(target.index, [node.id]).length;
    const choose = (axis: "width" | "height", value: Sizing) => context.update(current => {
      const sizing = { ...current.node.sizing } as NonNullable<DesignNode["sizing"]>;
      const patch: Partial<DesignNode> = {};
      if (value === "fixed") {
        // Fixed keeps the size it is drawn at now.
        const box = context.measure?.(current.board, current.node.id);
        if (box) patch[axis] = Math.round(box[axis] * 100) / 100;
        if (current.node.type === "text") sizing[axis] = "fixed"; else delete sizing[axis];
      } else sizing[axis] = value;
      patch.sizing = Object.keys(sizing).length ? sizing : undefined;
      return patch;
    });
    return <section className="design-inspector-section" aria-labelledby="design-section-resizing">
      <h2 id="design-section-resizing">{t(context, "sectionResizing")}</h2>
      <div className="design-field-grid">
        {(["width", "height"] as const).map(axis => {
          const value = sizingOf(node, axis);
          return <div key={axis} className="design-field">
            <label htmlFor={`design-sizing-${axis}`}>{t(context, axis === "width" ? "sizingWidth" : "sizingHeight")}</label>
            <select id={`design-sizing-${axis}`} data-testid={`design-sizing-${axis}`} disabled={!context.editable || options.length < 2}
              value={value} onChange={event => choose(axis, event.target.value as Sizing)}>
              {[...new Set([...options, value])].map(option => <option key={option} value={option}>
                {t(context, option === "fixed" ? "sizingFixed" : option === "hug" ? "sizingHug" : "sizingFill")}</option>)}
            </select>
          </div>;
        })}
        {ownSize && (["width", "height"] as const).filter(axis => sizingOf(node, axis) === "fixed").map(axis =>
          <NumberField key={`size-${axis}`} testId={`design-field-flow-${axis}`} label={t(context, axis === "width" ? "fieldWidth" : "fieldHeight")}
            value={node[axis]} min={1} mixedLabel={t(context, "mixed")} disabled={!context.editable}
            onCommit={(value, step) => context.update(() => ({ [axis]: Math.max(1, Number(value)) }), step ? `layout:${axis}:${key(target)}` : undefined)} />)}
      </div>
      {parentFlows && <div className="design-checks">
        <label><input type="checkbox" data-testid="design-layout-absolute" checked={absolute} disabled={!context.editable}
          onChange={event => context.update(current => {
            if (!event.target.checked) return { position: undefined, x: undefined, y: undefined };
            // Taken out of the flow where it is drawn now.
            const box = context.measure?.(current.board, current.node.id);
            return { position: "absolute", x: box ? Math.round(box.x * 100) / 100 : 0, y: box ? Math.round(box.y * 100) / 100 : 0 };
          })} />{t(context, "layoutAbsolute")}</label>
      </div>}
    </section>;
  }
}, { before: "layer" });

/**
 * A frame's grid layout (CSS grid): columns and rows as a count and a size (`repeat(3, 1fr)`), or
 * any template written as CSS, and the gaps. Adding one to a frame without a layout.
 */
registerSection({
  id: "gridLayout", tab: "design",
  when: context => context.targets.length === 1 && context.targets[0]!.node.type === "frame"
    && (context.targets[0]!.node as FrameNode).layout?.display !== "flex",
  render: context => {
    const target = context.targets[0]!, node = target.node as FrameNode, layout = node.layout, on = layout?.display === "grid";
    const setLayout = (patch: Partial<Layout>, mergeKey?: string) => context.update(current =>
      ({ layout: { ...(current.node as FrameNode).layout, ...patch } } as Partial<DesignNode>), mergeKey);
    const axis = (key: "gridTemplateColumns" | "gridTemplateRows", name: "columns" | "rows", label: keyof typeof designText) => {
      const parsed = parseRepeat(layout?.[key]);
      return <div className="design-field-grid" key={key}>
        <NumberField testId={`design-grid-${name}-count`} label={t(context, name === "columns" ? "gridColumnCount" : "gridRowCount")}
          value={parsed?.count ?? (layout?.[key] ? MIXED : undefined)} min={1} mixedLabel={t(context, "gridCustom")} disabled={!context.editable}
          onCommit={(value, step) => setLayout({ [key]: repeatTemplate(Number(value), parsed?.size ?? (name === "columns" ? "1fr" : "auto")) },
            step ? `grid:${key}:${target.board}/${node.id}` : undefined)} />
        <TextInput testId={`design-grid-${name}-size`} label={t(context, name === "columns" ? "gridColumnSize" : "gridRowSize")}
          value={parsed?.size ?? ""} disabled={!context.editable} onCommit={value => {
            const size = trackSize(value);
            if (size) setLayout({ [key]: repeatTemplate(parsed?.count ?? 1, size) });
          }} />
        <TextInput testId={`design-grid-${name}`} label={t(context, label)} value={layout?.[key] ?? ""} disabled={!context.editable}
          onCommit={value => setLayout({ [key]: value === "auto" && name === "rows" ? undefined : value })} />
      </div>;
    };
    return <section className="design-inspector-section" aria-labelledby="design-section-grid">
      <div className="design-section-head">
        <h2 id="design-section-grid">{t(context, "sectionGrid")}</h2>
        {context.editable && context.autoLayout && (on
          ? <button type="button" data-testid="design-grid-remove" aria-label={t(context, "removeGrid")} title={t(context, "removeGrid")}
            onClick={() => context.autoLayout!.remove(target.board, node.id)}>−</button>
          : <button type="button" data-testid="design-grid-add-layout" aria-label={t(context, "addGridLayout")} title={t(context, "addGridLayout")}
            onClick={() => context.autoLayout!.addGrid(target.board, node.id)}>＋</button>)}
      </div>
      {on && <>
        {axis("gridTemplateColumns", "columns", "gridColumnTemplate")}
        {axis("gridTemplateRows", "rows", "gridRowTemplate")}
        <div className="design-field-grid">
          <NumberField testId="design-field-column-gap" label={t(context, "gridColumnGap")} value={layout?.columnGap ?? layout?.gap ?? 0} min={0}
            mixedLabel={t(context, "mixed")} disabled={!context.editable} tokens={context.lengthTokens}
            onCommit={(value, step) => setLayout({ columnGap: typeof value === "number" ? Math.max(0, value) : value as Length },
              step ? `grid:columnGap:${target.board}/${node.id}` : undefined)} />
          <NumberField testId="design-field-grid-row-gap" label={t(context, "gridRowGap")} value={layout?.rowGap ?? layout?.gap ?? 0} min={0}
            mixedLabel={t(context, "mixed")} disabled={!context.editable} tokens={context.lengthTokens}
            onCommit={(value, step) => setLayout({ rowGap: typeof value === "number" ? Math.max(0, value) : value as Length },
              step ? `grid:rowGap:${target.board}/${node.id}` : undefined)} />
        </div>
      </>}
    </section>;
  }
}, { before: "layer" });

/** Where a child of a grid sits: CSS `grid-column` and `grid-row` (`2`, `1 / 3`, `span 2`; `auto` clears). */
registerSection({
  id: "gridChild", tab: "design",
  when: context => context.targets.length === 1 && isGrid(parentOf(context.targets[0]!)) && context.targets[0]!.node.position !== "absolute",
  render: context => {
    const node = context.targets[0]!.node;
    const set = (key: "gridColumn" | "gridRow") => (value: string) =>
      context.update(() => ({ [key]: value === "auto" ? undefined : value } as Partial<DesignNode>));
    return <section className="design-inspector-section" aria-labelledby="design-section-grid-child">
      <h2 id="design-section-grid-child">{t(context, "sectionGridChild")}</h2>
      <div className="design-field-grid">
        <TextInput testId="design-grid-column" label={t(context, "gridChildColumn")} value={node.gridColumn ?? "auto"} disabled={!context.editable} onCommit={set("gridColumn")} />
        <TextInput testId="design-grid-row" label={t(context, "gridChildRow")} value={node.gridRow ?? "auto"} disabled={!context.editable} onCommit={set("gridRow")} />
      </div>
    </section>;
  }
}, { before: "layer" });
