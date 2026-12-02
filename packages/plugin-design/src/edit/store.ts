import type { PluginRenderContext } from "@vellym/plugin-api";
import type { CanvasRendererData } from "../render/board-view.js";
import type { DesignNode } from "../model/types.js";
import { Autosave } from "./autosave.js";
import { DesignHistory } from "./history.js";
import { fieldOf, sameValue, splitVariantRow, type BoardPosition, type ComponentShape, type DesignChange, type DesignOperation,
  type DesignPage, type CanvasTokens } from "./operations.js";
import type { DesignFont, SharedStyle } from "../model/types.js";

type Snapshot = Map<string, string | undefined>;
function hashes(data: CanvasRendererData): Snapshot {
  return new Map([
    ...(data.canvas ? [[data.canvas.name, data.canvas.hash] as const] : []),
    ...[...data.boards, ...data.components, ...data.styles].map(row => [row.name, row.hash] as const),
    ...data.tokenFiles.map(row => [row.relativePath, row.hash] as const)
  ]);
}
const unchangedHashes = (a: Snapshot, b: Snapshot) =>
  [...a].every(([name, hash]) => b.has(name) && b.get(name) === hash);

/** Model operations, not DOM/file diffs. This foundation edits board/component roots. */
export class DesignStore {
  readonly history = new DesignHistory();
  private roots = new Map<string, DesignNode>();
  private positions = new Map<string, BoardPosition>();
  /** Which parts of each resource are unsaved. */
  private dirtyFields = new Map<string, Set<DesignChange["field"] & string | "root">>();
  /** Canvas page lists and board pages, like roots: the model's own copy while editing. */
  private pageLists = new Map<string, DesignPage[]>();
  private boardPages = new Map<string, string | undefined>();
  /** Components' shapes (root or variants, properties): what variant rows and property edits change. */
  private shapes = new Map<string, ComponentShape>();
  /** Shared styles by `DesignStyles` name, and which one each canvas uses. */
  private styleSets = new Map<string, Record<string, SharedStyle>>();
  private stylesRefs = new Map<string, string | undefined>();
  private tokensRefs = new Map<string, CanvasTokens | undefined>();
  private starts = new Map<string, boolean | undefined>();
  private fontLists = new Map<string, DesignFont[]>();
  private implementations = new Map<string, string[]>();
  private known: Snapshot;
  /** Hashes our own saves replaced: data still showing one of them is stale, not an external edit. */
  private replaced = new Map<string, Set<string | undefined>>();
  private dirty = new Map<string, number>();
  private revision = 0;
  private saving = false;
  private fileSaves = 0;
  /** Resource saves and renames run one after another (each uses the hash the previous one left). */
  private queue: Promise<unknown> = Promise.resolve();
  private deferred?: CanvasRendererData;
  private stopped = false;
  private listeners = new Set<() => void>();
  private version = 0;
  readonly autosave: Autosave;
  status: "" | "saving" | "saved" | "saveFailed" = "";
  error = "";

