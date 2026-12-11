import { useLayoutEffect, useRef, type ReactNode } from "react";
import { designText } from "../i18n.js";

export type PanelState = { open: boolean; width: number };
export const PANEL_STORAGE_KEY = "vellym.design.panels";
export const panelDefaults = { left: { open: true, width: 240 }, right: { open: true, width: 280 } };
export function readPanels(): typeof panelDefaults {
  try {
    const saved = JSON.parse(localStorage.getItem(PANEL_STORAGE_KEY) ?? "null");
    const read = (side: "left" | "right") => {
      const value = saved?.[side], fallback = panelDefaults[side];
      return {
        open: typeof value?.open === "boolean" ? value.open : fallback.open,
        width: typeof value?.width === "number" && Number.isFinite(value.width)
          ? Math.max(side === "left" ? 200 : 240, Math.min(480, value.width)) : fallback.width
      };
    };
    return { left: read("left"), right: read("right") };
  } catch { return panelDefaults; }
}

export function PanelToggle({ side, open, locale, onClick }: {
  side: "left" | "right"; open: boolean; locale: "ja" | "en"; onClick(): void;
}) {
  const label = designText[open ? "closePanel" : "openPanel"][locale];
  return <button type="button" className="design-icon-button design-panel-toggle"
    data-testid={`design-${side}-panel-${open ? "close" : "open"}`} title={label} aria-label={label}
    onClick={onClick}><span aria-hidden="true">{(side === "left") === open ? "«" : "»"}</span></button>;
}

/** Shared shell; the mounted content keeps field/tab state while collapsed. */
export function PanelRail({ side, state, locale, tabs, onChange, onTab, children }: {
  side: "left" | "right"; state: PanelState; locale: "ja" | "en";
  tabs: readonly { id: string; label: string; icon: ReactNode }[];
  onChange(next: PanelState): void; onTab(id: string): void; children: ReactNode;
}) {
  const drag = useRef<{ pointer: number; x: number; width: number } | undefined>(undefined);
  const shell = useRef<HTMLDivElement>(null), wasOpen = useRef(state.open);
  useLayoutEffect(() => {
    if (wasOpen.current === state.open) return;
    wasOpen.current = state.open;
    if (document.activeElement === document.body || shell.current?.contains(document.activeElement)) {
      shell.current?.querySelector<HTMLElement>(state.open ? '[role="tab"][aria-selected="true"]' : "button")?.focus({ preventScroll: true });
    }
  }, [state.open]);
  const min = side === "left" ? 200 : 240, direction = side === "left" ? 1 : -1;
  const resize = (width: number) => onChange({ ...state, width: Math.max(min, Math.min(480, width)) });
  return <div ref={shell} className={`design-canvas-panel-${side} design-panel-rail`} data-testid={`design-${side}-panel-frame`}
    data-collapsed={!state.open} style={{ flexBasis: state.open ? state.width : 40 }}>
    {!state.open && <div className="design-panel-icons">
      <PanelToggle side={side} open={false} locale={locale} onClick={() => onChange({ ...state, open: true })} />
      {tabs.map(tab => <button key={tab.id} type="button" className="design-icon-button"
        data-testid={`design-${side}-rail-${tab.id}`} title={tab.label} aria-label={tab.label}
        onClick={() => { onTab(tab.id); onChange({ ...state, open: true }); }}>{tab.icon}</button>)}
    </div>}
    <div className="design-panel-content" hidden={!state.open}>{children}</div>
    {state.open && <div role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={designText[side === "left" ? "resizeLeftPanel" : "resizeRightPanel"][locale]}
      aria-valuemin={min} aria-valuemax={480} aria-valuenow={state.width}
      data-testid={`design-${side}-panel-resize`} className="design-panel-resize"
      onDoubleClick={() => resize(panelDefaults[side].width)}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        resize(state.width + (event.key === "ArrowRight" ? 16 : -16) * direction);
      }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, x: event.clientX, width: state.width };
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start?.pointer === event.pointerId) resize(start.width + (event.clientX - start.x) * direction);
      }}
      onPointerUp={() => { drag.current = undefined; }}
      onPointerCancel={() => { drag.current = undefined; }}
      onLostPointerCapture={() => { drag.current = undefined; }} />}
  </div>;
}

/** Same 16px line-icon convention as the design toolbar. */
export function PanelIcon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    pages: <path d="M4 1.5h6l3 3v10H4zM10 1.5v3h3M6 8h5M6 11h5" />,
    layers: <path d="m8 2 6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3" />,
    components: <path d="m8 1 3 3-3 3-3-3zM1 8l3-3 3 3-3 3zM9 8l3-3 3 3-3 3zM8 9l3 3-3 3-3-3z" />,
    design: <path d="m3 11 8-8 2 2-8 8-3 1zM10 4l2 2" />,
    prototype: <path d="M3 2h4v4H3zM9 10h4v4H9zM7 4h4v6" />,
    code: <path d="m5 4-4 4 4 4M11 4l4 4-4 4M9 2 7 14" />
  };
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
