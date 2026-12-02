import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  resolveLocalizedText,
  type PluginDetailViewDescriptor,
  type PluginFieldDescriptor,
  type PluginIndexValue
} from "@vellym/plugin-api";
import type { PluginViewPayload, PluginViewRow } from "./plugin-list-view.js";
import { DataTable } from "../shared/table.js";
import {
  FieldInput,
  RequiredMark,
  asText,
  toSpecValue,
  valueKeyOf,
  type PluginSpecValue
} from "../shared/field-input.js";
import { Button } from "../shared/button.js";
import styles from "./plugin.module.css";
import { useShortcutAction } from "../shell/shortcuts.js";
import { isStaticApp } from "../shared/api.js";
import { RelatedCommits } from "./related-commits.js";

export type { PluginSpecValue };

/**
 * 宣言に無い値。定義から消えた項目がここに入る。
 *
 * `undeclaredFields: "read-only"`のときだけ、値を保持したまま読み取り専用で見せる。
 * 表示しないことと削除することを混同しない。
 */
function undeclaredEntries(
  descriptor: PluginDetailViewDescriptor,
  row: PluginViewRow | undefined
): Array<[string, PluginIndexValue]> {
  const prefix = descriptor.undeclaredKeyPrefix;
  if (!row || !prefix || descriptor.undeclaredFields === "hidden") return [];
  const declared = new Set(
    descriptor.fields.map((field) => valueKeyOf(field))
  );
  return Object.entries(row.values).filter(
    ([key]) => key.startsWith(prefix) && !declared.has(key)
  );
}

/** 参照のときに出す文字列。選択肢は表示名へ、記号があれば前に置く */
function displayText(
  field: PluginFieldDescriptor,
  value: string,
  locale: string
): string {
  if (!value) return "";
  const option = field.options?.find((candidate) => candidate.value === value);
  if (!option) return value;
  const label = resolveLocalizedText(option.label, locale);
  return option.symbol ? `${option.symbol} ${label}` : label;
}

