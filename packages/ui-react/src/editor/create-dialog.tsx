import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { fileNameFromTitle, type PageSummary } from "@vellym-internal/core";
import { ApiError, applyStructure, applyTemplates, fetchInitCatalog, previewStructure, previewTemplates, type InitCatalog, type StructureApplyResult, type StructurePlan } from "../shared/api.js";
import { Button } from "../shared/button.js";
import { Dialog } from "../shared/dialog.js";
import { RequiredMark } from "../shared/field-input.js";
import { errorMessage } from "../shared/error-message.js";
import styles from "./structure-dialog.module.css";
import createStyles from "./create-dialog.module.css";

/** Dialog-local cache. Ignore late responses after switching language or closing. */
export function useCreationCatalog(initial: InitCatalog, initialLanguage: "ja" | "en", enabled = true) {
  const [language, setLanguage] = useState(initialLanguage);
  const cache = useRef(new Map<"ja" | "en", InitCatalog>([[initialLanguage, initial]]));
  const pending = useRef(new Map<"ja" | "en", Promise<InitCatalog>>());
  const [catalog, setCatalog] = useState<InitCatalog | undefined>(initial);
  const [catalogError, setCatalogError] = useState<unknown>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setCatalogError(undefined);
    const cached = cache.current.get(language);
    setCatalog(cached);
    if (!cached) {
      let request = pending.current.get(language);
      if (!request) {
        request = fetchInitCatalog(language).then(({ data }) => {
          cache.current.set(language, data);
          return data;
        }).finally(() => { pending.current.delete(language); });
        pending.current.set(language, request);
      }
      void request.then(data => { if (active) setCatalog(data); })
        .catch(cause => { if (active) setCatalogError(cause); });
    }
    return () => { active = false; };
  }, [language, enabled]);
  return {
    language, catalog, catalogError,
    changeLanguage(value: "ja" | "en") {
      setCatalog(cache.current.get(value));
      setCatalogError(undefined);
      setLanguage(value);
    }
  };
}

/**
 * What the dialog creates. A page, or a plugin resource: the templates of one kind (when a
 * tree command declares `createsKind`) or of one template group (no command).
 */
export type CreateTarget =
  | { type: "page" }
  | {
    type: "resource"; label: string; resourceKind?: string; group?: string;
    /** The tree command that creates the empty resource, with the texts it declares (already localized). */
    command?: { id: string; pluginId: string; blankLabel?: string; createHint?: string };
  };

