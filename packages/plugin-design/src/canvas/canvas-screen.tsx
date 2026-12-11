import { Button } from "@vellym/plugin-api/ui";
import { isImeComposing } from "../keyboard.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { DesignIcon } from "../panels/icons.js";
import { missingFamily } from "../render/font-families.js";
import type { PluginViewProps } from "@vellym/plugin-api/react";
import { BoardView, canvasResolution, type CanvasRendererData } from "../render/board-view.js";
import { fontFaceCss } from "../render/fonts.js";
// @ts-expect-error esbuild imports stylesheets as text.
import canvasCss from "../design.css";
import { Pages } from "./pages.js";
import { Notes } from "./notes.js";
import { useViewport, type Bounds } from "./viewport.js";
import { ZoomControl } from "./zoom-control.js";
import { useDesignEdit } from "../edit/use-edit.js";
import { children, indexBoard, parents, selectable, type Selection } from "../edit/selection.js";
import { Overlay } from "./overlay.js";
import { Presentation } from "./presentation.js";
import { Toolbar } from "../tools/toolbar.js";
import { TOOL_KEYS, type Tool } from "../tools/shape-tools.js";
import { Inspector } from "../panels/inspector.js";
import { LeftPanel } from "../panels/left-panel.js";
import { Layers } from "../panels/layers.js";
import type { PaintList } from "../panels/sections.js";
import { isGradient } from "../panels/gradient-axis.js";
import { type Handle } from "../edit/transform.js";
import { createModel, editableTarget } from "./model.js";
import { usePreviews, useTransform } from "./use-transform.js";
import { useSelection } from "./use-selection.js";
import { useDrawing } from "./use-drawing.js";
import { useClipboard } from "./use-clipboard.js";
import { inspectorContext } from "./inspector-context.js";
import { Rulers } from "./rulers.js";
import { usePages } from "./use-pages.js";
import { distances, type Distance } from "../edit/snap.js";
import { enclosing, measureNode } from "./overlay.js";
import { useAutoLayout } from "./use-autolayout.js";
import { useComponents } from "./use-components.js";
import { useStyles } from "./use-styles.js";
import { useStructure } from "./use-structure.js";
import { usePen } from "../tools/pen-tool.js";
import { usePrototype } from "./use-prototype.js";
import { useFonts } from "./use-fonts.js";
import { FontsDialog } from "../dialogs/fonts-dialog.js";
import { canvasCode } from "../render/code.js";
import type { DesignNode } from "../model/types.js";
import type { InspectorTab } from "../panels/sections.js";
import { ExportDialog } from "../export/export-dialog.js";
import { exportSvg, SvgEmbedError } from "../export/svg.js";
import { svgToPng } from "../export/png.js";
import { svgsToPdf } from "../export/pdf.js";
import { resolveNode } from "../render/resolve.js";
import { nodeElement } from "./overlay.js";
import { StylesDialog } from "../dialogs/styles-dialog.js";
import { TokensDialog } from "../dialogs/tokens-dialog.js";
import { useTokens } from "./use-tokens.js";
import { initialModes, ModeSwitch } from "./mode-switch.js";
import { ComponentsPanel, COMPONENT_DRAG_TYPE } from "../panels/components-panel.js";
import { indexWithInstances } from "../edit/components.js";
import { splitVariantRow, variantRowName } from "../edit/operations.js";
import type { BoardRow } from "./model.js";
import { isAutoLayout } from "../edit/autolayout.js";
import { isGrid } from "../edit/grid.js";

export function CanvasScreen({ context }: PluginViewProps) {
  const data = context.rendererData as unknown as CanvasRendererData;
  const [generation, setGeneration] = useState(0);
  // Reset navigation and mode choices when the host opens another canvas.
  return <CanvasContent key={`${data.canvas?.relativePath ?? ""}:${generation}`} context={context} data={data}
    onDiscard={() => setGeneration(value => value + 1)} />;
}