/** `reference`の索引値を、単数・複数を問わず名前の配列として読む。 */
function referenceNames(field: PluginFieldDescriptor, row: PluginViewRow | undefined): string[] {
  const value = row?.values[valueKeyOf(field)];
  const values = Array.isArray(value) ? value : [value];
  return values
    .filter((item): item is string => typeof item === "string" && item !== "")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 繰り返し行の入れ替え。並び順が表示順であり、先頭が新規作成時の初期値になる */
/**
 * プラグインが宣言した詳細descriptorを描く汎用レンダラ。
 *
 * **参照と編集を分ける。**
 *
 * - `mode: "read"` は値を読むだけ。入力欄も保存も出さない。
 * - `mode: "edit"` は入力欄を出すが、**自分では保存しない。** 変更を親へ渡し、
 *   タイトル・本文と一緒に1回の保存で書く。属性だけが別の保存経路を持つと、
 *   利用者から見て「どれを押せば何が保存されるのか」が分からなくなる。
 *
 * `mode: "settings"` は定義そのものの編集で、繰り返し構造を自分で保存する。
 * こちらは本文もタイトルも持たないため、まとめる相手がいない。
 */
export function PluginDetailView({
  payload,
  locale,
  mode,
  onSave,
  onChange,
  onOpenResource
}: {
  payload: PluginViewPayload;
  locale: string;
  mode: "read" | "edit" | "settings";
  /**
   * 値が変わったときに親へ渡す。`mode: "edit"`のときだけ呼ぶ。
   *
   * **効果（`useEffect`）からは呼ばない。** 入力の操作から直接呼ぶ。
   * 描き終わってから親へ知らせる形にすると、親の描き直しが次の通知を生み、
   * 更新が止まらなくなる。
   */
  onChange?(changes: Array<{ path: string[]; value: PluginSpecValue }>): void;
  onSave?(
    changes: Array<{ path: string[]; value: PluginSpecValue }>
  ): Promise<void> | void;
  /** Opens another resource by name (used by "Referenced by"). */
  onOpenResource?(name: string): void;
}) {
  const { t } = useTranslation();
  const descriptor =
    payload.descriptor.type === "detail" ? payload.descriptor : undefined;
  const row = payload.target;
  const spec = payload.targetSpec ?? {};

  const initial = useMemo(() => {
    const values: Record<string, string> = {};
    for (const field of descriptor?.fields ?? []) {
      values[field.id] = asText(row?.values[valueKeyOf(field)]);
    }
    return values;
  }, [descriptor, row]);


  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(initial), [initial]);

  const singleFields = useMemo(
    () => descriptor?.fields ?? [],
    [descriptor]
  );

  /**
   * 1つの項目を書き換え、その場で親へ渡す。
   *
   * 次の値から変更の一覧を作り直して渡す。`draft`の更新を待って効果で送ると、
   * 親の描き直しと往復して更新が止まらなくなる。
   */
  function updateField(id: string, value: string) {
    const next = { ...draft, [id]: value };
    setDraft(next);
    if (mode !== "edit" || !onChange) return;
    onChange(
      singleFields
        .filter((field) => next[field.id] !== initial[field.id])
        .map((field) => ({
          path: [...field.path],
          value: toSpecValue(field, next[field.id] ?? "")
        }))
    );
  }

  async function saveSettings() {
    if (!descriptor || !onSave) return;
    setSaving(true);
    try {
      const changes: Array<{ path: string[]; value: PluginSpecValue }> = [];
      for (const field of descriptor.fields) {
        if (draft[field.id] === initial[field.id]) continue;
        changes.push({
          path: [...field.path],
          value: toSpecValue(field, draft[field.id] ?? "")
        });
      }
      await onSave(changes);
    } finally {
      setSaving(false);
    }
  }
  // Mod+S saves the settings form like its Save button (shell/shortcuts.ts).
  const settingsDirty = Object.keys(draft).some((id) => draft[id] !== initial[id]);
  useShortcutAction("save", mode === "settings" && onSave && descriptor && settingsDirty && !saving
    ? () => void saveSettings() : undefined);

  if (!descriptor) return null;
  const changed =
    Object.keys(draft).some((id) => draft[id] !== initial[id]) ||
    false;
  const undeclared = undeclaredEntries(descriptor, row);
  const referenceTargets = new Map(
    payload.referenceTargets?.map((target) => [target.name, target.title])
  );


  const notices = payload.targetDiagnostics ?? [];
  const isWorkspace = descriptor.paperWidth === "workspace";

  // `plugin-detail`は紙の見た目を外から変えるための目印である。
  // `styles.css`の`:has()`が参照するため、**モジュール化せずグローバルに残す。**
  return (
    <div
      className={`plugin-detail${isWorkspace ? ` ${styles["plugin-detail-workspace"]}` : ""}`}
      {...(isWorkspace ? { "data-testid": "plugin-detail-workspace" } : {})}
    >
      {notices.length ? (
        isWorkspace ? (
          <details
            className={`${styles["plugin-detail-notices"]} ${styles["plugin-detail-notices-workspace"]}`}
          >
            <summary>{t("plugin.problemCount", { count: notices.length })}</summary>
            <ul>
              {notices.map((notice) => (
                <li key={`${notice.code}${notice.path ?? ""}`}>
                  {resolveLocalizedText(notice.message, locale)}
                </li>
              ))}
            </ul>
          </details>
        ) : (
          <div className={styles["plugin-detail-notices"]} role="note">
            <p>{t("plugin.notices")}</p>
            <ul>
              {notices.map((notice) => (
                <li key={`${notice.code}${notice.path ?? ""}`}>
                  {resolveLocalizedText(notice.message, locale)}
                </li>
              ))}
            </ul>
          </div>
        )
      ) : null}
      <dl className={styles["plugin-detail-fields"]}>
        {descriptor.fields
          // Reading hides empty optional fields to keep the detail short; a required field
          // stays with "—" so the gap is visible. Editing and settings show every field.
          .filter((field) => mode !== "read" || field.required || displayText(field, draft[field.id] ?? "", locale) !== "")
          .map((field) => (
          <div key={field.id} className={styles["plugin-detail-field"]}
            data-wide={field.type === "multiline" ? "" : undefined}>
            <dt>
              {mode === "read" ? (
                <span>{resolveLocalizedText(field.label, locale)}</span>
              ) : (
                <label htmlFor={`plugin-field-${field.id}`}>
                  {resolveLocalizedText(field.label, locale)}
                  {field.required ? <RequiredMark /> : null}
                </label>
              )}
            </dt>
              <dd>
              {mode === "read" ? (
                // 参照は読むだけ。入力欄を出さない。ここに来る空欄は必須の項目だけで、「―」で示す。
                field.type === "reference" ? (
                  <span className={styles["plugin-detail-value"]}>
                    {referenceNames(field, row).length ? referenceNames(field, row).map((name, index) => {
                      const title = referenceTargets.get(name);
                      return (
                        <span key={`${field.id}:${name}`}>
                          {index ? "、" : null}
                          {title
                            ? onOpenResource
                              ? <Button className={styles["plugin-detail-referenced-link"]} onClick={() => onOpenResource(name)}>{title}</Button>
                              : <span>{title}</span>
                          : `${name}（見つかりません）`}
                        </span>
                      );
                    }) : "—"}
                  </span>
                ) : (
                  <span className={styles["plugin-detail-value"]}>
                    {displayText(field, draft[field.id] ?? "", locale) || "—"}
                  </span>
                )
              ) : (
                <FieldInput
                  field={field}
                  id={`plugin-field-${field.id}`}
                  value={draft[field.id] ?? ""}
                  locale={locale}
                  disabled={field.readOnly}
                  referenceCandidates={payload.referenceTargets}
                  referenceExclude={row?.name}
                  onChange={(next) => updateField(field.id, next)}
                />
              )}
              {/*
                空であることをその場で示す。画面からの保存はこれが残っている間
                通らないが、**開くことも直すこともやめることも妨げない。**
              */}
              {mode !== "read" && field.required && !draft[field.id] ? (
                <span className={styles["plugin-detail-note"]}>{t("plugin.requiredEmpty")}</span>
              ) : null}
            </dd>
          </div>
        ))}
        {undeclared.map(([key, value]) => (
          <div key={key} className={`${styles["plugin-detail-field"]} ${styles["plugin-detail-undeclared"]}`}>
            <dt>{key.slice((descriptor.undeclaredKeyPrefix ?? "").length)}</dt>
            <dd>
              <span>{asText(value)}</span>
              <span className={styles["plugin-detail-note"]}>{t("plugin.undeclaredField")}</span>
            </dd>
          </div>
        ))}
      </dl>
      {mode === "read" && payload.referencedBy?.length ? (
        <section className={styles["plugin-detail-referenced"]} aria-labelledby="plugin-referenced-by">
          <h2 id="plugin-referenced-by">{t("plugin.referencedBy")}</h2>
          <ul>
            {payload.referencedBy.map((item) => (
              <li key={`${item.name}:${item.fieldId}`}>
                {onOpenResource
                  ? <Button className={styles["plugin-detail-referenced-link"]} onClick={() => onOpenResource(item.name)}>{item.title}</Button>
                  : <span>{item.title}</span>}
                <span className={styles["plugin-detail-note"]}>
                  {resolveLocalizedText(item.fieldLabel, locale)}
                  {item.status ? ` · ${item.statusLabel ? resolveLocalizedText(item.statusLabel, locale) : item.status}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {mode === "read" && descriptor.relatedCommits && payload.target && !isStaticApp()
        ? <RelatedCommits name={payload.target.name} locale={locale} /> : null}


      {mode === "settings" && onSave ? (
        <Button className={styles["plugin-detail-save"]}
          disabled={!changed || saving}
          onClick={() => void saveSettings()}
        >
          {t("editor.save")}
        </Button>
      ) : null}
    </div>
  );
}
