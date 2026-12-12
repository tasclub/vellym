import { Button } from "@vellym/plugin-api/ui";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { designText } from "../i18n.js";
import { InspectorLocale } from "./fields/locale.js";
import { inspectorSections, type InspectorContext, type InspectorTab } from "./sections.js";
// Built-in sections register themselves on import, in this order.
import "./align.js";
import "./layout.js";
import "./constraints.js";
import "./instance.js";
import "./component-properties.js";
import "./styles.js";
import "./structure.js";
import "./prototype.js";
import "./code.js";
import "./implemented-by.js";
import "./layout-grids.js";
import "./text.js";
import "./paint.js";
import "./stroke.js";
import "./effects.js";
import { isImeComposing } from "../keyboard.js";

const TABS: readonly [InspectorTab, keyof typeof designText][] = [["design", "tabDesign"], ["prototype", "tabPrototype"], ["code", "tabCode"]];

/** The right panel: tabs, then every registered section that applies to the selection. */
export function Inspector({ context, onTab, focusCanvas, tab: controlledTab, collapse }: {
  context: InspectorContext; onTab?: (tab: InspectorTab) => void; focusCanvas: () => void; tab?: InspectorTab; collapse?: ReactNode;
}) {
  const [shown, setShown] = useState<InspectorTab>("design");
  const tab = controlledTab ?? shown;
  // The canvas shows prototype connections only while the Prototype tab is open.
  const setTab = (next: InspectorTab) => { setShown(next); onTab?.(next); };
  const t = (key: keyof typeof designText) => designText[key][context.locale];
  const sections = inspectorSections.filter(section => section.tab === tab && section.when(context));
  const target = context.targets[0];
  const name = target && (target.index.get(target.node.id)?.depth === 0
    ? context.boards.find(board => board.name === target.board)?.title
    : undefined) || target?.node.name || (target && t(`kind_${target.node.type}`));
  const keys = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = event.key === "ArrowRight" ? (index + 1) % TABS.length : event.key === "ArrowLeft" ? (index + TABS.length - 1) % TABS.length
      : event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    setTab(TABS[next]![0]);
    (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  return <InspectorLocale.Provider value={context.locale}>
    <aside className="design-inspector" aria-label={t("inspector")} data-testid="design-inspector"
       onKeyDown={event => {
         if (isImeComposing(event) || event.key !== "Escape" || !(event.target instanceof HTMLElement)
           || !["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)) return;
         // Let the field restore its controlled value before focusing the canvas triggers blur.
         queueMicrotask(focusCanvas);
       }}>
      <div className="design-panel-header"><div role="tablist" aria-label={t("inspector")} className="design-inspector-tabs">
        {TABS.map(([id, label], index) => <button key={id} type="button" role="tab" id={`design-tab-${id}`}
          aria-selected={tab === id} aria-controls="design-inspector-panel" tabIndex={tab === id ? 0 : -1}
          data-testid={`design-tab-${id}`} onClick={() => setTab(id)} onKeyDown={event => keys(event, index)}>{t(label)}</button>)}
      </div>{collapse}</div>
      <div id="design-inspector-panel" role="tabpanel" aria-labelledby={`design-tab-${tab}`}>
        {context.targets.length > 0 && <Button type="button" className="design-back-to-boards" data-testid="design-back-to-boards" title={t("backToBoardsHint")} onClick={() => { context.clearSelection(); setTab("design"); }}>{t("backToBoards")}</Button>}
        {context.targets.length > 0 && <p className="design-inspector-summary" data-testid="design-inspector-summary">
          {context.targets.length === 1 ? name
            : t("selectedCount").replace("{count}", String(context.targets.length))}</p>}
        {sections.length ? sections.map(section => <div key={section.id}>{section.render(context)}</div>)
          : <p className="design-inspector-empty">{t("noSectionsYet")}</p>}
      </div>
    </aside>
  </InspectorLocale.Provider>;
}
