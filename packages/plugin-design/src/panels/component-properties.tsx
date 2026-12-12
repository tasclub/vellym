import { Button } from "@vellym/plugin-api/ui";
import { isImeComposing } from "../keyboard.js";
import { useEffect, useId, useState } from "react";
import type { ComponentProperty, DesignNode } from "../model/types.js";
import { designText } from "../i18n.js";
import {
  addAxis, addOption, addProperty, removeProperty, setPropertyDefault, setVariantValue, type PropertyKind
} from "../edit/components.js";
import { registerSection, type InspectorContext, type InspectorTarget } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];

/** A text input that commits on Enter or leaving it (Escape restores). Empty commits nothing. */
export function TextInput({ label, value, testId, disabled, onCommit, keepAfter = true }: {
  label: string; value: string; testId: string; disabled?: boolean; onCommit(value: string): void; keepAfter?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const next = text.trim();
    if (next && next !== value) onCommit(next);
    if (!keepAfter) setText(""); else if (!next) setText(value);
  };
  return <div className="design-field">
    <label htmlFor={id}>{label}</label>
    <input id={id} type="text" data-testid={testId} value={text} disabled={disabled} onChange={event => setText(event.target.value)}
      onBlur={commit} onKeyDown={event => { if (isImeComposing(event)) return;
        if (event.key === "Enter") { event.preventDefault(); commit(); }
        else if (event.key === "Escape") { event.preventDefault(); setText(value); }
      }} />
  </div>;
}

/** The selected node is the root of a component's row (the component itself, or one of its variants). */
function componentRoot(context: InspectorContext, target: InspectorTarget) {
  const found = context.component?.of(target.board);
  return found && target.index.get(target.node.id)?.parentId === undefined ? found : undefined;
}
const KINDS: readonly [PropertyKind, keyof typeof designText][] = [["boolean", "propertyBoolean"], ["text", "propertyText"], ["instanceSwap", "propertyInstanceSwap"]];

/**
 * A component: its variant axes (Figma's component set) with their values, this variant's values
 * and duplicating it, and its boolean, text and swap properties with their defaults.
 */
registerSection({
  id: "component", tab: "design",
  when: context => context.targets.length === 1 && !!componentRoot(context, context.targets[0]!),
  render: context => <ComponentSection context={context} />
}, { before: "position" });

