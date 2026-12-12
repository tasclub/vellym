import type {
  PluginDiagnostic,
  PluginIndexValue,
  PluginLocalizedText,
  PluginRecordProjection,
  PluginResourceRecord
} from "@vellym/plugin-api";
import {
  fieldById,
  isExcluded,
  statusById,
  trackersFor,
  type FieldDefinition,
  type Tracker
} from "./definitions.js";

/** 索引行のキー */
/** 定義を与える所有者。最も深いTicketフォルダ（無ければ最も近い祖先） */
export const TRACKER_KEY = "tracker";
/** 所有者と同じTicketフォルダの管理だけ。一覧・カンバン・WBSの所属を絞る */
export const TRACKERS_KEY = "trackers";
export const STATUS_KEY = "status";
/**
 * 状態の分類（`open`・`closed`）。Trackerの`statuses`定義から引く。
 * 状態が未定義なら載らない。外部のスクリプトが`vellym list`だけで
 * 「依存先が完了したか」を判定できるようにするための値である。
 */
export const STATUS_CATEGORY_KEY = "statusCategory";
/** True when the status is not in the definition of the ticket's own (nearest) tracker. */
export const STATUS_UNDEFINED_KEY = "statusUndefined";
/** 利用者が定義した項目の索引行キーに付ける接頭辞 */
export const FIELD_KEY_PREFIX = "field:";
export const fieldKey = (id: string): string => `${FIELD_KEY_PREFIX}${id}`;
/** `metadata.labels`を`キー=値`の並びで持つ。絞り込みは部分一致で行う */
export const LABELS_KEY = "labels";

/** ステータスが書かれていないチケットを束ねる値 */
export const STATUS_UNSET = "";
/** どのチケット管理にも属さないチケットを束ねる値 */
export const TRACKER_NONE = "";

function warn(
  record: PluginResourceRecord,
  path: string,
  code: string,
  message: PluginLocalizedText
): PluginDiagnostic {
  return { file: record.relativePath, path, severity: "warning", code, message };
}

/**
 * 値が定義の型に合うか。合わない値も保持し、警告にとどめる。
 * 定義を1つ変えただけで大量のチケットが編集不能になるのを避ける。
 */
function matchesType(field: FieldDefinition, value: unknown): boolean {
  switch (field.type) {
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "multiselect":
      return Array.isArray(value) && value.every((item) => typeof item === "string");
    case "reference":
      // `multiple: true`の参照は文字列の配列。単一参照は今までどおり文字列。
      if (field.multiple) return Array.isArray(value) && value.every((item) => typeof item === "string");
      return typeof value === "string";
    case "date":
      return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
    default:
      return typeof value === "string";
  }
}

/** 索引行に載せられる形へ落とす。載らない値は文字列にする */
function toIndexValue(value: unknown): PluginIndexValue {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null
  ) {
    return value;
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value as string[];
  }
  return JSON.stringify(value) ?? "";
}

/**
 * チケット1件を索引行へ落とす。
 *
 * 引数の`record`は保持しない。必要な値だけを複写する。2万件のチケットの
 * `spec`が常駐しないための約束である。
 */
