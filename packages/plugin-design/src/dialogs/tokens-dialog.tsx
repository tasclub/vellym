import { useEffect, useRef, useState, type ReactNode } from "react";
import { designText } from "../i18n.js";
import { readTokens } from "../tokens/dtcg.js";
import { EDITABLE_TYPES, getToken, hexFromColor, modeValue, textOf, validPath, valueOf, type Doc, type EditableType } from "../tokens/edit.js";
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
const UNITS = ["px", "rem"] as const;

/** A token's value input for its type: colour as hex with a swatch, dimension as number and unit. */
function ValueInput({ t, type, value, testId, label, editable, onCommit }: {
  t: Text; type: string | undefined; value: unknown; testId: string; label: string; editable: boolean; onCommit(value: unknown): void;
}) {
  const editableType = EDITABLE_TYPES.includes(type as EditableType) ? type as EditableType : undefined;
  const unit = type === "dimension" && value && typeof value === "object" ? String((value as Doc).unit ?? "px") : "px";
  const hex = type === "color" ? hexFromColor(value) : undefined;
  if (!editableType) return <span className="design-token-value">{JSON.stringify(value)}</span>;
  return <span className="design-token-input">
    {hex && <span className="design-style-swatch" aria-hidden="true" style={{ background: hex }} />}
    <TextInput label={label} value={value === undefined ? "" : textOf(type, value)} testId={testId} disabled={!editable}
      onCommit={text => { const next = valueOf(editableType, text, unit); if (next !== undefined) onCommit(next); }} />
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
  const [confirm, setConfirm] = useState<string>();
  const [axis, setAxis] = useState("theme");
  const [importing, setImporting] = useState<ImportCheck>();
  const dialog = useRef<HTMLDivElement>(null), close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, []);
  const done = () => { setConfirm(undefined); requestAnimationFrame(() => { if (!dialog.current?.contains(document.activeElement)) close.current?.focus(); }); };
  const tokens = readTokens(api.tokenDoc ?? {}).sort((a, b) => a.path.localeCompare(b.path));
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
      {own.map(token => <li key={token.path} className="design-token-row" data-testid={`design-token-row-${token.path}`}>
        <div className="design-token-head">
          <strong>{token.path.split(".").at(-1)}</strong>
          <span className="design-token-value">{token.type}</span>
          <span className="design-token-value" data-testid={`design-token-usage-${token.path}`}>{t("tokenUsage").replace("{count}", String(api.usage(token.path)))}</span>
          {editable && <button type="button" data-testid={`design-token-delete-${token.path}`} onClick={() => setConfirm(token.path)}>{t("styleDelete")}</button>}
        </div>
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
            onCommit={text => { if (validPath(text)) void api.rename(token.path, text); }} />
        </div>
      </li>)}
    </ul>;
  };
  return <div className="design-dialog-backdrop">
    <div ref={dialog} className="design-dialog" role="dialog" aria-modal="true" aria-labelledby="design-tokens-title" data-testid="design-tokens-dialog"
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); if (confirm) done(); else onClose(); } }}>
      <div className="design-section-head">
        <h2 id="design-tokens-title">{t("tokensList")}</h2>
        <button ref={close} type="button" data-testid="design-tokens-close" onClick={onClose}>{t("closeDialog")}</button>
      </div>
      {editable && <div className="design-field-grid">
        <TextInput label={t("tokenNewPath")} value={newPath} testId="design-token-new-path" onCommit={setNewPath} />
        <div className="design-field">
          <label htmlFor="design-token-new-type">{t("tokenType")}</label>
          <select id="design-token-new-type" data-testid="design-token-new-type" value={type} onChange={event => setType(event.target.value as EditableType)}>
            {EDITABLE_TYPES.map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        </div>
        <TextInput label={t("tokenNewValue")} value="" keepAfter={false} testId="design-token-new-value" disabled={!validPath(newPath) || !!getToken(api.tokenDoc, newPath)}
          onCommit={text => {
            const value = valueOf(type, text);
            if (value === undefined || !validPath(newPath)) return;
            void api.add(newPath, { $type: type, $value: value }).then(ok => { if (ok) setNewPath(""); });
          }} />
      </div>}
      {tokens.length ? tree([]) : <p className="design-inspector-note">{t("noTokensYet")}</p>}
      <h3 className="design-subheading">{t("tokensImportExport")}</h3>
      <div className="design-checks">
        <button type="button" data-testid="design-tokens-export-json" disabled={!api.tokenDoc}
          onClick={() => download(api.tokenPath?.split("/").at(-1) ?? "tokens.tokens.json", `${JSON.stringify(api.tokenDoc ?? {}, null, 2)}\n`, "application/json")}>{t("tokensExportJson")}</button>
        {api.resolverDoc && <button type="button" data-testid="design-tokens-export-resolver"
          onClick={() => download(api.resolverPath?.split("/").at(-1) ?? "tokens.resolver.json", `${JSON.stringify(api.resolverDoc, null, 2)}\n`, "application/json")}>{t("tokensExportResolver")}</button>}
        <button type="button" data-testid="design-tokens-export-css" disabled={!api.tokenDoc}
          onClick={() => download("tokens.css", `${tokensCss(api.tokenDoc, api.resolverDoc, api.files, api.resolverPath)}\n`, "text/css")}>{t("tokensExportCss")}</button>
      </div>
      {editable && <div className="design-field">
        <label htmlFor="design-tokens-import-file">{t("tokensImport")}</label>
        <input id="design-tokens-import-file" type="file" accept=".json,application/json" data-testid="design-tokens-import-file"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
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
          <button type="button" data-testid="design-tokens-import-run" onClick={() => {
            const next = applyImport(api.tokenDoc ?? {}, importing.document, importing.rows);
            void api.importTokens(next).then(() => setImporting(undefined));
          }}>{t("tokensImportRun")}</button>
          <button type="button" data-testid="design-tokens-import-cancel" onClick={() => setImporting(undefined)}>{t("cancel")}</button>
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
          <button type="button" data-testid="design-token-confirm-cancel" onClick={done}>{t("cancel")}</button>
          <button type="button" data-testid="design-token-confirm-ok" onClick={() => { void api.remove(confirm, resolve(confirm)); done(); }}>{t("deleteConfirm")}</button>
        </div>
      </div>}
    </div>
  </div>;
}
