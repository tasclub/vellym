import { useEffect, useRef, useState } from "react";
import { designText } from "../i18n.js";

export type ExportRange = "selection" | "page";
export type ExportFormat = "svg" | "png" | "pdf";
export interface ExportChoice { format: ExportFormat; scale: number; range: ExportRange; embedImages: boolean; embedFonts: boolean }

/**
 * Export: format, scale and what to export (the selection, or every board on the page), and whether
 * images and fonts are embedded. The defaults come from the first selected node's `exports`.
 */
export function ExportDialog({ locale, hasSelection, initial, busy, onExport, onClose }: {
  locale: "ja" | "en"; hasSelection: boolean; initial: { format?: string; scale?: number }; busy: boolean;
  onExport(choice: ExportChoice): void; onClose(): void;
}) {
  const t = (key: keyof typeof designText) => designText[key][locale];
  const [choice, setChoice] = useState<ExportChoice>({ format: initial.format === "png" || initial.format === "pdf" ? initial.format : "svg", scale: initial.scale && initial.scale > 0 ? initial.scale : 1,
    range: hasSelection ? "selection" : "page", embedImages: true, embedFonts: true });
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const set = (patch: Partial<ExportChoice>) => setChoice(previous => ({ ...previous, ...patch }));
  return <div className="design-dialog-backdrop">
    <div className="design-dialog" role="dialog" aria-modal="true" aria-labelledby="design-export-title" data-testid="design-export-dialog"
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <div className="design-section-head">
        <h2 id="design-export-title">{t("exportTitle")}</h2>
        <button type="button" data-testid="design-export-close" onClick={onClose}>{t("closeDialog")}</button>
      </div>
      <div className="design-field-grid">
        <div className="design-field">
          <label htmlFor="design-export-format">{t("exportFormat")}</label>
          <select ref={first} id="design-export-format" data-testid="design-export-format" value={choice.format}
            onChange={event => set({ format: event.target.value as ExportFormat })}>
            <option value="svg">SVG</option>
            <option value="png">PNG</option>
            <option value="pdf">PDF</option>
          </select>
        </div>
        <div className="design-field">
          <label htmlFor="design-export-scale">{t("exportScale")}</label>
          <select id="design-export-scale" data-testid="design-export-scale" value={[0.5, 1, 2, 3, 4].includes(choice.scale) ? choice.scale : "custom"}
            onChange={event => set({ scale: event.target.value === "custom" ? choice.scale : Number(event.target.value) })}>
            {[0.5, 1, 2, 3, 4].map(scale => <option key={scale} value={scale}>{scale}×</option>)}
            <option value="custom">{t("exportScaleCustom")}</option>
          </select>
        </div>
        <div className="design-field">
          <label htmlFor="design-export-scale-value">{t("exportScaleValue")}</label>
          <input id="design-export-scale-value" type="number" min={0.1} max={10} step={0.1} data-testid="design-export-scale-value" value={choice.scale}
            onChange={event => { const value = Number(event.target.value); if (value > 0 && value <= 10) set({ scale: value }); }} />
        </div>
        <div className="design-field">
          <label htmlFor="design-export-range">{t("exportRange")}</label>
          <select id="design-export-range" data-testid="design-export-range" value={choice.range} onChange={event => set({ range: event.target.value as ExportRange })}>
            {hasSelection && <option value="selection">{t("exportSelection")}</option>}
            <option value="page">{t("exportPageBoards")}</option>
          </select>
        </div>
      </div>
      <div className="design-checks">
        <label><input type="checkbox" data-testid="design-export-embed-images" checked={choice.embedImages} onChange={event => set({ embedImages: event.target.checked })} />{t("exportEmbedImages")}</label>
        <label><input type="checkbox" data-testid="design-export-embed-fonts" checked={choice.embedFonts} onChange={event => set({ embedFonts: event.target.checked })} />{t("exportEmbedFonts")}</label>
      </div>
      {choice.format === "pdf" && <p className="design-inspector-note" data-testid="design-export-pdf-note">{t("exportPdfNote")}</p>}
      <div className="design-checks">
        <button type="button" data-testid="design-export-run" disabled={busy} onClick={() => onExport(choice)}>{t("exportRun")}</button>
      </div>
    </div>
  </div>;
}
