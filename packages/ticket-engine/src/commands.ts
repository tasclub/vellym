import type { PluginCommandContribution, PluginResourceDraft } from "@vellym/plugin-api";
import type { Tracker } from "./definitions.js";
import {
  TICKET_KIND,
  TRACKER_KIND,
  folderOf,
  initialTicketSpec,
  readTrackers,
  trackerFor
} from "./definitions.js";
import { ticketName, trackerName } from "./ulid.js";

export const CREATE_TICKET_COMMAND_ID = "ticket.create";
export const CREATE_TRACKER_COMMAND_ID = "ticket.create-tracker";

/** Shared defaults for both unsaved command drafts and immediate WBS creation. */
export function buildTicketDraft(tracker: Tracker | undefined, input: Record<string, unknown> | undefined, locale: string): PluginResourceDraft & { name: string } {
  const title = typeof input?.title === "string" ? input.title.trim() : "";
  const initial = initialTicketSpec(tracker);
  const template = tracker?.ticketTemplate;
  const description = typeof template === "string" ? template : template
    ? template[locale === "ja" ? "ja" : "en"] ?? Object.values(template)[0] ?? "" : "";
  const fields = { ...initial.fields };
  const parent = input?.parent;
  const parentField = input?.parentField;
  if (typeof parent === "string" && parent && typeof parentField === "string" &&
    tracker?.fields.some((field) => field.id === parentField && field.type === "reference")) fields[parentField] = parent;
  for (const field of tracker?.fields ?? []) {
    if (field.required && input?.[field.id] !== undefined) fields[field.id] = input[field.id];
  }
  return {
    kind: TICKET_KIND, name: ticketName(),
    title: title || (locale === "ja" ? "新しいチケット" : "New ticket"),
    ...(tracker ? { folder: tracker.ticketsPath } : {}),
    spec: { ...initial, ...(Object.keys(fields).length ? { fields } : {}),
      blocks: [{ id: "description", type: "rich-text", content: description }] }
  };
}

/** Ticket作成処理。ビュー固有の宣言を持たない共有エンジン側に置く。 */
export function createTicketCommand(): PluginCommandContribution {
  return {
    id: CREATE_TICKET_COMMAND_ID,
    title: { ja: "チケットを作成", en: "New ticket" },
    static: false,
    run: (context) => {
      const trackers = readTrackers(context);
      const tracker = context.target
        ? context.target.kind === TRACKER_KIND
          ? trackers.find((item) => item.name === context.target?.name)
          : trackerFor(trackers, context.target.relativePath)
        : undefined;
      return context.createResource(buildTicketDraft(tracker, context.input, context.locale));
    }
  };
}

/** TicketTracker作成処理。保存前に開く設定ビューだけ利用側から受け取る。 */
export function createTrackerCommand(settingsViewId: string): PluginCommandContribution {
  return {
    id: CREATE_TRACKER_COMMAND_ID,
    title: { ja: "チケット管理", en: "Ticket tracker" },
    static: false,
    placement: "document-tree",
    createsKind: TRACKER_KIND,
    blankLabel: { ja: "最小構成", en: "Minimal configuration" },
    createHint: { ja: "Ticketの置き場所: {folder}+{fileStem}/", en: "Ticket location: {folder}+{fileStem}/" },
    inputs: [
      {
        id: "title",
        label: { ja: "名前", en: "Name" },
        type: "text",
        path: ["title"],
        required: true
      }
    ],
    run: (context) => {
      const title =
        typeof context.input?.title === "string" ? context.input.title.trim() : "";
      if (!title) {
        return {
          ok: false,
          diagnostics: [
            {
              file: ".",
              severity: "warning",
              code: "TICKET_TRACKER_TITLE_REQUIRED",
              message: { ja: "名前を入力してください", en: "Enter a name." }
            }
          ]
        };
      }
      const requested =
        typeof context.input?.folder === "string" ? context.input.folder.trim() : "";
      const folder = requested || (context.target ? folderOf(context.target.relativePath) : "");
      const japanese = context.locale === "ja";
      const name = trackerName(title);
      const fileName = typeof context.input?.fileName === "string" ? context.input.fileName : undefined;
      // The host passes the normalized file stem.
      const stem = fileName || name;
      return context
        .createResource({
          kind: TRACKER_KIND,
          name,
          title,
          ...(fileName === undefined ? {} : { fileName }),
          ...(folder ? { folder } : {}),
          spec: {
            ticketFolder: `+${stem}`,
            statuses: [
              { id: "todo", label: japanese ? "未着手" : "To do", category: "open" },
              { id: "doing", label: japanese ? "対応中" : "In progress", category: "open" },
              { id: "done", label: japanese ? "完了" : "Done", category: "closed" }
            ],
            fields: []
          }
        })
        .then((result) =>
          result.ok ? { ...result, openView: settingsViewId } : result
        );
    }
  };
}