  constructor(data: CanvasRendererData, public context: PluginRenderContext,
    private readonly reload: () => void) {
    this.known = hashes(data);
    this.adoptRoots(data);
    this.autosave = new Autosave(() => this.save());
  }
  get editable() { return !this.stopped && !this.context.isStatic && !this.context.target?.readOnly; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.version;
  hasChanges = () => !this.stopped && (this.dirty.size > 0 || this.saving || this.fileSaves > 0);
  /** Queue behind in-flight writes, then drain revisions added while writing. */
  flush = async (): Promise<boolean> => {
    while (this.editable) {
      this.autosave.cancelPending();
      await this.save();
      if (this.status === "saveFailed" || this.stopped) return false;
      if (!this.dirty.size) return true;
    }
    return false;
  };
  discard = () => {
    this.dispose();
    this.dirty.clear();
    this.dirtyFields.clear();
    this.history.clear();
    this.emit();
  };
  /** Only this canvas's registration is removed before an intentional conflict reload. */
  beforeReload?: () => void;
  reloadExternal = () => this.externalChange();
  private emit() { this.version++; this.listeners.forEach(listener => listener()); }
  root(name: string) {
    const row = splitVariantRow(name);
    return row ? this.shapes.get(row.component)?.variants?.find(variant => variant.id === row.variant)?.root : this.roots.get(name);
  }
  shape(name: string) { return this.shapes.get(name); }
  styles(name: string) { return this.styleSets.get(name); }
  /**
   * A `DesignStyles` we just created, known before the refreshed view data shows it: its styles and
   * hash, so the next style can be added to it at once. A refresh not showing it yet is out of date.
   */
  /** A `DesignStyles` being created: the next style waits for it, then joins it. */
  stylesCreation?: Promise<unknown>;
  adoptCreatedStyles(name: string, styles: Record<string, SharedStyle>, hash: string) {
    this.known.set(name, hash);
    this.replaced.set(name, new Set([...this.replaced.get(name) ?? [], undefined]));
    this.styleSets.set(name, styles);
    this.emit();
  }
  /** The canvas's `DesignStyles` name as edited: `null` when unknown. */
  stylesRef(name: string): string | undefined | null { return this.stylesRefs.has(name) ? this.stylesRefs.get(name) : null; }
  tokensRef(name: string): CanvasTokens | undefined | null { return this.tokensRefs.has(name) ? this.tokensRefs.get(name) : null; }
  fonts(name: string) { return this.fontLists.get(name); }
  implementedBy(name: string) { return this.implementations.get(name); }
  /** A board's starting point as edited: `null` when unknown. */
  start(name: string): boolean | undefined | null { return this.starts.has(name) ? this.starts.get(name) : null; }
  position(name: string) { return this.positions.get(name); }
  pages(name: string) { return this.pageLists.get(name); }
  /** A board's page as the model has it: `undefined` when it has no explicit page; `null` when unknown. */
  pageOf(name: string): string | undefined | null { return this.boardPages.has(name) ? this.boardPages.get(name) : null; }
  /**
   * Before deleting a resource ourselves: stop tracking it, so the refresh without it is not taken
   * for an external change, and drop the history steps that touch it.
   */
  forget(name: string) {
    this.known.delete(name);
    this.roots.delete(name); this.positions.delete(name); this.boardPages.delete(name); this.shapes.delete(name);
    this.styleSets.delete(name);
    this.dirty.delete(name); this.dirtyFields.delete(name); this.replaced.delete(name);
    this.history.forget(name);
    this.emit();
  }
  /**
   * Save a registered file (token files) with its hash. Refreshes that arrive meanwhile wait, as
   * for our own resource saves, and the new hash is ours: the refresh showing it is no external change.
   */
  async saveFile(path: string, value: unknown, baseHash: string | null) {
    if (!this.editable || !this.context.saveFile) return { ok: false as const, reason: "error" as const, message: "" };
    this.fileSaves++;
    this.emit();
    try {
      const result = await this.context.saveFile(path, value, { baseHash });
      if (result.ok && result.hash) {
        const old = this.known.get(path);
        this.replaced.set(path, new Set([...this.replaced.get(path) ?? [], old]));
        this.known.set(path, result.hash);
      }
      return result;
    } finally {
      this.fileSaves--;
      if (!this.stopped) this.emit();
      const deferred = this.deferred;
      if (!this.saving && !this.fileSaves && deferred) { this.deferred = undefined; this.observe(deferred); }
    }
  }
  private current(change: DesignChange): unknown {
    const field = fieldOf(change);
    return field === "position" ? this.positions.get(change.targetName)
      : field === "pages" ? this.pageLists.get(change.targetName) ?? []
      : field === "page" ? this.boardPages.get(change.targetName)
      : field === "component" ? this.shapes.get(change.targetName)
      : field === "styles" ? this.styleSets.get(change.targetName)
      : field === "stylesRef" ? this.stylesRefs.get(change.targetName)
      : field === "tokensRef" ? this.tokensRefs.get(change.targetName)
      : field === "start" ? this.starts.get(change.targetName)
      : field === "fonts" ? this.fontLists.get(change.targetName) ?? []
      : field === "implementedBy" ? this.implementations.get(change.targetName) ?? [] : this.roots.get(change.targetName);
  }
  private adoptRoots(data: CanvasRendererData) {
    for (const row of [...data.boards, ...data.components]) {
      if (row.spec.root && !this.dirty.has(row.name)) this.roots.set(row.name, row.spec.root);
    }
    for (const row of data.components) {
      if (this.dirty.has(row.name)) continue;
      const { root, variants, properties } = row.spec;
      this.shapes.set(row.name, { ...(root ? { root } : {}), ...(variants ? { variants } : {}), ...(properties ? { properties } : {}) });
    }
    // Components placed on the canvas (with x/y) move and change pages like boards.
    for (const row of [...data.boards, ...data.components]) {
      if (this.dirty.has(row.name)) continue;
      if (typeof row.spec.x === "number" && typeof row.spec.y === "number") this.positions.set(row.name, { x: row.spec.x, y: row.spec.y });
      this.boardPages.set(row.name, typeof row.spec.page === "string" ? row.spec.page : undefined);
    }
    if (data.canvas && !this.dirty.has(data.canvas.name)) {
      this.pageLists.set(data.canvas.name, (data.canvas.spec.pages ?? []) as DesignPage[]);
      this.stylesRefs.set(data.canvas.name, data.canvas.spec.styles);
      this.tokensRefs.set(data.canvas.name, data.canvas.spec.tokens as CanvasTokens | undefined);
      this.fontLists.set(data.canvas.name, data.canvas.spec.fonts ?? []);
    }
    for (const row of data.styles) if (!this.dirty.has(row.name)) this.styleSets.set(row.name, row.spec.styles ?? {});
    for (const row of data.boards) if (!this.dirty.has(row.name)) {
      this.starts.set(row.name, row.spec.startingPoint === true ? true : undefined);
      this.implementations.set(row.name, Array.isArray(row.spec.implementedBy) ? row.spec.implementedBy : []);
    }
  }
  observe(data: CanvasRendererData) {
    if (!this.editable) return;
    // The host refreshes rendererData before context.save resolves with its hash.
    if (this.saving || this.fileSaves) { this.deferred = data; return; }
    const incoming = hashes(data);
    // A refresh taken between the files of one multi-file save still carries the hashes this save
    // replaced: it is out of date, so wait for the next one instead of reloading everything.
    const changed = [...this.known].filter(([name, hash]) => incoming.get(name) !== hash);
    // Unknown hashes remain real external changes even alongside stale self notifications.
    if (changed.some(([name]) => !this.replaced.get(name)?.has(incoming.get(name)))) { this.externalChange(); return; }
    const stale = changed.length > 0;
    if (stale) return;
    if (!unchangedHashes(this.known, incoming)) { this.externalChange(); return; }
    // Keep replaced hashes for the lifetime of this store: notifications can arrive out of order.
    // Newly created resources have no previous model/hash to invalidate. In
    // particular, the host's "New board" flow must not look like an external edit.
    // Remember their absent state too: a pre-creation refresh can arrive after this one.
    // External deletion is then detected by the next save's conflict, just like an
    // external rollback to a replaced hash, rather than by an ambiguous stale view.
    for (const name of incoming.keys()) if (!this.known.has(name)) {
      this.replaced.set(name, new Set([...this.replaced.get(name) ?? [], undefined]));
    }
    this.known = incoming;
    this.adoptRoots(data);
  }
  /**
   * Edits of a variant row (`<component>#<variant>`) become one change of the component's shape;
   * moving a variant row moves the whole component by the same amount.
   */
  private translate(operation: DesignOperation): DesignOperation | undefined {
    if (!operation.changes.some(change => splitVariantRow(change.targetName))) return operation;
    const shapes = new Map<string, { before: ComponentShape; after: ComponentShape }>();
    const changes: DesignChange[] = [];
    for (const change of operation.changes) {
      const row = splitVariantRow(change.targetName);
      if (!row) { changes.push(change); continue; }
      if (change.field === "position") {
        const at = this.positions.get(row.component);
        if (!at) return;
        changes.push({ targetName: row.component, field: "position", before: at,
          after: { x: at.x + change.after.x - change.before.x, y: at.y + change.after.y - change.before.y } });
        continue;
      }
      if (fieldOf(change) !== "root") return;
      const current = shapes.get(row.component) ?? { before: this.shapes.get(row.component)!, after: this.shapes.get(row.component)! };
      const variant = current.after?.variants?.find(item => item.id === row.variant);
      if (!variant || !sameValue(variant.root, change.before)) return;
      current.after = { ...current.after, variants: current.after.variants!.map(item =>
        item.id === row.variant ? { ...item, root: change.after as DesignNode } : item) };
      shapes.set(row.component, current);
    }
    for (const [targetName, { before, after }] of shapes) changes.push({ targetName, field: "component", before, after });
    return { ...operation, changes };
  }
  apply(input: DesignOperation, now = Date.now()) {
    if (!this.editable || !input.changes.length) return false;
    const operation = this.translate(input);
    if (!operation) return false;
    const names = new Set<string>();
    for (const change of operation.changes) {
      const key = `${change.targetName}:${fieldOf(change)}`;
      if (names.has(key) || !this.known.get(change.targetName) || !sameValue(this.current(change), change.before)) return false;
      names.add(key);
    }
    if (operation.changes.every(change => sameValue(change.before, change.after))) return false;
    this.history.push(operation, now);
    this.write(operation, false);
    return true;
  }
  undo() {
    if (!this.editable) return;
    const operation = this.history.undo();
    if (operation) this.write(operation, true);
  }
  redo() {
    if (!this.editable) return;
    const operation = this.history.redo();
    if (operation) this.write(operation, false);
  }
  private write(operation: DesignOperation, reverse: boolean) {
    for (const change of operation.changes) {
      const value = structuredClone(reverse ? change.before : change.after);
      if (change.field === "position") this.positions.set(change.targetName, value as BoardPosition);
      else if (change.field === "pages") this.pageLists.set(change.targetName, value as DesignPage[]);
      else if (change.field === "page") this.boardPages.set(change.targetName, value as string | undefined);
      else if (change.field === "styles") this.styleSets.set(change.targetName, value as Record<string, SharedStyle>);
      else if (change.field === "stylesRef") this.stylesRefs.set(change.targetName, value as string | undefined);
      else if (change.field === "tokensRef") this.tokensRefs.set(change.targetName, value as CanvasTokens | undefined);
      else if (change.field === "start") this.starts.set(change.targetName, value as boolean | undefined);
      else if (change.field === "fonts") this.fontLists.set(change.targetName, value as DesignFont[]);
      else if (change.field === "implementedBy") this.implementations.set(change.targetName, value as string[]);
      else if (change.field === "component") {
        // The shape and the plain root stay one truth for root-only components.
        const shape = value as ComponentShape;
        this.shapes.set(change.targetName, shape);
        if (shape.root) this.roots.set(change.targetName, shape.root); else this.roots.delete(change.targetName);
      } else {
        this.roots.set(change.targetName, value as DesignNode);
        const shape = this.shapes.get(change.targetName);
        if (shape) this.shapes.set(change.targetName, { ...shape, root: value as DesignNode });
      }
      this.dirty.set(change.targetName, ++this.revision);
      const fields = this.dirtyFields.get(change.targetName) ?? new Set();
      fields.add(fieldOf(change));
      this.dirtyFields.set(change.targetName, fields);
    }
    this.status = "";
    this.error = "";
    this.autosave.schedule();
    this.emit();
  }
  private externalChange() {
    if (this.stopped) return;
    this.beforeReload?.();
    this.dispose();
    this.history.clear();
    this.dirty.clear();
    this.dirtyFields.clear();
    this.roots.clear();
    this.positions.clear();
    this.pageLists.clear();
    this.boardPages.clear();
    this.shapes.clear();
    this.styleSets.clear();
    this.stylesRefs.clear();
    this.tokensRefs.clear();
    this.starts.clear();
    this.fontLists.clear();
    this.implementations.clear();
    this.reload(); // Reload the whole canvas, including partially saved multi-file operations.
  }
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }
  /**
   * Change a resource's title (a board's name). Runs after the save in progress, with the hash it
   * left; the new hash is ours, so the refresh showing it is no external change.
   */
  renameResource(name: string, title: string) {
    const rename = this.context.renameResource;
    if (!this.editable || !rename) return Promise.resolve(undefined);
    this.fileSaves++;
    this.emit();
    return this.exclusive(async () => {
      try {
        if (!this.editable) return undefined;
        const baseHash = this.known.get(name);
        if (!baseHash) return undefined;
        const result = await rename(name, title, { baseHash });
        if (this.stopped) return result;
        if (result.ok && result.hash) {
          const old = this.known.get(name);
          if (old) this.replaced.set(name, new Set([...this.replaced.get(name) ?? [], old]));
          this.known.set(name, result.hash);
        } else if (!result.ok && result.reason === "conflict") this.externalChange();
        else if (!result.ok) { this.error = result.message; this.status = "saveFailed"; this.emit(); }
        return result;
      } finally {
        this.fileSaves--;
        if (!this.stopped) this.emit();
        const deferred = this.deferred;
        if (!this.saving && !this.fileSaves && deferred) { this.deferred = undefined; this.observe(deferred); }
      }
    });
  }
  private save() { return this.exclusive(() => this.saveNow()); }
  private async saveNow() {
    if (!this.editable || !this.dirty.size) return;
    this.saving = true;
    this.status = "saving";
    this.error = "";
    this.emit();
    const batch = [...this.dirty].map(([name, revision]) => {
      const fields = this.dirtyFields.get(name) ?? new Set(["root" as const]);
      const position = this.positions.get(name);
      // Only what changed is written: a moved board does not rewrite its node tree.
      const shape = this.shapes.get(name);
      // A changed shape writes all three keys (null removes one: a component has root or variants).
      const writes = [
        ...(fields.has("component") && shape ? (["root", "variants", "properties"] as const).map(key =>
          ({ path: [key], value: shape[key] === undefined ? null : structuredClone(shape[key]) })) : []),
        ...(fields.has("root") && !fields.has("component") ? [{ path: ["root"], value: structuredClone(this.roots.get(name)!) }] : []),
        ...(fields.has("position") && position ? [{ path: ["x"], value: position.x }, { path: ["y"], value: position.y }] : []),
        ...(fields.has("pages") ? [{ path: ["pages"], value: structuredClone(this.pageLists.get(name) ?? []) }] : []),
        ...(fields.has("styles") ? [{ path: ["styles"], value: structuredClone(this.styleSets.get(name) ?? {}) }] : []),
        ...(fields.has("stylesRef") ? [{ path: ["styles"], value: this.stylesRefs.get(name) ?? null }] : []),
        ...(fields.has("tokensRef") ? [{ path: ["tokens"], value: structuredClone(this.tokensRefs.get(name)) ?? null }] : []),
        ...(fields.has("start") ? [{ path: ["startingPoint"], value: this.starts.get(name) ? true : null }] : []),
        ...(fields.has("implementedBy") ? [{ path: ["implementedBy"], value: this.implementations.get(name)?.length ? [...this.implementations.get(name)!] : null }] : []),
        ...(fields.has("fonts") ? [{ path: ["fonts"], value: this.fontLists.get(name)?.length ? structuredClone(this.fontLists.get(name)) : null }] : []),
        // A board back on "the first page" loses its key (null deletes it).
        ...(fields.has("page") ? [{ path: ["page"], value: this.boardPages.get(name) ?? null }] : [])
      ];
      return { name, revision, writes };
    });
    try {
      for (const item of batch) {
        if (!this.editable) return;
        const baseHash = this.known.get(item.name);
        if (!baseHash) throw new Error("Missing resource hash");
        const result = await this.context.save(item.writes, { targetName: item.name, baseHash });
        if (this.stopped) return;
        if (!result.ok) {
          if (result.reason === "conflict") { this.externalChange(); return; }
          this.error = result.message;
          this.status = "saveFailed";
          return;
        }
        // A persisted root save must return a hash; never fall back to a fresh blind save.
        if (!result.hash) throw new Error("Missing saved resource hash");
        const old = this.known.get(item.name);
        if (old) this.replaced.set(item.name, new Set([...this.replaced.get(item.name) ?? [], old]));
        this.known.set(item.name, result.hash);
        if (this.dirty.get(item.name) === item.revision) { this.dirty.delete(item.name); this.dirtyFields.delete(item.name); }
      }
      this.status = this.dirty.size ? "" : "saved";
    } catch {
      this.status = "saveFailed";
    } finally {
      this.saving = false;
      const deferred = this.deferred;
      this.deferred = undefined;
      if (!this.stopped && deferred) this.observe(deferred);
      if (!this.stopped) this.emit();
    }
  }
  dispose() { this.stopped = true; this.autosave.stop(); }
}
