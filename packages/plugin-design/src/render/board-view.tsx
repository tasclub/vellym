import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { PluginFileRecord } from "@vellym/plugin-api";
import type {
  DesignBoardSpec, DesignCanvasSpec, DesignComponentSpec, DesignNode, DesignStylesSpec
} from "../model/types.js";
import type { DesignNotice } from "../model/index.js";
import { designText } from "../i18n.js";
import { mergeTokens } from "../tokens/dtcg.js";
import { resolveTokens, tokenToCss } from "../tokens/resolve.js";
import { resolveResolver } from "../tokens/resolver.js";
import { TextEditingContext, TextEditor, useTextEditing, type TextEditing } from "./text-edit.js";
import { nodeCss, type ParentLayout, type StrokeDefinition, type StrokeOverlay } from "./css.js";
import { resolveNode, resolveValue, type ResolveContext } from "./resolve.js";
import { vectorPath, type VectorNode, type VectorPath } from "./vector.js";
import { designAssetUrl, fontFaceCss } from "./fonts.js";
// @ts-expect-error esbuild imports the stylesheet as text, not a runtime CSS module.
import boardCss from "../design.css";

const LocaleContext = createContext("en");
export interface DesignRow<S> { name: string; title?: string; hash?: string; relativePath: string; spec: S }
export interface CanvasRendererData {
  canvas?: DesignRow<DesignCanvasSpec>;
  boards: DesignRow<DesignBoardSpec>[];
  components: DesignRow<DesignComponentSpec>[];
  styles: DesignRow<DesignStylesSpec>[];
  tokenFiles: PluginFileRecord[];
  notices: DesignNotice[];
}

