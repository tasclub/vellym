import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PluginPaperWidth } from "@vellym/plugin-api";
import type {
  BlockEditAssessment,
  PageSummary,
  PageView,
  RichTextBlock
} from "@vellym-internal/core";
import ReactMarkdown from "react-markdown";
import { assetUrlTransform } from "./asset-url.js";
import remarkGfm from "remark-gfm";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type {
  VellymEditorAdapter,
  EditorCommand,
  EditorStateSnapshot
} from "./editor-adapter.js";
import { MilkdownBlockEditor } from "./milkdown-block-editor.js";
import { LinkDialog } from "./link-dialog.js";
import type {
  SaveState,
  WatchConnection
} from "./save-state.js";
import { draftCopyText } from "./save-state.js";
import { DocumentView } from "./view.js";
import { HistoryDocument } from "./git-history.js";
import { errorMessage } from "../shared/error-message.js";
import { Button } from "../shared/button.js";
import { isStaticApp } from "../shared/api.js";
import styles from "./editor-workspace.module.css";
import { useShortcutAction } from "../shell/shortcuts.js";

const FORMAT_ACTIONS: {
  command: EditorCommand;
  labelKey: string;
  text: string;
}[] = [
  { command: "heading-2", labelKey: "editor.heading2", text: "H2" },
  { command: "heading-3", labelKey: "editor.heading3", text: "H3" },
  { command: "heading-4", labelKey: "editor.heading4", text: "H4" },
  { command: "strong", labelKey: "editor.strong", text: "B" },
  { command: "emphasis", labelKey: "editor.emphasis", text: "I" },
  { command: "strikethrough", labelKey: "editor.strikethrough", text: "S" },
  { command: "blockquote", labelKey: "editor.blockquote", text: "“”" },
  { command: "bullet-list", labelKey: "editor.bulletList", text: "•" },
  { command: "ordered-list", labelKey: "editor.orderedList", text: "1." },
  { command: "inline-code", labelKey: "editor.inlineCode", text: "</>" },
  { command: "code-block", labelKey: "editor.codeBlock", text: "{ }" },
  { command: "link", labelKey: "editor.link", text: "↗" },
  { command: "table", labelKey: "editor.table", text: "▦" },
  { command: "hr", labelKey: "editor.hr", text: "―" }
];

// よく使う書式だけをバーに残し、残りはオーバーフローメニューへ畳んで、
// ツールバーが何段にも折り返さないようにする。
const PRIMARY_COMMANDS = new Set<EditorCommand>([
  "heading-2",
  "heading-3",
  "strong",
  "emphasis",
  "bullet-list",
  "ordered-list",
  "link"
]);
const PRIMARY_ACTIONS = FORMAT_ACTIONS.filter((action) =>
  PRIMARY_COMMANDS.has(action.command)
);
const MORE_ACTIONS = FORMAT_ACTIONS.filter(
  (action) => !PRIMARY_COMMANDS.has(action.command)
);

// カーソルが表の中にあるときだけ表示する、ラベル付きの明示的な表操作。
const TABLE_ACTIONS: {
  command: EditorCommand;
  labelKey: string;
  text: string;
}[] = [
  { command: "table-row-add", labelKey: "editor.tableRowAdd", text: "+" },
  { command: "table-row-remove", labelKey: "editor.tableRowRemove", text: "−" },
  { command: "table-col-add", labelKey: "editor.tableColAdd", text: "+" },
  { command: "table-col-remove", labelKey: "editor.tableColRemove", text: "−" },
  { command: "table-remove", labelKey: "editor.tableRemove", text: "×" }
];

