import type { ComponentProperty, ComponentVariant, DesignFont, DesignNode, SharedStyle } from "../model/types.js";

/** A board's place on the canvas (`DesignBoard.spec.x`/`y`), outside the node tree. */
export interface BoardPosition { x: number; y: number }
/** One committed gesture can change roots in several resources atomically in memory. */
export interface RootChange {
  targetName: string;
  field?: "root";
  before: DesignNode;
  after: DesignNode;
}
export interface PositionChange {
  targetName: string;
  field: "position";
  before: BoardPosition;
  after: BoardPosition;
}
/** A canvas's page list (`DesignCanvas.spec.pages`). */
export type DesignPage = { id: string; title?: string } & Record<string, unknown>;
export interface PagesChange {
  targetName: string;
  field: "pages";
  before: DesignPage[];
  after: DesignPage[];
}
/** Which page a board is on (`DesignBoard.spec.page`; undefined = the first page). */
export interface PageChange {
  targetName: string;
  field: "page";
  before: string | undefined;
  after: string | undefined;
}
/** A component's own shape: its root or its variants, and its properties (Figma's component set). */
export interface ComponentShape {
  root?: DesignNode;
  variants?: ComponentVariant[];
  properties?: Record<string, ComponentProperty>;
}
export interface ComponentChange {
  targetName: string;
  field: "component";
  before: ComponentShape;
  after: ComponentShape;
}
/** The shared styles of a `DesignStyles` resource (`spec.styles`). */
export interface StylesChange {
  targetName: string;
  field: "styles";
  before: Record<string, SharedStyle>;
  after: Record<string, SharedStyle>;
}
/** Which `DesignStyles` a canvas uses (`DesignCanvas.spec.styles`). */
export interface StylesRefChange {
  targetName: string;
  field: "stylesRef";
  before: string | undefined;
  after: string | undefined;
}
/** Which token files and Resolver a canvas uses (`DesignCanvas.spec.tokens`). */
export interface TokensRefChange {
  targetName: string;
  field: "tokensRef";
  before: CanvasTokens | undefined;
  after: CanvasTokens | undefined;
}
/** Whether a board is a prototype's starting point (`DesignBoard.spec.startingPoint`). */
export interface StartChange {
  targetName: string;
  field: "start";
  before: boolean | undefined;
  after: boolean | undefined;
}
/** The canvas's saved fonts (`DesignCanvas.spec.fonts`). */
export interface FontsChange {
  targetName: string;
  field: "fonts";
  before: DesignFont[];
  after: DesignFont[];
}
/** A board's implementation files (`DesignBoard.spec.implementedBy`, paths from the Git root). */
export interface ImplementedByChange {
  targetName: string;
  field: "implementedBy";
  before: string[];
  after: string[];
}
export interface CanvasTokens { files: string[]; resolver?: string; [key: string]: unknown }
export type DesignChange = RootChange | PositionChange | PagesChange | PageChange | ComponentChange | StylesChange | StylesRefChange
  | TokensRefChange | StartChange | FontsChange | ImplementedByChange;
/** A variant drawn on the canvas is a row of its own: `<component>#<variant id>`. */
export const variantRowName = (component: string, variant: string) => `${component}#${variant}`;
export function splitVariantRow(name: string): { component: string; variant: string } | undefined {
  const at = name.indexOf("#");
  return at < 0 ? undefined : { component: name.slice(0, at), variant: name.slice(at + 1) };
}
export interface DesignOperation {
  changes: DesignChange[];
  /** Only repeated nudges use a key. Drags and input commits are separate operations. */
  mergeKey?: string;
}
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const fieldOf = (change: DesignChange) => change.field ?? "root";

export function mergeOperations(first: DesignOperation, last: DesignOperation): DesignOperation | undefined {
  if (!first.mergeKey || first.mergeKey !== last.mergeKey ||
      first.changes.length !== last.changes.length) return;
  const changes = first.changes.map(change => {
    const next = last.changes.find(row => row.targetName === change.targetName && fieldOf(row) === fieldOf(change));
    return next && sameValue(change.after, next.before) ? { ...change, after: next.after } as DesignChange : undefined;
  });
  if (changes.some(change => !change)) return;
  return { mergeKey: first.mergeKey, changes: changes as DesignChange[] };
}
