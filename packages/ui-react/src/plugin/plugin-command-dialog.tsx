import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  resolveLocalizedText,
  type PluginCommandInput,
  type PluginInputValue,
  type PluginLocalizedText
} from "@vellym/plugin-api";
import { FieldInput, RequiredMark, toSpecValue } from "../shared/field-input.js";
import { Button } from "../shared/button.js";
import { Dialog } from "../shared/dialog.js";
import structureStyles from "../editor/structure-dialog.module.css";

export interface PluginCommandDescriptor {
  id: string;
  title: PluginLocalizedText;
  inputs?: readonly PluginCommandInput[];
}

/**
 * プラグインのコマンドを起こす前に、宣言された入力を尋ねるダイアログ。
 *
 * 入力欄はdescriptorから作る。コマンドごとの専用画面を持たない。
 * **ここでの`required`はこの実行だけを止める。** 既にあるリソースの編集や、
 * 手で書いたYAMLは止めない。
 */
export function PluginCommandDialog({
  command,
  locale,
  destination,
  folderChoices,
  folder,
  onFolderChange,
  onCancel,
  onSubmit
}: {
  command?: PluginCommandDescriptor;
  locale: string;
  /**
   * Where a document-tree command creates its resource (the folder titles, as in the breadcrumbs).
   * Given, the dialog reads as creating one: "New <title>", the destination, and a Create button.
   */
  destination?: string;
  folderChoices?: { path: string; label: string }[];
  folder?: string;
  onFolderChange?(path: string): void;
  onCancel(): void;
  onSubmit(input: Record<string, PluginInputValue>): void;
}) {
  const { t } = useTranslation();
  const fields = useMemo(() => command?.inputs ?? [], [command]);
  const initial = useMemo(() => {
    const values: Record<string, string> = {};
    // 初期値の宣言は契約から剥がした。空から始める
    for (const field of fields) values[field.id] = "";
    return values;
  }, [fields]);
  const [draft, setDraft] = useState(initial);
  const [showEmpty, setShowEmpty] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // 送信ボタンはダイアログの操作欄にあり、フォームの外にある。idで結び付ける
  const formId = "plugin-command-form";
  useEffect(() => {
    setDraft(initial);
    setShowEmpty(false);
  }, [initial]);
  if (!command) return null;

  const title = resolveLocalizedText(command.title, locale);
  // A tree command's title is a noun (what it makes); its dialog is about creating one.
  const heading = destination === undefined
    ? title
    : t("plugin.createHeading", { title: locale.startsWith("en") ? title.charAt(0).toLowerCase() + title.slice(1) : title });
  const firstEmpty = fields.find((field) => field.required && !draft[field.id]);

  return (
    <Dialog
      isOpen
      title={heading}
      onClose={onCancel}
      actions={
        <>
          <Button onClick={onCancel}>{t("editor.cancel")}</Button>
          <Button tone="primary" type="submit" form={formId}>
            {destination === undefined ? title : t("plugin.createSubmit")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        ref={formRef}
        className={structureStyles.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (firstEmpty) {
            // どこが足りないかを探させない。最初の未入力へ連れて行く。
            setShowEmpty(true);
            formRef.current
              ?.querySelector<HTMLElement>(`#plugin-input-${CSS.escape(firstEmpty.id)}`)
              ?.focus();
            return;
          }
          const input: Record<string, PluginInputValue> = {};
          for (const field of fields) {
            const value = toSpecValue(field, draft[field.id] ?? "");
            if (value === null || typeof value === "object") {
              if (Array.isArray(value)) input[field.id] = value as string[];
              continue;
            }
            input[field.id] = value;
          }
          onSubmit(input);
        }}
      >
        <Button
          icon
          className={structureStyles.dialogClose}
          aria-label={t("structure.close")}
          onClick={onCancel}
        >
          ×
        </Button>
        {folderChoices ? (
          <label className={structureStyles.field}>
            <span>{t("plugin.createDestination")}</span>
            <select value={folder ?? ""} onChange={event => onFolderChange?.(event.target.value)}>
              {folderChoices.map(choice => <option key={choice.path} value={choice.path}>{choice.label}</option>)}
            </select>
          </label>
        ) : destination !== undefined ? (
          <p className={structureStyles.hint} data-testid="plugin-command-destination">
            {t("plugin.createDestination")}: {destination}
          </p>
        ) : null}
        {fields.map((field, index) => {
          const empty = field.required && !draft[field.id];
          return (
            <label key={field.id} htmlFor={`plugin-input-${field.id}`} className={structureStyles.field}>
              <span>
                {resolveLocalizedText(field.label, locale)}
                {field.required ? <RequiredMark /> : null}
              </span>
              <FieldInput
                field={field}
                id={`plugin-input-${field.id}`}
                value={draft[field.id] ?? ""}
                locale={locale}
                autoFocus={index === 0}
                required={field.required}
                invalid={showEmpty && empty}
                onChange={(next) => setDraft({ ...draft, [field.id]: next })}
              />
              {showEmpty && empty ? (
                <span className={structureStyles.fieldError} role="alert">
                  {t("plugin.requiredEmpty")}
                </span>
              ) : null}
              {field.description ? (
                <span className={structureStyles.hint}>
                  {resolveLocalizedText(field.description, locale)}
                </span>
              ) : null}
            </label>
          );
        })}
      </form>
    </Dialog>
  );
}
