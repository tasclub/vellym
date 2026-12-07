import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { fileNameFromTitle, type PageSummary } from "@vellym-internal/core";
import { ApiError, applyStructure, applyTemplates, previewStructure, previewTemplates, type InitCatalog, type StructureApplyResult, type StructurePlan } from "../shared/api.js";
import { Button } from "../shared/button.js";
import { Dialog } from "../shared/dialog.js";
import { RequiredMark } from "../shared/field-input.js";
import { errorMessage } from "../shared/error-message.js";
import styles from "./structure-dialog.module.css";
import createStyles from "./create-dialog.module.css";

export type CreateKind = "page" | "tracker" | "canvas";

export function CreateDialog(props: {
  kind: CreateKind;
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
  const entries = props.kind === "page" ? props.catalog.templates
    : props.kind === "tracker" ? props.catalog.resources.filter(entry => entry.kind === "TicketTracker") : [];
  const fileName = fileNameFromTitle(manualFileName ?? name.trim());
  const path = [folder, `${fileName}.yaml`].filter(Boolean).join("/");
  const validFileName = !!fileName && fileName.toLowerCase() !== "_index";
  const conflict = serverConflict || props.pages.some(page => page.relativePath.toLowerCase() === path.toLowerCase());
  const resetError = () => { setServerConflict(false); setError(""); };
  useEffect(() => {
    setGuideAvailable(false);
    setGuide(false);
    if (!id || !validFileName || !name.trim()) return;
    let active = true;
    void previewTemplates({
      kind: props.kind === "page" ? "template" : "resource", id,
      name: name.trim(), folder, fileName, language: props.language
    }).then(({ data }) => { if (active) setGuideAvailable(!!data.guide?.available); }).catch(() => {
      // The submit path reports API failures; this request only discovers optional guide support.
    });
    return () => { active = false; };
  }, [id, props.kind, props.language, folder, fileName, name, validFileName]);

  async function create() {
    if (submitting.current || conflict) return;
    if (!name.trim()) { setEmpty(true); nameInput.current?.focus(); return; }
    if (!validFileName) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      if (id) {
        const { data: plan } = await previewTemplates({
          kind: props.kind === "page" ? "template" : "resource", id,
          name: name.trim(), folder, fileName, language: props.language, guide
        });
        const file = plan.files.find(item => item.relativePath === path);
        if (!file || file.status === "skip") { setServerConflict(true); return; }
        await applyTemplates(plan);
        if (file.name) await props.onCreated(file.name, props.kind === "page");
      } else if (props.kind === "page") {
        const { data: plan } = await previewStructure({ type: "create-page", title: name.trim(), parentPath: folder, fileName });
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

  return <Dialog isOpen title={t(`createDialog.${props.kind}`)} dismissable={!busy}
    onClose={() => { if (!busy) props.onClose(); }}
    actions={<>
      <Button onClick={props.onClose} disabled={busy}>{t("editor.cancel")}</Button>
      <Button tone="primary" type="submit" form="create-dialog-form" disabled={busy || conflict || (!!name.trim() && !validFileName)}>
        {t("plugin.createSubmit")}
      </Button>
    </>}>
    <form id="create-dialog-form" className={`${styles.form} ${createStyles.form}`} data-testid="create-dialog" noValidate
      onSubmit={event => { event.preventDefault(); void create(); }}>
      <Button icon className={styles.dialogClose} aria-label={t("structure.close")} disabled={busy} onClick={props.onClose}>×</Button>
      {entries.length > 0 && <fieldset className={styles.choiceGroup} disabled={busy}>
        <legend>{t("templateAdd.chooseTemplate")}</legend>
        <div className={`${styles.choiceList} ${createStyles.templates}`}>
          <label className={styles.choiceOption}>
            <input type="radio" name="create-template" checked={!id} onChange={() => { setId(""); resetError(); }} />
            <span>{t(props.kind === "tracker" ? "createDialog.minimal" : "createDialog.blank")}</span>
          </label>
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
        {props.kind === "tracker" && <p className={styles.hint}>{t("createDialog.ticketFolder", { path: [folder, `+${fileName}/`].filter(Boolean).join("/") })}</p>}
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
