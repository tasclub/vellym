import type { DesignNode, InstanceNode } from "../model/types.js";
import { designText } from "../i18n.js";
import { splitInside } from "../edit/components.js";
import { registerSection, type InspectorContext, type InspectorTarget } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];
/** The instance a target is (or is inside), and the target's override path in it. */
function instanceOf(target: InspectorTarget): { id: string; node: InstanceNode; path?: string } | undefined {
  const inside = splitInside(target.node.id);
  const id = inside?.instance ?? target.node.id, node = target.index.get(id)?.node;
  return node?.type === "instance" ? { id, node, path: inside?.path } : undefined;
}

/**
 * An instance, or a node inside one: which component it shows, going to the main component, and
 * the overrides (each one put back, or all). Inside, the node can be hidden by an override.
 */
registerSection({
  id: "instance", tab: "design",
  when: context => context.targets.length === 1 && !!context.instance && !!instanceOf(context.targets[0]!),
  render: context => {
    const target = context.targets[0]!, found = instanceOf(target)!, api = context.instance!;
    const overrides = found.node.overrides ?? {};
    const paths = Object.keys(overrides).filter(path => found.path === undefined || path === found.path || path.startsWith(`${found.path}/`));
    const title = api.title(found.node.component) ?? found.node.component;
    return <section className="design-inspector-section" aria-labelledby="design-section-instance">
      <h2 id="design-section-instance">{t(context, "sectionInstance")}</h2>
      <p className="design-inspector-note" data-testid="design-instance-component">
        <span aria-hidden="true">◆ </span>{t(context, "instanceOf").replace("{name}", title)}</p>
      <div className="design-checks">
        <button type="button" data-testid="design-instance-go" onClick={() => api.goTo(found.node.component)}>{t(context, "goToComponent")}</button>
        {context.editable && <button type="button" data-testid="design-instance-reset-all" disabled={!paths.length}
          onClick={() => api.reset(target.board, found.id, found.path === undefined ? undefined : [found.path])}>
          {t(context, found.path === undefined ? "resetAllOverrides" : "resetOverride")}</button>}
      </div>
      {found.path !== undefined && <div className="design-checks">
        <label><input type="checkbox" data-testid="design-instance-visible" disabled={!context.editable}
          checked={target.node.visible !== false}
          onChange={event => context.update(() => ({ visible: event.target.checked ? undefined : false } as Partial<DesignNode>))} />
          {t(context, "instanceShowNode")}</label>
      </div>}
      {found.path === undefined && (paths.length ? <ul className="design-override-list" aria-label={t(context, "overridesList")}>
        {paths.map(path => <li key={path} data-testid={`design-override-${path}`}>
          <span>{path}<span className="design-token-value"> {Object.keys(overrides[path] ?? {}).join(", ")}</span></span>
          {context.editable && <button type="button" className="design-inline-button" data-testid={`design-override-${path}-reset`}
            aria-label={t(context, "resetOverrideNamed").replace("{name}", path)} title={t(context, "resetOverride")}
            onClick={() => api.reset(target.board, found.id, [path])}>↺</button>}
        </li>)}
      </ul> : <p className="design-inspector-note">{t(context, "noOverrides")}</p>)}
    </section>;
  }
}, { before: "position" });
