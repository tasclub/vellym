import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { useViewport } from "./viewport.js";
import type { designText } from "../i18n.js";
import { isImeComposing } from "../keyboard.js";

const levels = [5, 10, 25, 50, 75, 100, 150, 200, 300, 400];

export function ZoomControl({ navigation, selected, t }: {
  navigation: ReturnType<typeof useViewport>; selected: boolean; t: (key: keyof typeof designText) => string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  const choose = (action: () => void) => { action(); setOpen(false); button.current?.focus(); };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); button.current?.focus(); return; }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };
  const step = (up: boolean) => {
    const current = navigation.currentZoom() * 100;
    const target = up ? levels.find(level => level > current + 1e-7) ?? 400
      : [...levels].reverse().find(level => level < current - 1e-7) ?? 5;
    navigation.setZoom(target / 100);
  };
  return <div className="design-zoom-control">
    <button ref={button} type="button" aria-label={t("zoom")} aria-haspopup="menu" aria-expanded={open}
      data-testid="design-zoom-trigger" onClick={() => setOpen(value => !value)}>
      <output ref={navigation.zoomLabel} data-testid="design-zoom" className="design-zoom-value">100%</output> ▾
    </button>
    {open && <div ref={menu} role="menu" className="design-zoom-menu" onKeyDown={keys}>
      <button role="menuitem" type="button" onClick={() => choose(() => step(true))}>{t("zoomIn")}</button>
      <button role="menuitem" type="button" onClick={() => choose(() => step(false))}>{t("zoomOut")}</button>
      {levels.map(level => <button role="menuitem" type="button" key={level} onClick={() => choose(() => navigation.setZoom(level / 100))}>{level}%</button>)}
      <button role="menuitem" type="button" data-testid="design-zoom-reset" onClick={() => choose(navigation.reset)}>{t("actualSize")}</button>
      <button role="menuitem" type="button" data-testid="design-zoom-fit" onClick={() => choose(() => navigation.fit())}>{t("fitAll")}</button>
      <button role="menuitem" type="button" data-testid="design-zoom-selection" disabled={!selected} onClick={() => choose(() => navigation.fit(true))}>{t("fitSelection")}</button>
    </div>}
  </div>;
}