function relativeFile(canvas: string, reference: string): string {
  const parts = canvas.split("/").slice(0, -1);
  for (const part of reference.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

export function canvasResolution(data: CanvasRendererData, modes: Readonly<Record<string, string>> = {}) {
  const canvas = data.canvas;
  const files = data.tokenFiles ?? [];
  const settings = canvas?.spec.tokens;
  const resolverPath = settings?.resolver && relativeFile(canvas!.relativePath, settings.resolver);
  const resolver = files.find(file => file.relativePath === resolverPath);
  const selected = (settings?.files ?? []).map(file => files.find(source =>
    source.relativePath === relativeFile(canvas!.relativePath, file))).filter(file => file !== undefined);
  const resolution = resolver
    ? resolveResolver(resolver.value, files, modes, resolver.relativePath)
    : { ...resolveTokens(selected.reduce<unknown>((result, file) => mergeTokens(result, file.value), {})), modifiers: {} };
  const tokens: Record<string, string | number> = Object.create(null);
  const tokenTypes: Record<string, string> = Object.create(null);
  for (const token of resolution.tokens) {
    const css = token.type && tokenToCss(token.type, token.value);
    if (css !== undefined) tokens[token.path] = token.type === "number" ? Number(css) : css;
    if (token.type) tokenTypes[token.path] = token.type;
  }
  const context: ResolveContext = {
    tokens, tokenTypes, assetUrl: designAssetUrl,
    styles: Object.assign({}, ...data.styles.map(row => row.spec.styles)),
    components: Object.fromEntries(data.components.map(row => [row.name, row.spec]))
  };
  return { context, modifiers: resolution.modifiers };
}

const svgAttributes = (attributes: object) =>
  Object.fromEntries(Object.entries(attributes).map(([key, value]) =>
    [key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()), value]));

function Definitions({ definitions }: { definitions: StrokeDefinition[] }) {
  return <defs>{definitions.map(def => {
    const children = <>
      {def.stops?.map((stop, i) => <stop key={i} offset={stop.offset} stopColor={stop.color} />)}
      {def.image && <image href={def.image.href} width="1" height="1"
        preserveAspectRatio={def.image.fit === "fill" ? "none" : def.image.fit === "contain" ? "xMidYMid meet" : "xMidYMid slice"} />}
      {def.background && <foreignObject width="1" height="1"><div style={{ width: "100%", height: "100%", background: def.background }} /></foreignObject>}
    </>;
    if (def.type === "linearGradient") return <linearGradient key={def.id} id={def.id} {...def.attributes}>{children}</linearGradient>;
    if (def.type === "radialGradient") return <radialGradient key={def.id} id={def.id} {...def.attributes}>{children}</radialGradient>;
    return <pattern key={def.id} id={def.id} {...def.attributes}>{children}</pattern>;
  })}</defs>;
}

/**
 * One side, from a nested viewport anchored at its edge (bottom and right sit at 100%). A plain side is
 * a filled strip as long as the (grown) box, so a gradient spans the box; a dashed side is a line (an
 * SVG gradient on a zero-height line's bounding box would not paint).
 */
function SideLine({ line, grow }: { line: NonNullable<StrokeOverlay["sides"]>["lines"][number]; grow: number }) {
  const far = 100000, horizontal = line.side === "top" || line.side === "bottom";
  const at = line.side === "bottom" || line.side === "right" ? -line.offset : line.offset;
  const { side: _side, offset: _offset, width, style, stroke, ...paint } = line;
  const along = `calc(100% + ${2 * grow}px)`;
  return <svg x={line.side === "right" ? "100%" : 0} y={line.side === "bottom" ? "100%" : 0} overflow="visible" data-stroke-side={line.side}>
    {paint["stroke-dasharray"]
      ? <line {...svgAttributes(paint)} stroke={stroke} strokeWidth={width} style={style}
        {...(horizontal ? { x1: -far, x2: far, y1: at, y2: at } : { x1: at, x2: at, y1: -far, y2: far })} />
      : <rect fill={stroke} opacity={paint.opacity} style={style}
        {...(horizontal ? { x: -grow, width: along, y: at - width / 2, height: width } : { y: -grow, height: along, x: at - width / 2, width })} />}
  </svg>;
}

function StrokeLayer({ overlay }: { overlay: StrokeOverlay }) {
  const sides = overlay.sides;
  return <svg data-testid="design-stroke-overlay" width="100%" height="100%"
    style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "visible" }}>
    <Definitions definitions={overlay.definitions} />
    {sides && <>
      <defs><clipPath id={sides.id}>
        <rect x={-sides.grow} y={-sides.grow} width={`calc(100% + ${2 * sides.grow}px)`} height={`calc(100% + ${2 * sides.grow}px)`} rx={sides.rx} />
      </clipPath></defs>
      <g clipPath={`url(#${sides.id})`}>{sides.lines.map((line, i) => <SideLine key={i} line={line} grow={sides.grow} />)}</g>
    </>}
    {overlay.rects.map((rect, i) => <rect key={i} {...svgAttributes(rect)} style={{
      ...rect.style, ...(overlay.radius ? { rx: undefined, borderRadius: overlay.radius } : {})
    }} />)}
  </svg>;
}

const isVector = (node: DesignNode): node is VectorNode =>
  ["ellipse", "line", "polygon", "star", "path", "rectangle"].includes(node.type);

type BooleanRenderer = ReturnType<typeof import("./boolean.js").createBooleanPathRenderer>;
async function geometry(node: DesignNode, renderer: BooleanRenderer, path: string): Promise<VectorPath> {
  if (node.type === "boolean") {
    const children = await Promise.all(node.children.filter(child => child.visible !== false).map(async child => {
      const result = await geometry(child, renderer, `${path}/${child.id}`);
      const angle = (child.rotation ?? 0) * Math.PI / 180;
      const c = Math.cos(angle), s = Math.sin(angle), cx = (child.width ?? 0) / 2, cy = (child.height ?? 0) / 2;
      return { ...result, transform: [c, s, -s, c, (child.x ?? 0) + cx - c * cx + s * cy,
        (child.y ?? 0) + cy - s * cx - c * cy] as const };
    }));
    return { d: await renderer.render(path, node.operation, children), fillRule: "nonzero" };
  }
  return isVector(node) ? vectorPath(node) : { d: "", fillRule: "nonzero" };
}

