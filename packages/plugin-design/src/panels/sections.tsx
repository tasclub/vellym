import { Button } from "@vellym/plugin-api/ui";
import type { ReactNode } from "react";
import type { DesignComponentSpec, DesignNode } from "../model/types.js";
import type { ComponentShape } from "../edit/operations.js";
import type { Radius } from "../model/values.js";
import type { BoardIndex } from "../edit/selection.js";
import type { AlignMode } from "../edit/align.js";
import type { LayoutBox } from "../edit/autolayout.js";
import { followConstraints, movable, resizable } from "../edit/transform.js";
import { designText } from "../i18n.js";
import { MIXED, NumberField, type FieldValue } from "./fields/number-field.js";
import type { TokenOption } from "./fields/token-button.js";

export type InspectorTab = "design" | "prototype" | "code";
export type PaintList = "fills" | "strokes";
export interface InspectorTarget { board: string; node: DesignNode; index: BoardIndex }
export interface InspectorBoard { name: string; title: string; width?: number; height?: number }
export interface InspectorContext {
  targets: readonly InspectorTarget[];
  /** The boards on the current page (shown when nothing is selected). */
  boards: readonly InspectorBoard[];
  locale: "ja" | "en";
  editable: boolean;
  /** Tokens whose values are lengths (px, rem, numbers). */
  lengthTokens: readonly TokenOption[];
  /** `fontFamily` tokens, and the tokens a line height takes (`number` ratios, `dimension` lengths). */
  fontFamilyTokens?: readonly TokenOption[];
  lineHeightTokens?: readonly TokenOption[];
  /** Tokens whose values are colours, and a resolver for previews (token → CSS colour). */
  colorTokens: readonly TokenOption[];
  resolveColor(value: string): string | undefined;
  /** Upload an image and return its asset path (absent in static output). */
  uploadImage?(file: File): Promise<string | undefined>;
  /** The gradient whose stop handles are shown on the canvas (one selected node only). */
  activeGradient?: { list: PaintList; paint: number };
  setActiveGradient(value: { list: PaintList; paint: number } | undefined): void;
  /** Characters last selected while editing a text (formatting then applies to them only). */
  textRange?: { board: string; id: string; start: number; end: number };
  clearTextRange(): void;
  /** Align or distribute the selection (measured on the canvas). Absent when nothing can move. */
  arrange?: { align(mode: AlignMode): void; distribute(axis: "x" | "y"): void; canDistribute: boolean };
  /** Where the browser laid a node out in its parent (absent without a drawn canvas). */
  measure?(board: string, id: string): LayoutBox | undefined;
  /** Add or remove a frame's auto layout (its children move too, so it is not a plain `update`). */
  autoLayout?: { add(board: string, id: string): void; remove(board: string, id: string): void; addGrid(board: string, id: string): void };
  /** Instances: the component's title, going to the main component, and putting overrides back. */
  instance?: {
    title(component: string): string | undefined;
    goTo(component: string): void;
    /** The given override paths of one instance (and what is under them), or all of them. */
    reset(board: string, instance: string, paths?: string[]): void;
    /** Replace the instance with the plain tree it shows. */
    detach(board: string, instance: string): void;
  };
  /** Components: what a board row draws, their definitions, and changes to their shape. */
  component?: {
    of(board: string): { name: string; spec: DesignComponentSpec; variant?: string } | undefined;
    spec(name: string): DesignComponentSpec | undefined;
    list: readonly { name: string; title: string }[];
    /** One operation on a component's shape (variants, properties). */
    change(name: string, edit: (shape: ComponentShape) => ComponentShape | undefined): void;
    /** Duplicate the variant a row draws, and select the copy. */
    duplicate(board: string): void;
  };
  /** The canvas's shared styles: their names, making one from a node, updating one from a node, the list. */
  styles?: {
    names: readonly string[];
    /** The values of each style (applying one clears the node's own values for what it sets). */
    values: Readonly<Record<string, import("../model/types.js").SharedStyle>>;
    creatable: boolean;
    create(board: string, id: string, name: string): Promise<void>;
    update(board: string, id: string, name: string): void;
    open(): void;
  };
  /** Group, frame, boolean and mask wrappers of the selection; a boolean's operation; removing a mask. */
  structure?: {
    group(): void; frame(): void; ungroup(): void; mask(): void;
    boolean(operation: import("../edit/structure-ops.js").BooleanOperation): void;
    setOperation(board: string, id: string, operation: import("../edit/structure-ops.js").BooleanOperation): void;
    clearMask(board: string, id: string): void;
  };
  /** Prototype: the page's boards (destinations), and a board's starting point. */
  prototype?: {
    boards: readonly { name: string; title: string }[];
    start(board: string): boolean;
    setStart(board: string, value: boolean): void;
  };
  /** The canvas's saved font families, and those whose files are missing. */
  /** `missingIn`: a text's first family (after tokens and shared styles) whose file is missing. */
  fonts?: { families: readonly string[]; missing: ReadonlySet<string>; missingIn?(node: DesignNode): string | undefined };
  /** Code: the resolution the canvas draws with, and the canvas's CSS (tokens and style classes). */
  code?: { ctx: import("../render/resolve.js").ResolveContext; canvas: string };
  /** Each board's implementation files. */
  implementedBy?: { files(board: string): string[]; set(board: string, files: string[]): void };
  /** Change every target; one call is one operation. `mergeKey` joins quick repeats. */
  update(patch: (target: InspectorTarget) => Partial<DesignNode> | undefined, mergeKey?: string): void;
  selectBoard(name: string): void;
  clearSelection(): void;
}
export interface InspectorSection {
  id: string;
  tab: InspectorTab;
  when(context: InspectorContext): boolean;
  render(context: InspectorContext): ReactNode;
}

