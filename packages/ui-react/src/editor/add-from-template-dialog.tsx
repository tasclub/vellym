import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, applyTemplates, previewTemplates, type InitCatalog, type InitCatalogFolder, type TemplateInput, type TemplatePlan } from "../shared/api.js";
import { Button } from "../shared/button.js";
import { Dialog } from "../shared/dialog.js";
import structureStyles from "./structure-dialog.module.css";
import { useCreationCatalog } from "./create-dialog.js";
import { errorMessage } from "../shared/error-message.js";

export type AddMode = { kind: TemplateInput["kind"]; group?: string };

export function AddFromTemplateDialog(props: {
  mode: AddMode;
  catalog: InitCatalog;
  folder: string;
  folderChoices?: { path: string; label: string }[];
  onFolderChange?(path: string): void;
  language: "ja" | "en";
  onClose(): void;
  onCreated(name?: string): Promise<void>;
}) {
  const { t } = useTranslation();
  const { language, catalog, catalogError, changeLanguage } = useCreationCatalog(props.catalog, props.language, props.mode.kind !== "resource");
  const catalogLoading = !catalog;
  const [role, setRole] = useState("");
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [guide, setGuide] = useState(false);
  const [guideAvailable, setGuideAvailable] = useState(false);
  const [plan, setPlan] = useState<TemplatePlan>();
  const [planStale, setPlanStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const previewTimer = useRef<number | undefined>(undefined);
  const previewSequence = useRef(0);
  const entries = props.mode.kind === "template" ? catalog?.templates ?? []
    : props.mode.kind === "set" ? catalog?.sets ?? []
      : props.catalog.resources.filter(item => item.group === props.mode.group);
  const entryRoles = (item: typeof entries[number]): string[] => "role" in item ? [item.role]
    : "items" in item ? item.items.flatMap(member => "template" in member
      ? (catalog?.templates ?? []).filter(template => template.id === member.template).map(template => template.role) : []) : [];
  const roles = [...new Set(entries.flatMap(entryRoles))];
  const visible = entries.filter(item => !role || entryRoles(item).includes(role));
  function roleLabel(value: string): string {
    for (const structure of catalog?.structures ?? []) {
      const mapping = structure.roleMap[value];
      const id = typeof mapping === "string" ? mapping : mapping?.folderId;
      const find = (folders: InitCatalogFolder[]): string | undefined => {
        for (const folder of folders) {
          if (folder.id === id) return folder.name;
          const nested = find(folder.children ?? []);
          if (nested) return nested;
        }
      };
      const label = find(structure.folders);
      if (label) return label;
    }
    return value;
  }
  const selected = entries.find(item => item.id === id);
  useEffect(() => {
    if (catalog && id && !selected) { setId(""); setPlan(undefined); }
    if (catalog && role && !roles.includes(role)) setRole("");
  }, [catalog, id, selected, role]);
  const needsName = props.mode.kind === "template" || (selected && "repeat" in selected && !!selected.repeat);
  const title = props.mode.kind === "resource"
    ? props.mode.group ?? ""
    : t(props.mode.kind === "set" ? "templateAdd.setAction" : "templateAdd.templateAction");

  function invalidatePreview() {
    previewSequence.current += 1;
    if (previewTimer.current !== undefined) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = undefined;
    }
  }

  useEffect(() => {
    const requestId = ++previewSequence.current;
    if (!id || !selected || catalogLoading || (needsName && !name.trim())) {
      setBusy(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || requestId !== previewSequence.current) return;
      previewTimer.current = undefined;
      setBusy(true);
      setError("");
      void previewTemplates({
        kind: props.mode.kind, id, folder: props.folder, language,
        ...(props.mode.kind !== "resource" ? { locale: language } : {}),
        ...(name.trim() ? { name: name.trim() } : {}), guide
      }).then(result => {
        if (!cancelled && requestId === previewSequence.current) {
          setPlan(result.data);
          setPlanStale(false);
          setGuideAvailable(result.data.guide?.available ?? false);
        }
      }).catch(cause => {
        if (!cancelled && requestId === previewSequence.current) {
          setError(cause instanceof ApiError && cause.status === 409
            ? t("templateAdd.conflict") : t("templateAdd.failed"));
        }
      }).finally(() => {
        if (!cancelled && requestId === previewSequence.current) setBusy(false);
      });
    }, 300);
    previewTimer.current = timer;
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (previewTimer.current === timer) previewTimer.current = undefined;
    };
  }, [id, name, guide, needsName, props.mode.kind, props.folder, language, catalogLoading, selected, t]);

  function closeDialog() {
    invalidatePreview();
    props.onClose();
  }

  async function create() {
    if (!plan || planStale || catalogLoading || busy || creating || conflict) return;
    setBusy(true);
    setCreating(true);
    setError("");
    try {
      await applyTemplates(plan);
      const created = plan.files.find(file => file.status !== "skip" && file.name && file.kind !== "Folder");
      await props.onCreated(props.mode.kind === "set" ? undefined : created?.name);
      closeDialog();
    } catch (cause) {
      const stale = cause instanceof ApiError && cause.status === 409;
      setConflict(stale);
      setError(t(stale ? "templateAdd.conflict" : "templateAdd.failed"));
    } finally {
      setBusy(false);
      setCreating(false);
    }
  }

  return <Dialog isOpen title={title}
    onClose={() => { if (!busy) closeDialog(); }} dismissable={!busy}
    headerActions={<Button icon className={structureStyles.dialogClose} aria-label={t("structure.close")} disabled={busy} onClick={closeDialog}>×</Button>}
    actions={<>
      <Button onClick={closeDialog} disabled={busy}>{t("templateAdd.cancel")}</Button>
      <Button tone="primary" data-testid="template-add-create" onClick={() => void create()}
        disabled={!plan || planStale || catalogLoading || busy || conflict}>{t("templateAdd.create")}</Button>
    </>}>
    <div data-testid="template-add-dialog" className={structureStyles.form}>
      {props.mode.kind !== "resource" && <label className={structureStyles.field}>
        <span>{t("createDialog.language")}</span>
        <select data-testid="create-language" value={language} disabled={creating} onChange={event => {
          invalidatePreview(); setPlan(undefined); setPlanStale(true); setBusy(false);
          setGuide(false); setGuideAvailable(false); setConflict(false); setError("");
          changeLanguage(event.target.value as "ja" | "en");
        }}>
          <option value="ja">日本語</option><option value="en">English</option>
        </select>
      </label>}
      {catalogLoading && !catalogError && <p role="status">{t("editor.loading")}</p>}
      {!!catalogError && <p role="alert" className={structureStyles.error}>{errorMessage(catalogError, t)}</p>}
      {props.folderChoices && <label className={structureStyles.field}>
        <span>{t("plugin.createDestination")}</span>
        <select value={props.folder} disabled={creating || conflict} onChange={event => {
          invalidatePreview();
          setPlanStale(true);
          setBusy(false);
          setError("");
          props.onFolderChange?.(event.target.value);
        }}>
          {props.folderChoices.map(choice => <option key={choice.path} value={choice.path}>{choice.label}</option>)}
        </select>
      </label>}
      {props.mode.kind === "resource" && <p className={structureStyles.hint}>{t("templateAdd.resourceSaveHint")}</p>}
      {roles.length > 0 && <label className={structureStyles.field}>
        <span>{t("templateAdd.role")}</span>
        <select data-testid="template-add-role" value={role} onChange={event => {
          invalidatePreview();
          setRole(event.target.value); setId(""); setPlan(undefined); setPlanStale(false); setName(""); setGuide(false);
        }}>
          <option value="">{t("templateAdd.allRoles")}</option>
          {roles.map(value => <option key={value} value={value}>{roleLabel(value)}</option>)}
        </select>
      </label>}
      <fieldset className={structureStyles.choiceGroup} disabled={busy || conflict}>
        <legend>{t(props.mode.kind === "set" ? "templateAdd.chooseSet" : "templateAdd.chooseTemplate")}</legend>
        <div className={structureStyles.choiceList}>
          {visible.map(item => <label key={item.id} className={structureStyles.choiceOption}>
            <input type="radio" name="add-definition" data-testid={`template-add-option-${item.id}`}
              checked={id === item.id} onChange={() => {
                invalidatePreview();
                setId(item.id); setName(""); setGuide(false); setPlan(undefined); setPlanStale(false);
              }} />
            <span>
              {item.title}
              <small>{item.description}</small>
            </span>
          </label>)}
        </div>
      </fieldset>
      {needsName && <label className={structureStyles.field}>
        <span>{t("templateAdd.name")}</span>
        <input data-testid="template-add-name" value={name} disabled={creating || conflict}
          onChange={event => {
            invalidatePreview();
            setName(event.target.value);
            setPlanStale(true);
            setBusy(false);
            setError("");
          }} />
      </label>}
      {guideAvailable && <label className={structureStyles.inlineField}>
        <input type="checkbox" data-testid="template-add-guide" checked={guide} disabled={busy || conflict}
          onChange={event => {
            invalidatePreview();
            setGuide(event.target.checked);
            setPlan(undefined);
            setPlanStale(false);
          }} />
        {t("templateAdd.guide")}
      </label>}
      {plan && <section aria-label={t("templateAdd.preview")} data-testid="template-add-preview"
        className={structureStyles.preview}
        aria-busy={planStale || busy} style={{ minHeight: "6rem", opacity: planStale ? 0.5 : 1, overflowWrap: "anywhere" }}>
        <h3>{t("templateAdd.preview")}</h3>
        <ul>{plan.files.map(file => <li key={file.relativePath}>
          <strong>{t(`templateAdd.${file.status === "create" ? "createStatus" : file.status}`)}</strong>: {file.relativePath}
          {file.reason && <> — {file.reason.message[props.language]}</>}
        </li>)}</ul>
      </section>}
      {busy && (!plan || creating) && <p className={structureStyles.hint} role="status">{t("templateAdd.busy")}</p>}
      {error && <p className={structureStyles.error} role="alert">{error}</p>}
    </div>
  </Dialog>;
}