function Vector({ node, ctx, path }: { node: DesignNode; ctx: ResolveContext; path: string }) {
  const [booleanPath, setBooleanPath] = useState<VectorPath>();
  const renderer = useRef<BooleanRenderer | undefined>(undefined);
  useEffect(() => {
    if (node.type !== "boolean") return;
    let active = true;
    setBooleanPath(undefined);
    void import("./boolean.js").then(async module => {
      renderer.current ??= module.createBooleanPathRenderer();
      const result = await geometry(node, renderer.current, path);
      if (active) setBooleanPath(result);
    });
    return () => { active = false; };
  }, [node, path]);
  useEffect(() => () => renderer.current?.clear(), []);
  const shape = node.type === "boolean" ? booleanPath : isVector(node) ? vectorPath(node) : undefined;
  if (!shape) return null;
  const id = `${path}-clip`;
  const w = node.width ?? 0, h = node.height ?? 0;
  const fills = nodeCss({ ...node, type: "rectangle", strokes: [], shadows: [], opacity: 1, blur: 0 } as DesignNode, undefined, ctx).declarations;
  // SVG owns geometry; foreignObject keeps the exact CSS paint stacking semantics.
  const background: CSSProperties = Object.fromEntries(Object.entries(fills).filter(([key]) => key.startsWith("background")));
  const stroke = nodeCss({ ...node, type: "rectangle", fills: [], strokeDash: node.strokeDash ?? [1] } as DesignNode,
    undefined, { ...ctx, strokeIdPrefix: path }).strokeOverlay;
  const width = resolveValue(node.strokeWidth ?? 1, ctx);
  const strokeWidth = typeof width === "number" ? width : width ?? 1;
  // Open lines have no interior to clip against.
  const align = node.type === "line" ? "center" : node.strokeAlign ?? "inside";
  return <svg data-testid="design-vector" width="100%" height="100%" style={{ overflow: "visible" }}>
    <defs>
      <clipPath id={id}><path d={shape.d} fillRule={shape.fillRule} clipRule={shape.fillRule} /></clipPath>
      <mask id={`${id}-outside`} maskUnits="userSpaceOnUse" x="-100%" y="-100%" width="300%" height="300%">
        <rect x="-100%" y="-100%" width="300%" height="300%" fill="white" />
        <path d={shape.d} fill="black" fillRule={shape.fillRule} />
      </mask>
    </defs>
    <foreignObject width={w} height={h} clipPath={`url(#${id})`}>
      <div style={{ width: "100%", height: "100%", ...background }} />
    </foreignObject>
    {stroke && <><Definitions definitions={stroke.definitions} />
      {stroke.rects.map((rect, i) => <path key={i} d={shape.d} fill="none" stroke={rect.stroke}
        strokeWidth={align === "center" ? strokeWidth : `calc(${typeof strokeWidth === "number" ? `${strokeWidth}px` : strokeWidth} * 2)`}
        strokeDasharray={node.strokeDash?.join(" ")} strokeLinecap={node.strokeCap} strokeLinejoin={node.strokeJoin}
        clipPath={align === "inside" ? `url(#${id})` : undefined}
        mask={align === "outside" ? `url(#${id}-outside)` : undefined}
        opacity={rect.opacity} style={rect.style as CSSProperties} />)}
    </>}
  </svg>;
}

/** A mask's outline in its parent's coordinates: its own path (a box for non-vector nodes). */
function maskPath(node: DesignNode): string {
  try {
    return isVector(node) ? vectorPath(node).d : vectorPath({ ...node, type: "rectangle" } as VectorNode).d;
  } catch { return ""; }
}
function maskTransform(node: DesignNode): string {
  const cx = (node.width ?? 0) / 2, cy = (node.height ?? 0) / 2;
  return `translate(${node.x ?? 0} ${node.y ?? 0})${node.rotation ? ` rotate(${node.rotation} ${cx} ${cy})` : ""}`;
}

/**
 * Whether a subtree reads the resolution (shared styles, tokens, assets, components). One that
 * does not draws the same whatever the resolution is, so a style or token change skips it.
 * Nodes are immutable, so the answer is kept per node object.
 */