/** Other tickets add their sections here (fills, styles, prototype, code…), in display order. */
export const inspectorSections: InspectorSection[] = [];
export function registerSection(section: InspectorSection, options: { before?: string } = {}) {
  const at = inspectorSections.findIndex(item => item.id === section.id);
  if (at >= 0) { inspectorSections[at] = section; return; }
  const before = options.before === undefined ? -1 : inspectorSections.findIndex(item => item.id === options.before);
  if (before >= 0) inspectorSections.splice(before, 0, section); else inspectorSections.push(section);
}

/** One value for all targets, or MIXED when they differ. */
export function shared<T>(targets: readonly InspectorTarget[], read: (node: DesignNode) => T): T | typeof MIXED {
  const values = targets.map(target => read(target.node));
  return values.every(value => JSON.stringify(value) === JSON.stringify(values[0])) ? values[0]! : MIXED;
}
const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];
const field = (context: InspectorContext, key: string, label: keyof typeof designText, value: FieldValue,
  commit: (value: number | string, step: boolean) => void, options: { min?: number; max?: number; scale?: number; suffix?: string; tokens?: boolean } = {}) =>
  <NumberField key={key} testId={`design-field-${key}`} label={t(context, label)} value={value} onCommit={commit}
    mixedLabel={t(context, "mixed")} disabled={!context.editable} min={options.min} max={options.max}
    scale={options.scale} suffix={options.suffix} tokens={options.tokens ? context.lengthTokens : undefined} />;
const ids = (context: InspectorContext) => context.targets.map(target => `${target.board}/${target.node.id}`).sort().join(",");

