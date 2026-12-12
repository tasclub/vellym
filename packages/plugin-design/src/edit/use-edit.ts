import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { PluginRenderContext } from "@vellym/plugin-api";
import type { CanvasRendererData } from "../render/board-view.js";
import type { DesignOperation } from "./operations.js";
import { DesignStore } from "./store.js";

declare global {
  interface Window {
    /** Explicit opt-in set by the browser test before loading the application. */
    __vellymDesignTest?: boolean;
    __vellymDesign?: { apply: (operation: DesignOperation) => boolean };
  }
}

export function useDesignEdit(data: CanvasRendererData, context: PluginRenderContext) {
  const noticeKey = `vellym-design-reloaded:${data.canvas?.name ?? ""}`;
  const [reloaded] = useState(() => {
    if (context.isStatic) return false;
    const value = sessionStorage.getItem(noticeKey);
    sessionStorage.removeItem(noticeKey);
    return value === "true";
  });
  const [store] = useState(() => new DesignStore(data, context, () => {
    sessionStorage.setItem(noticeKey, "true");
    window.location.reload();
  }));
  store.context = context;
  useSyncExternalStore(store.subscribe, store.getSnapshot);
  useLayoutEffect(() => { store.observe(data); }, [store, data]);
  useLayoutEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (!store.editable || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) ||
          event.key.toLowerCase() !== "z") return;
      // Preserve native undo in form fields and the in-place text editor (including Shadow DOM).
      if (event.composedPath().some(target => target instanceof HTMLElement &&
          (target.matches("input, textarea, select") || target.isContentEditable))) return;
      event.preventDefault();
      if (event.shiftKey) store.redo();
      else store.undo();
    };
    window.addEventListener("keydown", keyboard);
    if (window.__vellymDesignTest && store.editable) window.__vellymDesign = { apply: op => store.apply(op) };
    return () => {
      window.removeEventListener("keydown", keyboard);
      delete window.__vellymDesign;
      store.dispose();
    };
  }, [store]);
  const withRoots = <T extends { name: string; spec: object }>(row: T): T => {
    const root = store.root(row.name), position = store.position(row.name), page = store.pageOf(row.name);
    if (!store.editable || (!root && !position && page === null)) return row;
    const spec: Record<string, unknown> = { ...row.spec, ...(root ? { root } : {}), ...(position && "x" in row.spec ? position : {}) };
    if (page !== null && "canvas" in row.spec) { if (page === undefined) delete spec.page; else spec.page = page; }
    return { ...row, spec } as T;
  };
  const pages = data.canvas && store.editable ? store.pages(data.canvas.name) : undefined;
  const stylesRef = data.canvas && store.editable ? store.stylesRef(data.canvas.name) : null;
  const tokensRef = data.canvas && store.editable ? store.tokensRef(data.canvas.name) : null;
  const fonts = data.canvas && store.editable ? store.fonts(data.canvas.name) : undefined;
  const canvas = data.canvas && (pages || stylesRef !== null || tokensRef !== null || fonts) ? { ...data.canvas, spec: { ...data.canvas.spec,
    ...(fonts ? { fonts: fonts.length ? fonts : undefined } : {}),
    ...(pages ? { pages: pages.length ? pages : undefined } : {}), ...(stylesRef !== null ? { styles: stylesRef } : {}),
    ...(tokensRef !== null ? { tokens: tokensRef } : {}) } } : data.canvas;
  return {
    store, reloaded,
    data: { ...data, canvas,
      styles: data.styles.map(row => {
        const styles = store.editable ? store.styles(row.name) : undefined;
        return styles ? { ...row, spec: { ...row.spec, styles } } : row;
      }),
      boards: data.boards.map(row => {
        // The edited starting point (true or absent).
        let placed = withRoots(row);
        const start = store.editable ? store.start(row.name) : null, files = store.editable ? store.implementedBy(row.name) : undefined;
        if (start !== null && start !== (row.spec.startingPoint === true ? true : undefined)) {
          const { startingPoint: _start, ...spec } = placed.spec;
          placed = { ...placed, spec: { ...spec, ...(start ? { startingPoint: true } : {}) } };
        }
        if (files && JSON.stringify(files) !== JSON.stringify(row.spec.implementedBy ?? [])) {
          const { implementedBy: _files, ...spec } = placed.spec;
          placed = { ...placed, spec: { ...spec, ...(files.length ? { implementedBy: files } : {}) } };
        }
        return placed;
      }), components: data.components.map(row => {
        // The edited shape (root or variants, properties) replaces the loaded one.
        const placed = withRoots(row), shape = store.editable ? store.shape(row.name) : undefined;
        if (!shape) return placed;
        const { root: _root, variants: _variants, properties: _properties, ...rest } = placed.spec;
        return { ...placed, spec: { ...rest, ...shape } as typeof row.spec };
      }) }
  };
}
