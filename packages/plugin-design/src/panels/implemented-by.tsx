import { designText } from "../i18n.js";
import { TextInput } from "./component-properties.js";
import { registerSection, type InspectorContext } from "./sections.js";

const t = (context: InspectorContext, key: keyof typeof designText) => designText[key][context.locale];

/**
 * With nothing selected: each board's implementation files (`implementedBy`, paths from the Git
 * root), added, removed and copied. The static output only shows them.
 */
registerSection({
  id: "implementedBy", tab: "code",
  when: context => context.targets.length === 0 && !!context.implementedBy && context.boards.length > 0,
  render: context => {
    const api = context.implementedBy!;
    return <section className="design-inspector-section" aria-labelledby="design-section-implemented">
      <h2 id="design-section-implemented">{t(context, "sectionImplementedBy")}</h2>
      {context.boards.map(board => {
        const files = api.files(board.name);
        return <div key={board.name} className="design-implemented" data-testid={`design-implemented-${board.name}`}>
          <h3 className="design-subheading">{board.title}</h3>
          {files.length ? <ul className="design-override-list">{files.map(file => <li key={file} data-testid={`design-implemented-${board.name}-file`}>
            <code>{file}</code>
            <span className="design-paint-actions">
              <button type="button" className="design-inline-button" aria-label={t(context, "codeCopyNamed").replace("{name}", file)} title={t(context, "codeCopy")}
                data-testid={`design-implemented-copy-${file}`} onClick={() => { void navigator.clipboard.writeText(file); }}>⧉</button>
              {context.editable && <button type="button" className="design-inline-button" aria-label={t(context, "implementedRemove").replace("{name}", file)}
                data-testid={`design-implemented-remove-${file}`} onClick={() => api.set(board.name, files.filter(item => item !== file))}>×</button>}
            </span>
          </li>)}</ul> : <p className="design-inspector-note">{t(context, "implementedNone")}</p>}
          {context.editable && <TextInput label={t(context, "implementedAdd")} value="" keepAfter={false} testId={`design-implemented-add-${board.name}`}
            onCommit={value => {
              // Paths from the Git root: no leading slash, no parent steps.
              const file = value.replace(/^\.?\/+/, "");
              if (file && !file.split("/").includes("..") && !files.includes(file)) api.set(board.name, [...files, file]);
            }} />}
        </div>;
      })}
    </section>;
  }
});
