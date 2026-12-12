import { designText } from "../i18n.js";

/** The drag data type of a component dragged from the list onto the canvas. */
export const COMPONENT_DRAG_TYPE = "application/x-vellym-design-component";

/** The Components tab: each component is placed with Enter (or a click) or dragged onto the canvas. */
export function ComponentsPanel({ locale, components, editable, onPlace, onGoTo }: {
  locale: "ja" | "en"; components: readonly { name: string; title: string }[]; editable: boolean;
  onPlace(name: string): void; onGoTo(name: string): void;
}) {
  const t = (key: keyof typeof designText) => designText[key][locale];
  if (!components.length) return <p className="design-inspector-empty">{t("noComponentsYet")}</p>;
  return <div className="design-components">
    <p className="design-inspector-note">{t(editable ? "componentPlaceHint" : "componentListReadOnly")}</p>
    <ul className="design-board-list" aria-label={t("components")}>
      {components.map(component => <li key={component.name} className="design-component-row">
        <button type="button" data-testid={`design-component-${component.name}`} disabled={!editable} draggable={editable}
          aria-label={t("placeInstance").replace("{name}", component.title)} title={component.title}
          onDragStart={event => { event.dataTransfer.setData(COMPONENT_DRAG_TYPE, component.name); event.dataTransfer.effectAllowed = "copy"; }}
          onClick={() => onPlace(component.name)}><span aria-hidden="true">◆ </span><span className="design-component-name">{component.title}</span></button>
        <button type="button" className="design-inline-button" data-testid={`design-component-${component.name}-go`}
          aria-label={t("goToComponentNamed").replace("{name}", component.title)} title={t("goToComponent")}
          onClick={() => onGoTo(component.name)}>→</button>
      </li>)}
    </ul>
  </div>;
}
