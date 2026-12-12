import type { DesignNode, Reaction, Transition } from "../model/types.js";
import { designText } from "../i18n.js";
import { NumberField } from "./fields/number-field.js";
import { TextInput } from "./component-properties.js";
import { registerSection, type InspectorContext } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];
const TRIGGERS: readonly [Reaction["trigger"], keyof typeof designText][] = [["click", "triggerClick"], ["hover", "triggerHover"], ["press", "triggerPress"]];
const ACTIONS: readonly [Reaction["action"], keyof typeof designText][] = [
  ["navigate", "actionNavigate"], ["overlay", "actionOverlay"], ["swapOverlay", "actionSwapOverlay"],
  ["closeOverlay", "actionCloseOverlay"], ["back", "actionBack"], ["openUrl", "actionOpenUrl"]
];
const TRANSITIONS: readonly [Transition["type"], keyof typeof designText][] = [
  ["instant", "transitionInstant"], ["dissolve", "transitionDissolve"], ["slideIn", "transitionSlideIn"], ["slideOut", "transitionSlideOut"],
  ["push", "transitionPush"], ["moveIn", "transitionMoveIn"], ["moveOut", "transitionMoveOut"]
];
const DIRECTIONS: readonly [NonNullable<Transition["direction"]>, keyof typeof designText][] = [
  ["left", "directionLeft"], ["right", "directionRight"], ["top", "directionTop"], ["bottom", "directionBottom"]
];
/** CSS easing names; anything else is written as `cubic-bezier(…)`. */
const EASINGS = ["ease", "ease-in", "ease-out", "ease-in-out", "linear"] as const;
const toBoard = (action: Reaction["action"]) => action === "navigate" || action === "overlay" || action === "swapOverlay";

/**
 * The Prototype tab: the selected node's interactions (trigger, action, where to, and the
 * transition's kind, direction, duration and easing), added and removed one by one.
 */