function Notices(props: {
  view: PageView;
  draft: PageView;
  conflictView?: PageView;
  editing: boolean;
  editReasons: string[];
  externalChange: boolean;
  message: string;
  saveState: SaveState;
  saveError: string;
  savedAt?: number;
  copyMessage: string;
  watchConnection: WatchConnection;
  watchMessage: string;
  onRetry(): void;
  onCopy(): void;
  onKeepDraft(): void;
  onReload(): void;
}) {
  const { t } = useTranslation();
  const savedTime = props.savedAt
    ? new Intl.DateTimeFormat(undefined, {
        hour: "2-digit",
        minute: "2-digit"
      }).format(props.savedAt)
    : "";
  const confirmedTime = props.watchConnection.lastConfirmedAt
    ? new Intl.DateTimeFormat(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      }).format(props.watchConnection.lastConfirmedAt)
    : t("editor.watchUnconfirmed");
  return (
    <>
      {props.saveState === "success" && (
        <div className={`notice success ${styles["saved-toast"]}`} role="status" aria-live="polite">
          {t("editor.savedAt", { time: savedTime })}
        </div>
      )}
      {props.saveState === "failure" && (
        <div className={`notice warning ${styles["save-problem"]}`} role="alert">
          <strong>{t("editor.saveFailedTitle")}</strong>
          <span>{props.saveError}</span>
          <div className={styles["notice-actions"]}>
            <Button onClick={props.onRetry}>
              {t("editor.retrySave")}
            </Button>
            <Button onClick={props.onCopy}>
              {t("editor.copyDraft")}
            </Button>
          </div>
        </div>
      )}
      {props.saveState === "conflict" && (
        <div className={`notice warning ${styles["save-problem"]}`} role="alert">
          <strong>{t("editor.conflictTitle")}</strong>
          <span>{t("editor.conflictBody")}</span>
          {props.conflictView && (
            <details className={styles["conflict-details"]}>
              <summary>{t("editor.conflictCompare")}</summary>
              <div className={styles["conflict-comparison"]}>
                <section>
                  <h3>{t("editor.conflictDraftHeading")}</h3>
                  <pre>
                    {draftCopyText(
                      props.draft.page.metadata.title,
                      props.draft.knownBlocks
                    )}
                  </pre>
                </section>
                <section>
                  <h3>{t("editor.conflictYamlHeading")}</h3>
                  <pre>
                    {draftCopyText(
                      props.conflictView.page.metadata.title,
                      props.conflictView.knownBlocks
                    )}
                  </pre>
                </section>
              </div>
            </details>
          )}
          <div className={styles["notice-actions"]}>
            <Button onClick={props.onCopy}>
              {t("editor.copyDraft")}
            </Button>
            {props.conflictView && (
              <Button onClick={props.onKeepDraft}>
                {t("editor.keepDraft")}
              </Button>
            )}
            <Button onClick={props.onReload}>
              {t("editor.useYaml")}
            </Button>
          </div>
        </div>
      )}
      {props.copyMessage && (
        <div className={`notice success ${styles["saved-toast"]}`} role="status" aria-live="polite">
          {props.copyMessage}
        </div>
      )}
      {(props.watchConnection.state === "disconnected" ||
        props.watchConnection.state === "error") && (
        <div className={`notice warning ${styles["watch-problem"]}`} role="status">
          <strong>
            {props.watchConnection.state === "error"
              ? t("editor.watchError")
              : t("editor.watchDisconnected")}
          </strong>
          <span>{t("editor.watchLastConfirmed", { time: confirmedTime })}</span>
        </div>
      )}
      {props.watchMessage && (
        <div className={`notice success ${styles["saved-toast"]}`} role="status" aria-live="polite">
          {props.watchMessage}
        </div>
      )}
      {!props.editing && props.editReasons.length > 0 && (
        <div className="notice">
          {t("editor.readOnly", { reasons: props.editReasons.join("、") })}
        </div>
      )}
      {props.externalChange && props.saveState !== "conflict" && (
        <div className="notice warning">
          {t("editor.externalChange")}
          <Button onClick={props.onReload}>
            {t("editor.reload")}
          </Button>
        </div>
      )}
      {props.message && (
        <div className="notice warning">{props.message}</div>
      )}
    </>
  );
}