const readsContext = new WeakMap<object, boolean>();
const TOKEN = /\{[^{}]+\}/;
function usesContext(node: DesignNode): boolean {
  const known = readsContext.get(node);
  if (known !== undefined) return known;
  const own = (value: unknown): boolean => typeof value === "string" ? TOKEN.test(value)
    : Array.isArray(value) ? value.some(own) : !!value && typeof value === "object" && Object.values(value).some(own);
  const result = !!node.styles?.length || node.type === "instance" || node.type === "image"
    || [...node.fills ?? [], ...node.strokes ?? []].some(paint => paint.type === "image")
    || Object.entries(node).some(([key, value]) => key !== "children" && own(value))
    || ("children" in node && Array.isArray(node.children) && (node.children as DesignNode[]).some(usesContext));
  readsContext.set(node, result);
  return result;
}
const sameParent = (a?: ParentLayout, b?: ParentLayout) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));
/** A node redraws only when it (or its parent's layout) changed, or the resolution it reads did. */
const NodeView = memo(NodeViewDraw, (a, b) => a.node === b.node && a.path === b.path && sameParent(a.parent, b.parent)
  && (a.ctx === b.ctx || !usesContext(b.node)));

function NodeViewDraw({ node, parent, ctx, path }: { node: DesignNode; parent?: ParentLayout; ctx: ResolveContext; path: string }) {
  const locale = useContext(LocaleContext);
  const editing = useTextEditing();
  const vector = ["ellipse", "line", "polygon", "star", "path", "boolean"].includes(node.type);
  const css = nodeCss(vector ? { ...node, fills: [], strokes: [] } as DesignNode : node, parent, { ...ctx, strokeIdPrefix: path });
  let content;
  if (vector) content = <Vector node={node} ctx={ctx} path={path} />;
  else if (node.type === "text" && editing?.id === node.id) content = <TextEditor resolved={node} ctx={ctx} />;
  else if (node.type === "text") content = node.spans ? node.spans.map((span, i) => {
    const style = nodeCss({ id: `${node.id}-${i}`, type: "text", ...span }, undefined, ctx).declarations;
    const { position: _position, boxSizing: _boxSizing, width: _width, whiteSpace: _whiteSpace, ...appearance } = style;
    return <span key={i} style={appearance as CSSProperties}>{span.text}</span>;
  }) : node.text;
  else if (node.type === "image") content = <img src={node.fit === "tile" ? undefined : ctx.assetUrl?.(node.asset)}
    alt={node.alt ?? ""} style={{ width: "100%", height: "100%", display: "block", objectFit: css.declarations.objectFit as CSSProperties["objectFit"],
      visibility: node.fit === "tile" ? "hidden" : undefined }} />;
  else if (node.type === "frame" || node.type === "group") {
    const parentLayout = { ...(node.type === "frame" ? node.layout : {}), width: node.width, height: node.height };
    const view = (child: DesignNode) => <NodeView key={child.id} node={child} parent={parentLayout} ctx={ctx} path={`${path}-${child.id.length}-${child.id}`} />;
    // A mask (free placement only) clips the siblings above it; the mask itself is not painted.
    const flow = node.type === "frame" && (node.layout?.display === "flex" || node.layout?.display === "grid");
    const at = flow ? -1 : node.children.findIndex(child => child.mask && child.visible !== false);
    if (at < 0) content = node.children.map(view);
    else {
      const mask = node.children[at]!, clip = `${path}-mask-${mask.id.length}-${mask.id}`;
      content = <>
        {node.children.slice(0, at).map(view)}
        {view({ ...mask, opacity: 0 } as DesignNode)}
        <svg aria-hidden="true" width="0" height="0" style={{ position: "absolute" }}>
          <clipPath id={clip} clipPathUnits="userSpaceOnUse"><path d={maskPath(mask)} transform={maskTransform(mask)} /></clipPath>
        </svg>
        <div data-mask={mask.id} className="design-mask" style={{ position: "absolute", inset: 0, clipPath: `url(#${clip})` }}>{node.children.slice(at + 1).map(view)}</div>
      </>;
    }
  } else if (node.type === "instance") content = <span role="alert">{designText.componentMissing[locale === "ja" ? "ja" : "en"]}</span>;
  // Middle/bottom text sits in one column so its runs stay on shared lines.
  if (node.type === "text" && (node.verticalAlign === "middle" || node.verticalAlign === "bottom")) content = <div style={{ minWidth: 0 }}>{content}</div>;
  return <div data-testid={`design-node-${node.id}`} data-node-id={node.id} data-node-type={node.type}
    style={css.declarations as CSSProperties}>{content}{css.strokeOverlay && <StrokeLayer overlay={css.strokeOverlay} />}</div>;
}

