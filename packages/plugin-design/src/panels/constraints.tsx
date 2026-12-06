import type { DesignNode, NodeBase } from "../model/types.js";
import { designText } from "../i18n.js";
import { MIXED } from "./fields/number-field.js";
import { registerSection, shared, type InspectorContext, type InspectorTarget } from "./sections.js";

type Horizontal = NonNullable<NonNullable<NodeBase["constraints"]>["horizontal"]>;
type Vertical = NonNullable<NonNullable<NodeBase["constraints"]>["vertical"]>;
const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];
const HORIZONTAL: readonly [Horizontal, keyof typeof designText][] = [
  ["left", "constraintLeft"], ["right", "constraintRight"], ["leftRight", "constraintLeftRight"], ["center", "constraintCenter"], ["scale", "constraintScale"]
];
const VERTICAL: readonly [Vertical, keyof typeof designText][] = [
  ["top", "constraintTop"], ["bottom", "constraintBottom"], ["topBottom", "constraintTopBottom"], ["center", "constraintCenter"], ["scale", "constraintScale"]
];

/** Constraints apply to children placed by x/y in a frame without a flex/grid layout. */
function free(target: InspectorTarget): boolean {
  const parentId = target.index.get(target.node.id)?.parentId;
  const parent = parentId === undefined ? undefined : target.index.get(parentId)?.node;
  return parent?.type === "frame" && parent.layout?.display !== "flex" && parent.layout?.display !== "grid";
}
const horizontalOf = (node: DesignNode): Horizontal => node.constraints?.horizontal ?? "left";
const verticalOf = (node: DesignNode): Vertical => node.constraints?.vertical ?? "top";

/**
 * How children follow their parent's size (Figma's constraints): two selects and a diagram whose
 * bars pick a side, the centre lines pick centre, and Shift+click on two opposite bars picks both.
 */
registerSection({
  id: "constraints", tab: "design",
  when: context => context.targets.length > 0 && context.targets.every(free),
  render: context => {
    const horizontal = shared(context.targets, horizontalOf), vertical = shared(context.targets, verticalOf);
    const write = (patch: { horizontal?: Horizontal; vertical?: Vertical }) => context.update(target => {
      const next = { ...target.node.constraints, ...patch };
      // left/top are the defaults and are not saved.
      if (next.horizontal === "left") delete next.horizontal;
      if (next.vertical === "top") delete next.vertical;
      return { constraints: Object.keys(next).length ? next : undefined } as Partial<DesignNode>;
    });
    /** A bar of the diagram: plain click picks that side; Shift with the opposite side picks both. */
    const bar = (side: "left" | "right" | "top" | "bottom", shift: boolean) => {
      if (side === "left" || side === "right") {
        const other = side === "left" ? "right" : "left";
        write({ horizontal: shift && (horizontal === other || horizontal === "leftRight") ? "leftRight" : side });
      } else {
        const other = side === "top" ? "bottom" : "top";
        write({ vertical: shift && (vertical === other || vertical === "topBottom") ? "topBottom" : side });
      }
    };
    const on = (side: "left" | "right" | "top" | "bottom" | "centerX" | "centerY") =>
      side === "left" ? horizontal === "left" || horizontal === "leftRight"
        : side === "right" ? horizontal === "right" || horizontal === "leftRight"
        : side === "top" ? vertical === "top" || vertical === "topBottom"
        : side === "bottom" ? vertical === "bottom" || vertical === "topBottom"
        : side === "centerX" ? horizontal === "center" : vertical === "center";
    const button = (side: "left" | "right" | "top" | "bottom" | "centerX" | "centerY", label: keyof typeof designText) =>
      <button key={side} type="button" className={`design-constraint-bar design-constraint-${side}`} data-testid={`design-constraint-${side}`}
        aria-label={t(context, label)} title={t(context, label)} aria-pressed={on(side)} disabled={!context.editable}
        onClick={event => side === "centerX" ? write({ horizontal: "center" }) : side === "centerY" ? write({ vertical: "center" }) : bar(side, event.shiftKey)}>
        <span aria-hidden="true" /></button>;
    const select = <T extends string>(id: "horizontal" | "vertical", value: T | typeof MIXED, options: readonly [T, keyof typeof designText][]) =>
      <div className="design-field">
        <label htmlFor={`design-constraint-${id}-select`}>{t(context, id === "horizontal" ? "constraintHorizontal" : "constraintVertical")}</label>
        <select id={`design-constraint-${id}-select`} data-testid={`design-constraint-${id}`} disabled={!context.editable}
          value={value === MIXED ? "" : value} onChange={event => {
            if (event.target.value) write({ [id]: event.target.value } as { horizontal?: Horizontal; vertical?: Vertical });
          }}>
          {value === MIXED && <option value="">{t(context, "mixed")}</option>}
          {options.map(([option, label]) => <option key={option} value={option}>{t(context, label)}</option>)}
        </select>
      </div>;
    return <section className="design-inspector-section" aria-labelledby="design-section-constraints">
      <h2 id="design-section-constraints" title={t(context, "constraintsHint")}>{t(context, "sectionConstraints")}</h2>
      <div className="design-constraints">
        <div className="design-constraint-diagram" role="group" aria-label={t(context, "sectionConstraints")}>
          {button("top", "constraintTop")}{button("left", "constraintLeft")}{button("centerX", "constraintCenterX")}
          {button("centerY", "constraintCenterY")}{button("right", "constraintRight")}{button("bottom", "constraintBottom")}
        </div>
        <div className="design-constraint-selects">
          {select("horizontal", horizontal, HORIZONTAL)}
          {select("vertical", vertical, VERTICAL)}
        </div>
      </div>
    </section>;
  }
}, { before: "layer" });