export function EditorWorkspace(props: {
  /**
   * 見出しと本文の間に差し込む内容。プラグインが宣言した項目を置く。
   * 閲覧・編集のどちらでも同じ位置に出し、専用の画面を作らない。
   */
  beforeBody?: ReactNode;
  /** 紙の外、いちばん上に出すもの。一覧へ戻る導線のように紙の内容でないもの */
  aboveSurface?: ReactNode;
  /** With `paperWidth: "workspace"`: the bar's "back" control. */
  workspaceBack?: ReactNode;
  onOpenChanges?(): void;
  /** 未保存確認を閉じて編集を続けるとき、元の編集欄へフォーカスを戻す要求 */
  focusRequest?: number;
  view?: PageView;
  draft?: PageView;
  conflictView?: PageView;
  title: string;
  slug: string;
  blocks: RichTextBlock[];
  paperWidth?: PluginPaperWidth;
  showBody?: boolean;
  pages: PageSummary[];
  editing: boolean;
  canEdit: boolean;
  editReasons: string[];
  blockAssessments: BlockEditAssessment[];
  saveState: SaveState;
  hasUnsavedChanges: boolean;
  message: string;
  /** Set only when loading the page failed; other notices stay in `message`. */
  loadError?: string;
  saveError: string;
  savedAt?: number;
  copyMessage: string;
  watchConnection: WatchConnection;
  watchMessage: string;
  externalChange: boolean;
  onStartEdit(): void;
  onCancel(): void;
  onTitleChange(value: string): void;
  onSlugChange(value: string): void;
  onBlockChange(index: number, value: string): void;
  onSave(): void;
  onRetry(): void;
  onCopy(): void;
  onKeepDraft(): void;
  onReload(): void;
  onRenameFile(fileName: string): Promise<void>;
  languageSwitcher?: ReactNode;
  editLanguageControls?: ReactNode;
  editLocale?: string;
  localeDrafts?: Array<{
    locale: string;
    title: string;
    blocks: RichTextBlock[];
  }>;
  onLocaleTitleChange?(locale: string, value: string): void;
  onLocaleBlockChange?(locale: string, index: number, value: string): void;
  onNavigatePage?(pageId: string, heading?: string): void;
}) {
  const adapters = useRef(new Map<string, VellymEditorAdapter>());
  const uploads = useRef(new Map<VellymEditorAdapter, (files: File[]) => void>());
  const imageInput = useRef<HTMLInputElement>(null);
  const imageAdapter = useRef<VellymEditorAdapter | undefined>(undefined);
  const [imageStatuses, setImageStatuses] = useState<Record<string, { uploading: number; error: string }>>({});
  const workspaceRef = useRef<HTMLElement | null>(null);
  const lastFocusedInput = useRef<HTMLElement | undefined>(undefined);
  const previousFocusRequest = useRef(props.focusRequest);
  // Mod+S saves while editing; E starts editing while reading (shell/shortcuts.ts).
  // The editor reports typing after a short delay, so a key press right after typing would
  // save the older text: hand over each editor's current value first, then save next tick.
  const latestProps = useRef(props);
  latestProps.current = props;
  const ready = Boolean(props.view && props.draft);
  useShortcutAction("save", ready && props.editing ? () => {
    const current = latestProps.current;
    let handedOver = false;
    for (const [key, adapter] of adapters.current) {
      const separator = key.lastIndexOf(":");
      const locale = key.slice(0, separator);
      const index = Number(key.slice(separator + 1));
      const value = adapter.flush();
      const draftBlocks = current.localeDrafts?.find((draft) => draft.locale === locale)?.blocks ?? current.blocks;
      if (draftBlocks[index]?.content === value) continue;
      if (current.onLocaleBlockChange) current.onLocaleBlockChange(locale, index, value);
      else current.onBlockChange(index, value);
      handedOver = true;
    }
    if (!handedOver) { current.onSave(); return; }
    // Save with the props of the render that received the new text, not the current ones.
    const before = latestProps.current;
    const saveWhenRendered = (frames: number) => {
      if (latestProps.current !== before || frames > 20) latestProps.current.onSave();
      else window.requestAnimationFrame(() => saveWhenRendered(frames + 1));
    };
    window.requestAnimationFrame(() => saveWhenRendered(0));
  } : undefined);
  useShortcutAction("edit", ready && !props.editing && props.canEdit ? props.onStartEdit : undefined);
  const activeAdapter = useRef<VellymEditorAdapter | undefined>(undefined);
  useEffect(() => {
    if (
      props.focusRequest === undefined ||
      props.focusRequest === previousFocusRequest.current
    ) {
      return;
    }
    previousFocusRequest.current = props.focusRequest;
    const focusEditTarget = () => {
      const workspace = workspaceRef.current;
      const target = lastFocusedInput.current;
      if (
        workspace &&
        target &&
        target.isConnected &&
        workspace.contains(target) &&
        !target.closest("[hidden]")
      ) {
        target.focus();
        return;
      }
      (activeAdapter.current ?? adapters.current.values().next().value)?.focus();
    };
    // react-aria restores focus to the element that opened the dialog in its close
    // lifecycle, and on a busy machine that can land after any fixed number of frames.
    // Focus the edit target, then for a short while take focus back if the restoration
    // moves it out of the workspace (e.g. to the tree row that was clicked).
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(focusEditTarget);
    });
    const reclaim = (event: FocusEvent) => {
      const workspace = workspaceRef.current;
      if (!workspace || workspace.contains(event.target as Node)) return;
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
      focusEditTarget();
    };
    document.addEventListener("focusin", reclaim);
    const stop = window.setTimeout(() => document.removeEventListener("focusin", reclaim), 500);
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
      window.clearTimeout(stop);
      document.removeEventListener("focusin", reclaim);
    };
  }, [props.focusRequest]);
  const [editorState, setEditorState] = useState<EditorStateSnapshot>({
    canUndo: false,
    canRedo: false,
    activeCommands: []
  });
  const [fileName, setFileName] = useState("");
  const [fileBusy, setFileBusy] = useState(false);
  const [fileError, setFileError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  // アプリ内リンク編集の状態。linkAdapterはダイアログが操作対象とするエディタで、
  // ダイアログを開いた時点で捕捉し、フォーカスがダイアログへ移っても対象を見失わない。
  const [linkDialog, setLinkDialog] = useState<{
    href: string;
    active: boolean;
  } | null>(null);
  const linkAdapter = useRef<VellymEditorAdapter | undefined>(undefined);
  const { t }: { t: TFunction } = useTranslation();

  useEffect(() => {
    const basename = props.view?.relativePath
      .replaceAll("\\", "/")
      .split("/")
      .at(-1)
      ?.replace(/\.ya?ml$/i, "");
    setFileName(basename ?? "");
    setFileError("");
  }, [props.view?.relativePath]);

  useEffect(() => {
    if (!props.editLocale) return;
    activeAdapter.current = [...adapters.current.entries()]
      .find(([key]) => key.startsWith(`${props.editLocale}:`))?.[1];
    setEditorState(activeAdapter.current?.state() ?? {
      canUndo: false,
      canRedo: false,
      activeCommands: []
    });
  }, [props.editLocale]);

  if (!props.view || !props.draft) {
    // A failed first load has no view to put the notice on; show it here instead of
    // leaving the loading text up forever.
    return (
      <section className="workspace">
        {props.loadError
          ? <div className="notice warning" role="alert">{props.loadError}</div>
          : <div className="empty">{t("editor.loading")}</div>}
      </section>
    );
  }
  const currentView = props.view;

  const run = (command: EditorCommand) => {
    const adapter =
      activeAdapter.current ?? adapters.current.values().next().value;
    if (!adapter) return;
    adapter.focus();
    adapter.run(command);
  };
  const runHistory = (direction: "undo" | "redo") => {
    const adapter =
      activeAdapter.current ?? adapters.current.values().next().value;
    if (!adapter) return;
    adapter.focus();
    if (direction === "undo") adapter.undo();
    else adapter.redo();
  };
  const openLinkDialog = () => {
    const adapter =
      activeAdapter.current ?? adapters.current.values().next().value;
    if (!adapter) return;
    adapter.focus();
    linkAdapter.current = adapter;
    const context = adapter.linkContext();
    setLinkDialog({ href: context.href, active: context.active });
  };
  const closeLinkDialog = () => {
    setLinkDialog(null);
    linkAdapter.current?.focus();
  };

  if (!props.editing && props.paperWidth === "workspace") {
    return (
      <section className={`workspace browse-workspace ${styles["plugin-workspace"]}`} data-testid="plugin-workspace">
        {/* Over the view, at the bottom (stacked): a notice coming and going never moves the canvas. */}
        <div className={styles["workspace-notices"]} data-testid="workspace-notices">
          <Notices {...props} view={props.view} draft={props.draft} />
        </div>
        <HistoryDocument
          key={props.view.relativePath}
          view={props.view}
          onNavigatePage={props.onNavigatePage}
          beforeBody={props.beforeBody}
          onOpenChanges={props.onOpenChanges}
          workspace={{ back: props.workspaceBack }}
        />
      </section>
    );
  }
  if (!props.editing) {
    return (
      <section className="workspace browse-workspace">
        {props.aboveSurface}
        <Notices {...props} view={props.view} draft={props.draft} />
        <div className="document-paper" data-plugin-paper-width={props.paperWidth}>
          <HistoryDocument
            key={props.view.relativePath}
            view={props.view}
            onNavigatePage={props.onNavigatePage}
            beforeBody={props.beforeBody}
            onOpenChanges={props.onOpenChanges}
            headerActions={
              props.languageSwitcher || props.canEdit ? (
                <div className={styles["document-actions"]}>
                  {props.languageSwitcher}
                  {props.canEdit && (
                <Button data-testid="document-edit" className="edit-start-action" tone="primary" onClick={props.onStartEdit}>
                  {t("editor.edit")}
                </Button>
                  )}
                </div>
              ) : undefined
            }
          />
        </div>
      </section>
    );
  }

  return (
    <section
      ref={workspaceRef}
      className="workspace edit-workspace"
      onFocusCapture={(event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        // ProseMirror owns its selection; adapter.focus() restores it. Keep
        // actual form controls separately so clicking Cancel does not replace
        // the last plugin/editor input with the button that opened the dialog.
        if (target.closest('[contenteditable="true"]')) {
          lastFocusedInput.current = undefined;
        } else if (
          target.matches("input, textarea, select, [role='textbox'], [role='combobox']")
        ) {
          lastFocusedInput.current = target;
        }
      }}
    >
      <div className="edit-desktop">
        {props.aboveSurface}
        {props.editLanguageControls}
        <div className={styles["edit-toolbar"]} role="toolbar" aria-label={t("editor.toolbarLabel")}>
          {props.showBody !== false && <>
          <div className={styles["history-actions"]} role="group" aria-label={t("editor.historyGroup")}>
            <Button
              icon
              aria-label={t("editor.undo")}
              disabled={!editorState.canUndo}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => runHistory("undo")}
            >
              ↶
            </Button>
            <Button
              icon
              aria-label={t("editor.redo")}
              disabled={!editorState.canRedo}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => runHistory("redo")}
            >
              ↷
            </Button>
          </div>
          <div className={styles["format-actions"]} role="group" aria-label={t("editor.formatGroup")}>
            {PRIMARY_ACTIONS.map((action) => (
              <Button
                icon={action.command === "bullet-list" || action.command === "link"}
                key={action.command}
                aria-label={t(action.labelKey)}
                aria-pressed={editorState.activeCommands.includes(
                  action.command
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() =>
                  action.command === "link"
                    ? openLinkDialog()
                    : run(action.command)
                }
              >
                {action.text}
              </Button>
            ))}
            {!isStaticApp() && <><Button aria-label={t("editor.insertImage")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                imageAdapter.current = activeAdapter.current ?? adapters.current.values().next().value;
                if (imageAdapter.current) imageInput.current?.click();
              }}>{t("editor.insertImage")}</Button>
            <input ref={imageInput} type="file" hidden multiple
              accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
              onChange={(event) => {
                if (imageAdapter.current) uploads.current.get(imageAdapter.current)?.(Array.from(event.target.files ?? []));
                event.target.value = "";
              }} /></>}
            <details className={styles["more-actions"]}>
              <summary
                aria-label={t("editor.moreFormats")}
                title={t("editor.moreFormats")}
              >
                ⋯
              </summary>
              <div
                className={styles["more-menu"]}
                role="group"
                aria-label={t("editor.moreFormats")}
              >
                {MORE_ACTIONS.map((action) => (
                  <Button
                    key={action.command}
                    aria-pressed={editorState.activeCommands.includes(
                      action.command
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      const menu = event.currentTarget.closest("details");
                      if (menu) menu.open = false;
                      if (action.command === "link") openLinkDialog();
                      else run(action.command);
                    }}
                  >
                    <span className={styles["more-icon"]} aria-hidden="true">
                      {action.text}
                    </span>
                    <span>{t(action.labelKey)}</span>
                  </Button>
                ))}
              </div>
            </details>
          </div>
          {editorState.activeCommands.includes("table") && (
            <div
              className={styles["table-actions"]}
              role="group"
              aria-label={t("editor.tableGroup")}
            >
              {TABLE_ACTIONS.map((action) => (
                <Button
                  key={action.command}
                  icon
                  aria-label={t(action.labelKey)}
                  title={t(action.labelKey)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => run(action.command)}
                >
                  {action.text}
                </Button>
              ))}
            </div>
          )}
          {Object.values(imageStatuses).some((status) => status.uploading > 0) && <span role="status">{t("editor.imageUploading")}</span>}
          {Object.entries(imageStatuses).map(([key, status]) => status.error && <span key={key} role="alert">{status.error}</span>)}
          </>}
          <span className={`status ${props.saveState}`} aria-live="polite">
            {props.saveState === "dirty"
              ? t("editor.statusDirty")
              : props.saveState === "saving"
                ? t("editor.statusSaving")
                : props.saveState === "failure"
                  ? t("editor.statusFailure")
                  : props.saveState === "conflict"
                    ? t("editor.statusConflict")
                    : t("editor.statusClean")}
          </span>
          <Button
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((open) => !open)}
          >
            {t("editor.pageSettings")}
          </Button>
          <Button
            disabled={props.saveState === "saving"}
            onClick={props.onCancel}
          >
            {t("editor.cancel")}
          </Button>
          <Button tone="primary"
            disabled={
              !props.hasUnsavedChanges ||
              props.saveState === "saving" ||
              props.saveState === "conflict"
            }
            data-testid="document-save"
            onClick={props.onSave}
          >
            {t("editor.save")}
          </Button>
        </div>
        <Notices {...props} view={props.view} draft={props.draft} />
        {settingsOpen && (
          <div
            className={styles["page-settings-panel"]}
            role="group"
            aria-label={t("editor.pageSettings")}
          >
            <label className={styles["slug-editor"]}>
              <span>{t("editor.slugLabel")}</span>
              <input
                value={props.slug}
                maxLength={120}
                pattern="[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*"
                onChange={(event) => props.onSlugChange(event.target.value)}
              />
              <output className={styles["slug-preview"]}>
                /pages/{props.slug || props.view.page.metadata.name}/
              </output>
            </label>
            <div className={styles["file-name-field"]}>
              <label>
                <span>{t("editor.fileNameLabel")}</span>
                <span className={styles["file-name-input"]}>
                  <input
                    value={fileName}
                    onChange={(event) => {
                      setFileName(event.target.value);
                      setFileError("");
                    }}
                  />
                  <span className={styles["file-name-extension"]} aria-hidden="true">
                    .yaml
                  </span>
                </span>
              </label>
              {fileError && <p role="alert">{fileError}</p>}
              <Button
                disabled={
                  fileBusy || props.hasUnsavedChanges || !fileName.trim()
                }
                onClick={() => {
                  setFileBusy(true);
                  setFileError("");
                  void props.onRenameFile(fileName)
                    .catch((error) => {
                      setFileError(
                        errorMessage(error, t)
                      );
                    })
                    .finally(() => setFileBusy(false));
                }}
              >
                {fileBusy ? t("editor.renaming") : t("editor.renameFile")}
              </Button>
            </div>
          </div>
        )}
        {/*
          `localeDrafts`が無いのは、作成直後のように編集セッションが無い下書きである。
          その既定の面は要求言語（正本の言語）として作る。`"base"`という定数にすると、
          下の「正本の言語の面にだけ項目を出す」条件と照合されて偽になり、
          プラグインの項目がどこにも出なくなる。
        */}
        {(props.localeDrafts ?? [{
          locale: props.editLocale ?? props.view?.baseLocale ?? "base",
          title: props.title,
          blocks: props.blocks
        }]).map((localeDraft) => {
          const isActive = localeDraft.locale === (props.editLocale ?? localeDraft.locale);
          return (
            <div
              className={`page-editor-surface${props.paperWidth ? " document-paper" : ""}`}
              data-plugin-paper-width={props.paperWidth}
              id={isActive ? "locale-editor-panel" : undefined}
              role="tabpanel"
              hidden={!isActive}
              key={localeDraft.locale}
            >
              {/*
                プラグインが宣言した項目は、編集のときも同じ面に出す。
                ここに出さないと、参照では読めるのに直す場所がどこにも無くなる。
                正本の言語の面にだけ出す。属性は翻訳ごとに持つものではない。
              */}
              {isActive &&
              (!props.view?.baseLocale || localeDraft.locale === props.view.baseLocale)
                ? props.beforeBody
                : null}
              <label className={styles["title-editor"]}>
                <span className="visually-hidden">{t("editor.pageTitle")}</span>
                <input
                  value={localeDraft.title}
                  onChange={(event) => props.onLocaleTitleChange
                    ? props.onLocaleTitleChange(localeDraft.locale, event.target.value)
                    : props.onTitleChange(event.target.value)}
                />
              </label>
              {props.showBody !== false && isActive && (props.blockAssessments.some((block) => !block.supported) ||
                (currentView.page.spec.blocks?.length ?? 0) > localeDraft.blocks.length) && (
                <div className="notice" role="note">{t("editor.preservedBlocks")}</div>
              )}
              {props.showBody !== false && localeDraft.blocks.map((block, index) => {
                const assessment = isActive
                  ? props.blockAssessments.find((item) => item.id === block.id)
                  : undefined;
                if (assessment && !assessment.supported) {
                  return (
                    <section key={block.id} className={styles["locked-block"]}>
                      <p className={`${styles["locked-block-reason"]} notice`} role="note">
                        {t("editor.blockReadOnly", { reasons: assessment.reasons.join("、") })}
                      </p>
                      <div className="document-paper">
                        <ReactMarkdown urlTransform={assetUrlTransform} remarkPlugins={[remarkGfm]}>{block.content}</ReactMarkdown>
                      </div>
                    </section>
                  );
                }
                const adapterKey = `${localeDraft.locale}:${index}`;
                return (
                  <MilkdownBlockEditor
                    key={block.id}
                    label={t("editor.bodyLabel", { index: index + 1 })}
                    value={block.content}
                    onChange={(content) => props.onLocaleBlockChange
                      ? props.onLocaleBlockChange(localeDraft.locale, index, content)
                      : props.onBlockChange(index, content)}
                    onFocus={(adapter) => {
                      activeAdapter.current = adapter;
                      setEditorState(adapter.state());
                    }}
                    onUploadStatus={(uploading, error) => setImageStatuses((previous) => ({
                      ...previous, [adapterKey]: { uploading, error }
                    }))}
                    onReady={(adapter, upload) => {
                      if (adapter) {
                        adapters.current.set(adapterKey, adapter);
                        if (upload) uploads.current.set(adapter, upload);
                        if (isActive && !activeAdapter.current) activeAdapter.current = adapter;
                      } else {
                        const removed = adapters.current.get(adapterKey);
                        if (removed) uploads.current.delete(removed);
                        adapters.current.delete(adapterKey);
                        setImageStatuses((previous) => {
                          const next = { ...previous };
                          delete next[adapterKey];
                          return next;
                        });
                        if (activeAdapter.current === removed) activeAdapter.current = undefined;
                      }
                    }}
                    onStateChange={(adapter, state) => {
                      if (activeAdapter.current === adapter) setEditorState(state);
                    }}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="edit-mobile-fallback">
        <p className="notice">{t("editor.mobileUnavailable")}</p>
        <div className="document-paper" data-plugin-paper-width={props.paperWidth}>
          <DocumentView view={props.view} onNavigatePage={props.onNavigatePage} />
        </div>
      </div>
      <LinkDialog
        isOpen={linkDialog !== null}
        initialHref={linkDialog?.href ?? ""}
        isActive={linkDialog?.active ?? false}
        pages={props.pages}
        onSubmit={(href) => {
          linkAdapter.current?.setLink(href);
          closeLinkDialog();
        }}
        onInsertPageLink={(markdown) => {
          linkAdapter.current?.insertText(markdown);
          closeLinkDialog();
        }}
        onRemove={() => {
          linkAdapter.current?.unsetLink();
          closeLinkDialog();
        }}
        onCancel={closeLinkDialog}
      />
    </section>
  );
}
