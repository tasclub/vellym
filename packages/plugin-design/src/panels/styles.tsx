import { isImeComposing } from "../keyboard.js";
import { useId, useState } from "react";
import { Button } from "@vellym/plugin-api/ui";
import type { DesignNode } from "../model/types.js";
import { designText } from "../i18n.js";
import { extractStyle } from "../edit/styles.js";
import { registerSection, type InspectorContext } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];

/**
 * Shared styles on the selection: the ones used (removable), one more to apply, a new one made from
 * the node's look, and "update" to write the node's own values into a style it uses.
 */
registerSection({
  id: "styles", tab: "design",
  when: context => context.targets.length > 0 && !!context.styles && context.targets.every(target => !target.node.id.includes("/")),
  render: context => <StylesSection context={context} />
}, { before: "boards" });

function StylesSection({ context }: { context: InspectorContext }) {
  const api = context.styles!;
  const [choice, setChoice] = useState("");
  const [name, setName] = useState("");
  const createId = useId();
  const used = [...new Set(context.targets.flatMap(target => target.node.styles ?? []))];
  const one = context.targets.length === 1 ? context.targets[0]! : undefined;
  const own = one ? Object.keys(extractStyle(one.node).style).length > 0 : false;
  const create = () => {
    if (one && name.trim()) { void api.create(one.board, one.node.id, name.trim()); setName(""); }
  };
  const setStyles = (change: (list: string[]) => string[]) => context.update(target => {
    const next = change(target.node.styles ?? []);
    return { styles: next.length ? next : undefined } as Partial<DesignNode>;
  });
  return <section className="design-inspector-section" aria-labelledby="design-section-styles">
    <div className="design-section-head">
      <h2 id="design-section-styles">{t(context, "sectionStyles")}</h2>
      <Button type="button" data-testid="design-styles-list" onClick={api.open}>{t(context, "stylesList")}</Button>
    </div>
    {used.length ? <ul className="design-override-list">
      {used.map(name => <li key={name} data-testid={`design-style-used-${name}`}>
        <span>{name}{!api.names.includes(name) && <span className="design-token-value"> {t(context, "styleNotFound")}</span>}</span>
        {context.editable && <span className="design-paint-actions">
          {one && own && api.names.includes(name) && <button type="button" className="design-inline-button" data-testid={`design-style-update-${name}`}
            title={t(context, "styleUpdate")} aria-label={t(context, "styleUpdateNamed").replace("{name}", name)}
            onClick={() => api.update(one.board, one.node.id, name)}>⇪</button>}
          <button type="button" className="design-inline-button" data-testid={`design-style-detach-${name}`}
            title={t(context, "styleDetach")} aria-label={t(context, "styleDetachNamed").replace("{name}", name)}
            onClick={() => setStyles(list => list.filter(item => item !== name))}>×</button>
        </span>}
      </li>)}
    </ul> : <p className="design-inspector-note">{t(context, "noStylesUsed")}</p>}
    {context.editable && <div className="design-field-grid design-style-fields">
      <div className="design-field">
        <label htmlFor="design-style-apply">{t(context, "styleApply")}</label>
        <select id="design-style-apply" data-testid="design-style-apply" value={choice} disabled={!api.names.some(name => !used.includes(name))}
          onChange={event => {
            const name = event.target.value;
            setChoice("");
            // Like Figma: what the style sets replaces the node's own values (they would win over it).
            if (name) context.update(target => {
              const list = target.node.styles ?? [];
              if (list.includes(name)) return undefined;
              const own = extractStyle(target.node);
              const style = api.values[name] ?? {};
              const patch: Record<string, unknown> = { styles: [...list, name] };
              for (const key of Object.keys(style)) {
                if (key === "layout") {
                  if (target.node.type !== "frame" || !target.node.layout) continue;
                  const layout = { ...target.node.layout } as Record<string, unknown>;
                  for (const inner of Object.keys(style.layout ?? {})) delete layout[inner];
                  patch.layout = layout;
                } else if (key in own.style) patch[key] = undefined;
              }
              return patch as Partial<DesignNode>;
            });
          }}>
          <option value="">{t(context, "styleChoose")}</option>
          {api.names.filter(name => !used.includes(name)).map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      {one && api.creatable && <div className="design-field">
        <label htmlFor={createId}>{t(context, "styleCreateName")}</label>
        <input id={createId} type="text" data-testid="design-style-create" value={name}
          title={t(context, "styleCreate")} aria-describedby={`${createId}-help`}
          onChange={event => setName(event.target.value)} onBlur={create}
          onKeyDown={event => { if (isImeComposing(event)) return;
            if (event.key === "Enter") { event.preventDefault(); create(); }
            else if (event.key === "Escape") { event.preventDefault(); setName(""); }
          }} />
        <span id={`${createId}-help`} className="design-field-help">{t(context, "styleCreate")}</span>
      </div>}
    </div>}
  </section>;
}
