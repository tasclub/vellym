import { indexBoard } from "../edit/selection.js";
import { updateNodes } from "../edit/transform.js";
import type { InspectorContext, PaintList } from "../panels/sections.js";
import { byBoard, type CanvasModel } from "./model.js";
import { measureLayout } from "./overlay.js";
import { isInside, resetOverrides, writeOverride } from "../edit/components.js";
import { splitVariantRow } from "../edit/operations.js";

const lengthLike = (value: unknown) => typeof value === "number" || /^-?\d*\.?\d+(?:px|rem|em)?$/.test(String(value));
const colorLike = (value: unknown) => typeof value === "string" && /^(?:#|rgba?\(|hsla?\(|color\(|oklch\(|oklab\(|lab\(|lch\()/i.test(value);

/** The right panel's context: the selection as nodes, tokens for its fields, and one-operation updates. */
export function inspectorContext(m: CanvasModel, extra: {
  tokens: Readonly<Record<string, string | number>>;
  /** DTCG `$type` per token: fields offer the tokens of their types (values decide when it is missing). */
  tokenTypes?: Readonly<Record<string, string>>;
  editable: boolean;
  activeGradient?: { list: PaintList; paint: number };
  setActiveGradient: InspectorContext["setActiveGradient"];
  textRange?: InspectorContext["textRange"];
  clearTextRange(): void;
  arrange?: InspectorContext["arrange"];
  /** Called before a change so a text being edited is committed first. */
  beforeChange(): void;
  autoLayout?: InspectorContext["autoLayout"];
  styles?: InspectorContext["styles"];
  structure?: InspectorContext["structure"];
  prototype?: InspectorContext["prototype"];
  fonts?: InspectorContext["fonts"];
  code?: InspectorContext["code"];
  implementedBy?: InspectorContext["implementedBy"];
  components?: { isComponent(name: string): boolean; goTo(name: string): void; title(name: string): string | undefined;
    detach(board: string, instance: string): void; change: NonNullable<InspectorContext["component"]>["change"];
    duplicate(board: string): void };
}): InspectorContext {
  const { store, selected, geometry, context, t } = m;
  const pick = (types: readonly string[], test: (value: unknown) => boolean) => Object.entries(extra.tokens)
    .filter(([path, value]) => { const type = extra.tokenTypes?.[path]; return type ? types.includes(type) : test(value); })
    .map(([path, value]) => ({ path, value })).sort((a, b) => a.path.localeCompare(b.path));
  const inspector: InspectorContext = {
    targets: selected.flatMap(item => {
      const board = geometry.find(row => row.name === item.board), node = board?.index.get(item.id)?.node;
      return board && node ? [{ board: item.board, node, index: board.index }] : [];
    }),
    boards: m.boards.filter(board => !extra.components?.isComponent(board.name)).map(board => ({ name: board.name, title: board.title ?? board.name,
      width: board.spec.root.width, height: board.spec.root.height })),
    locale: m.locale, editable: extra.editable, lengthTokens: pick(["dimension"], lengthLike), colorTokens: pick(["color"], colorLike),
    fontFamilyTokens: pick(["fontFamily"], () => false), lineHeightTokens: pick(["number", "dimension"], lengthLike),
    resolveColor: value => {
      const token = /^\{(.+)\}$/.exec(value)?.[1];
      const resolved = token ? extra.tokens[token] : value;
      return typeof resolved === "string" ? resolved : undefined;
    },
    ...(context.uploadAsset && store.editable ? { uploadImage: async (file: File) => {
      const result = await context.uploadAsset!(file);
      if (!result.ok) { m.setStatus(`${t("uploadFailed")}: ${result.message}`); return undefined; }
      return result.path;
    } } : {}),
    measure: (board, id) => m.world.current ? measureLayout(m.world.current, board, id) : undefined,
    ...(extra.autoLayout && extra.editable ? { autoLayout: {
      add(board, id) { extra.beforeChange(); extra.autoLayout!.add(board, id); },
      remove(board, id) { extra.beforeChange(); extra.autoLayout!.remove(board, id); },
      addGrid(board, id) { extra.beforeChange(); extra.autoLayout!.addGrid(board, id); }
    } } : {}),
    ...(extra.styles ? { styles: extra.styles } : {}),
    ...(extra.structure && extra.editable ? { structure: extra.structure } : {}),
    ...(extra.prototype ? { prototype: extra.prototype } : {}),
    ...(extra.fonts ? { fonts: extra.fonts } : {}),
    ...(extra.code ? { code: extra.code } : {}),
    ...(extra.implementedBy ? { implementedBy: extra.implementedBy } : {}),
    activeGradient: extra.activeGradient, setActiveGradient: extra.setActiveGradient,
    textRange: extra.textRange, clearTextRange: extra.clearTextRange,
    ...(extra.arrange ? { arrange: extra.arrange } : {}),
    update(patch, mergeKey) {
      // A text being edited is finished first (its blur commits what was typed), so the change
      // below applies to the latest text and the editor cannot overwrite it later.
      extra.beforeChange();
      const changes = [...byBoard(selected)].flatMap(([name]) => {
        const before = m.currentRoot(name), board = geometry.find(row => row.name === name);
        if (!before || !board) return [];
        const fresh = indexBoard(before);
        const own = inspector.targets.filter(target => target.board === name);
        const map = new Map(own.filter(target => !isInside(target.node.id)).flatMap(target => {
          const node = fresh.get(target.node.id)?.node;
          const value = node && patch({ ...target, node, index: fresh });
          return value ? [[target.node.id, value] as const] : [];
        }));
        let after = map.size ? updateNodes(before, map) : before;
        // Inside an instance, the look, text and visibility go into the instance's overrides.
        for (const target of own.filter(item => isInside(item.node.id))) {
          const value = patch(target);
          if (value) after = writeOverride(after, target.node.id, value);
        }
        return after !== before ? [{ targetName: name, before, after }] : [];
      });
      if (changes.length) store.apply({ changes, ...(mergeKey ? { mergeKey } : {}) });
    },
    ...(extra.components ? { instance: {
      title: extra.components.title, goTo: extra.components.goTo,
      detach(board, instance) { extra.beforeChange(); extra.components!.detach(board, instance); },
      reset(board, instance, paths) {
        extra.beforeChange();
        const before = m.currentRoot(board), after = before && resetOverrides(before, instance, paths);
        if (before && after && after !== before) store.apply({ changes: [{ targetName: board, before, after }] });
      }
    } } : {}),
    ...(extra.components ? { component: {
      of(board) {
        const row = splitVariantRow(board), name = row?.component ?? board;
        const spec = m.data.components.find(item => item.name === name)?.spec;
        return spec ? { name, spec, ...(row ? { variant: row.variant } : {}) } : undefined;
      },
      spec: name => m.data.components.find(item => item.name === name)?.spec,
      list: m.data.components.map(row => ({ name: row.name, title: row.title ?? row.name })),
      change(name, edit) { extra.beforeChange(); extra.components!.change(name, edit); },
      duplicate(board) { extra.beforeChange(); extra.components!.duplicate(board); }
    } } : {}),
    clearSelection() { m.setSelected([]); },
    selectBoard(name) {
      const board = geometry.find(row => row.name === name);
      const root = board && [...board.index.values()].find(item => item.depth === 0)?.node.id;
      if (root !== undefined) m.setSelected([{ board: name, id: root }]);
    }
  };
  return inspector;
}
