import { useState } from "react";
import { Button } from "@vellym/plugin-api/ui";
import type { DesignNode } from "../model/types.js";
import { designText } from "../i18n.js";
import { nodeCode } from "../render/code.js";
import { registerSection, type InspectorContext } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];

/** A code block with a copy button (the clipboard; a note says when copying is not allowed). */
export function CodeBlock({ context, code, testId }: { context: InspectorContext; code: string; testId: string }) {
  const [copied, setCopied] = useState<"" | "done" | "failed">("");
  return <div className="design-code">
    <pre data-testid={testId} tabIndex={0}><code>{code}</code></pre>
    <div className="design-checks">
      <Button data-testid={`${testId}-copy`} onClick={() => {
        void navigator.clipboard.writeText(code).then(() => setCopied("done"), () => setCopied("failed"));
      }}>{t(context, "codeCopy")}</Button>
      <span role="status">{copied ? t(context, copied === "done" ? "codeCopied" : "codeCopyFailed") : ""}</span>
    </div>
  </div>;
}

/** The selected node's CSS: the declarations the canvas draws it with, tokens as variables, styles as classes. */
registerSection({
  id: "code", tab: "code",
  when: context => context.targets.length === 1 && !!context.code,
  render: context => {
    const target = context.targets[0]!, parentId = target.index.get(target.node.id)?.parentId;
    const parent = parentId === undefined ? undefined : target.index.get(parentId)?.node;
    const layout = parent ? { ...(parent.type === "frame" ? parent.layout : {}), width: parent.width, height: parent.height } : undefined;
    const code = nodeCode(target.node as DesignNode, layout, context.code!.ctx);
    const text = `${code.selector} {\n${code.css}\n}`;
    return <section className="design-inspector-section" aria-labelledby="design-section-code">
      <h2 id="design-section-code">{t(context, "sectionCode")}</h2>
      {code.classes.length > 0 && <p className="design-inspector-note" data-testid="design-code-classes">
        {t(context, "codeClasses")} <code>{code.classes.map(name => `.${name}`).join(" ")}</code></p>}
      <CodeBlock context={context} code={text} testId="design-code-css" />
      {code.notes.includes("dashed") && <p className="design-inspector-note" data-testid="design-code-dashed">{t(context, "codeDashedNote")}</p>}
      {code.svg && <>
        <p className="design-inspector-note" data-testid="design-code-svg-note">{t(context, "codeSvgStroke")}</p>
        <CodeBlock context={context} code={code.svg} testId="design-code-svg" />
      </>}
    </section>;
  }
});

/** With nothing selected: the canvas's CSS (token variables and style classes). */
registerSection({
  id: "canvasCode", tab: "code",
  when: context => context.targets.length === 0 && !!context.code,
  render: context => <section className="design-inspector-section" aria-labelledby="design-section-canvas-code">
    <h2 id="design-section-canvas-code">{t(context, "sectionCanvasCode")}</h2>
    {context.code!.canvas ? <CodeBlock context={context} code={context.code!.canvas} testId="design-code-canvas" />
      : <p className="design-inspector-note">{t(context, "codeNoCanvasCss")}</p>}
  </section>
});