registerSection({
  id: "interactions", tab: "prototype",
  when: context => context.targets.length === 1 && !!context.prototype && !context.targets[0]!.node.id.includes("/"),
  render: context => {
    const target = context.targets[0]!, reactions = target.node.reactions ?? [], api = context.prototype!;
    const others = api.boards.filter(board => board.name !== target.board);
    const write = (change: (list: Reaction[]) => Reaction[], mergeKey?: string) => context.update(current => {
      const next = change(structuredClone(current.node.reactions ?? []));
      return { reactions: next.length ? next : undefined } as Partial<DesignNode>;
    }, mergeKey);
    const set = (index: number, patch: Partial<Reaction>, mergeKey?: string) =>
      write(list => list.map((item, i) => i === index ? { ...item, ...patch } as Reaction : item), mergeKey);
    const setTransition = (index: number, patch: Partial<Transition>, mergeKey?: string) =>
      write(list => list.map((item, i) => i === index ? { ...item, transition: { type: "instant", ...item.transition, ...patch } as Transition } : item), mergeKey);
    return <section className="design-inspector-section" aria-labelledby="design-section-interactions">
      <div className="design-section-head">
        <h2 id="design-section-interactions">{t(context, "sectionInteractions")}</h2>
        {context.editable && <button type="button" data-testid="design-reaction-add" aria-label={t(context, "addInteraction")} title={t(context, "addInteraction")}
          onClick={() => write(list => [...list, { trigger: "click", action: "navigate", ...(others[0] ? { destination: others[0].name } : {}),
            transition: { type: "instant" } }])}>＋</button>}
      </div>
      {reactions.length ? <ol className="design-paint-list">{reactions.map((reaction, i) => {
        const row = `design-reaction-${i}`, transition = reaction.transition ?? { type: "instant" as const };
        const easing = transition.easing ?? "ease-out", named = (EASINGS as readonly string[]).includes(easing);
        const select = <T extends string>(id: string, label: keyof typeof designText, value: T, options: readonly [T, keyof typeof designText][], onChange: (value: T) => void) =>
          <div className="design-field">
            <label htmlFor={`${row}-${id}`}>{t(context, label)}</label>
            <select id={`${row}-${id}`} data-testid={`${row}-${id}`} value={value} disabled={!context.editable} onChange={event => onChange(event.target.value as T)}>
              {options.map(([option, text]) => <option key={option} value={option}>{t(context, text)}</option>)}
            </select>
          </div>;
        return <li key={i} className="design-paint" data-testid={row}>
          <div className="design-paint-head">
            <span>{t(context, TRIGGERS.find(([value]) => value === reaction.trigger)?.[1] ?? "triggerClick")}</span>
            {context.editable && <span className="design-paint-actions">
              <button type="button" aria-label={t(context, "removeInteraction")} data-testid={`${row}-remove`} onClick={() => write(list => list.filter((_, n) => n !== i))}>×</button>
            </span>}
          </div>
          <div className="design-field-grid">
            {select("trigger", "interactionTrigger", reaction.trigger, TRIGGERS, value => set(i, { trigger: value }))}
            {select("action", "interactionAction", reaction.action, ACTIONS, value => set(i, {
              action: value, destination: toBoard(value) ? (reaction.destination && api.boards.some(board => board.name === reaction.destination) ? reaction.destination : others[0]?.name)
                : value === "openUrl" ? "https://" : undefined }))}
            {toBoard(reaction.action) && <div className="design-field">
              <label htmlFor={`${row}-destination`}>{t(context, "interactionDestination")}</label>
              <select id={`${row}-destination`} data-testid={`${row}-destination`} value={reaction.destination ?? ""} disabled={!context.editable}
                onChange={event => set(i, { destination: event.target.value || undefined })}>
                <option value="">{t(context, "interactionNoDestination")}</option>
                {api.boards.map(board => <option key={board.name} value={board.name}>{board.title}</option>)}
              </select>
            </div>}
            {reaction.action === "openUrl" && <TextInput label={t(context, "interactionUrl")} value={reaction.destination ?? ""} testId={`${row}-url`}
              disabled={!context.editable} onCommit={value => set(i, { destination: value })} />}
            {reaction.action !== "openUrl" && <>
              {select("transition", "transitionType", transition.type, TRANSITIONS, value => setTransition(i, { type: value }))}
              {transition.type !== "instant" && transition.type !== "dissolve" &&
                select("direction", "transitionDirection", transition.direction ?? "left", DIRECTIONS, value => setTransition(i, { direction: value }))}
              {transition.type !== "instant" && <>
                <NumberField testId={`${row}-duration`} label={t(context, "transitionDuration")} value={transition.duration ?? 300} min={0} suffix="ms"
                  mixedLabel={t(context, "mixed")} disabled={!context.editable}
                  onCommit={(value, step) => setTransition(i, { duration: Math.max(0, Math.round(Number(value))) }, step ? `reaction:${i}:duration` : undefined)} />
                <div className="design-field">
                  <label htmlFor={`${row}-easing`}>{t(context, "transitionEasing")}</label>
                  <select id={`${row}-easing`} data-testid={`${row}-easing`} value={named ? easing : "custom"} disabled={!context.editable}
                    onChange={event => setTransition(i, { easing: event.target.value === "custom" ? "cubic-bezier(0.25, 0.1, 0.25, 1)" : event.target.value })}>
                    {EASINGS.map(option => <option key={option} value={option}>{option}</option>)}
                    <option value="custom">cubic-bezier</option>
                  </select>
                </div>
                {!named && <TextInput label={t(context, "transitionBezier")} value={easing} testId={`${row}-bezier`} disabled={!context.editable}
                  onCommit={value => { if (/^cubic-bezier\(\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\)$/.test(value)) setTransition(i, { easing: value }); }} />}
              </>}
            </>}
            {(reaction.action === "overlay" || reaction.action === "swapOverlay") && <div className="design-checks">
              <label><input type="checkbox" data-testid={`${row}-close-outside`} disabled={!context.editable}
                checked={reaction.overlay?.closeOnOutsideClick !== false}
                onChange={event => set(i, { overlay: { ...reaction.overlay, closeOnOutsideClick: event.target.checked } })} />{t(context, "overlayCloseOutside")}</label>
            </div>}
          </div>
        </li>;
      })}</ol> : <p className="design-inspector-note">{t(context, "noInteractions")}</p>}
    </section>;
  }
});

/** A board (its root selected) as where the presentation starts. */
registerSection({
  id: "startingPoint", tab: "prototype",
  when: context => context.targets.length === 1 && !!context.prototype && context.targets[0]!.index.get(context.targets[0]!.node.id)?.parentId === undefined
    && context.prototype.boards.some(board => board.name === context.targets[0]!.board),
  render: context => {
    const board = context.targets[0]!.board, api = context.prototype!;
    return <section className="design-inspector-section" aria-labelledby="design-section-start">
      <h2 id="design-section-start">{t(context, "sectionStartingPoint")}</h2>
      <div className="design-checks">
        <label><input type="checkbox" data-testid="design-starting-point" checked={api.start(board)} disabled={!context.editable}
          onChange={event => api.setStart(board, event.target.checked)} />{t(context, "startingPoint")}</label>
      </div>
    </section>;
  }
}, { before: "interactions" });
