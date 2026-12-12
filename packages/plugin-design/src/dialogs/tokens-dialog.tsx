import { isImeComposing } from "../keyboard.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Dialog } from "@vellym/plugin-api/ui";
import { designText } from "../i18n.js";
import { readTokens } from "../tokens/dtcg.js";
import { EDITABLE_TYPES, checkValue, getToken, hexFromColor, modeValue, textOf, validPath, type Doc, type EditableType } from "../tokens/edit.js";
import { TextInput } from "../panels/component-properties.js";
import type { TokensApi } from "../canvas/use-tokens.js";
import { applyImport, checkImport, tokensCss, type ImportCheck, type ImportChoice } from "../export/tokens.js";

/** Hand a text to the browser as a downloaded file. */
function download(name: string, text: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

type Text = (key: keyof typeof designText) => string;
/** A token's value on its one-line row: the text (as typed) and, for a colour, its swatch. */
function summaryOf(type: string | undefined, value: unknown): { text: string; swatch?: string } {
  if (type === "dimension" && value && typeof value === "object") return { text: `${(value as Doc).value}${(value as Doc).unit ?? "px"}` };
  if (EDITABLE_TYPES.includes(type as EditableType)) {
    const text = textOf(type, value);
    return { text, ...(type === "color" ? { swatch: hexFromColor(value) ?? text } : {}) };
  }
  return { text: JSON.stringify(value) };
}
const UNITS = ["px", "rem"] as const;

/** A token's value input for its type: colour as hex with a swatch, dimension as number and unit. */
function ValueInput({ t, type, value, testId, label, editable, onCommit }: {
  t: Text; type: string | undefined; value: unknown; testId: string; label: string; editable: boolean; onCommit(value: unknown): void;
}) {
  const editableType = EDITABLE_TYPES.includes(type as EditableType) ? type as EditableType : undefined;
  const unit = type === "dimension" && value && typeof value === "object" ? String((value as Doc).unit ?? "px") : "px";
  // The swatch: sRGB by its hex, other colour spaces (oklch) by their CSS.
  const swatch = type === "color" ? hexFromColor(value) ?? (textOf(type, value) || undefined) : undefined;
  const [error, setError] = useState<keyof typeof designText>();
  if (!editableType) return <span className="design-token-value">{JSON.stringify(value)}</span>;
  return <span className="design-token-input">
    {swatch && <span className="design-style-swatch" aria-hidden="true" style={{ background: swatch }} />}
    <TextInput label={label} value={value === undefined ? "" : textOf(type, value)} testId={testId} disabled={!editable}
      onCommit={text => {
        const checked = checkValue(editableType, text, unit);
        if ("error" in checked) { setError(checked.error); return; }
        setError(undefined);
        onCommit(checked.value);
      }} />
    {error && <span role="alert" className="design-field-error" data-testid={`${testId}-error`}>{t(error)}</span>}
    {type === "dimension" && <select aria-label={t("tokenUnit")} data-testid={`${testId}-unit`} value={unit} disabled={!editable || value === undefined}
      onChange={event => onCommit({ ...(value as Doc), unit: event.target.value })}>
      {UNITS.map(option => <option key={option} value={option}>{option}</option>)}
    </select>}
  </span>;
}

/**
 * The canvas's design tokens: the groups as a tree, each token with its value (by type), mode
 * values, description, name and how many use it; adding, renaming and deleting (after saying how
 * many use it). Modes are made here too (a Resolver modifier such as `theme`).
 */
export function TokensDialog({ locale, api, resolve, onClose }: {
  locale: "ja" | "en"; api: TokensApi; resolve(path: string): string | number | undefined; onClose(): void;
}) {
  const t: Text = key => designText[key][locale];
  const [type, setType] = useState<EditableType>("color");
  const [newPath, setNewPath] = useState("");
  const [newValue, setNewValue] = useState("");
  /** The one token whose fields are open in the list. */
  const [expanded, setExpanded] = useState<string>();
  // A token just added is opened and brought into view.
  useEffect(() => {
    if (!expanded) return;
    dialog.current?.querySelector(`[data-testid="design-token-row-${CSS.escape(expanded)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  const [addError, setAddError] = useState<keyof typeof designText>();
  const [fileName, setFileName] = useState("");
  const nameField = useRef<HTMLInputElement>(null), valueField = useRef<HTMLInputElement>(null), fileField = useRef<HTMLInputElement>(null);
  /** Add from the form: the name, then the value for the type; why not, when it does not fit. */
  const addToken = () => {
    const path = newPath.trim();
    if (!validPath(path)) { setAddError("tokenNameInvalid"); nameField.current?.focus(); return; }
    if (getToken(api.tokenDoc, path)) { setAddError("tokenNameTaken"); nameField.current?.focus(); return; }
    const checked = checkValue(type, newValue);
    if ("error" in checked) { setAddError(checked.error); valueField.current?.focus(); return; }
    setAddError(undefined);
    const before = expanded;
    void api.add(path, { $type: type, $value: checked.value }).then(ok => {
      if (!ok) return;
      // Open the new token, unless another row was opened, or is being edited, while it was saved.
      const editing = dialog.current?.querySelector(".design-token-detail")?.contains(document.activeElement);
      setExpanded(current => current === before && !editing ? path : current);
      setNewPath(""); setNewValue("");
      nameField.current?.focus();
    });
  };
  const [confirm, setConfirm] = useState<string>();
  const [axis, setAxis] = useState("theme");
  const [importing, setImporting] = useState<ImportCheck>();
  const dialog = useRef<HTMLDivElement>(null), close = useRef<HTMLSpanElement>(null);
  const done = () => { setConfirm(undefined); requestAnimationFrame(() => { if (!dialog.current?.contains(document.activeElement)) close.current?.querySelector("button")?.focus(); }); };
  // Numbers in names in their order (step-2 before step-10).
  const tokens = readTokens(api.tokenDoc ?? {}).sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  const editable = api.editable;
  /** Groups as nested lists: a group's name once, then its tokens and subgroups. */
  const tree = (prefix: string[]): ReactNode => {
    const depth = prefix.length;
    const inside = tokens.filter(token => prefix.every((part, i) => token.path.split(".")[i] === part) && token.path.split(".").length > depth);
    const groups = [...new Set(inside.filter(token => token.path.split(".").length > depth + 1).map(token => token.path.split(".")[depth]!))];
    const own = inside.filter(token => token.path.split(".").length === depth + 1);
    return <ul className="design-token-tree">
      {groups.map(group => <li key={`g:${group}`} data-testid={`design-token-group-${[...prefix, group].join(".")}`}>
        <span className="design-token-group">{group}</span>{tree([...prefix, group])}
      </li>)}
      {own.map(token => {
        const open = expanded === token.path, detail = `design-token-detail-${token.path}`;
        const shown = summaryOf(token.type, token.value);
        return <li key={token.path} className="design-token-row" data-testid={`design-token-row-${token.path}`}>
        {/* One line per token; its fields open below it (one token at a time). */}
        <button type="button" className="design-token-summary" aria-expanded={open} aria-controls={open ? detail : undefined}
          data-testid={`design-token-toggle-${token.path}`} onClick={() => setExpanded(open ? undefined : token.path)}>
          <span className="design-token-leaf-name">{token.path.split(".").at(-1)}</span>
          <span className="design-token-type">{token.type}</span>
          <span className="design-token-shown" title={shown.text}>
            {shown.swatch && <span className="design-token-swatch" aria-hidden="true" style={{ background: shown.swatch }} />}
            <span className="design-token-value-text">{shown.text}</span>
          </span>
          <span className="design-token-value" data-testid={`design-token-usage-${token.path}`}>{t("tokenUsage").replace("{count}", String(api.usage(token.path)))}</span>
        </button>
        {open && <div id={detail} className="design-token-detail"
          onKeyDown={event => { if (isImeComposing(event)) return;
            if (event.key !== "Escape") return;
            event.stopPropagation();
            if (confirm) { done(); return; }
            setExpanded(undefined);
            requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>(`[data-testid="design-token-toggle-${CSS.escape(token.path)}"]`)?.focus());
          }}>
        {editable && <Button type="button" data-testid={`design-token-delete-${token.path}`} onClick={() => setConfirm(token.path)}>{t("styleDelete")}</Button>}
        <div className="design-field-grid">
          <ValueInput t={t} type={token.type} value={token.value} label={t("tokenValue")} testId={`design-token-value-${token.path}`} editable={editable}
            onCommit={value => { void api.update(token.path, { $value: value }); }} />
          {api.modes.flatMap(({ modifier, contexts }) => contexts.map(context => <ValueInput key={`${modifier}/${context}`} t={t} type={token.type}
            value={(modeValue(api.resolverDoc, modifier, context, token.path) ?? {}).$value} editable={editable}
            label={t("tokenModeValue").replace("{mode}", `${modifier}: ${context}`)} testId={`design-token-mode-${token.path}-${context}`}
            onCommit={value => { void api.setModeToken(modifier, context, token.path, { $type: token.type, $value: value }); }} />))}
          <TextInput label={t("tokenDescription")} value={String(token.definition.$description ?? "")} testId={`design-token-description-${token.path}`}
            disabled={!editable} onCommit={text => { void api.update(token.path, { $description: text }); }} />
          <TextInput label={t("tokenName")} value={token.path} testId={`design-token-name-${token.path}`} disabled={!editable}
            onCommit={text => { if (validPath(text)) void api.rename(token.path, text).then(ok => { if (ok) setExpanded(text); }); }} />
        </div>
        </div>}
      </li>;
      })}
    </ul>;
  };
  return <Dialog actions={<span ref={close}><Button type="button" data-testid="design-tokens-close" onClick={onClose}>{t("closeDialog")}</Button></span>} isOpen size="large" title={t("tokensList")} dismissable={!confirm} onClose={() => { if (!confirm) onClose(); }}>
    <div ref={dialog} className="design-dialog" data-testid="design-tokens-dialog"
      onKeyDown={event => { if (isImeComposing(event)) return; if (event.key === "Escape" && confirm) { event.stopPropagation(); done(); } }}>
      {editable && <form className="design-field-grid design-token-add" data-testid="design-token-add-form" noValidate
        onSubmit={event => { event.preventDefault(); addToken(); }}>
        <div className="design-field">
          <label htmlFor="design-token-new-path">{t("tokenNewPath")}</label>
          <input ref={nameField} id="design-token-new-path" data-testid="design-token-new-path" type="text" value={newPath}
            aria-invalid={addError === "tokenNameInvalid" || addError === "tokenNameTaken"} aria-describedby={addError ? "design-token-add-error" : undefined}
            onChange={event => setNewPath(event.target.value)}
            onKeyDown={event => { if (isImeComposing(event)) return;
              // Enter with no value yet goes on to the value.
              if (event.key === "Enter" && !newValue.trim()) { event.preventDefault(); valueField.current?.focus(); }
            }} />
        </div>
        <div className="design-field">
          <label htmlFor="design-token-new-type">{t("tokenType")}</label>
          <select id="design-token-new-type" data-testid="design-token-new-type" value={type} onChange={event => setType(event.target.value as EditableType)}>
            {EDITABLE_TYPES.map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        </div>
        <div className="design-field">
          <label htmlFor="design-token-new-value">{t("tokenNewValue")}</label>
          <input ref={valueField} id="design-token-new-value" data-testid="design-token-new-value" type="text" value={newValue}
            aria-invalid={!!addError && addError.startsWith("tokenValue")} aria-describedby={addError ? "design-token-add-error" : undefined}
            onChange={event => setNewValue(event.target.value)} />
        </div>
        <div className="design-field design-token-add-actions">
          <Button type="submit" data-testid="design-token-add">{t("tokenAdd")}</Button>
        </div>
        {addError && <p id="design-token-add-error" role="alert" className="design-field-error" data-testid="design-token-add-error">{t(addError)}</p>}
      </form>}
      {tokens.length ? tree([]) : <p className="design-inspector-note">{t("noTokensYet")}</p>}
      <h3 className="design-subheading">{t("tokensImportExport")}</h3>
      <div className="design-checks">
        <Button type="button" data-testid="design-tokens-export-json" disabled={!api.tokenDoc}
          onClick={() => download(api.tokenPath?.split("/").at(-1) ?? "tokens.tokens.json", `${JSON.stringify(api.tokenDoc ?? {}, null, 2)}\n`, "application/json")}>{t("tokensExportJson")}</Button>
        {api.resolverDoc && <Button type="button" data-testid="design-tokens-export-resolver"
          onClick={() => download(api.resolverPath?.split("/").at(-1) ?? "tokens.resolver.json", `${JSON.stringify(api.resolverDoc, null, 2)}\n`, "application/json")}>{t("tokensExportResolver")}</Button>}
        <Button type="button" data-testid="design-tokens-export-css" disabled={!api.tokenDoc}
          onClick={() => download("tokens.css", `${tokensCss(api.tokenDoc, api.resolverDoc, api.files, api.resolverPath)}\n`, "text/css")}>{t("tokensExportCss")}</Button>
      </div>
      {editable && <div className="design-field">
        <span className="design-field-label">{t("tokensImport")}</span>
        <span className="design-token-file">
          <Button type="button" data-testid="design-tokens-import-pick" onClick={() => fileField.current?.click()}>{t("tokensImportPick")}</Button>
          <span data-testid="design-tokens-import-name">{fileName || t("tokensImportNone")}</span>
        </span>
        <input ref={fileField} id="design-tokens-import-file" type="file" accept=".json,application/json" data-testid="design-tokens-import-file" hidden
          aria-label={t("tokensImport")}
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            setFileName(file?.name ?? "");
            if (file) void file.text().then(text => setImporting(checkImport(text, api.tokenDoc ?? {})));
          }} />
      </div>}
      {importing && !importing.ok && <div role="alert" className="design-inspector-note" data-testid="design-tokens-import-errors">
        <p>{t("tokensImportInvalid")}</p><ul>{importing.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
      </div>}
      {importing?.ok && <div data-testid="design-tokens-import-plan">
        <ul className="design-override-list">{importing.rows.map((row, i) => <li key={row.path} data-testid={`design-tokens-import-row-${row.path}`}>
          <span>{row.path}<span className="design-token-value"> {t(row.status === "new" ? "importNew" : row.status === "same" ? "importSame" : "importDifferent")}</span></span>
          <select aria-label={t("importChoice").replace("{name}", row.path)} data-testid={`design-tokens-import-choice-${row.path}`} value={row.choice}
            onChange={event => setImporting({ ...importing, rows: importing.rows.map((item, n) => n === i ? { ...item, choice: event.target.value as ImportChoice } : item) })}>
            {(row.status === "new" ? ["add", "skip"] : ["replace", "skip"]).map(choice =>
              <option key={choice} value={choice}>{t(choice === "add" ? "importAdd" : choice === "replace" ? "importReplace" : "importSkip")}</option>)}
          </select>
        </li>)}</ul>
        <div className="design-checks">
          <Button type="button" data-testid="design-tokens-import-run" onClick={() => {
            const next = applyImport(api.tokenDoc ?? {}, importing.document, importing.rows);
            void api.importTokens(next).then(() => setImporting(undefined));
          }}>{t("tokensImportRun")}</Button>
          <Button type="button" data-testid="design-tokens-import-cancel" onClick={() => setImporting(undefined)}>{t("cancel")}</Button>
        </div>
      </div>}
      <h3 className="design-subheading">{t("modesHeading")}</h3>
      {api.modes.length ? <ul className="design-override-list">{api.modes.map(({ modifier, contexts }) => <li key={modifier} data-testid={`design-modes-${modifier}`}>
        <span>{modifier}<span className="design-token-value"> {contexts.join(", ")}</span></span>
        {editable && <TextInput label={t("addModeNamed").replace("{axis}", modifier)} value="" keepAfter={false} testId={`design-mode-add-${modifier}`}
          onCommit={context => { void api.addMode(modifier, context); }} />}
      </li>)}</ul> : editable ? <div className="design-field-grid">
        <TextInput label={t("modeAxis")} value={axis} testId="design-mode-axis" onCommit={setAxis} />
        <TextInput label={t("modeContexts")} value="" keepAfter={false} testId="design-mode-contexts"
          onCommit={text => { void api.createModes(axis, text.split(/[,、\s]+/).filter(Boolean)); }} />
      </div> : <p className="design-inspector-note">{t("noModes")}</p>}
      {confirm && <div role="alertdialog" aria-modal="false" aria-labelledby="design-token-confirm-text" className="design-confirm" data-testid="design-token-confirm">
        <p id="design-token-confirm-text">{t("tokenDeleteConfirm").replace("{name}", confirm).replace("{count}", String(api.usage(confirm)))}</p>
        <div>
          <Button type="button" data-testid="design-token-confirm-cancel" onClick={done}>{t("cancel")}</Button>
          <Button type="button" data-testid="design-token-confirm-ok" onClick={() => { void api.remove(confirm, resolve(confirm)); done(); }}>{t("deleteConfirm")}</Button>
        </div>
      </div>}
    </div>
  </Dialog>;
}