registerSection({
  id: "position", tab: "design",
  when: context => context.targets.length > 0,
  render: context => {
    // Each target alone: the board root resizes only; flow children neither move nor resize here.
    const all = (check: (index: BoardIndex, ids: string[]) => string[]) => context.targets.every(target =>
      check(target.index, [target.node.id]).length > 0);
    const canMove = all(movable), canResize = all(resizable);
    const sizeValue = (key: "width" | "height") => {
      const values = context.targets.map(target => target.node.sizing?.[key]
        ? context.measure?.(target.board, target.node.id)?.[key] ?? target.node[key]
        : target.node[key] ?? context.measure?.(target.board, target.node.id)?.[key]);
      return values.every(value => value === values[0]) ? values[0] : MIXED;
    };
    const set = (key: "x" | "y" | "width" | "height" | "rotation") => (value: number | string, step: boolean) =>
      context.update(target => {
        if (key !== "width" && key !== "height") return { [key]: Number(value) };
        // Typing a size makes that side fixed (Hug and Fill would ignore it).
        const sizing = { ...target.node.sizing };
        const fixed = sizing[key] === "hug" || sizing[key] === "fill";
        delete sizing[key];
        const size = Math.max(1, Number(value)), node = target.node;
        // A free frame's children follow their constraints, in the same operation.
        const children = followConstraints(node, { width: node.width ?? 0, height: node.height ?? 0 },
          { width: key === "width" ? size : node.width ?? 0, height: key === "height" ? size : node.height ?? 0 });
        return { [key]: size, ...(fixed ? { sizing: Object.keys(sizing).length ? sizing : undefined } : {}),
          ...(children ? { children } : {}) } as Partial<DesignNode>;
      }, step ? `inspect:${key}:${ids(context)}` : undefined);
    return <section className="design-inspector-section" aria-labelledby="design-section-position">
      <h2 id="design-section-position">{t(context, "sectionPosition")}</h2>
      <div className="design-field-grid">
        {canMove && field(context, "x", "fieldX", shared(context.targets, node => node.x ?? 0), set("x"))}
        {canMove && field(context, "y", "fieldY", shared(context.targets, node => node.y ?? 0), set("y"))}
        {canResize && field(context, "width", "fieldWidth", sizeValue("width"), set("width"), { min: 1 })}
        {canResize && field(context, "height", "fieldHeight", sizeValue("height"), set("height"), { min: 1 })}
        {canMove && field(context, "rotation", "fieldRotation", shared(context.targets, node => node.rotation ?? 0), set("rotation"), { suffix: "°" })}
      </div>
    </section>;
  }
});

const BLENDS = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn",
  "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity"] as const;
registerSection({
  id: "layer", tab: "design",
  when: context => context.targets.length > 0,
  render: context => {
    const blend = shared(context.targets, node => node.blendMode ?? "normal");
    return <section className="design-inspector-section" aria-labelledby="design-section-layer">
      <h2 id="design-section-layer">{t(context, "sectionLayer")}</h2>
      <div className="design-field-grid">
        {field(context, "opacity", "fieldOpacity", shared(context.targets, node => node.opacity ?? 1),
          (value, step) => context.update(() => ({ opacity: Math.min(1, Math.max(0, Number(value))) }),
            step ? `inspect:opacity:${ids(context)}` : undefined), { min: 0, max: 100, scale: 100, suffix: "%" })}
        <div className="design-field">
          <label htmlFor="design-field-blend">{t(context, "fieldBlend")}</label>
          <select id="design-field-blend" data-testid="design-field-blend" disabled={!context.editable}
            value={blend === MIXED ? "" : blend} onChange={event => {
              const value = event.target.value;
              if (value) context.update(() => ({ blendMode: value === "normal" ? undefined : value }));
            }}>
            {blend === MIXED && <option value="">{t(context, "mixed")}</option>}
            {BLENDS.map(mode => <option key={mode} value={mode}>{t(context, `blend_${mode.replace(/-/g, "_")}` as keyof typeof designText)}</option>)}
          </select>
        </div>
      </div>
      {/* Frames: what goes past the edge is hidden (Figma's "Clip content"). */}
      {context.targets.every(target => target.node.type === "frame") && (() => {
        const clip = shared(context.targets, node => (node as { clip?: boolean }).clip === true);
        return <div className="design-checks"><label>
          <input type="checkbox" data-testid="design-field-clip" disabled={!context.editable} checked={clip === true}
            ref={element => { if (element) element.indeterminate = clip === MIXED; }}
            onChange={event => context.update(() => ({ clip: event.target.checked || undefined }) as Partial<DesignNode>)} />
          {t(context, "fieldClip")}
        </label></div>;
      })()}
    </section>;
  }
});

