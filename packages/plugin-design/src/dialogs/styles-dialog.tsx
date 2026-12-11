import { useRef, useState } from "react";
import { Button, Dialog } from "@vellym/plugin-api/ui";
import type { SharedStyle } from "../model/types.js";
import { designText } from "../i18n.js";
import { TextInput } from "../panels/component-properties.js";
import { isImeComposing } from "../keyboard.js";

/** A small preview of a style: its first fill (or a dash), and which values it holds. */
function Swatch({ style }: { style: SharedStyle }) {
  const fill = style.fills?.find(paint => !paint.type || paint.type === "solid") as { color?: string } | undefined;
  return <span className="design-style-swatch" aria-hidden="true" style={{ background: fill?.color?.startsWith("{") ? undefined : fill?.color }} />;
}

/**
 * The canvas's shared styles: each with how many nodes use it, renamed in place (every user follows)
 * or deleted after saying how many use it (they keep their look: its values are written into them).
 */
export function StylesDialog({ locale, styles, usage, editable, onRename, onDelete, onClose }: {
  locale: "ja" | "en"; styles: Readonly<Record<string, SharedStyle>>; usage(name: string): number; editable: boolean;
  onRename(from: string, to: string): boolean; onDelete(name: string): void; onClose(): void;
}) {
  const t = (key: keyof typeof designText) => designText[key][locale];
  const [confirm, setConfirm] = useState<string>();
  const dialog = useRef<HTMLDivElement>(null), close = useRef<HTMLSpanElement>(null);
  /** The confirmation goes: focus stays in the dialog (on its close button), so Escape still closes it. */
  const done = () => { setConfirm(undefined); requestAnimationFrame(() => { if (!dialog.current?.contains(document.activeElement)) close.current?.querySelector("button")?.focus(); }); };
  const names = Object.keys(styles).sort((a, b) => a.localeCompare(b));
  return <Dialog actions={<span ref={close}><Button type="button" data-testid="design-styles-close" onClick={onClose}>{t("closeDialog")}</Button></span>} isOpen size="large" title={t("stylesList")} dismissable={!confirm} onClose={() => { if (!confirm) onClose(); }}>
    <div ref={dialog} className="design-dialog" data-testid="design-styles-dialog"
      onKeyDown={event => { if (isImeComposing(event)) return; if (event.key === "Escape" && confirm) { event.stopPropagation(); done(); } }}>
      {names.length ? <ul className="design-style-list">
        {names.map(name => <li key={name} data-testid={`design-style-row-${name}`}>
          <Swatch style={styles[name]!} />
          {editable ? <TextInput label={t("styleName")} value={name} testId={`design-style-name-${name}`} onCommit={to => { onRename(name, to); }} />
            : <span>{name}</span>}
          <span className="design-token-value" data-testid={`design-style-usage-${name}`}>{t("styleUsage").replace("{count}", String(usage(name)))}</span>
          <span className="design-token-value">{Object.keys(styles[name]!).join(", ")}</span>
          {editable && <Button type="button" data-testid={`design-style-delete-${name}`} onClick={() => setConfirm(name)}>{t("styleDelete")}</Button>}
        </li>)}
      </ul> : <p className="design-inspector-note">{t("noStyles")}</p>}
      {confirm && <div role="alertdialog" aria-modal="false" aria-labelledby="design-style-confirm-text" className="design-confirm" data-testid="design-style-confirm">
        <p id="design-style-confirm-text">{t("styleDeleteConfirm").replace("{name}", confirm).replace("{count}", String(usage(confirm)))}</p>
        <div>
          <Button type="button" data-testid="design-style-confirm-cancel" onClick={done}>{t("cancel")}</Button>
          <Button type="button" data-testid="design-style-confirm-ok" onClick={() => { onDelete(confirm); done(); }}>{t("deleteConfirm")}</Button>
        </div>
      </div>}
    </div>
  </Dialog>;
}