const ARROWS: Readonly<Record<string, [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
type LayerRenameRequest = { board: string; id: string; nonce: number };
type PanelVisibility = { left: boolean; right: boolean };

function readPanelVisibility(key: string | undefined): PanelVisibility {
  if (!key || typeof window === "undefined") return { left: true, right: true };
  try {
    const saved = window.localStorage.getItem(key);
    if (saved === null) return { left: true, right: true };
    const parsed: unknown = JSON.parse(saved);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { left: true, right: true };
    const visibility = parsed as Record<string, unknown>;
    if (typeof visibility.left !== "boolean" || typeof visibility.right !== "boolean") return { left: true, right: true };
    return { left: visibility.left, right: visibility.right };
  } catch {
    return { left: true, right: true };
  }
}

/** Assembles the canvas: state shared through the model, and the parts that act on it (see use-*.ts). */
function CanvasContent({ context, data: incoming, onDiscard }: PluginViewProps & { data: CanvasRendererData; onDiscard(): void }) {
  const { store, data, reloaded } = useDesignEdit(incoming, context);
  const locale = context.locale === "ja" ? "ja" : "en";
  const panelVisibilityKey = data.canvas ? `vellym.design.panels.${data.canvas.relativePath}` : undefined;
  const [panelVisibility, setPanelVisibility] = useState<PanelVisibility>(() => readPanelVisibility(panelVisibilityKey));
  const [page, setPage] = useState(data.canvas?.spec.pages?.[0]?.id ?? "");
  const [selected, setSelected] = useState<Selection[]>([]);
  const [selectionBounds, setSelectionBounds] = useState<Bounds>();
  const [hover, setHover] = useState<Selection>();
  const [marquee, setMarquee] = useState<Bounds>();
  const [tool, setTool] = useState<Tool>("select");
  // The modes picked last time for this canvas (per viewer), checked against the Resolver below.
  const [modes, setModes] = useState<Record<string, string>>(() => {
    const saved = context.getViewSettings?.() as { modes?: Record<string, string> } | undefined;
    return saved && typeof saved.modes === "object" ? { ...saved.modes } : {};
  });
  const [status, setStatus] = useState("");
  const [presenting, setPresenting] = useState<string>();
  const [activeGradient, setActiveGradient] = useState<{ list: PaintList; paint: number }>();
  const [rulers, setRulers] = useState(false);
  /** Alt+hover: distances from the selection to the node under the pointer. */
  const [measures, setMeasures] = useState<Distance[]>([]);
  useEffect(() => {
    if (!panelVisibilityKey || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(panelVisibilityKey, JSON.stringify(panelVisibility));
    } catch {
      // Storage is optional; keep the current session usable if the browser denies access.
    }
  }, [panelVisibility, panelVisibilityKey]);
  useLayoutEffect(() => setActiveGradient(undefined), [selected]);
  const space = useRef(false);
  const dropped = useRef<Event>(undefined);
  const presentButton = useRef<HTMLButtonElement>(null);
  const screen = useRef<HTMLElement>(null);
  const hand = tool === "hand", drawing = tool !== "select" && tool !== "hand";

  const previews = usePreviews();
  const { preview, previewPositions } = previews;
  const pages = data.canvas?.spec.pages ?? [];
  const active = pages.some(item => item.id === page) ? page : pages[0]?.id ?? "";
  const onPageContent = (item: { page?: string }) => (item.page ?? pages[0]?.id ?? "") === active;
  // Components with a place on the canvas are drawn and edited like boards (their main component).
  // A component with variants draws each variant as a row of its own (`<component>#<variant>`), side by side.
  const placedComponents = data.components.filter(row => typeof row.spec?.x === "number" && typeof row.spec.y === "number")
    .flatMap((row): BoardRow[] => {
      if (row.spec.root) return [row as unknown as BoardRow];
      let x = row.spec.x!;
      return (row.spec.variants ?? []).map(variant => {
        const at = x;
        x += (variant.root.width ?? 0) + 40;
        return { name: variantRowName(row.name, variant.id), relativePath: row.relativePath, hash: row.hash,
          title: `${row.title ?? row.name} / ${Object.entries(variant.values).map(([key, value]) => `${key}=${value}`).join(", ")}`,
          spec: { canvas: row.spec.canvas, ...(row.spec.page ? { page: row.spec.page } : {}), x: at, y: row.spec.y!, root: variant.root } };
      });
    });
  const componentNames = { has: (name: string) => data.components.some(row => row.name === (splitVariantRow(name)?.component ?? name)) };
  // A board's or a component's name is its resource's title: changed through the host (not a variant row).
  const [renaming, setRenamingState] = useState<string>();
  // Ended once: Escape moves the focus, and the blur that follows must not save.
  const renamingNow = useRef<string | undefined>(undefined);
  const setRenaming = (name: string | undefined) => { renamingNow.current = name; setRenamingState(name); };
  const [titles, setTitles] = useState<Record<string, string>>({});
  const titled = (name: string) => data.boards.find(row => row.name === name) ?? data.components.find(row => row.name === name);
  const renamable = (name: string) => store.editable && !!context.renameResource && !!titled(name);
  useEffect(() => {
    // The refreshed data shows the new name: the stand-in goes.
    setTitles(current => {
      const left = Object.entries(current).filter(([name, title]) => titled(name)?.title !== title);
      return left.length === Object.keys(current).length ? current : Object.fromEntries(left);
    });
  }, [data.boards, data.components]);
  const finishRename = (name: string, value: string | undefined) => {
    if (renamingNow.current !== name) return;
    setRenaming(undefined);
    navigation.viewport.current?.focus({ preventScroll: true });
    const title = value?.trim(), before = titles[name] ?? titled(name)?.title;
    if (!title || title === before) return;
    setTitles(current => ({ ...current, [name]: title }));
    void store.renameResource(name, title).then(result => {
      if (!result?.ok) setTitles(current => { const { [name]: _gone, ...rest } = current; return rest; });
    });
  };
  const saved = [...data.boards, ...placedComponents].filter(board => board.spec?.root && onPageContent(board.spec));
  // While dragging, the touched boards draw the previewed root (no hash, so they re-render).
  const boards = preview || previewPositions ? saved.map(board => {
    const root = preview?.get(board.name), position = previewPositions?.get(board.name);
    return root || position ? { ...board, hash: undefined, spec: { ...board.spec, ...(root ? { root } : {}), ...position } } : board;
  }) : saved;
  const playable = boards.filter(board => !componentNames.has(board.name))
    .sort((a, b) => a.spec.y - b.spec.y || a.spec.x - b.spec.x || a.name.localeCompare(b.name));
  const startBoard = playable.find(board => board.spec.startingPoint) ?? playable[0];
  const startIndex = playable.findIndex(board => board.name === presenting);
  const presentationOrder = startIndex < 0 ? playable : [...playable.slice(startIndex), ...playable.slice(0, startIndex)];
  const notes = (data.canvas?.spec.notes ?? []).filter(onPageContent);
  const identity = (row: { name?: string; relativePath: string; hash?: string }) => [row.name ?? row.relativePath, row.hash ?? row];
  const dependencyKey = JSON.stringify([data.canvas && identity(data.canvas),
    data.components.map(identity), data.styles.map(identity), data.tokenFiles.map(identity), modes]);
  // Token files as saved here a moment ago (until the host's refresh shows them).
  const tokens = useTokens({ context, data, store, locale, setStatus });
  useEffect(() => {
    if (!store.editable || !context.registerPendingChanges) return;
    const unregister = context.registerPendingChanges({
      hasChanges: () => store.hasChanges() || tokens.guard.hasChanges(),
      subscribe: listener => {
        const resource = store.subscribe(listener), token = tokens.guard.subscribe(listener);
        return () => { resource(); token(); };
      },
      save: async () => await tokens.guard.save() && await store.flush(),
      discard: () => { tokens.guard.discard(); store.discard(); onDiscard(); }
    });
    store.beforeReload = unregister;
    return () => { unregister(); store.beforeReload = undefined; };
  }, [store, tokens.guard, context.registerPendingChanges]);
  const tokenFilesKey = JSON.stringify(tokens.files.map(file => [file.relativePath, file.hash, file.value]));
  const resolution = useMemo(() => {
    // Remembered modes the Resolver no longer has are dropped (an unknown one would void every token).
    const source = { ...data, tokenFiles: tokens.files }, base = canvasResolution(source, {});
    const valid = initialModes({ modes }, base.modifiers);
    return Object.keys(valid).length ? canvasResolution(source, valid) : base;
  }, [dependencyKey, store.getSnapshot(), tokenFilesKey]);
  const shownModes = initialModes({ modes }, resolution.modifiers);
  // Nodes drawn inside instances are indexed too (as `<instance>/<path>`), so they can be picked.
  const geometry = useMemo(() => boards.map(board => ({ name: board.name, x: board.spec.x, y: board.spec.y,
    index: indexWithInstances(board.spec.root, resolution.context) })),
  [incoming.boards, incoming.components, active, store.getSnapshot(), preview, previewPositions, resolution]);
  useLayoutEffect(() => {
    setSelected(previous => {
      const next = previous.filter(item => {
        const board = geometry.find(board => board.name === item.board);
        return board && selectable(board.index, item.id);
      });
      return next.length === previous.length ? previous : next;
    });
    setHover(undefined);
  }, [geometry]);
  const fonts = fontFaceCss(data.canvas?.spec.fonts ?? []);
  const navigation = useViewport({ hand, onHand: value => setTool(value ? "hand" : "select"), selected: selectionBounds, pageKey: active,
    bounds: [...boards.map(board => ({ x: board.spec.x, y: board.spec.y, width: board.spec.root.width ?? 0, height: board.spec.root.height ?? 0 })),
      ...notes.map(note => ({ x: note.x, y: note.y, width: 280, height: note.kind === "title" ? 40 : 100 }))] });

  const m = createModel({ context, store, data, locale, active, saved, boards, geometry, selected, setSelected,
    setHover, setMarquee, setStatus, world: navigation.world, viewport: navigation.viewport });
  const { t } = m;
  const transform = useTransform(m, previews);
  const selection = useSelection(m, (event, items, start) => {
    transform.begin(event.pointerId, "move", items, start);
    // Alt+drag moves copies; the originals stay. Copy and move are one undo step.
    if (event.altKey) transform.copyOnDrag(items);
    transform.update(event);
  });
  const drawn = useDrawing(m, tool, setTool);
  // Ctrl/Cmd while a drawing tool is on: the new node goes one frame up, shown at once. Watched on
  // the window: after picking the tool, the focus is on the toolbar, not on the canvas.
  useEffect(() => {
    if (!drawing || tool === "pen") return;
    const modifier = (event: KeyboardEvent) => {
      if (event.key !== "Control" && event.key !== "Meta") return;
      const up = event.type === "keydown";
      drawn.keys.current.up = up;
      if (!drawn.draw.current) drawn.aim(undefined, up);
    };
    window.addEventListener("keydown", modifier);
    window.addEventListener("keyup", modifier);
    return () => { window.removeEventListener("keydown", modifier); window.removeEventListener("keyup", modifier); };
  });
  // A board made with "New board": selected and shown once its data has arrived (whichever of the
  // creation's answer and the refreshed data comes first), once.
  useLayoutEffect(() => {
    const board = drawn.added && boards.find(row => row.name === drawn.added);
    if (!board) return;
    drawn.clearAdded();
    setSelected([{ board: board.name, id: board.spec.root.id }]);
    navigation.show({ x: board.spec.x, y: board.spec.y, width: board.spec.root.width ?? 0, height: board.spec.root.height ?? 0 });
  }, [drawn.added, boards]);
  const clip = useClipboard(m, text => { void drawn.placeSvgText(text); });
  const onPage = (id: string) => { setPage(id); setSelected([]); setHover(undefined); selection.cancel(); };
  const pageOps = usePages(m, onPage);
  const auto = useAutoLayout(m);
  const parts = useComponents(m, onPage, () => navigation.fit(true));
  const shared = useStyles(m);
  const structure = useStructure(m);
  const pen = usePen(m, () => setTool("select"));
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("design");
  const [layerRenameRequest, setLayerRenameRequest] = useState<LayerRenameRequest>();
  const layerRenameNonce = useRef(0);
  const proto = usePrototype(m, name => !componentNames.has(name));
  const typefaces = useFonts(m);
  const fontsButton = useRef<HTMLButtonElement>(null);
  /** Boards drawing a text whose font file is missing. */
  // Families after tokens and shared styles, as the text is drawn.
  const missingIn = (node: DesignNode) => missingFamily(node, resolution.context, typefaces.missingFamilies);
  const fontless = (root: DesignNode) => {
    let found = false;
    const visit = (node: DesignNode) => {
      if (missingIn(node)) found = true;
      if ("children" in node && Array.isArray(node.children)) (node.children as DesignNode[]).forEach(visit);
    };
    if (typefaces.missingFamilies.size) visit(root);
    return found;
  };
  const stylesButton = useRef<HTMLButtonElement>(null), tokensButton = useRef<HTMLButtonElement>(null), exportButton = useRef<HTMLButtonElement>(null);
  const [exporting, setExporting] = useState<"open" | "busy">();
  const [exportError, setExportError] = useState<string>();
  const gradientItem = activeGradient && selected.length === 1 ? selected[0] : undefined;
  const gradientPaint = gradientItem && geometry.find(row => row.name === gradientItem.board)?.index.get(gradientItem.id)?.node[activeGradient!.list]?.[activeGradient!.paint];
  const inspector = inspectorContext(m, { tokens: resolution.context.tokens ?? {}, tokenTypes: resolution.context.tokenTypes, editable: store.editable && !transform.transform.current,
    activeGradient, setActiveGradient, textRange: drawn.textRange, clearTextRange: () => drawn.setTextRange(undefined),
    arrange: clip.arrange, beforeChange: drawn.finishEditing, autoLayout: { add: auto.add, remove: auto.remove, addGrid: auto.addGrid },
    structure: { group: () => { structure.group(); }, frame: () => { structure.frame(); }, ungroup: () => { structure.ungroup(); },
      mask: () => { structure.mask(); }, boolean: operation => { structure.boolean(operation); },
      setOperation: structure.setOperation, clearMask: structure.clearMask },
    fonts: { families: typefaces.families, missing: typefaces.missingFamilies, missingIn },
    code: { ctx: resolution.context, canvas: canvasCode(resolution.context.tokens ?? {}, resolution.context.styles ?? {}, resolution.context) },
    implementedBy: {
      files: name => store.implementedBy(name) ?? boards.find(board => board.name === name)?.spec.implementedBy ?? [],
      set: (name, files) => {
        const before = store.implementedBy(name) ?? [];
        store.apply({ changes: [{ targetName: name, field: "implementedBy", before, after: files }] });
      }
    },
    prototype: { boards: boards.filter(board => !componentNames.has(board.name)).map(board => ({ name: board.name, title: board.title ?? board.name })),
      start: proto.start, setStart: proto.setStart },
    styles: { names: shared.names, values: shared.styles, creatable: shared.editable, create: shared.create, update: shared.update, open: () => shared.setOpen(true) },
    components: { isComponent: parts.isComponent, goTo: parts.goTo, detach: parts.detachInstance, change: parts.change,
      duplicate: parts.duplicate, title: name => data.components.find(row => row.name === name)?.title } });
  // The one selected auto layout frame shows its padding and gap handles.
  const spacingFrame = store.editable && selected.length === 1 && !transform.transform.current?.reorder
    ? geometry.find(row => row.name === selected[0]!.board)?.index.get(selected[0]!.id)?.node : undefined;
  // The grid whose cells show: the one selected grid frame, or the grid parent of the one selected node.
  const gridFrame = useMemo(() => {
    const item = selected.length === 1 ? selected[0]! : undefined, index = item && geometry.find(row => row.name === item.board)?.index;
    const entry = index?.get(item!.id);
    if (!item || !entry) return undefined;
    if (isGrid(entry.node)) return { board: item.board, id: item.id };
    const parent = entry.parentId === undefined ? undefined : index!.get(entry.parentId)?.node;
    return isGrid(parent) ? { board: item.board, id: parent.id } : undefined;
  }, [selected, geometry]);
  const spacing = useMemo(() => isAutoLayout(spacingFrame) ? { board: selected[0]!.board, frame: spacingFrame } : undefined,
    [spacingFrame, selected]);
  const measureTo = (event: { clientX: number; clientY: number }) => {
    const world = navigation.world.current, hit = m.hitAt(event.clientX, event.clientY), item = hit && m.choose(hit, "normal");
    if (!world || !item || !selected.length || m.isSelected(item)) { setMeasures([]); return; }
    const box = (target: Selection) => {
      const board = geometry.find(row => row.name === target.board), measured = board && measureNode(world, board, target.id);
      return measured && enclosing(measured);
    };
    const own = selected.map(box).filter(value => value !== undefined), other = box(item);
    if (!own.length || !other) { setMeasures([]); return; }
    const x = Math.min(...own.map(b => b.x)), y = Math.min(...own.map(b => b.y));
    setMeasures(distances({ x, y, width: Math.max(...own.map(b => b.x + b.width)) - x, height: Math.max(...own.map(b => b.y + b.height)) - y }, other));
  };
  const boardRoot = (name: string) => saved.find(board => board.name === name)?.spec.root.id;
  const onlyNodes = selected.length > 0 && selected.every(item => geometry.find(board => board.name === item.board)?.index.get(item.id)?.parentId !== undefined);
  const onlyBoards = selected.length > 0 && selected.every(item => boardRoot(item.board) === item.id);

  // The toolbar is one tab stop: the arrows move between its controls (roving tabindex).
  const toolbar = useRef<HTMLDivElement>(null), toolbarFocus = useRef<HTMLElement | null>(null);
  const toolbarItems = () => [...toolbar.current?.querySelectorAll<HTMLElement>("button:not([disabled]), select:not([disabled])") ?? []]
    .filter(item => item.offsetParent !== null && !item.closest('[role="menu"]'));
  useLayoutEffect(() => {
    const items = toolbarItems();
    const current = items.includes(toolbarFocus.current as HTMLElement) ? toolbarFocus.current : items[0];
    for (const item of items) item.tabIndex = item === current ? 0 : -1;
  });
  const toolbarKeys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target instanceof HTMLSelectElement && (event.key === "Home" || event.key === "End")) return;
    const items = toolbarItems(), at = items.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    const next = items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (at + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length]!;
    for (const item of items) item.tabIndex = item === next ? 0 : -1;
    toolbarFocus.current = next;
    next.focus();
  };
  return <section ref={screen} className="design-canvas-screen" data-testid="design-canvas" aria-label={t("canvas")}>
    <style>{canvasCss}</style>
    {reloaded && <p role="alert" data-testid="design-reloaded">{t("externalReload")}</p>}
    {data.notices?.length > 0 && <div role="alert"><ul>{data.notices.map((notice, i) =>
      <li key={i}>{locale === "ja" ? notice.ja : notice.en}</li>)}</ul></div>}
    <div ref={toolbar} className="design-canvas-tools" role="toolbar" aria-label={t("navigation")} onKeyDown={toolbarKeys}
      onFocus={event => { if (event.target instanceof HTMLElement) toolbarFocus.current = event.target; }}>
      {/* Drawing needs a saved canvas: an unsaved draft cannot hold boards yet (no createResourceNow). */}
      <Toolbar tool={tool} onTool={next => { if (pen.drawing) pen.finish(); setTool(next); setHover(undefined); }} locale={locale}
        editable={store.editable && !!context.createResourceNow}
        onBoolean={selected.length > 1 && store.editable ? operation => { structure.boolean(operation); } : undefined} onImage={context.uploadAsset ? files => { void drawn.placeImages(files); } : undefined} />
      {store.editable && context.createResourceNow && <button type="button" className="design-icon-button" data-testid="design-add-board"
        aria-label={t("createBoard")} title={t("createBoard")}
        disabled={drawn.busy} onClick={() => { void drawn.addBoard(); }}><DesignIcon name="addBoard" /></button>}
      <span className="design-toolbar-divider" aria-hidden="true" />
      <span className="design-toolbar-spacer" />
      <ZoomControl navigation={navigation} selected={!!selected.length} t={t} />
      <button type="button" className="design-icon-button" data-testid="design-rulers-toggle" aria-pressed={rulers} aria-label={t("rulers")} title={t("rulers")}
        onClick={() => setRulers(value => !value)}><DesignIcon name="rulers" /></button>
      <Button type="button" data-testid="design-toggle-left-panel" aria-pressed={panelVisibility.left}
        aria-label={t("leftPanelToggle")} title={`${t("leftPanelToggle")} — ${t("panelToggleHint")}`}
        onClick={() => setPanelVisibility(value => ({ ...value, left: !value.left }))}>{t("leftPanelToggle")}</Button>
      <Button type="button" data-testid="design-toggle-right-panel" aria-pressed={panelVisibility.right}
        aria-label={t("rightPanelToggle")} title={`${t("rightPanelToggle")} — ${t("panelToggleHint")}`}
        onClick={() => setPanelVisibility(value => ({ ...value, right: !value.right }))}>{t("rightPanelToggle")}</Button>
      <ModeSwitch modifiers={resolution.modifiers} modes={shownModes} locale={locale} onChange={next => {
        setModes(next);
        const saved = context.getViewSettings?.();
        context.setViewSettings?.({ ...(saved && typeof saved === "object" ? saved : {}), modes: next });
      }} />
      <span className="design-toolbar-divider" aria-hidden="true" />
      <button ref={tokensButton} type="button" className="design-icon-button" data-testid="design-tokens-open" aria-label={t("tokensList")} title={t("tokensList")}
        onClick={() => tokens.setOpen(true)}><DesignIcon name="tokens" /></button>
      <button ref={stylesButton} type="button" className="design-icon-button" data-testid="design-styles-open" aria-label={t("stylesList")} title={t("stylesList")}
        onClick={() => shared.setOpen(true)}><DesignIcon name="styles" /></button>
      <button ref={fontsButton} type="button" className="design-icon-button" data-testid="design-fonts-open" aria-label={t("fontsTitle")} title={t("fontsTitle")}
        onClick={() => typefaces.setOpen(true)}><DesignIcon name="fonts" /></button>
      <span className="design-toolbar-divider" aria-hidden="true" />
      <button ref={exportButton} type="button" className="design-icon-button" data-testid="design-export-open" aria-label={t("exportTitle")} title={t("exportTitle")}
        onClick={() => setExporting("open")}><DesignIcon name="export" /></button>
      <button ref={presentButton} type="button" className="design-icon-button" data-testid="design-present" aria-label={t("present")} title={startBoard ? t("presentFrom").replace("{name}", titles[startBoard.name] ?? startBoard.title ?? startBoard.name) : t("present")} onClick={() => {
        if (startBoard) setPresenting(startBoard.name);
        else setStatus(t("noStartingBoard"));
      }}><DesignIcon name="present" /></button>
      {drawn.confirmDelete && <div className="design-confirm" role="alertdialog" aria-modal="false"
        aria-labelledby="design-confirm-text" data-testid="design-confirm-delete"
        onKeyDown={event => { if (isImeComposing(event)) return; if (event.key === "Escape") { event.stopPropagation(); drawn.setConfirmDelete(undefined); navigation.viewport.current?.focus(); } }}>
        <p id="design-confirm-text">{(() => {
          // A component in use says how many instances would lose it.
          // A component (or one of its variants) in use: how many instances use the component.
          const whole = [...new Set(drawn.confirmDelete.filter(name => componentNames.has(name))
            .map(name => splitVariantRow(name)?.component ?? name))];
          const used = whole.reduce((sum, name) => sum + parts.usage(name), 0);
          return used ? t("deleteComponentInUse").replace("{count}", String(used)) + " " : "";
        })()}{drawn.confirmDelete.length === 1
          ? t("deleteBoardConfirm").replace("{name}", saved.find(board => board.name === drawn.confirmDelete![0])?.title ?? drawn.confirmDelete[0]!)
          : t("deleteBoardsConfirm").replace("{count}", String(drawn.confirmDelete.length))}</p>
        <div>
          {/* Button has no public ref prop; retain the drawing hook's focus target through its wrapper. */}
          <span ref={element => { drawn.cancelDelete.current = element?.querySelector("button") ?? null; }}>
            <Button type="button" data-testid="design-confirm-cancel"
              onClick={() => { drawn.setConfirmDelete(undefined); navigation.viewport.current?.focus(); }}>{t("cancel")}</Button>
          </span>
          <Button type="button" data-testid="design-confirm-ok" onClick={() => { void drawn.deleteBoards(drawn.confirmDelete!); }}>{t("deleteConfirm")}</Button>
        </div>
      </div>}
      {/* A fixed slot: status text coming and going never re-wraps the toolbar (the canvas would move). */}
      <span className="design-canvas-status">
        <span role="status">{status}</span>
        <span role="status" data-testid="design-selection-status">{selected.length ? t("selectedCount").replace("{count}", String(selected.length)) : ""}</span>
        {store.editable && <span role="status" data-testid="design-save-status" data-state={store.status}>
          {store.status ? t(store.status) : ""}{store.error ? `: ${store.error}` : ""}
        </span>}
      </span>
    </div>
    <div className="design-canvas-frame">
      <div className="design-canvas-panel-left" data-testid="design-left-panel-frame" hidden={!panelVisibility.left}>
        <LeftPanel locale={locale} initial={pages.length ? "pages" : "layers"} activateLayers={layerRenameRequest?.nonce}
          components={<ComponentsPanel locale={locale} editable={store.editable}
            components={data.components.map(row => ({ name: row.name, title: row.title ?? row.name }))}
            onPlace={name => parts.place(name)} onGoTo={parts.goTo} />}
          pages={<Pages pages={pages} active={active} onChange={onPage} locale={locale} editable={store.editable}
            onAdd={pageOps.add} onRename={pageOps.rename} onMove={pageOps.move}
            onDelete={id => { void pageOps.remove(id); }} boardCount={pageOps.boardCount} />}
          layers={<Layers locale={locale} editable={store.editable && !transform.transform.current}
            boards={boards.map(board => ({ name: board.name, title: titles[board.name] ?? board.title ?? board.name, root: board.spec.root }))}
            renameRequest={layerRenameRequest}
            onRenameFinished={() => {
              setLayerRenameRequest(undefined);
              navigation.viewport.current?.focus({ preventScroll: true });
            }}
            selected={selected}
            onSelect={(items, mode) => {
              const usable = items.filter(item => {
                const board = geometry.find(row => row.name === item.board);
                return board && selectable(board.index, item.id);
              });
              if (mode === "replace") setSelected(usable);
              else if (mode === "add") m.merge(usable, true);
              else setSelected(previous => usable.reduce((list, item) => list.some(other => other.board === item.board && other.id === item.id)
                ? list.filter(other => other.board !== item.board || other.id !== item.id) : [...list, item], previous));
            }}
            apply={(board, before, after) => store.apply({ changes: [{ targetName: board, before: store.root(board) ?? before, after }] })} />} />
      </div>
      <div id="design-page-panel" role={pages.length ? "tabpanel" : undefined}
        aria-labelledby={pages.length ? `design-page-${pages.findIndex(item => item.id === active)}` : undefined}
        style={{ flex: 1, minWidth: 0, position: "relative", overflow: "hidden" }}>
        {rulers && <Rulers world={navigation.world} />}
        {!boards.length && <p data-testid="design-empty" style={{ position: "absolute", zIndex: 1, top: 12, left: 12, pointerEvents: "none" }}>
          {t(context.isStatic ? "emptyCanvasStatic" : "emptyCanvas")}
        </p>}
        <div ref={navigation.viewport} data-testid="design-viewport" role="region" aria-label={t("canvasNavigation")}
          tabIndex={0} aria-keyshortcuts="H V F R O L P T F2 Shift+R Shift+A Delete Control+C Control+X Control+V Control+D Control+Alt+K Control+G Shift+Control+G Control+Alt+G Control+Alt+M Control+\ Meta+\ Shift+0 Shift+1 Shift+2 Enter Shift+Enter Escape ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown"
          onPointerDown={event => {
            // Portal events can reach React before the viewport's native pan listener.
            if (event.defaultPrevented || hand || space.current || event.button !== 0 || event.pointerType === "touch" || editableTarget(event)) return;
            event.currentTarget.focus({ preventScroll: true });
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            const start = m.worldPoint(event.clientX, event.clientY);
            drawn.keys.current = { shift: event.shiftKey, alt: event.altKey, up: event.ctrlKey || event.metaKey };
            // The prototype's connection dot: drag it to a board.
            if ((event.target as Element).closest?.("[data-proto-handle]") && store.editable && selected.length === 1) {
              proto.begin(event.pointerId, selected[0]!, start);
              return;
            }
            // The pen: its edit handles first, then drawing with the pen tool.
            if (pen.editing && pen.pressEdit(event.target as Element, event.pointerId, start, event.altKey)) return;
            if (tool === "pen" && store.editable) { pen.press(start, { x: event.clientX, y: event.clientY }); return; }
            if (drawing && store.editable) {
              drawn.beginDraw(event.pointerId, start, { x: event.clientX, y: event.clientY });
              drawn.aim({ x: event.clientX, y: event.clientY });
              return;
            }
            const stop = (event.target as Element).closest?.("[data-gradient-stop]")?.getAttribute("data-gradient-stop");
            if (stop !== null && stop !== undefined && store.editable && activeGradient && selected.length === 1) {
              transform.beginStop(event.pointerId, start, activeGradient, Number(stop));
              return;
            }
            const spacingHandle = (event.target as Element).closest?.("[data-layout-handle]")?.getAttribute("data-layout-handle");
            if (spacingHandle && store.editable && selected.length === 1) {
              transform.beginSpacing(event.pointerId, start, spacingHandle);
              return;
            }
            const handle = (event.target as Element).closest?.("[data-handle]")?.getAttribute("data-handle");
            if (handle && store.editable) {
              transform.begin(event.pointerId, handle.startsWith("rotate-") ? "rotate" : "resize", selected, start,
                handle.startsWith("rotate-") ? undefined : handle as Handle);
              return;
            }
            selection.press(event, start);
          }}
          onPointerMove={event => {
            drawn.keys.current = { shift: event.shiftKey, alt: event.altKey, up: event.ctrlKey || event.metaKey };
            if (proto.move(event.pointerId, m.worldPoint(event.clientX, event.clientY))) return;
            if (pen.editing && pen.moveEdit(event.pointerId, m.worldPoint(event.clientX, event.clientY))) return;
            if (tool === "pen") { pen.moveDrawing(m.worldPoint(event.clientX, event.clientY), event.buttons); return; }
            if (drawn.draw.current) { drawn.moveDraw(event); return; }
            // A drawing tool shows where the new node would go.
            if (drawing) { if (store.editable && !event.buttons) drawn.aim({ x: event.clientX, y: event.clientY }); return; }
            if (transform.transform.current) {
              if (transform.transform.current.pointer === event.pointerId) transform.update(event);
              return;
            }
            if (selection.move(event)) return;
            if (!event.buttons && !hand && !space.current && event.pointerType !== "touch") {
              selection.hover(event);
              if (event.altKey) measureTo(event); else if (measures.length) setMeasures([]);
            } else setHover(undefined);
          }}
          onPointerUp={event => {
            if (proto.end(event.pointerId, { x: event.clientX, y: event.clientY })) return;
            if (pen.editing && pen.releaseEdit(event.pointerId)) return;
            if (tool === "pen") { pen.release(); return; }
            if (drawn.draw.current?.pointer === event.pointerId) { drawn.finishDraw(m.worldPoint(event.clientX, event.clientY)); return; }
            if (transform.transform.current?.pointer === event.pointerId) { transform.end(true); return; }
            selection.release(event);
          }}
          onPointerCancel={() => { drawn.cancelDraw(); selection.cancel(); transform.end(false); }}
          onLostPointerCapture={() => { if (drawn.draw.current) return; selection.cancel(); transform.end(false); }}
          onPointerLeave={() => { setHover(undefined); setMeasures([]); if (!drawn.draw.current) drawn.clearTarget(); }}
          {...clip.events}
          onDragOver={event => {
            if (store.editable && event.dataTransfer.types.includes(COMPONENT_DRAG_TYPE)) { event.preventDefault(); return; }
            if (store.editable && context.uploadAsset && event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={event => {
            // A drop over a board reaches React twice (through the board's portal and the page): act once.
            if (dropped.current === event.nativeEvent) { event.preventDefault(); return; }
            dropped.current = event.nativeEvent;
            const component = event.dataTransfer.getData(COMPONENT_DRAG_TYPE);
            if (component && store.editable) {
              event.preventDefault();
              parts.place(component, { x: event.clientX, y: event.clientY });
              return;
            }
            if (!store.editable || !context.uploadAsset || !event.dataTransfer.files.length) return;
            event.preventDefault();
            void drawn.placeImages(event.dataTransfer.files, { x: event.clientX, y: event.clientY });
          }}
          onDoubleClick={event => {
            if (drawing || hand || space.current || editableTarget(event)) return;
            // A board's label (the press was captured by the viewport, so look under the pointer).
            const label = document.elementsFromPoint(event.clientX, event.clientY)
              .find(element => element instanceof HTMLElement && element.dataset.boardLabel !== undefined) as HTMLElement | undefined;
            if (label) { if (renamable(label.dataset.boardLabel!)) setRenaming(label.dataset.boardLabel); return; }
            const hit = m.hitAt(event.clientX, event.clientY);
            if (hit && store.editable && pen.startEditing(hit.board, hit.chain[0]!)) return;
            if (hit && drawn.startEditing(hit.board, hit.chain[0]!)) return;
            const item = hit && m.choose(hit, "enter");
            if (item) m.merge([item], event.shiftKey);
          }}
          onKeyDown={event => { if (isImeComposing(event)) return;
            if (!editableTarget(event) && !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key === "\\") {
              event.preventDefault();
              setPanelVisibility(value => value.left || value.right ? { left: false, right: false } : { left: true, right: true });
              return;
            }
            // Ctrl/Cmd+G group, Shift+Ctrl/Cmd+G ungroup, Ctrl/Cmd+Alt+G frame, Ctrl/Cmd+Alt+M mask.
            if (!editableTarget(event) && (event.ctrlKey || event.metaKey) && (event.code === "KeyG" || (event.altKey && event.code === "KeyM"))
              && store.editable && selected.length) {
              event.preventDefault();
              drawn.finishEditing();
              if (event.code === "KeyM") structure.mask();
              else if (event.shiftKey) structure.ungroup();
              else if (event.altKey) structure.frame();
              else structure.group();
              return;
            }
            if (!editableTarget(event) && (event.ctrlKey || event.metaKey) && event.altKey && event.code === "KeyK" && store.editable) {
              event.preventDefault();
              drawn.finishEditing();
              void parts.create();
              return;
            }
            if (!editableTarget(event) && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "d" && store.editable) {
              event.preventDefault();
              clip.duplicateSelection();
              return;
            }
            if (event.key === "Alt" && !editableTarget(event)) event.preventDefault();
            // The pen: Enter or Escape ends a path; while editing points, Delete removes the selected one.
            if (!editableTarget(event) && pen.drawing && (event.key === "Enter" || event.key === "Escape")) { event.preventDefault(); pen.finish(); return; }
            if (!editableTarget(event) && pen.editing) {
              if ((event.key === "Delete" || event.key === "Backspace") && pen.deleteSelected()) { event.preventDefault(); return; }
              if ((event.key === "Enter" || event.key === "Escape") && pen.stopEditing()) { event.preventDefault(); return; }
            }
            if (editableTarget(event) || event.ctrlKey || event.metaKey || event.altKey) return;
            if (event.key === "F2" && selected.length === 1) {
              const item = selected[0]!;
              if (item.id === boardRoot(item.board) && renamable(item.board)) {
                event.preventDefault();
                setRenaming(item.board);
                return;
              }
              const layerBoard = saved.find(board => board.name === item.board);
              const layerIndex = layerBoard && indexBoard(layerBoard.spec.root);
              const layerNode = layerIndex?.get(item.id);
              if (store.editable && !transform.transform.current && layerIndex && layerNode?.parentId !== undefined &&
                selectable(layerIndex, item.id)) {
                event.preventDefault();
                setLayerRenameRequest({ board: item.board, id: item.id, nonce: ++layerRenameNonce.current });
                return;
              }
            }
            if ((event.key === "Delete" || event.key === "Backspace") && store.editable && onlyNodes) {
              event.preventDefault();
              clip.deleteNodes();
              return;
            }
            if (event.shiftKey && event.key.toLowerCase() === "r") { event.preventDefault(); setRulers(value => !value); return; }
            if (event.shiftKey && event.key.toLowerCase() === "a" && store.editable && selected.length && !transform.transform.current) {
              event.preventDefault();
              drawn.finishEditing();
              auto.wrap();
              return;
            }
            const next = TOOL_KEYS[event.key.toLowerCase()];
            // H and V are the viewport's own keys (they switch the hand); F, R, O, L and T pick a drawing tool.
            if (next && next !== "hand" && next !== "select" && store.editable && context.createResourceNow && !event.shiftKey) { setTool(next); setHover(undefined); return; }
            if ((event.key === "Delete" || event.key === "Backspace") && store.editable && context.deleteResource && onlyBoards) {
              event.preventDefault();
              drawn.setConfirmDelete([...new Set(selected.map(item => item.board))]);
              return;
            }
            if (event.key === "Escape" && drawing) { drawn.cancelDraw(); setTool("select"); return; }
            const arrow = ARROWS[event.key];
            if (arrow && store.editable && selected.length && !transform.transform.current) {
              event.preventDefault();
              const step = event.shiftKey ? 10 : 1;
              transform.nudge(arrow[0] * step, arrow[1] * step);
              return;
            }
            if (event.code === "Space") { space.current = true; setHover(undefined); }
            if (event.key.toLowerCase() === "h") setHover(undefined);
            if (event.key === "Escape" && transform.end(false)) return;
            if (event.key === "Escape") { setSelected([]); setHover(undefined); selection.cancel(); }
            if (event.key === "Enter" && !event.shiftKey && selected.length === 1 && drawn.startEditing(selected[0]!.board, selected[0]!.id)) {
              event.preventDefault();
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              setSelected(geometry.flatMap(board => (event.shiftKey ? parents : children)(board.index,
                selected.filter(item => item.board === board.name).map(item => item.id)).map(id => ({ board: board.name, id }))));
              setHover(undefined);
            }
          }}
          onKeyUp={event => {
            if (event.code === "Space") space.current = false;
            if (event.key === "Alt") setMeasures([]);
          }}
          onBlur={() => { space.current = false; }}
          style={{ position: "absolute", inset: 0, overflow: "hidden", touchAction: "none", background: "#e5e7eb",
            color: "#1f2937", cursor: hand ? "grab" : drawing ? "crosshair" : "default" }}>
          <div ref={navigation.world} data-testid="design-board-stage" style={{
            position: "absolute", left: 0, top: 0, width: "100%", height: "100%", transformOrigin: "0 0", willChange: "transform"
          }}>
            {boards.map(board => <BoardView key={board.name} board={board} context={resolution.context} fontsCss={fonts} locale={context.locale}
              editing={drawn.textEditing && drawn.editingText?.board === board.name ? drawn.textEditing : undefined} />)}
            {boards.map(board => {
              const root = { board: board.name, id: board.spec.root.id };
              if (renaming === board.name) return <input key={board.name} data-testid="design-board-rename" aria-label={t("boardRename")} autoFocus
                defaultValue={titles[board.name] ?? board.title ?? board.name} style={{
                  position: "absolute", left: board.spec.x, top: board.spec.y - 28, height: 24, minWidth: 160, padding: "0 4px", fontSize: 12
                }} onFocus={event => event.currentTarget.select()} onPointerDown={event => event.stopPropagation()}
                onKeyDown={event => { if (isImeComposing(event)) return;
                  event.stopPropagation();
                  if (event.key === "Enter") { event.preventDefault(); finishRename(board.name, event.currentTarget.value); }
                  if (event.key === "Escape") { event.preventDefault(); finishRename(board.name, undefined); }
                }} onBlur={event => finishRename(board.name, event.currentTarget.value)} />;
              return <button key={board.name} type="button" data-testid={`design-board-label-${board.name}`} data-board-label={board.name}
                className={componentNames.has(board.name) ? "design-component-label" : undefined}
                aria-pressed={m.isSelected(root)} style={{
                  position: "absolute", left: board.spec.x, top: board.spec.y - 28, height: 24, minHeight: 24,
                  padding: "0 4px", fontSize: 12, whiteSpace: "nowrap", color: "#1f2937", background: "#fff",
                  border: m.isSelected(root) ? "2px solid #1d4ed8" : "1px solid #64748b"
                }} onPointerDown={event => {
                  // Dragging a board's label moves the board.
                  if (!store.editable || hand || space.current || event.button !== 0 || event.pointerType === "touch") return;
                  if (!selection.pressLabel(event, board)) return;
                  // Keys (Shift+2, Delete, arrows) go to the canvas, as after a click.
                  event.preventDefault();
                  navigation.viewport.current?.focus({ preventScroll: true });
                  navigation.viewport.current?.setPointerCapture(event.pointerId);
                }} onClick={() => {
                  if (selectable(geometry.find(item => item.name === board.name)!.index, board.spec.root.id)) setSelected([root]);
                  navigation.viewport.current?.focus({ preventScroll: true });
                }}>{componentNames.has(board.name) && <span aria-hidden="true">◆ </span>}{titles[board.name] ?? board.title ?? board.name}
                  {fontless(board.spec.root) && <span className="design-font-missing" data-testid={`design-board-font-missing-${board.name}`}> {t("fontMissing")}</span>}</button>;
            })}
            <Notes notes={notes} />
            <Overlay world={navigation.world} boards={geometry} selection={selected} hover={hover} marquee={marquee}
              revision={preview ?? store.getSnapshot()} onBounds={setSelectionBounds} handles={transform.handles} rotatable={transform.rotatable}
              gradient={gradientItem && isGradient(gradientPaint) ? { item: gradientItem, paint: gradientPaint } : undefined}
              drawTarget={drawing && drawn.target ? { item: drawn.target.item, label: t("drawInto").replace("{name}", drawn.target.name) } : undefined}
              guides={previews.marks?.guides} gaps={previews.marks?.gaps} measures={measures}
              spacing={spacing} insertion={previews.marks?.insertion} ghosts={previews.marks?.ghosts}
              gridFrame={gridFrame} cellTarget={previews.marks?.cellTarget} pen={pen.shown}
              proto={inspectorTab === "prototype" ? { arrows: proto.arrows, drag: proto.drag,
                handle: store.editable && selected.length === 1 && !selected[0]!.id.includes("/") ? selected[0] : undefined } : undefined} />
          </div>
        </div>
      </div>
      <div className="design-canvas-panel-right" data-testid="design-right-panel-frame" hidden={!panelVisibility.right}>
        <Inspector context={inspector} onTab={setInspectorTab}
          focusCanvas={() => navigation.viewport.current?.focus({ preventScroll: true })} />
      </div>
    </div>
    {shared.open && <StylesDialog locale={locale} styles={shared.styles} usage={shared.usage} editable={store.editable}
      onRename={shared.rename} onDelete={shared.remove} onClose={() => { shared.setOpen(false); }} />}
    {typefaces.open && <FontsDialog locale={locale} api={typefaces} onClose={() => { typefaces.setOpen(false); }} />}
    {exporting && <ExportDialog locale={locale} hasSelection={selected.length > 0} busy={exporting === "busy"} error={exportError}
      initial={(() => {
        const first = selected[0], node = first && geometry.find(row => row.name === first.board)?.index.get(first.id)?.node;
        return node?.exports?.[0] ?? {};
      })()}
      onClose={() => { setExporting(undefined); setExportError(undefined); }}
      onExport={choice => {
        const world = navigation.world.current;
        if (!world) return;
        // The selection, or each board on the page (a board is its root): one file each.
        const items = choice.range === "selection" ? selected : boards.map(board => ({ board: board.name, id: board.spec.root.id }));
        setExporting("busy");
        setExportError(undefined);
        void (async () => {
          try {
            // Prepare every board before saving: a late embedding failure must not leave partial output.
            const pages: { name: string; svg: string; width: number; height: number }[] = [];
            for (const item of items) {
              const board = boards.find(row => row.name === item.board), element = nodeElement(world, item.board, item.id);
              if (!board || !element) continue;
              const resolved = indexBoard(resolveNode(board.spec.root, resolution.context, { instancePaths: true })).get(item.id)?.node;
              if (!resolved) continue;
              // PNG and PDF are made from the SVG (PNG and PDF images embedded, so a canvas can read them).
              const raster = choice.format !== "svg";
              const svg = await exportSvg({ element, node: resolved }, resolution.context, { scale: choice.format === "svg" ? choice.scale : 1,
                embedImages: raster || choice.embedImages, embedFonts: choice.embedFonts, fonts: data.canvas?.spec.fonts, assetUrl: resolution.context.assetUrl });
              const name = (item.id === board.spec.root.id ? board.title ?? board.name : resolved.name ?? resolved.id).replace(/[\\/:*?"<>|]+/g, "-");
              const size = /width="([\d.]+)" height="([\d.]+)"/.exec(svg);
              pages.push({ name, svg, width: Number(size?.[1] ?? element.offsetWidth), height: Number(size?.[2] ?? element.offsetHeight) });
            }
            const save = (blob: Blob, file: string) => {
              const link = document.createElement("a");
              link.href = URL.createObjectURL(blob);
              link.download = file;
              link.click();
              setTimeout(() => URL.revokeObjectURL(link.href), 10000);
            };
            if (choice.format === "svg") for (const page of pages) save(new Blob([page.svg], { type: "image/svg+xml" }), `${page.name}.svg`);
            else if (choice.format === "png") for (const page of pages) save(await svgToPng(page.svg, page.width, page.height, choice.scale), `${page.name}.png`);
            else if (pages.length) save(await svgsToPdf(pages, data.canvas?.spec.fonts ?? [], { embedFonts: choice.embedFonts,
              assetUrl: path => resolution.context.assetUrl?.(path) }),
              `${pages.length === 1 ? pages[0]!.name : data.canvas?.title ?? data.canvas?.name ?? "design"}.pdf`);
          } catch (error) {
            setExportError(error instanceof SvgEmbedError
              ? `${t(error.kind === "image" ? "exportImageFailed" : "exportFontFailed")}: ${error.asset}. ${t("exportRetry")}`
              : `${t("exportFailed")}: ${String(error)}`);
          } finally {
            setExporting("open");
          }
        })();
      }} />}
    {tokens.open && <TokensDialog locale={locale} api={tokens} resolve={path => resolution.context.tokens?.[path]}
      onClose={() => { tokens.setOpen(false); }} />}
    {presenting && <Presentation data={data} start={presenting} order={presentationOrder.map(board => board.name)} context={resolution.context} fontsCss={fonts}
      locale={context.locale} onClose={() => { setPresenting(undefined); presentButton.current?.focus(); }} />}
  </section>;
}