const CORNERS = ["radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft"] as const;
const rounded = new Set(["frame", "rectangle", "image", "instance"]);
const corner = (radius: Radius | undefined, i: number) => Array.isArray(radius) ? radius[i] : radius ?? 0;
registerSection({
  id: "radius", tab: "design",
  when: context => context.targets.length > 0 && context.targets.every(target => rounded.has(target.node.type)),
  render: context => <section className="design-inspector-section" aria-labelledby="design-section-radius">
    <h2 id="design-section-radius">{t(context, "sectionRadius")}</h2>
    <div className="design-field-grid">
      {CORNERS.map((label, i) => field(context, `radius-${i}`, label, shared(context.targets, node => corner(node.radius, i)),
        (value, step) => context.update(target => {
          const next = [0, 1, 2, 3].map(n => corner(target.node.radius, n)) as [Radius, Radius, Radius, Radius];
          next[i] = typeof value === "number" ? Math.max(0, value) : value as Radius;
          // Four equal corners are saved as one value.
          const same = next.every(item => JSON.stringify(item) === JSON.stringify(next[0]));
          return { radius: (same ? (next[0] === 0 ? undefined : next[0]) : next) as DesignNode["radius"] };
        }, step ? `inspect:radius-${i}:${ids(context)}` : undefined), { min: 0, tokens: true }))}
    </div>
  </section>
});

registerSection({
  id: "shape", tab: "design",
  when: context => context.targets.length > 0 && context.targets.every(target =>
    target.node.type === "polygon" || target.node.type === "star"),
  render: context => {
    const allStars = context.targets.every(target => target.node.type === "star");
    return <section className="design-inspector-section" aria-labelledby="design-section-shape">
      <h2 id="design-section-shape">{t(context, "sectionShape")}</h2>
      <div className="design-field-grid">
        {field(context, "pointCount", "fieldPointCount",
          shared(context.targets, node => node.type === "polygon" || node.type === "star" ? node.pointCount : 0),
          (value, step) => {
            const pointCount = Math.min(60, Math.max(3, Math.round(Number(value))));
            context.update(target => target.node.type === "polygon" || target.node.type === "star"
              ? { pointCount } : undefined, step ? `inspect:pointCount:${ids(context)}` : undefined);
          }, { min: 3, max: 60 })}
        {allStars && field(context, "innerRadius", "fieldInnerRadius",
          shared(context.targets, node => node.type === "star" ? node.innerRadius : 0),
          (value, step) => {
            const innerRadius = Math.min(1, Math.max(0, Number(value)));
            context.update(target => target.node.type === "star" ? { innerRadius } : undefined,
              step ? `inspect:innerRadius:${ids(context)}` : undefined);
          }, { min: 0, max: 100, scale: 100, suffix: "%" })}
      </div>
    </section>;
  }
});

registerSection({
  id: "boards", tab: "design",
  when: context => context.targets.length === 0,
  render: context => <section className="design-inspector-section" aria-labelledby="design-section-boards">
    <h2 id="design-section-boards">{t(context, "sectionBoards")}</h2>
    {context.boards.length ? <ul className="design-board-list">
      {context.boards.map(board => <li key={board.name}>
        <Button type="button" data-testid={`design-inspector-board-${board.name}`} onClick={() => context.selectBoard(board.name)}>
          <span>{board.title}</span><span className="design-token-value">{board.width ?? "?"}×{board.height ?? "?"}</span>
        </Button>
      </li>)}
    </ul> : <p>{t(context, "noBoards")}</p>}
  </section>
});
