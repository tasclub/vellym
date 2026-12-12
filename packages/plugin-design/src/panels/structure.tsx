import { Button } from "@vellym/plugin-api/ui";
import type { BooleanNode } from "../model/types.js";
import { designText } from "../i18n.js";
import { BOOLEAN_OPERATIONS, type BooleanOperation } from "../edit/structure-ops.js";
import { registerSection, type InspectorContext } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];
export const OPERATION_LABEL: Readonly<Record<BooleanOperation, keyof typeof designText>> = {
  union: "booleanUnion", subtract: "booleanSubtract", intersect: "booleanIntersect", exclude: "booleanExclude"
};
const plain = (context: InspectorContext) => context.targets.length > 0 && context.targets.every(target =>
  !target.node.id.includes("/") && target.index.get(target.node.id)?.parentId !== undefined);

/** The menu for the selection: group, frame, boolean operations and mask (with their keys). */
registerSection({
  id: "structure", tab: "design",
  when: context => context.editable && !!context.structure && plain(context),
  render: context => {
    const api = context.structure!, several = context.targets.length > 1;
    const single = context.targets.length === 1 ? context.targets[0]!.node : undefined;
    return <section className="design-inspector-section" aria-labelledby="design-section-structure">
      <h2 id="design-section-structure">{t(context, "sectionStructure")}</h2>
      <div className="design-checks" role="group" aria-label={t(context, "sectionStructure")}>
        <Button type="button" data-testid="design-group" aria-keyshortcuts="Control+G" onClick={api.group}>{t(context, "groupSelection")}</Button>
        <Button type="button" data-testid="design-frame-around" aria-keyshortcuts="Control+Alt+G" onClick={api.frame}>{t(context, "frameSelection")}</Button>
        {(single?.type === "group" || single?.type === "boolean") && <Button type="button" data-testid="design-ungroup"
          aria-keyshortcuts="Shift+Control+G" onClick={api.ungroup}>{t(context, "ungroupSelection")}</Button>}
        {several && BOOLEAN_OPERATIONS.map(operation => <Button key={operation} type="button" data-testid={`design-boolean-${operation}`}
          onClick={() => api.boolean(operation)}>{t(context, OPERATION_LABEL[operation])}</Button>)}
        {several && <Button type="button" data-testid="design-mask" aria-keyshortcuts="Control+Alt+M" onClick={api.mask}>{t(context, "useAsMask")}</Button>}
        {single?.mask && <Button type="button" data-testid="design-unmask" onClick={() => api.clearMask(context.targets[0]!.board, single.id)}>{t(context, "removeMask")}</Button>}
      </div>
    </section>;
  }
}, { before: "layer" });

/** A boolean's operation, switched in place. */
registerSection({
  id: "boolean", tab: "design",
  when: context => context.targets.length === 1 && context.targets[0]!.node.type === "boolean" && !!context.structure,
  render: context => {
    const target = context.targets[0]!, node = target.node as BooleanNode;
    return <section className="design-inspector-section" aria-labelledby="design-section-boolean">
      <h2 id="design-section-boolean">{t(context, "sectionBoolean")}</h2>
      <div className="design-field">
        <label htmlFor="design-boolean-operation">{t(context, "booleanOperation")}</label>
        <select id="design-boolean-operation" data-testid="design-boolean-operation" value={node.operation} disabled={!context.editable}
          onChange={event => context.structure!.setOperation(target.board, node.id, event.target.value as BooleanOperation)}>
          {BOOLEAN_OPERATIONS.map(operation => <option key={operation} value={operation}>{t(context, OPERATION_LABEL[operation])}</option>)}
        </select>
      </div>
    </section>;
  }
}, { before: "layer" });