export function projectTicket(
  trackers: readonly Tracker[],
  record: PluginResourceRecord
): PluginRecordProjection | undefined {
  // `_`始まりのフォルダ配下は対象外。索引に載せず、警告も出さない。
  // 残しておきたいが、どの一覧にも出したくないチケットの逃げ道である。
  if (isExcluded(record.relativePath)) return undefined;

  const diagnostics: PluginDiagnostic[] = [];
  const values: Record<string, PluginIndexValue> = {};

  // 上位のTicketフォルダの一覧には混ぜない。共有フォルダの場合だけ複数に出る。
  const owners = trackersFor(trackers, record.relativePath);
  const tracker = owners[0];
  values[TRACKER_KEY] = tracker?.name ?? TRACKER_NONE;
  values[TRACKERS_KEY] = owners.filter((item) => item.ticketsPath === tracker?.ticketsPath).map((item) => item.name);
  if (!tracker) {
    diagnostics.push(
      warn(
        record,
        "/kind",
        "TICKET_TRACKER_MISSING",
        {
          ja: "上位にTicketTrackerが無いため、どのチケット一覧にも出ません",
          en: "No TicketTracker exists above this ticket, so it will not appear in any ticket list."
        }
      )
    );
  }

  // `metadata.labels`はkind非依存の分類軸。一覧の絞り込みに使えるよう索引へ載せる。
  // どんなキーが使われているかは定義から分からないため、列をキーごとに立てず、
  // `キー=値`を並べた1つの値にする。絞り込みは部分一致で行う。
  const labels = Object.entries(record.labels ?? {});
  if (labels.length) {
    values[LABELS_KEY] = labels.map(([key, value]) => `${key}=${value}`);
  }

  const status = record.spec.status;
  if (status === undefined) {
    values[STATUS_KEY] = STATUS_UNSET;
    diagnostics.push(
      warn(record, "/spec/status", "TICKET_STATUS_MISSING", {
        ja: "ステータスが設定されていません",
        en: "No status is set."
      })
    );
  } else if (typeof status !== "string") {
    values[STATUS_KEY] = toIndexValue(status);
    diagnostics.push(
      warn(record, "/spec/status", "TICKET_STATUS_INVALID", {
        ja: "ステータスが文字列ではありません",
        en: "The status must be a string."
      })
    );
  } else {
    values[STATUS_KEY] = status;
    // 所属が無ければ定義も無い。「定義外」とは言えない。
    const statusDefinition = tracker ? statusById(tracker, status) : undefined;
    if (statusDefinition) {
      values[STATUS_CATEGORY_KEY] = statusDefinition.category;
    } else if (tracker && tracker.statuses.length > 0) {
      values[STATUS_UNDEFINED_KEY] = true;
      diagnostics.push(
        warn(
          record,
          "/spec/status",
          "TICKET_STATUS_UNDEFINED",
          {
            ja: `${tracker.title}の定義に無いステータスです: ${status}`,
            en: `Status is not defined in ${tracker.title}: ${status}`
          }
        )
      );
    }
  }

  const fields = record.spec.fields;
  const entries =
    typeof fields === "object" && fields !== null && !Array.isArray(fields)
      ? Object.entries(fields as Record<string, unknown>)
      : [];
  if (fields !== undefined && typeof fields !== "object") {
    diagnostics.push(
      warn(record, "/spec/fields", "TICKET_FIELDS_INVALID", {
        ja: "fieldsが対応表ではありません",
        en: "fields must be a map."
      })
    );
  }

  for (const [id, value] of entries) {
    values[fieldKey(id)] = toIndexValue(value);
    if (!tracker) continue;
    const definition = fieldById(tracker, id);
    if (!definition) {
      if (tracker.fields.length > 0) {
        diagnostics.push(
          warn(
            record,
            `/spec/fields/${id}`,
            "TICKET_FIELD_UNDEFINED",
            {
              ja: `${tracker.title}の定義に無い項目です: ${id}`,
              en: `Field is not defined in ${tracker.title}: ${id}`
            }
          )
        );
      }
      continue;
    }
    if (!matchesType(definition, value)) {
      diagnostics.push(
        warn(
          record,
          `/spec/fields/${id}`,
          "TICKET_FIELD_TYPE_MISMATCH",
          {
            ja: `項目の型が定義と合いません: ${id}（定義: ${definition.type}）`,
            en: `Field type does not match its definition: ${id} (expected: ${definition.type})`
          }
        )
      );
      continue;
    }
    if ((definition.type === "select" || definition.type === "multiselect") && definition.options?.length) {
      const allowed = new Set(definition.options.map((option) => option.value));
      const selected = Array.isArray(value) ? value as string[] : [value as string];
      const undefinedValues = selected.filter((item) => !allowed.has(item));
      if (undefinedValues.length) {
        const list = JSON.stringify(undefinedValues);
        diagnostics.push(warn(record, `/spec/fields/${id}`, "TICKET_FIELD_OPTION_UNDEFINED", {
          ja: `項目の選択肢に無い値です: ${id}: ${list}`,
          en: `Field has undefined option values: ${id}: ${list}`
        }));
      }
    }
  }

  for (const field of tracker?.fields ?? []) {
    if (!field.required) continue;
    const value = entries.find(([id]) => id === field.id)?.[1];
    if (value === undefined || value === null || value === "") {
      diagnostics.push(
        warn(
          record,
          `/spec/fields/${field.id}`,
          "TICKET_FIELD_REQUIRED_MISSING",
          {
            ja: `必須の項目が空です: ${field.id}`,
            en: `Required field is empty: ${field.id}`
          }
        )
      );
    }
  }

  const fieldValues = Object.fromEntries(entries);
  const isEmpty = (value: unknown) => value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
  for (const rule of tracker?.rules ?? []) {
    if (rule.when?.status && !rule.when.status.includes(String(status))) continue;
    if (rule.when?.statusCategory && (!tracker || typeof status !== "string" || statusById(tracker, status)?.category !== rule.when.statusCategory)) continue;
    const report = (id: string, ja: string, en: string) => diagnostics.push(warn(record, `/spec/fields/${id.replace(/~/g, "~0").replace(/\//g, "~1")}`, "TICKET_RULE_VIOLATION", {
      ja: `ルール ${rule.id}: 状態が ${String(status ?? "")} のとき、${ja}${rule.message?.ja ? ` ${rule.message.ja}` : ""}`,
      en: `Rule ${rule.id}: when status is ${String(status ?? "")}, ${en}${rule.message?.en ? ` ${rule.message.en}` : ""}`
    }));
    for (const id of rule.require ?? []) if (isEmpty(fieldValues[id])) report(id, `${id} は空にできません`, `${id} must not be empty.`);
    for (const id of rule.empty ?? []) if (!isEmpty(fieldValues[id])) report(id, `${id} は空である必要があります`, `${id} must be empty.`);
    for (const [id, expected] of Object.entries(rule.equals ?? {})) {
      const allowed = Array.isArray(expected) ? expected : [expected];
      const actual = fieldValues[id];
      if (!(Array.isArray(actual) ? actual.some(v => allowed.some(x => x === v)) : allowed.some(x => x === actual))) {
        report(id, `${id} は ${allowed.join(", ")} である必要があります（今: ${String(actual ?? "")}）`, `${id} must equal ${allowed.join(", ")} (now: ${String(actual ?? "")}).`);
      }
    }
  }

  return diagnostics.length ? { values, diagnostics } : { values };
}
