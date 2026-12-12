import { Button } from "@vellym/plugin-api/ui";
import type { DesignNode, InstanceNode } from "../model/types.js";
import { designText } from "../i18n.js";
import { instanceChoice, splitInside } from "../edit/components.js";
import { pickVariant } from "../render/resolve.js";
import { TextInput } from "./component-properties.js";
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
    // The top-level instance picks its variant and properties; a missing combination shows the default.
    const spec = found.path === undefined ? context.component?.spec(found.node.component) : undefined;
    const props = Object.entries(spec?.properties ?? {});
    const chosen = (key: string) => {
      const property = spec!.properties![key]!;
      return property.type === "variant" ? found.node.variant?.[key] ?? property.default : found.node.properties?.[key] ?? property.default;
    };
    const variants = Object.fromEntries(props.filter(([, property]) => property.type === "variant").map(([key]) => [key, String(chosen(key))]));
    const exact = spec ? pickVariant(spec, variants)?.exact !== false : true;
    const pick = (key: string, value: string | boolean) => context.update(current =>
      instanceChoice(spec!, current.node as InstanceNode, key, value) as Partial<DesignNode>);
    const swaps = (context.component?.list ?? []).filter(item => item.name !== found.node.component);
    return <section className="design-inspector-section" aria-labelledby="design-section-instance">
      <h2 id="design-section-instance">{t(context, "sectionInstance")}</h2>
      <p className="design-inspector-note" data-testid="design-instance-component">
        <span aria-hidden="true">◆ </span>{t(context, "instanceOf").replace("{name}", title)}</p>
      <div className="design-checks">
        <Button type="button" data-testid="design-instance-go" onClick={() => api.goTo(found.node.component)}>{t(context, "goToComponent")}</Button>
        {context.editable && <Button type="button" data-testid="design-instance-reset-all" disabled={!paths.length}
          onClick={() => api.reset(target.board, found.id, found.path === undefined ? undefined : [found.path])}>
          {t(context, found.path === undefined ? "resetAllOverrides" : "resetOverride")}</Button>}
      </div>
      {spec && props.length > 0 && <div className="design-field-grid" data-testid="design-instance-properties">
        {props.map(([key, property]) => property.type === "boolean"
          ? <div key={key} className="design-checks"><label><input type="checkbox" data-testid={`design-instance-prop-${key}`}
            checked={chosen(key) === true} disabled={!context.editable} onChange={event => pick(key, event.target.checked)} />{key}</label></div>
          : property.type === "text"
            ? <TextInput key={key} label={key} value={String(chosen(key))} testId={`design-instance-prop-${key}`} disabled={!context.editable}
              onCommit={value => pick(key, value)} />
            : <div key={key} className="design-field">
              <label htmlFor={`design-instance-prop-${key}`}>{key}</label>
              <select id={`design-instance-prop-${key}`} data-testid={`design-instance-prop-${key}`} disabled={!context.editable}
                value={String(chosen(key))} onChange={event => pick(key, event.target.value)}>
                {[...new Set([String(chosen(key)), ...(property.type === "variant" ? property.options : swaps.map(item => item.name))])].map(option =>
                  <option key={option} value={option}>{property.type === "variant" ? option : swaps.find(item => item.name === option)?.title ?? option}</option>)}
              </select>
            </div>)}
      </div>}
      {!exact && <p role="status" className="design-inspector-note" data-testid="design-instance-missing-variant">{t(context, "missingVariant")}</p>}
      {found.path === undefined && context.editable && <div className="design-checks">
        <Button type="button" data-testid="design-instance-detach" onClick={() => api.detach(target.board, found.id)}>{t(context, "detachInstance")}</Button>
      </div>}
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