function ComponentSection({ context }: { context: InspectorContext }) {
  const target = context.targets[0]!, found = componentRoot(context, target)!, api = context.component!;
  const [kind, setKind] = useState<PropertyKind>("boolean");
  const [axisName, setAxisName] = useState("");
  const properties = Object.entries(found.spec.properties ?? {});
  const axes = properties.filter(([, property]) => property.type === "variant") as [string, Extract<ComponentProperty, { type: "variant" }>][];
  const others = properties.filter(([, property]) => property.type !== "variant");
  const variant = found.variant === undefined ? undefined : found.spec.variants?.find(item => item.id === found.variant);
  const swaps = api.list.filter(item => item.name !== found.name);
  const change = api.change.bind(undefined, found.name);
  return <section className="design-inspector-section" aria-labelledby="design-section-component">
    <h2 id="design-section-component">{t(context, "sectionComponent")}</h2>
    <h3 className="design-subheading">{t(context, "variantsHeading")}</h3>
    {axes.length ? <ul className="design-override-list">
      {axes.map(([axis, property]) => <li key={axis} data-testid={`design-axis-${axis}`}>
        <span>{axis}<span className="design-token-value"> {property.options.join(", ")}</span></span>
      </li>)}
    </ul> : <p className="design-inspector-note">{t(context, "noVariants")}</p>}
    {context.editable && <>
      {axes.map(([axis]) => <TextInput key={axis} label={t(context, "addAxisValue").replace("{axis}", axis)} value="" keepAfter={false}
        testId={`design-axis-${axis}-add`} onCommit={value => change(shape => addOption(shape, axis, value))} />)}
      <div className="design-field-grid">
        <TextInput label={t(context, "axisName")} value="" keepAfter={false} testId="design-axis-name" onCommit={setAxisName} />
        <TextInput label={t(context, "axisFirstValue")} value="" keepAfter={false} testId="design-axis-value"
          disabled={!axisName} onCommit={value => { change(shape => addAxis(shape, axisName, value)); setAxisName(""); }} />
      </div>
      {axisName && <p className="design-inspector-note" data-testid="design-axis-pending">{t(context, "axisPending").replace("{axis}", axisName)}</p>}
    </>}
    {variant && <>
      <h3 className="design-subheading">{t(context, "thisVariant")}</h3>
      <div className="design-field-grid">
        {axes.map(([axis, property]) => <div key={axis} className="design-field">
          <label htmlFor={`design-variant-value-${axis}`}>{axis}</label>
          <select id={`design-variant-value-${axis}`} data-testid={`design-variant-value-${axis}`} disabled={!context.editable}
            value={variant.values[axis] ?? ""} onChange={event => change(shape => setVariantValue(shape, variant.id, axis, event.target.value))}>
            {[...new Set([...property.options, variant.values[axis] ?? ""])].filter(Boolean).map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        </div>)}
      </div>
      {context.editable && <div className="design-checks">
        <Button type="button" data-testid="design-variant-duplicate" onClick={() => api.duplicate(target.board)}>{t(context, "duplicateVariant")}</Button>
      </div>}
    </>}
    <h3 className="design-subheading">{t(context, "propertiesHeading")}</h3>
    {others.length ? <ul className="design-override-list">
      {others.map(([name, property]) => <li key={name} data-testid={`design-property-${name}`}>
        {property.type === "boolean"
          ? <label><input type="checkbox" data-testid={`design-property-${name}-default`} checked={property.default === true} disabled={!context.editable}
            onChange={event => change(shape => setPropertyDefault(shape, name, event.target.checked))} />{name}</label>
          : property.type === "text"
            ? <TextInput label={name} value={String(property.default)} testId={`design-property-${name}-default`} disabled={!context.editable}
              onCommit={value => change(shape => setPropertyDefault(shape, name, value))} />
            : <div className="design-field"><label htmlFor={`design-property-${name}-default`}>{name}</label>
              <select id={`design-property-${name}-default`} data-testid={`design-property-${name}-default`} disabled={!context.editable}
                value={String(property.default)} onChange={event => change(shape => setPropertyDefault(shape, name, event.target.value))}>
                {[...new Set([String(property.default), ...swaps.map(item => item.name)])].map(option =>
                  <option key={option} value={option}>{swaps.find(item => item.name === option)?.title ?? option}</option>)}
              </select></div>}
        {context.editable && <button type="button" className="design-inline-button" data-testid={`design-property-${name}-remove`}
          aria-label={t(context, "removeProperty").replace("{name}", name)} title={t(context, "removeProperty").replace("{name}", name)}
          onClick={() => change(shape => removeProperty(shape, name))}>×</button>}
      </li>)}
    </ul> : <p className="design-inspector-note">{t(context, "noProperties")}</p>}
    {context.editable && <div className="design-field-grid">
      <div className="design-field">
        <label htmlFor="design-property-type">{t(context, "propertyType")}</label>
        <select id="design-property-type" data-testid="design-property-type" value={kind} onChange={event => setKind(event.target.value as PropertyKind)}>
          {KINDS.map(([value, label]) => <option key={value} value={value}>{t(context, label)}</option>)}
        </select>
      </div>
      <TextInput label={t(context, "propertyName")} value="" keepAfter={false} testId="design-property-name"
        onCommit={name => change(shape => addProperty(shape, name, kind,
          kind === "boolean" ? true : kind === "text" ? t(context, "propertyTextDefault") : swaps[0]?.name ?? ""))} />
    </div>}
  </section>;
}

/** A node in a component: link its text, visibility or swapped component to a property (`bind`). */
registerSection({
  id: "bind", tab: "design",
  when: context => {
    const target = context.targets[0];
    return context.targets.length === 1 && !!target && !target.node.id.includes("/") && !!context.component?.of(target.board)
      && Object.values(context.component.of(target.board)!.spec.properties ?? {}).some(property => property.type !== "variant");
  },
  render: context => {
    const target = context.targets[0]!, spec = context.component!.of(target.board)!.spec, node = target.node;
    const names = (type: ComponentProperty["type"]) => Object.entries(spec.properties ?? {}).filter(([, property]) => property.type === type).map(([name]) => name);
    const slots: [("text" | "visible" | "component"), keyof typeof designText, string[]][] = [
      ...(node.type === "text" ? [["text", "bindText", names("text")] as [("text"), keyof typeof designText, string[]]] : []),
      ["visible", "bindVisible", names("boolean")],
      ...(node.type === "instance" ? [["component", "bindComponent", names("instanceSwap")] as [("component"), keyof typeof designText, string[]]] : [])
    ];
    return <section className="design-inspector-section" aria-labelledby="design-section-bind">
      <h2 id="design-section-bind">{t(context, "sectionBind")}</h2>
      <div className="design-field-grid">
        {slots.filter(([, , options]) => options.length).map(([slot, label, options]) => <div key={slot} className="design-field">
          <label htmlFor={`design-bind-${slot}`}>{t(context, label)}</label>
          <select id={`design-bind-${slot}`} data-testid={`design-bind-${slot}`} disabled={!context.editable} value={node.bind?.[slot] ?? ""}
            onChange={event => context.update(current => {
              const bind = { ...current.node.bind };
              if (event.target.value) bind[slot] = event.target.value; else delete bind[slot];
              return { bind: Object.keys(bind).length ? bind : undefined } as Partial<DesignNode>;
            })}>
            <option value="">{t(context, "bindNone")}</option>
            {options.map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        </div>)}
      </div>
    </section>;
  }
}, { before: "position" });