export function CreateDialog(props: {
  target: CreateTarget;
  catalog: InitCatalog;
  folder: string;
  folderChoices: { path: string; label: string }[];
  pages: PageSummary[];
  language: "ja" | "en";
  onClose(): void;
  onCommand(input: { title: string; folder: string; fileName: string }): Promise<void>;
  onPageApplied(plan: StructurePlan, result: StructureApplyResult): void;
  onCreated(name: string, edit: boolean): Promise<void>;
}) {
  const { t } = useTranslation();
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [folder, setFolder] = useState(props.folder);
  const [manualFileName, setManualFileName] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [serverConflict, setServerConflict] = useState(false);
  const [error, setError] = useState("");
  const [guide, setGuide] = useState(false);
  const [guideAvailable, setGuideAvailable] = useState(false);
  const submitting = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const target = props.target;
  const isPage = target.type === "page";
  const { language, catalog, catalogError, changeLanguage } = useCreationCatalog(props.catalog, props.language, isPage);
  const catalogLoading = isPage && !catalog;
  const entries = target.type === "page" ? catalog?.templates ?? []
    : target.resourceKind ? props.catalog.resources.filter(entry => entry.kind === target.resourceKind)
      : target.group !== undefined ? props.catalog.resources.filter(entry => entry.group === target.group) : [];
  // The first choice creates an empty resource through the command; a group without one has only templates.
  const hasBlank = isPage || (target.type === "resource" && !!target.command);
  const command = target.type === "resource" ? target.command : undefined;
  const choiceMissing = !hasBlank && !id;
  const fileName = fileNameFromTitle(manualFileName ?? name.trim());
  const path = [folder, `${fileName}.yaml`].filter(Boolean).join("/");
  const validFileName = !!fileName && fileName.toLowerCase() !== "_index";
  const conflict = serverConflict || props.pages.some(page => page.relativePath.toLowerCase() === path.toLowerCase());
  const resetError = () => { setServerConflict(false); setError(""); };
  useEffect(() => {
    if (isPage && catalog && id && !catalog.templates.some(entry => entry.id === id)) setId("");
  }, [catalog, id, isPage]);
  useEffect(() => {
    setGuideAvailable(false);
    setGuide(false);
    if (!id || !validFileName || !name.trim() || catalogLoading) return;
    let active = true;
    void previewTemplates({
      kind: isPage ? "template" : "resource", id,
      name: name.trim(), folder, fileName, language, ...(isPage ? { locale: language } : {})
    }).then(({ data }) => { if (active) setGuideAvailable(!!data.guide?.available); }).catch(() => {
      // The submit path reports API failures; this request only discovers optional guide support.
    });
    return () => { active = false; };
  }, [id, isPage, language, folder, fileName, name, validFileName, catalogLoading]);

  async function create() {
    if (submitting.current || conflict || choiceMissing || catalogLoading) return;
    if (!name.trim()) { setEmpty(true); nameInput.current?.focus(); return; }
    if (!validFileName) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      if (id) {
        const { data: plan } = await previewTemplates({
          kind: isPage ? "template" : "resource", id,
          name: name.trim(), folder, fileName, language, ...(isPage ? { locale: language } : {}), guide
        });
        const file = plan.files.find(item => item.relativePath === path);
        if (!file || file.status === "skip") { setServerConflict(true); return; }
        await applyTemplates(plan);
        if (file.name) await props.onCreated(file.name, isPage);
      } else if (isPage) {
        const { data: plan } = await previewStructure({ type: "create-page", title: name.trim(), parentPath: folder, fileName, locale: language });
        // Older structure planning allocates a suffix for a path that appeared after opening.
        // Never silently create a different path from the one the user approved.
        if (!plan.executable || plan.changes[0]?.destination !== path) { setServerConflict(true); return; }
        const { data: result } = await applyStructure(plan);
        props.onPageApplied(plan, result);
      } else {
        await props.onCommand({ title: name.trim(), folder, fileName });
      }
      props.onClose();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) setServerConflict(true);
      else setError(errorMessage(cause, t));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <Dialog isOpen title={isPage ? t("createDialog.page") : t("createDialog.resource", { label: target.label })} dismissable={!busy}
    onClose={() => { if (!busy) props.onClose(); }}
    headerActions={<Button icon className={styles.dialogClose} aria-label={t("structure.close")} disabled={busy} onClick={props.onClose}>×</Button>}
    actions={<>
      <Button onClick={props.onClose} disabled={busy}>{t("editor.cancel")}</Button>
       <Button tone="primary" type="submit" form="create-dialog-form" disabled={busy || catalogLoading || conflict || choiceMissing || (!!name.trim() && !validFileName)}>
        {t("plugin.createSubmit")}
      </Button>
    </>}>
    <form id="create-dialog-form" className={`${styles.form} ${createStyles.form}`} data-testid="create-dialog" noValidate
      onSubmit={event => { event.preventDefault(); void create(); }}>
      {isPage && <label className={styles.field}>
        <span>{t("createDialog.language")}</span>
        <select data-testid="create-language" value={language} disabled={busy} onChange={event => {
          changeLanguage(event.target.value as "ja" | "en"); resetError(); setGuide(false); setGuideAvailable(false);
        }}>
          <option value="ja">日本語</option><option value="en">English</option>
        </select>
      </label>}
      {catalogLoading && !catalogError && <p role="status">{t("editor.loading")}</p>}
      {!!catalogError && <p role="alert" className={styles.error}>{errorMessage(catalogError, t)}</p>}
      {entries.length > 0 && <fieldset className={styles.choiceGroup} disabled={busy}>
        <legend>{t("templateAdd.chooseTemplate")}</legend>
        <div className={`${styles.choiceList} ${createStyles.templates}`}>
          {hasBlank && <label className={styles.choiceOption}>
            <input type="radio" name="create-template" data-testid="create-option-blank" checked={!id} onChange={() => { setId(""); resetError(); }} />
            <span>{command?.blankLabel ?? t("createDialog.blank")}</span>
          </label>}
          {entries.map(entry => <label key={entry.id} className={styles.choiceOption}>
            <input type="radio" name="create-template" data-testid={`create-option-${entry.id}`} checked={id === entry.id}
              onChange={() => { setId(entry.id); if (!name.trim()) setName(entry.title); resetError(); }} />
            <span>{entry.title}<small className={createStyles.description}>{entry.description}</small></span>
          </label>)}
        </div>
      </fieldset>}
      <label className={styles.field}>
        <span>{t("templateAdd.name")}<RequiredMark /></span>
        <input ref={nameInput} autoFocus value={name} aria-required="true" aria-invalid={empty && !name.trim()}
          disabled={busy} onChange={event => { setName(event.target.value); resetError(); }} />
        {empty && !name.trim() && <span className={styles.fieldError} role="alert">{t("plugin.requiredEmpty")}</span>}
      </label>
      <label className={styles.field}>
        <span>{t("plugin.createDestination")}</span>
        <select value={folder} disabled={busy} onChange={event => { setFolder(event.target.value); resetError(); }}>
          {props.folderChoices.map(choice => <option key={choice.path} value={choice.path}>{choice.label}</option>)}
        </select>
      </label>
      <label className={styles.field}>
        <span>{t("createDialog.fileName")}</span>
        <input value={manualFileName ?? fileName} disabled={busy} aria-invalid={conflict || (!!name.trim() && !validFileName)}
          aria-describedby="create-file-hint" onBlur={() => setManualFileName(current => current === undefined ? undefined : fileNameFromTitle(current))}
          onChange={event => { setManualFileName(event.target.value); resetError(); }} />
      </label>
      <div id="create-file-hint" className={createStyles.path}>
        <p className={styles.hint} data-testid="create-path">{path}</p>
        {command?.createHint && <p className={styles.hint} data-testid="create-hint">
          {command.createHint.replaceAll("{folder}", folder ? `${folder}/` : "").replaceAll("{fileStem}", fileName)}
        </p>}
        {conflict && <p className={styles.fieldError} role="alert">{t("createDialog.conflict")}</p>}
        {!conflict && !!name.trim() && !validFileName && <p className={styles.fieldError} role="alert">{t("createDialog.invalidFileName")}</p>}
      </div>
      {guideAvailable && <label className={styles.inlineField}>
        <input type="checkbox" data-testid="create-guide" checked={guide} disabled={busy} onChange={event => setGuide(event.target.checked)} />
        {t("templateAdd.guide")}
      </label>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </form>
  </Dialog>;
}
