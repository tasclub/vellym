import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { designText } from "../../i18n.js";
import { TOKEN_REFERENCE_PATTERN } from "../../model/values.js";
import { useInspectorLocale } from "./locale.js";
import { isImeComposing } from "../../keyboard.js";

export interface TokenOption { path: string; value: string | number }

/** A colour token's value as people read it: sRGB as `#rrggbb` (with alpha when it has one). */
export function shownValue(value: string | number): string {
  const text = String(value);
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(text);
  if (!srgb) return text;
  const hex = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 255).toString(16).padStart(2, "0");
  const alpha = srgb[4] === undefined ? 1 : Number(srgb[4]);
  return `#${hex(Number(srgb[1]))}${hex(Number(srgb[2]))}${hex(Number(srgb[3]))}${alpha < 1 ? hex(alpha) : ""}`;
}
const isColour = (value: string | number) => typeof value === "string" && /^(?:#|rgba?\(|hsla?\(|color\(|oklch\(|oklab\(|lab\(|lch\()/i.test(value);

/** Where the list goes: below the button, or above when there is more room there; inside the window. */
function place(trigger: DOMRect, height: number, width: number) {
  const margin = 8, below = window.innerHeight - trigger.bottom - margin, above = trigger.top - margin;
  const down = below >= Math.min(height, 240) || below >= above;
  const maxHeight = Math.max(80, Math.min(240, down ? below : above));
  const left = Math.min(Math.max(margin, trigger.right - width), window.innerWidth - margin - width);
  return { left, maxHeight, ...(down ? { top: trigger.bottom + 2 } : { bottom: window.innerHeight - trigger.top + 2 }) };
}

/**
 * The button beside a value that picks a token. The list is drawn over the page (a portal on the
 * body, fixed to the button), so a scrolling panel never cuts it, and it stays inside the window.
 * Each row: the full name and the value, each shortened with an ellipsis (the whole in `title`).
 */
export function TokenButton({ tokens, label, current, onPick }: { tokens: readonly TokenOption[]; label: string; current?: string; onPick: (path: string) => void }) {
  const locale = useInspectorLocale();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<ReturnType<typeof place>>();
  const list = useId(), button = useRef<HTMLButtonElement>(null), first = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); button.current?.focus(); };
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const trigger = button.current?.getBoundingClientRect();
      if (trigger) setPosition(place(trigger, panel.current?.scrollHeight ?? 240, panel.current?.offsetWidth ?? 300));
    };
    update();
    // Scrolling any ancestor (captured) or resizing moves the button: follow it.
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);
  useEffect(() => { if (open && position) first.current?.focus(); }, [open, !!position]);
  if (!tokens.length && !new RegExp(TOKEN_REFERENCE_PATTERN).test(current ?? "")) return null;
  return <span className="design-token-picker">
    <button ref={button} type="button" aria-haspopup="true" aria-expanded={open} aria-controls={open ? list : undefined}
      aria-label={designText.pickToken[locale].replace("{field}", label)} data-testid="design-token-button"
      onClick={() => { setPosition(undefined); setOpen(!open); }}>◇</button>
    {open && createPortal(<div ref={panel} id={list} role="group" aria-label={designText.tokens[locale]} className="design-token-list"
      data-testid="design-token-list" style={{ position: "fixed", ...(position ?? { left: -9999, top: 0 }) }}
      onKeyDown={event => { if (isImeComposing(event)) return; if (event.key === "Escape") { event.stopPropagation(); close(); } }}>
      {tokens.length ? tokens.map((token, i) => {
        const value = shownValue(token.value);
        return <button key={token.path} ref={i ? undefined : first} type="button" title={`${token.path}\n${value}`}
          aria-label={`${token.path} ${value}`} data-testid={`design-token-${token.path}`} onClick={() => { onPick(token.path); close(); }}>
          {/* The group shortens first: the token's own name (what tells rows apart) stays. */}
          <span className="design-token-name">
            {token.path.includes(".") && <span className="design-token-group-path">{token.path.slice(0, token.path.lastIndexOf(".") + 1)}</span>}
            <span className="design-token-leaf">{token.path.slice(token.path.lastIndexOf(".") + 1)}</span>
          </span>
          <span className="design-token-value">
            {isColour(token.value) && <span className="design-token-swatch" aria-hidden="true" style={{ background: String(token.value) }} />}
            <span className="design-token-value-text">{value}</span>
          </span>
        </button>;
      }) : <p>{designText.noTokens[locale]}</p>}
    </div>, document.body)}
  </span>;
}
