import { useRef } from "react";
import { designText } from "../i18n.js";
import type { Tool } from "./shape-tools.js";
import { BOOLEAN_OPERATIONS, type BooleanOperation } from "../edit/structure-ops.js";
import { OPERATION_LABEL } from "../panels/structure.js";
import { DesignIcon, type DesignIconName } from "../panels/icons.js";

type Text = keyof typeof designText;
const MAIN: readonly [Tool, Text, string, DesignIconName][] = [
  ["select", "toolSelect", "V", "select"], ["hand", "hand", "H", "hand"], ["frame", "toolFrame", "F", "frame"],
  ["rectangle", "toolRectangle", "R", "rectangle"], ["ellipse", "toolEllipse", "O", "ellipse"], ["line", "toolLine", "L", "line"],
  ["pen", "toolPen", "P", "pen"], ["text", "toolText", "T", "text"]
];

/**
 * Drawing tools as icon buttons (their names and keys in `aria-label` and `title`). Part of the
 * canvas's one-row toolbar, which handles the arrow keys. Plugins do not import ui-react's buttons.
 */
export function Toolbar({ tool, onTool, onImage, onBoolean, locale, editable }: {
  tool: Tool; onTool: (tool: Tool) => void; onImage?: (files: FileList) => void;
  /** Boolean operations on the selection (absent when fewer than two nodes are selected). */
  onBoolean?: (operation: BooleanOperation) => void;
  locale: "ja" | "en"; editable: boolean;
}) {
  const t = (key: Text) => designText[key][locale];
  const file = useRef<HTMLInputElement>(null);
  const tools = editable ? MAIN : MAIN.slice(0, 2);
  return <div className="design-toolbar" role="group" aria-label={t("tools")} data-testid="design-toolbar">
    {tools.map(([id, label, key, icon]) => <button key={id} type="button" className="design-icon-button" aria-pressed={tool === id}
      aria-label={t(label)} title={id === "frame" || id === "rectangle" || id === "line" ? `${t(label)} — ${t(id === "frame" ? "toolFrameHint" : id === "rectangle" ? "toolRectangleHint" : "toolLineHint")}` : t(label)} data-testid={id === "hand" ? "design-hand" : `design-tool-${id}`} aria-keyshortcuts={key}
      onClick={() => onTool(tool === id && id === "hand" ? "select" : id)}><DesignIcon name={icon} /></button>)}
    {editable && <label className="design-more-shapes">
      <span className="design-visually-hidden">{t("moreShapes")}</span>
      <select data-testid="design-tool-more" value={tool === "polygon" || tool === "star" ? tool : ""}
        title={t("moreShapes")} aria-label={t("moreShapes")}
        onChange={event => { if (event.target.value) onTool(event.target.value as Tool); }}>
        <option value="">{t("moreShapes")}</option>
        <option value="polygon">{t("toolPolygon")}</option>
        <option value="star">{t("toolStar")}</option>
      </select>
    </label>}
    {editable && <label className="design-more-shapes">
      <span className="design-visually-hidden">{t("booleanMenu")}</span>
      <select data-testid="design-tool-boolean" value="" disabled={!onBoolean}
        title={onBoolean ? t("booleanMenu") : t("booleanMenuHint")}
        aria-label={onBoolean ? t("booleanMenu") : t("booleanMenuHint")}
        onChange={event => { if (event.target.value) onBoolean?.(event.target.value as BooleanOperation); }}>
        <option value="">{t("booleanMenu")}</option>
        {BOOLEAN_OPERATIONS.map(operation => <option key={operation} value={operation}>{t(OPERATION_LABEL[operation])}</option>)}
      </select>
    </label>}
    {editable && onImage && <>
      <button type="button" className="design-icon-button" aria-label={t("toolImage")} title={t("toolImage")}
        data-testid="design-tool-image" onClick={() => file.current?.click()}><DesignIcon name="image" /></button>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" hidden
        data-testid="design-image-input" onChange={event => {
          if (event.target.files?.length) onImage(event.target.files);
          event.target.value = "";
        }} />
    </>}
  </div>;
}