export interface NodeEvent {
  boardName: string;
  nodeId: string;
  trigger: "click" | "hover-enter" | "hover-leave" | "press" | "release";
  rect: DOMRect;
}
interface BoardViewProps {
  board: DesignRow<DesignBoardSpec>;
  context: ResolveContext;
  fontsCss: string;
  locale?: string;
  onNodeEvent?: (event: NodeEvent) => void;
  /** The text being edited in place on this board, if any. */
  editing?: TextEditing;
}

/** The board hash gates tree work; dependencies invalidate only when their content changes. */
export const BoardView = memo(function BoardView({ board, context, fontsCss, locale = "en", onNodeEvent, editing }: BoardViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [shadow, setShadow] = useState<ShadowRoot>();
  useLayoutEffect(() => {
    if (host.current) setShadow(host.current.shadowRoot ?? host.current.attachShadow({ mode: "open" }));
  }, []);
  const root = useMemo(() => resolveNode(board.spec.root, context, { instancePaths: true }), [board.hash, board.spec.root, context]);
  useEffect(() => {
    if (!shadow || !onNodeEvent) return;
    const ids = new Set<string>();
    const visit = (node: DesignNode) => {
      if (node.reactions?.length) ids.add(node.id);
      if ("children" in node && Array.isArray(node.children)) node.children.forEach(visit);
    };
    visit(root);
    const reactionNode = (target: EventTarget | null) => {
      for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
        if (ids.has(node.getAttribute("data-node-id") ?? "")) return node;
      }
      return undefined;
    };
    const listeners = (["click", "pointerdown", "pointerup", "pointerover", "pointerout"] as const).map(type => {
      const listener = (event: Event) => {
        const node = reactionNode(event.target);
        if (!node) return;
        if (event instanceof PointerEvent && event.button > 0) return;
        const related = event instanceof PointerEvent ? event.relatedTarget : null;
        if ((type === "pointerover" || type === "pointerout") && reactionNode(related) === node) return;
        onNodeEvent({ boardName: board.name, nodeId: node.getAttribute("data-node-id")!,
          trigger: type === "click" ? "click" : type === "pointerdown" ? "press" : type === "pointerup" ? "release" :
            type === "pointerover" ? "hover-enter" : "hover-leave", rect: node.getBoundingClientRect() });
      };
      shadow.addEventListener(type, listener);
      return () => shadow.removeEventListener(type, listener);
    });
    return () => listeners.forEach(remove => remove());
  }, [shadow, root, board.name, onNodeEvent]);
  return <div data-testid={`design-board-${board.name}`} ref={host} style={{
    position: "absolute", left: board.spec.x, top: board.spec.y, width: root.width, height: root.height,
    contentVisibility: "auto", containIntrinsicSize: `${root.width ?? 0}px ${root.height ?? 0}px`
  }}>{shadow && createPortal(<><style>{boardCss + "\n" + fontsCss}</style>
    <LocaleContext.Provider value={locale}><TextEditingContext.Provider value={editing}>
      <div className="design-board-content"><NodeView node={root} ctx={context} path={board.name} /></div>
    </TextEditingContext.Provider></LocaleContext.Provider>
  </>, shadow)}</div>;
}, (a, b) => a.board.name === b.board.name && (a.board.hash !== undefined && b.board.hash !== undefined
  ? a.board.hash === b.board.hash : a.board === b.board) && a.context === b.context && a.fontsCss === b.fontsCss && a.locale === b.locale
  && a.onNodeEvent === b.onNodeEvent && a.editing === b.editing);
