import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PendingChanges } from "../plugin/pending-changes.js";
import type { DropPosition } from "react-aria-components";
import type {
  Diagnostic,
  DocumentNavigationFolder,
  DocumentNavigationNode,
  FolderSummary,
  PageSummary,
  PageView,
  RichTextBlock
} from "@vellym-internal/core";
import {
  assessPageEditing,
  buildDocumentNavigation,
  extractDocumentHeadings
} from "@vellym-internal/core";
import { useTranslation } from "react-i18next";
import {
  ApiError,
  createPluginResource,
  fetchBootstrap,
  fetchPage,
  fetchPluginView,
  runPluginCommand,
  fetchPageEdit,
  fetchPages,
  type RepositoryData,
  patchPage,
  applyStructure,
  previewStructure,
  undoStructure,
  type BootstrapData,
  type StructureApplyResult,
  type StructureUndoPlan,
  type StructurePlan
} from "../shared/api.js";
import { AdminView } from "./admin-view.js";
import { GitChanges } from "./git-changes.js";
import { fetchGitStatus, type GitStatus } from "../shared/api.js";
import { EditorWorkspace } from "../editor/editor-workspace.js";
import { resolveLocalizedText } from "@vellym/plugin-api";
import { DocumentView } from "../editor/view.js";
import {
  PluginDetailPanel,
  PluginListPage,
  PluginParentLink
} from "../plugin/plugin-area.js";
import type {
  PluginBulkChange,
  PluginViewPayload
} from "../plugin/plugin-list-view.js";
import type { PluginSpecValue } from "../shared/field-input.js";
import type {
  PluginInputValue,
  PluginOpenResourceResult,
  PluginRenderContext,
  PluginPendingResource,
  PluginSpecWrite
} from "@vellym/plugin-api";
import { FolderView } from "../editor/folder-view.js";
import { AddFromTemplateDialog, type AddMode } from "../editor/add-from-template-dialog.js";
import type { CreateTarget } from "../editor/create-dialog.js";
import { fetchInitCatalog, type InitCatalog } from "../shared/api.js";
import {
  draftCopyText,
  type SaveState
} from "../editor/save-state.js";
import { useRepositoryWatch } from "./use-repository-watch.js";
import { SetupWizard } from "../setup/setup-wizard.js";
import type { StructureAction } from "../editor/structure-dialog.js";
import { AppOverlays } from "./app-overlays.js";
import { WorkspaceShell } from "./workspace-shell.js";
import { setUiLanguage } from "../shared/i18n.js";
import { errorMessage } from "../shared/error-message.js";
import { LanguageSwitcher } from "./language-switcher.js";
import { PageLanguagePanel } from "../editor/page-language-panel.js";
import {
  createPageEditSession,
  pageEditExport,
  pageEditPatch,
  pageEditSessionDirty,
  rebasePageEditSession,
  type PageEditSession
} from "../editor/page-edit-session.js";
import { planTreeMove } from "./tree-move.js";
import { KindIconProvider } from "../shared/kind-icon.js";
import { usePluginRenderers } from "../plugin/plugin-renderers.js";
import { createRenderContext } from "../plugin/render-context.js";
import { returnViewForParent, type DetailViewOrigin } from "../plugin/return-view.js";
// 設定を読み込めない画面は初期セットアップと同じ体裁で出す
import setupStyles from "../setup/setup.module.css";
import {
  documentPagePath,
  resolveDocumentLocation,
  staticAppBasePath
} from "./routing.js";
import { Button } from "../shared/button.js";
import { UiLanguageContext } from "../shared/ui-language.js";
import { pageLanguages, uiLangAttribute } from "./page-languages.js";
import shellStyles from "./workspace-shell.module.css";

function currentDocumentLocation() {
  return resolveDocumentLocation({
    pathname: window.location.pathname,
    hash: window.location.hash,
    basePath: staticAppBasePath(),
    defaultLocale: window.__VELLYM_STATIC__?.defaultLocale
  });
}

const UNREADABLE_DOCUMENT_CODES = new Set([
  "READ_ERROR",
  "YAML_PARSE",
  "YAML_CONVERSION",
  "PAGE_SCHEMA",
  "RESOURCE_SCHEMA"
]);

/** Count files rejected before they can contribute an entry to the repository index. */
export function countUnreadableDocumentFiles(
  diagnostics: readonly Diagnostic[]
): number {
  return new Set(
    diagnostics
      .filter((item) =>
        item.severity === "error" && UNREADABLE_DOCUMENT_CODES.has(item.code)
      )
      .map((item) => item.file)
  ).size;
}

type PendingLeave =
  | { kind: "navigate"; page: string; heading?: string; historyHash?: string }
  | { kind: "folder"; folderPath: string }
  | { kind: "settings"; focusProblems?: boolean }
  | { kind: "cancel" }
  | { kind: "view"; viewId: string }
  | { kind: "reload" };

interface PendingResourceSession {
  draft: PluginPendingResource;
  relativePath: string;
  /** キャンセル時に戻る、作成コマンドを起こしたResource */
  originName?: string;
}

function richTextBlocksOf(draft: PluginPendingResource): RichTextBlock[] {
  const source = Array.isArray(draft.spec.blocks) ? draft.spec.blocks : [];
  return source.flatMap((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      (item as Record<string, unknown>).type !== "rich-text" ||
      typeof (item as Record<string, unknown>).id !== "string" ||
      typeof (item as Record<string, unknown>).content !== "string"
    ) {
      return [];
    }
    return [{ ...(item as RichTextBlock) }];
  });
}

/** 未指定のspecと未知blockを落とさず、画面で触った値だけを重ねる */
function pendingDraftForSave(
  session: PendingResourceSession,
  title: string,
  slug: string,
  blocks: readonly RichTextBlock[],
  writes: readonly PluginSpecWrite[]
): PluginPendingResource {
  const spec = structuredClone(session.draft.spec) as Record<string, unknown>;
  for (const write of writes) {
    if (!write.path.length) continue;
    let target = spec;
    for (const key of write.path.slice(0, -1)) {
      const current = target[key];
      if (!current || typeof current !== "object" || Array.isArray(current)) {
        target[key] = {};
      }
      target = target[key] as Record<string, unknown>;
    }
    const key = write.path.at(-1)!;
    if (write.value === null) delete target[key];
    else target[key] = structuredClone(write.value);
  }
  if (Array.isArray(spec.blocks)) {
    const edited = new Map(blocks.map((block) => [block.id, block.content]));
    spec.blocks = spec.blocks.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const block = item as Record<string, unknown>;
      if (block.type !== "rich-text" || typeof block.id !== "string") return item;
      const content = edited.get(block.id);
      return content === undefined ? item : { ...block, content };
    });
  }
  return {
    ...session.draft,
    title,
    ...(slug === session.draft.name && session.draft.slug === undefined
      ? {}
      : { slug }),
    spec
  };
}

function pendingPageView(
  session: PendingResourceSession,
  locale: string
): PageView {
  return {
    page: {
      apiVersion: "vellym.tasclub.com/v1",
      kind: session.draft.kind,
      metadata: {
        name: session.draft.name,
        title: session.draft.title,
        ...(session.draft.slug === undefined ? {} : { slug: session.draft.slug }),
        ...(session.draft.labels === undefined ? {} : { labels: { ...session.draft.labels } }),
        ...(session.draft.annotations === undefined
          ? {}
          : { annotations: { ...session.draft.annotations } })
      },
      spec: structuredClone(session.draft.spec)
    } as PageView["page"],
    knownBlocks: richTextBlocksOf(session.draft),
    relativePath: session.relativePath,
    // 空文字は「保存済みhash」ではなく、未作成セッション内だけの番兵である。
    hash: "",
    readOnly: false,
    readOnlyReasons: [],
    locale,
    requestedLocale: locale,
    baseLocale: locale,
    availableLocales: [locale],
    editableLocales: [locale],
    isBaseLocale: true
  };
}

function parentPath(relativePath: string): string {
  const parts = relativePath.replaceAll("\\", "/").split("/");
  parts.pop();
  return parts.join("/");
}

function basename(relativePath: string): string {
  return relativePath.replaceAll("\\", "/").split("/").at(-1) ?? relativePath;
}

/**
 * 選んだ資源へ同じ値をまとめて書く。**1件ずつ通常の保存経路を通す。**
 *
 * まとめて書く専用の経路を作らない。非破壊往復、realpath境界、hash競合検出が
 * そのまま効く。競合したものだけが失敗し、残りは保存される。
 *
 * 失敗した名前を返す。全体を取り消さない。ファイルを正本とする以上、
 * 部分的に進んだ状態は異常ではなく、そのまま見せて直せるようにする。
 */
async function applyBulkChange(change: PluginBulkChange): Promise<string[]> {
  const failed: string[] = [];
  for (const name of change.names) {
    try {
      // 最新のhashを取ってから書く。一覧の索引行はhashを持たない。
      const edit = await fetchPageEdit(name);
      await patchPage(name, {
        baseHash: edit.data.hash,
        specValues: [{ path: [...change.path], value: change.value }]
      });
    } catch {
      failed.push(name);
    }
  }
  return failed;
}

/** 選んだ資源を`_archive/`へ移す。削除はしない。こちらも1件ずつ行う */
async function applyBulkArchive(names: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const pageId of names) {
    try {
      const plan = await previewStructure({ type: "archive-page", pageId });
      await applyStructure(plan.data);
    } catch {
      failed.push(pageId);
    }
  }
  return failed;
}

export function App() {
  const { t } = useTranslation();
  const bootstrapLanguage =
    typeof navigator !== "undefined" && /^en(?:-|$)/i.test(navigator.language)
      ? "en"
      : "ja";
  const [bootstrap, setBootstrap] = useState<BootstrapData>();
  const [bootstrapDiagnostics, setBootstrapDiagnostics] = useState<Diagnostic[]>([]);
  const [bootstrapError, setBootstrapError] = useState("");
  const [pages, setPages] = useState<PageSummary[]>([]);
  const [folders, setFolders] = useState<FolderSummary[]>([]);
  const [unknownKinds, setUnknownKinds] = useState<NonNullable<RepositoryData["unknownKinds"]>>([]);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [selected, setSelected] = useState<string>();
  const [selectedFolder, setSelectedFolder] = useState<string>();
  const [templateAdd, setTemplateAdd] = useState<{ mode: AddMode; catalog: InitCatalog; folder: string; chooseParent?: boolean }>();
  const [createDialog, setCreateDialog] = useState<{ target: CreateTarget; folder: string; catalog: InitCatalog }>();
  /** The template catalog, read once for the create menu (its plugin groups) and dialogs. */
  const [localizedCreateCatalog, setLocalizedCreateCatalog] = useState<{ language: string; catalog: InitCatalog }>();
  const createCatalog = localizedCreateCatalog && localizedCreateCatalog.language === bootstrap?.project.uiLocale ? localizedCreateCatalog.catalog : undefined;

  async function openCreateDialog(target: CreateTarget, folder: string) {
    try {
      const entries = createCatalog ?? (await fetchInitCatalog(bootstrap?.project.uiLocale === "ja" ? "ja" : "en")).data;
      setCreateDialog({ target, folder, catalog: entries });
    } catch (cause) { setMessage(errorMessage(cause, t)); }
  }
  const [area, setArea] = useState<"documents" | "changes" | "settings">("documents");
  const [gitStatus, setGitStatus] = useState<GitStatus>({ available: false });
  const [changePath, setChangePath] = useState<string>();
  async function refreshGit() {
    try {
      const { data } = await fetchGitStatus();
      // Optional capability: an old/incompatible response must not take down the workspace.
      if (data.available && (!Array.isArray(data.files) || typeof data.ahead !== "number" || typeof data.upstream !== "string")) return;
      setGitStatus(data);
    } catch { /* Git is optional. */ }
  }
  useEffect(() => {
    if (bootstrap?.state !== "ready" || !bootstrap.capabilities.live) return;
    void refreshGit();
    const timer = window.setInterval(() => void refreshGit(), 5000);
    return () => window.clearInterval(timer);
  }, [bootstrap?.state, bootstrap?.capabilities.live, area]);
  useEffect(() => {
    if (bootstrap?.state !== "ready" || !bootstrap.capabilities.live || !bootstrap.capabilities.structure) return;
    const controller = new AbortController();
    const language = bootstrap.project.uiLocale === "ja" ? "ja" : "en";
    void fetchInitCatalog(language, controller.signal)
      .then(result => { if (!controller.signal.aborted) setLocalizedCreateCatalog({ language, catalog: result.data }); })
      .catch(() => { /* The menu still offers commands; opening a dialog reports the failure. */ });
    return () => controller.abort();
  }, [bootstrap?.state, bootstrap?.capabilities.live, bootstrap?.capabilities.structure, bootstrap?.project.uiLocale]);
  const [focusProblems, setFocusProblems] = useState(false);
  const [view, setView] = useState<PageView>();
  // プラグインが登録したビュー。開いたリソースのkindに対応するものがあれば、
  // 本文の代わりにこれを描く。無ければ通常の文書表示のままにする。
  const [pluginView, setPluginView] = useState<PluginViewPayload>();
  // 未作成Resourceは正本にもrepository一覧にも入れず、このセッションだけで持つ。
  const [pendingResource, setPendingResource] = useState<PendingResourceSession>();
  // 「完了を含める」は個人設定であり、正本にも絞り込み条件にも書き戻さない。
  const [showAllRows, setShowAllRows] = useState(false);
  // 次に開くリソースと、そこで開くビュー。対象が一致したときだけ使い、
  // 一度使ったら既定へ戻す。作成直後に設定画面を開くために使う。
  const pendingViewRef = useRef<{ name: string; viewId: string } | undefined>(undefined);
  // Detailの親へ戻るときだけ復元する。pendingViewRefは別資源へ移ると消えるため別に持つ。
  const detailOriginRef = useRef<DetailViewOrigin | undefined>(undefined);
  /** Where the open page was opened from inside the app (a workspace view's "back" returns there). */
  const openedFromRef = useRef<{ page: string } | { folder: string } | undefined>(undefined);
  /**
   * 読み込みの通し番号。**古い応答で新しい表示を上書きしない。**
   *
   * ビューの切替は「切替先を控えてから読み直す」ため、直前に走っていた読み込みが
   * あとから返ると、切替前のビュー（一覧）で上書きされ、設定画面へ入った直後に
   * 戻される。
   */
  const loadSeqRef = useRef(0);
  /**
   * プラグインが宣言した項目の編集中の値。タイトル・本文と一緒に1回で保存する。
   *
   * **stateで持つ。** refに置くと未保存判定から見えなくなり、保存状態の
   * 巻き戻しと往復して更新が止まらなくなる。
   */
  const [specChanges, setSpecChanges] = useState<
    Array<{ path: string[]; value: PluginSpecValue }>
  >([]);
  // ツリーから起こしたプラグインのコマンド。入力を尋ねてから実行する。
  const [pluginCommand, setPluginCommand] = useState<{
    commandId: string;
    pluginId: string;
    parentPath: string;
  }>();
  const [editSession, setEditSession] = useState<PageEditSession>();
  const [requestedLocale, setRequestedLocale] = useState<string | undefined>(
    () => currentDocumentLocation().locale
  );
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [blocks, setBlocks] = useState<RichTextBlock[]>([]);
  const [editing, setEditing] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [message, setMessage] = useState("");
  // A failed page load, shown where the page would be (no view to carry `message`).
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [savedAt, setSavedAt] = useState<number>();
  const [copyMessage, setCopyMessage] = useState("");
  const [conflictView, setConflictView] = useState<PageView>();
  const [pendingLeave, setPendingLeave] = useState<PendingLeave>();
  const [pendingCreatedPageEdit, setPendingCreatedPageEdit] = useState<string>();
  const [focusCreatedPageBody, setFocusCreatedPageBody] = useState(false);
  const [editorFocusRequest, setEditorFocusRequest] = useState(0);
  /**
   * プラグインのブラウザ側エントリ。読み込みに失敗しても**SPAは起動したまま**
   * にする。宣言で描ける画面はそのまま出る。
   */
  const pluginRenderers = usePluginRenderers(
    bootstrap?.plugins?.browserEntries,
    bootstrap?.plugins?.hostVersion ?? ""
  );
  // 空状態のCTAから最初のPageを作るためのダイアログ制御。
  const [createAction, setCreateAction] = useState<StructureAction>();
  const [structureUndo, setStructureUndo] = useState<{
    plan: StructureUndoPlan;
    message: string;
    folderMove?: { from: string; to: string };
  }>();
  const [pendingLocation, setPendingLocation] = useState<{
    page: string;
    heading?: string;
  } | undefined>(() => {
    const location = currentDocumentLocation();
    return location.page
      ? { page: location.page, heading: location.heading }
      : undefined;
  });
  const viewRef = useRef(view);
  viewRef.current = view;
  const legacyUnsavedChanges = Boolean(
    view &&
    (title !== view.page.metadata.title ||
      slug !== (view.page.metadata.slug ?? view.page.metadata.name) ||
      blocks.length !== view.knownBlocks.length ||
      blocks.some((block, index) => {
        const original = view.knownBlocks[index];
        return !original ||
          block.id !== original.id ||
          block.content !== original.content;
      }))
  );
  const pluginPending = useMemo(() => new PendingChanges(),
    [pluginView?.pluginId, pluginView?.viewId, view?.page.metadata.name, area === "settings", selectedFolder !== undefined]);
  useEffect(() => () => pluginPending.dispose(), [pluginPending]);
  const pluginDirty = useSyncExternalStore(pluginPending.subscribe, pluginPending.getSnapshot);
  const hostUnsavedChanges =
    // プラグインの項目もページの未保存に含める。ここから漏れると、
    // 保存状態が「未保存」と「保存済み」の間で往復する。
    Boolean(pendingResource) ||
    specChanges.length > 0 ||
    (editSession ? pageEditSessionDirty(editSession) : legacyUnsavedChanges);
  const hasUnsavedChanges = hostUnsavedChanges || pluginDirty;

  useEffect(() => {
    if (!focusProblems || area !== "settings") return;
    const heading = document.getElementById("problems-title");
    heading?.scrollIntoView({ block: "start" });
    heading?.focus({ preventScroll: true });
    setFocusProblems(false);
  }, [area, focusProblems]);

  async function loadBootstrap(signal?: AbortSignal) {
    try {
      const routeLocale = currentDocumentLocation().locale;
      const result = await fetchBootstrap(signal, routeLocale);
      setBootstrap(result.data);
      setRequestedLocale(result.data.project.requestedLocale);
      setBootstrapDiagnostics(result.diagnostics);
      setBootstrapError("");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setBootstrapError(errorMessage(error, t));
    }
  }

  async function loadList(signal?: AbortSignal) {
    try {
      const locale = requestedLocale ?? bootstrap?.project.requestedLocale;
      const result = await fetchPages(signal, locale);
      setPages(result.data.pages);
      setFolders(result.data.folders);
      setUnknownKinds(result.data.unknownKinds ?? []);
      setDiagnostics(result.diagnostics);
      const location = currentDocumentLocation();
      const requestedPage = result.data.pages.find(
        (page) => page.slug === location.page || page.name === location.page
      );
      const welcomePage = result.data.pages.find((page) => page.name === "welcome");
      const initialPage = requestedPage ?? welcomePage ?? result.data.pages[0];
      const initial = requestedPage?.name ?? location.page ?? initialPage?.name;
      if (!location.page && !selected && initialPage) {
        window.history.replaceState(
          null,
          "",
          documentPagePath(
            locale ?? result.data.defaultLocale,
            initialPage.slug ?? initialPage.name
          )
        );
      }
      if (initial && location.page && initial !== selected) {
        setPendingLocation({ page: initial, heading: location.heading });
      }
      setSelected((current) => {
        if (current) return current;
        return initial;
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setMessage(errorMessage(error, t));
    }
  }

  function applyView(next: PageView) {
    setPendingResource(undefined);
    setView(next);
    setSelected(next.page.metadata.name);
    setTitle(next.page.metadata.title);
    setSlug(next.page.metadata.slug ?? next.page.metadata.name);
    setBlocks(next.knownBlocks.map((block) => ({ ...block })));
    setSaveState("saved");
    setExternalChange(false);
    setMessage("");
    setSaveError("");
    setCopyMessage("");
    setConflictView(undefined);
    setEditing(false);
    setFocusCreatedPageBody(false);
    setEditSession(undefined);
    setSpecChanges([]);
  }

  async function loadPage(name: string, discard = false, signal?: AbortSignal) {
    if (hostUnsavedChanges && !discard) {
      setExternalChange(true);
      return;
    }
    const seq = ++loadSeqRef.current;
    try {
      const next = (await fetchPage(
        name,
        signal,
        requestedLocale ?? bootstrap?.project.requestedLocale ?? "ja"
      )).data;
      // プラグインのビューは内容が同じでも切り替わりうる（一覧と設定など）。
      // 同一内容の早期returnより先に解決する。
      // 同じリソースを続けて読み込むことがあるため、使っても消さない。
      // 別のリソースへ移ったときに捨てる。
      if (pendingViewRef.current && pendingViewRef.current.name !== name) {
        pendingViewRef.current = undefined;
      }
      const pending = pendingViewRef.current?.viewId;
      const nextPluginView = await fetchPluginView(
        name,
        signal,
        requestedLocale ?? bootstrap?.project.requestedLocale ?? "ja",
        pending
      );
      // 自分より新しい読み込みが始まっていれば、この応答は捨てる。
      if (seq !== loadSeqRef.current) return;
      setLoadError("");
      setPluginView(nextPluginView);
      if (
        viewRef.current?.hash === next.hash &&
        viewRef.current.relativePath === next.relativePath
      ) {
        setExternalChange(false);
        startPendingCreatedPageEdit(name);
        return;
      }
      applyView(next);
      startPendingCreatedPageEdit(name);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setMessage(errorMessage(error, t));
      if (seq === loadSeqRef.current) setLoadError(errorMessage(error, t));
    }
  }

  function startPendingCreatedPageEdit(name: string) {
    if (pendingCreatedPageEdit !== name) return;
    setPendingCreatedPageEdit(undefined);
    if (bootstrap?.capabilities.editing) {
      void startMultilingualEdit(name, true);
    }
  }

  useEffect(() => {
    if (!focusCreatedPageBody) return;
    if (!editing) {
      setFocusCreatedPageBody(false);
      return;
    }

    const focusBody = () => {
      const body = document.querySelector<HTMLElement>(
        ".edit-workspace .block-editor [contenteditable='true']"
      );
      if (!body) return false;
      body.focus();
      setFocusCreatedPageBody(false);
      return true;
    };
    if (focusBody()) return;

    const observer = new MutationObserver(() => {
      if (focusBody()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [editing, focusCreatedPageBody]);

  useEffect(() => {
    const controller = new AbortController();
    const route = currentDocumentLocation();
    if (!route.legacy && route.locale && route.page) {
      const canonical = documentPagePath(route.locale, route.page, route.heading);
      if (`${window.location.pathname}${window.location.hash}` !== canonical) {
        // Document subviews (such as ?history) are independent of path normalization.
        const canonicalUrl = new URL(canonical, window.location.href);
        canonicalUrl.search = window.location.search;
        window.history.replaceState(null, "", canonicalUrl);
      }
    }
    void loadBootstrap(controller.signal);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (bootstrap?.state !== "ready") return;
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => controller.abort();
  }, [bootstrap?.state, requestedLocale]);

  useEffect(() => {
    if (bootstrap?.state === "ready") setUiLanguage(bootstrap.project.language);
  }, [bootstrap?.state === "ready" ? bootstrap.project.language : undefined]);

  useEffect(() => {
    if (bootstrap?.state !== "ready") return;
    if (!selected) return;
    if (pendingResource?.draft.name === selected) return;
    const controller = new AbortController();
    void loadPage(selected, true, controller.signal);
    return () => controller.abort();
  }, [selected, requestedLocale, pendingResource?.draft.name]);

  useEffect(() => {
    function restoreLocation() {
      const location = currentDocumentLocation();
      const nextLocale = location.locale ?? bootstrap?.project.defaultLocale;
      const targetPage = pages.find(
        (page) => page.slug === location.page || page.name === location.page
      );
      if (!location.page) return;
      const targetName = targetPage?.name ?? location.page;
      if (
        hasUnsavedChanges &&
        selected &&
        (targetName !== selected || nextLocale !== requestedLocale)
      ) {
        const currentSlug =
          pages.find((page) => page.name === selected)?.slug ?? selected;
        window.history.replaceState(
          null,
          "",
          documentPagePath(
            requestedLocale ?? bootstrap?.project.defaultLocale ?? "ja",
            currentSlug
          )
        );
        setPendingLeave({
          kind: "navigate",
          page: targetName,
          heading: location.heading
        });
        return;
      }
      if (nextLocale && nextLocale !== requestedLocale) {
        setRequestedLocale(nextLocale);
      }
      setPendingLocation({ page: targetName, heading: location.heading });
      setSelected(targetName);
    }
    // 本文中の見出しアンカー（`[..](#heading)`）はクリック時にlocation.hashを
    // 書き換えるだけで、履歴操作のpopstateは発火しない。hashchangeも購読して、
    // ハッシュリンクで遷移できるようにする。
    window.addEventListener("popstate", restoreLocation);
    window.addEventListener("hashchange", restoreLocation);
    return () => {
      window.removeEventListener("popstate", restoreLocation);
      window.removeEventListener("hashchange", restoreLocation);
    };
  }, [
    bootstrap?.project.defaultLocale,
    hasUnsavedChanges,
    pages,
    requestedLocale,
    selected
  ]);

  useEffect(() => {
    function protectBrowserLeave(event: BeforeUnloadEvent) {
      if (!hostUnsavedChanges && !pluginPending.hasChanges()) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protectBrowserLeave);
    return () => window.removeEventListener("beforeunload", protectBrowserLeave);
  }, [hostUnsavedChanges, pluginPending]);

  useEffect(() => {
    if (!editing) return;
    if (!hasUnsavedChanges && saveState === "dirty") {
      setSaveState("saved");
    } else if (
      hasUnsavedChanges &&
      (saveState === "saved" || saveState === "success")
    ) {
      setSaveState("dirty");
    }
  }, [editing, hasUnsavedChanges, saveState]);

  useEffect(() => {
    if (saveState !== "success") return;
    const timer = window.setTimeout(() => setSaveState("saved"), 5000);
    return () => window.clearTimeout(timer);
  }, [saveState]);

  const {
    connection: watchConnection,
    message: watchMessage,
    externalChange,
    setExternalChange
  } = useRepositoryWatch({
    live: bootstrap?.state === "ready" && Boolean(bootstrap.capabilities.live),
    onConfigChange: () => void loadBootstrap(),
    onChange: () => {
      void loadList();
      if (!selected) return;
      // Plugin guards protect user navigation, not repository refreshes. The plugin
      // still receives external hashes and applies its own conflict/reload policy.
      if (hostUnsavedChanges) {
        setExternalChange(true);
      } else {
        void loadPage(selected, true);
      }
    },
    reconnectedMessage: t("app.watchReconnected")
  });

  useEffect(() => {
    if (!structureUndo) return;
    const timer = window.setTimeout(() => setStructureUndo(undefined), 8000);
    return () => window.clearTimeout(timer);
  }, [structureUndo]);

  const draft = useMemo<PageView | undefined>(() => {
    if (!view) return undefined;
    return {
      ...view,
      page: {
        ...view.page,
        metadata: { ...view.page.metadata, title, slug }
      },
      knownBlocks: blocks
    };
  }, [view, title, slug, blocks]);
  /**
   * 必須なのに空の項目。**画面からの保存だけを止める判断に使う。**
   *
   * 子からの通知ではなく、開いている宣言と現在値から数える。通知に頼ると、
   * 一度も入力せずに保存したときに空を見落とす。
   */
  /*
   * **早期returnより前に置く。** `app.tsx`は`bootstrap`が未取得のとき、
   * セットアップのとき、設定が読めないときに早くreturnする。その後ろへ
   * hookを置くと、描画のたびに呼ばれるhookの数が変わってReactが壊れる
   * （error #310）。実際にそれを踏んだ。
   */
  /**
   * rendererへ渡す文脈。**保存はCoreの経路を通す。**
   *
   * 保存後は読み直す。`applyView`が保存状態とメッセージを消すため、
   * 結果の表示は読み直しのあとで行う。
   */
  const pluginOpenResourceRef = useRef<(name: string) => Promise<PluginOpenResourceResult>>(
    async () => ({ ok: false, reason: "unavailable", message: t("app.resourceOpenUnavailable") })
  );
  const pluginRunCommandRef = useRef<NonNullable<PluginRenderContext["runCommand"]>>(
    async () => ({ ok: false, reason: "error", message: t("app.commandUnavailable") })
  );
  pluginRunCommandRef.current = async (id, input) => {
    if (!pluginView || !view || !bootstrap || !bootstrap.capabilities.editing) {
      return { ok: false, reason: "error", message: t("app.commandCreateUnavailable") };
    }
    if (!pluginView.commands.some((command) => command.id === id)) {
      return { ok: false, reason: "error", message: t("app.commandNotDeclared") };
    }
    try {
      const created = await runPluginCommand(id, {
        pluginId: pluginView.pluginId,
        target: view.page.metadata.name,
        input: { ...input },
        locale: requestedLocale ?? bootstrap.project.requestedLocale
      });
      openPendingResource(created, view.page.metadata.name);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: "error", message: errorMessage(error, t) };
    }
  };
  pluginOpenResourceRef.current = async (name) => {
    if (!name.trim()) {
      return {
        ok: false,
        reason: "not-found",
        message: t("app.resourceNotFound", { name })
      };
    }
    try {
      // `pages` is the document-tree projection and intentionally omits plugin resources
      // such as Ticket. Resolve by metadata.name through the resource API instead.
      await fetchPage(name, undefined, requestedLocale ?? bootstrap?.project.requestedLocale ?? "ja");
      if (pluginView?.descriptor.type === "list" && view) {
        detailOriginRef.current = {
          detailName: name,
          hostName: view.page.metadata.name,
          viewId: pluginView.viewId
        };
      }
      navigate(name);
      return { ok: true };
    } catch (error) {
      const notFound = error instanceof ApiError && error.status === 404;
      return {
        ok: false,
        reason: notFound ? "not-found" : "unavailable",
        message: notFound
          ? t("app.resourceNotFound", { name })
          : errorMessage(error, t)
      };
    }
  };
  const pluginRenderContext = useMemo(() => {
    if (!pluginView || !view || !bootstrap) return undefined;
    return createRenderContext({
      payload: pluginView,
      // プラグインの画面の文字列は**UI言語**で選ぶ。`view.locale`は文書の
      // 要求言語なので、`/en/`のページでUIを日本語にしているときに日本語が
      // 残る（逆に`/ja/`でUIを英語にすると日本語が残った）。
      locale: bootstrap.project.uiLocale,
      projectRoot: bootstrap.project.projectRoot,
      targetKind: view.page.kind,
      targetName: view.page.metadata.name,
      targetTitle: view.page.metadata.title,
      targetPath: view.relativePath,
      onOpenResource: (name) => pluginOpenResourceRef.current(name),
      onRunCommand: (id, input) => pluginRunCommandRef.current(id, input),
      registerPendingChanges: pluginPending.register,
      ...(pendingResource
        ? {
            saveDraft: async (writes: readonly PluginSpecWrite[]) => {
              const draft = pendingDraftForSave(
                pendingResource,
                title,
                slug,
                blocks,
                writes
              );
              await createPluginResource(draft);
            }
          }
        : {}),
      onSaved: async () => {
        if (!pluginPending.isActive || viewRef.current?.page.metadata.name !== view.page.metadata.name) return;
        if (pendingResource) {
          setPendingResource(undefined);
          setSpecChanges([]);
          await loadList();
        }
        await loadPage(view.page.metadata.name, true);
        setSavedAt(Date.now());
        setSaveState("success");
      },
      describeError: (error) => errorMessage(error, t)
    });
    // 読み直しの関数は毎回作り直されるため、依存に含めない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluginView, view, bootstrap, pendingResource, title, slug, blocks, t, pluginPending]);

  const missingRequired = useMemo(() => {
    const descriptor = pluginView?.descriptor;
    if (!descriptor || descriptor.type !== "detail") return [];
    const pending = new Map(
      specChanges.map((change) => [change.path.join("\u0000"), change.value])
    );
    const empty = (value: unknown) =>
      value === undefined ||
      value === null ||
      value === "" ||
      (Array.isArray(value) && value.length === 0);
    return descriptor.fields
      .filter((field) => field.required === true)
      .filter((field) => {
        const key = field.path.join("\u0000");
        const valueKey =
          "valueKey" in field && field.valueKey ? field.valueKey : field.id;
        return empty(
          pending.has(key) ? pending.get(key) : pluginView?.target?.values[valueKey]
        );
      })
      .map((field) => field.id);
  }, [pluginView, specChanges]);

  /**
   * プラグインが宣言した詳細を編集できるか。
   *
   * 本文ブロックの有無で決めない。チケットは属性とタイトルが本体であり、
   * 本文はその下に付くものである。定義そのものの編集（`body: "none"`）は
   * 自分の画面で保存するため、ここには含めない。
   */
  const pluginDetailEditable =
    pluginView?.descriptor.type === "detail" && pluginView.descriptor.body !== "none";
  const editAssessment = useMemo(
    () =>
      view
        ? assessPageEditing(editing && draft ? draft : view)
        : { supported: false, reasons: [], blocks: [] },
    [draft, editing, view]
  );
  const navigation = useMemo(
    () => buildDocumentNavigation(pages, new Map(), folders),
    [folders, pages]
  );
  const headings = useMemo(
    () => extractDocumentHeadings((editing ? draft : view)?.knownBlocks ?? []),
    [draft?.knownBlocks, editing, view?.knownBlocks]
  );
  const selectedFolderNode = useMemo(() => {
    const visit = (
      nodes: DocumentNavigationNode[]
    ): DocumentNavigationFolder | undefined => {
      for (const node of nodes) {
        if (node.kind !== "folder") continue;
        if (node.path === selectedFolder) return node;
        const nested = visit(node.children);
        if (nested) return nested;
      }
      return undefined;
    };
    if (selectedFolder === "") {
      return {
        kind: "folder" as const,
        name: "",
        title: t("nav.allDocuments"),
        path: "",
        children: navigation.tree
      };
    }
    return selectedFolder !== undefined ? visit(navigation.tree) : undefined;
  }, [navigation.tree, selectedFolder]);

  useEffect(() => {
    document.title =
      area === "settings"
        ? t("app.titleSettings")
        : selectedFolderNode
          ? `${selectedFolderNode.title} — Vellym`
          : view
            ? `${view.page.metadata.title} — Vellym`
            : "Vellym";
  }, [area, selectedFolderNode, view]);

  // `<html lang>` is the document language; the UI chrome carries the UI language
  // (UiLanguageContext) when it differs. Setup and config screens are all UI.
  const languages = pageLanguages(bootstrap?.project, view?.locale);
  const uiLang = bootstrap?.state === "ready" ? uiLangAttribute(languages) : undefined;
  useEffect(() => {
    document.documentElement.lang = bootstrap?.state === "ready" ? languages.document : languages.ui;
    document.documentElement.dir = "ltr";
  }, [bootstrap?.state, languages.document, languages.ui]);

  useEffect(() => {
    if (!view || pendingLocation?.page !== view.page.metadata.name) return;
    const headingId = pendingLocation.heading;
    setPendingLocation(undefined);
    if (!headingId) {
      const content = document.getElementById("document-content");
      // 前後ナビゲーションで前ページのスクロール位置を引き継がず、新しい文書の
      // 先頭に着地するようスクロール位置をリセットする。
      content?.scrollTo({ top: 0 });
      content?.focus();
      return;
    }
    window.requestAnimationFrame(() => {
      const target = document.getElementById(headingId);
      target?.scrollIntoView({ block: "start" });
      target?.focus({ preventScroll: true });
    });
  }, [view, pendingLocation]);

  function commitNavigation(name: string, heading?: string) {
    if (name !== selected || selectedFolder !== undefined) {
      openedFromRef.current = selectedFolder !== undefined ? { folder: selectedFolder } : selected ? { page: selected } : undefined;
    }
    const route = pages.find((page) => page.name === name)?.slug ?? name;
    window.history.pushState(
      null,
      "",
      documentPagePath(
        requestedLocale ?? bootstrap?.project.defaultLocale ?? "ja",
        route,
        heading
      )
    );
    setPendingLocation({ page: name, heading });
    setSelected(name);
    setSelectedFolder(undefined);
    setArea("documents");
  }

  function openPendingResource(
    created: Awaited<ReturnType<typeof runPluginCommand>>,
    originName?: string
  ) {
    // A workspace view's Back returns to where the resource was created from.
    openedFromRef.current = selectedFolder !== undefined ? { folder: selectedFolder } : selected ? { page: selected } : undefined;
    const session: PendingResourceSession = {
      draft: created.draft,
      relativePath: created.relativePath,
      ...(originName ? { originName } : {})
    };
    const locale = requestedLocale ?? bootstrap?.project.defaultLocale ?? "ja";
    const next = pendingPageView(session, locale);
    setPendingResource(session);
    setView(next);
    setPluginView(created.pluginView);
    setSelected(created.name);
    setSelectedFolder(undefined);
    setArea("documents");
    setTitle(created.draft.title);
    setSlug(created.draft.slug ?? created.draft.name);
    setBlocks(next.knownBlocks.map((block) => ({ ...block })));
    setEditSession(undefined);
    setSpecChanges([]);
    setEditing(true);
    setSaveState("dirty");
    setSaveError("");
    setMessage("");
    window.history.pushState(
      null,
      "",
      documentPagePath(locale, created.draft.slug ?? created.name)
    );
  }

  function navigate(name: string, heading?: string) {
    if (hasUnsavedChanges && selected !== name) {
      setPendingLeave({ kind: "navigate", page: name, heading });
      return;
    }
    commitNavigation(name, heading);
  }

  function navigateHistory(name: string, hash: string) {
    commitNavigation(name);
    const url = new URL(window.location.href); url.searchParams.set("history", ""); url.searchParams.set("commit", hash);
    window.history.replaceState(null, "", url); window.dispatchEvent(new PopStateEvent("popstate"));
  }

  function acceptStructureResult(
    plan: StructurePlan,
    result: StructureApplyResult
  ) {
    setPages(result.pages);
    setFolders(result.folders);
    const folderMove =
      plan.input.type === "move-folder"
        ? {
            from: plan.input.folderPath,
            to: [plan.input.destinationPath, basename(plan.input.folderPath)]
              .filter(Boolean)
              .join("/")
          }
        : undefined;
    if (folderMove) {
      setSelectedFolder((current) => {
        if (
          current === undefined ||
          (current !== folderMove.from &&
            !current.startsWith(`${folderMove.from}/`))
        ) {
          return current;
        }
        return `${folderMove.to}${current.slice(folderMove.from.length)}`;
      });
    }
    if (result.undoPlan) {
      setStructureUndo({
        plan: result.undoPlan,
        message:
          plan.input.type === "reorder"
            ? t("app.reorderApplied")
            : t("app.moveApplied"),
        folderMove
      });
    }
    const created =
      plan.input.type === "create-page" ? plan.input.pageId : undefined;
    if (created) {
      setPendingCreatedPageEdit(
        bootstrap?.capabilities.editing ? created : undefined
      );
      commitNavigation(created);
      return;
    }
    if (selected && result.pages.some((page) => page.name === selected)) {
      void loadPage(selected, true);
      return;
    }
    const fallback = result.pages[0]?.name;
    if (fallback) {
      window.history.replaceState(
        null,
        "",
        documentPagePath(
          requestedLocale ?? bootstrap?.project.defaultLocale ?? "ja",
          result.pages.find((page) => page.name === fallback)?.slug ?? fallback
        )
      );
      setPendingLocation({ page: fallback });
      setSelected(fallback);
    } else {
      setSelected(undefined);
      setView(undefined);
    }
  }

  async function moveTreeItem(
    sourceKey: string,
    targetKey: string,
    position: DropPosition
  ) {
    const input = planTreeMove({
      sourceKey,
      targetKey,
      position,
      pages,
      folders,
      navigation
    });
    if (!input) return;
    try {
      const plan = (await previewStructure(input)).data;
      if (!plan.executable) {
        setMessage(plan.conflict ?? t("app.structureChangeFailed"));
        return;
      }
      const result = (await applyStructure(plan)).data;
      acceptStructureResult(plan, result);
      setMessage(t("app.structureSaved"));
    } catch (error) {
      setMessage(errorMessage(error, t));
    }
  }

  function leaveTo(action: PendingLeave) {
    if (!view) return;
    if (action.kind === "navigate") {
      if (action.historyHash) navigateHistory(action.page, action.historyHash);
      else commitNavigation(action.page, action.heading);
    } else if (action.kind === "folder") {
      setSelectedFolder(action.folderPath);
      setArea("documents");
    } else if (action.kind === "settings") {
      setSelectedFolder(undefined);
      setArea("settings");
      if (action.focusProblems) setFocusProblems(true);
    } else if (action.kind === "view") {
      pendingViewRef.current = { name: view.page.metadata.name, viewId: action.viewId };
      void loadPage(view.page.metadata.name, true);
    } else if (action.kind === "reload") {
      void loadPage(view.page.metadata.name, true);
    }
  }

  function discardAndLeave() {
    const action = pendingLeave;
    setPendingLeave(undefined);
    if (!action || !view) return;
    pluginPending.discard();
    if (pendingResource) {
      const originName = pendingResource.originName;
      setPendingResource(undefined);
      setSpecChanges([]);
      setEditing(false);
      if ((action.kind === "cancel" || action.kind === "reload") && originName) {
        commitNavigation(originName);
        return;
      }
      if (action.kind === "cancel" || action.kind === "reload") {
        const fallback = pages[0]?.name;
        if (fallback) commitNavigation(fallback);
        return;
      }
      leaveTo(action);
      return;
    }
    applyView(view);
    leaveTo(action);
  }

  // 未保存離脱ダイアログの「保存して移動」。保存に成功したときだけ移動し、
  // 失敗（競合・エラー）ならとどまってダイアログを閉じない。
  async function saveAndLeave() {
    const action = pendingLeave;
    if (!action) return;
    if (!await pluginPending.save()) return;
    const saved = !hostUnsavedChanges || await save();
    if (!saved) return;
    setPendingLeave(undefined);
    leaveTo(action);
  }

  function markDirty() {
    setSaveState("dirty");
    setSaveError("");
    setCopyMessage("");
  }

  /**
   * 編集を始める。
   *
   * 対象を引数で受け取れるようにしてある。読み込み直後に呼ぶ側は、`view`のstateが
   * まだこの関数が閉じ込めた**前の**ページを指しうるためである。
   */
  async function startMultilingualEdit(target?: string, focusBody = false) {
    const pageId = target ?? view?.page.metadata.name;
    if (!pageId) return;
    setSaveError("");
    try {
      const edit = (await fetchPageEdit(pageId)).data;
      if (edit.readOnly) {
        setSaveError(edit.readOnlyReasons.join("、"));
        return;
      }
      const session = createPageEditSession(edit, activeLocale);
      const active = session.locales.find(
        ({ locale }) => locale === session.activeLocale
      )!;
      setEditSession(session);
      setTitle(active.title);
      setSlug(session.slug);
      setBlocks(active.blocks.map((block) => ({ ...block })));
      if (focusBody) setFocusCreatedPageBody(true);
      setEditing(true);
      setSaveState("saved");
    } catch (error) {
      setSaveError(errorMessage(error, t));
    }
  }

  function updateActiveLocale(
    change: (draft: PageEditSession["locales"][number]) =>
      PageEditSession["locales"][number]
  ) {
    setEditSession((current) => current ? {
      ...current,
      locales: current.locales.map((draft) =>
        draft.locale === current.activeLocale ? change(draft) : draft
      )
    } : current);
    markDirty();
  }

  async function save(): Promise<boolean> {
    if (!view || view.readOnly) return false;
    // **画面から必須を空のまま登録・保存させない。** 止めるのはこの操作だけである。
    // 開くこと、編集画面に入ること、やめること、YAMLを直接直すことは妨げない。
    // `validate`と`build`も止めない（警告のまま）。
    if (editing && missingRequired.length) {
      setSaveState("dirty");
      setSaveError(t("plugin.requiredEmpty"));
      // どこが足りないかを探させない。最初の未入力へ連れて行く。
      document.getElementById(`plugin-field-${missingRequired[0]}`)?.focus();
      return false;
    }
    const specValues = specChanges;
    setSaveState("saving");
    setSaveError("");
    setCopyMessage("");
    setConflictView(undefined);
    if (pendingResource) {
      try {
        const pending = pendingDraftForSave(
          pendingResource,
          title,
          slug,
          blocks,
          specValues
        );
        await createPluginResource(pending);
        setPendingResource(undefined);
        setSpecChanges([]);
        await loadList();
        await loadPage(pending.name, true);
        window.history.replaceState(
          null,
          "",
          documentPagePath(
            requestedLocale ?? bootstrap?.project.defaultLocale ?? "ja",
            pending.slug ?? pending.name
          )
        );
        setSavedAt(Date.now());
        setSaveState("success");
        return true;
      } catch (error) {
        setSaveState(error instanceof ApiError && error.status === 409 ? "conflict" : "failure");
        setSaveError(errorMessage(error, t));
        return false;
      }
    }
    if (editSession) {
      const submittedSession = editSession;
      try {
        await patchPage(editSession.pageId, {
          ...pageEditPatch(editSession),
          // プラグインが宣言した項目も同じ保存で書く。属性だけ別の保存にしない。
          ...(specValues.length ? { specValues } : {})
        });
        setSpecChanges([]);
        const locale = requestedLocale ?? bootstrap?.project.defaultLocale ?? editSession.baseLocale;
        const refreshed = (await fetchPage(editSession.pageId, undefined, locale)).data;
        applyView(refreshed);
        await loadList();
        const savedSlug = refreshed.page.metadata.slug ?? refreshed.page.metadata.name;
        window.history.replaceState(
          null,
          "",
          documentPagePath(locale, savedSlug, currentDocumentLocation().heading)
        );
        setSavedAt(Date.now());
        setSaveState("success");
        return true;
      } catch (error) {
        // submittedSessionは失敗時の全言語export対象としてeditSessionを保持するため、
        // ここでは破棄しない。
        void submittedSession;
        if (error instanceof ApiError && error.status === 409) {
          setSaveState("conflict");
          setExternalChange(true);
          setSaveError(error.message);
          try {
            const locale = requestedLocale ?? bootstrap?.project.defaultLocale ?? editSession.baseLocale;
            setConflictView((await fetchPage(editSession.pageId, undefined, locale)).data);
          } catch {
            setSaveError(t("app.saveErrorReloadNeeded", { message: error.message }));
          }
          return false;
        }
        setSaveState("failure");
        setSaveError(errorMessage(error, t));
        return false;
      }
    }
    /*
     * **プラグインの項目だけを保存する経路である。**
     *
     * ここへ来るのは`editSession`が無いときだけで、そのとき題名・URL名・
     * 本文は`view`と一致している（変えられるのは編集セッションの中だけで、
     * `applyView`が開くたびに揃えるため）。以前はここで差分を計算して
     * いたが、**その差分は常に空だった。** 計算ごと落とした。
     *
     * この経路が残るのは、プラグインが`body: "none"`の詳細を宣言すると、
     * 編集セッション無しで`specChanges`が立つためである。
     */
    if (!specValues.length) {
      setSaveState("saved");
      return true;
    }
    try {
      const result = await patchPage(view.page.metadata.name, {
        baseHash: view.hash,
        specValues
      });
      setSpecChanges([]);
      setView(result.data);
      setExternalChange(false);
      setMessage("");
      setSavedAt(Date.now());
      setSaveState("success");
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setSaveState("conflict");
        setExternalChange(true);
        setSaveError(error.message);
        try {
          setConflictView((await fetchPage(view.page.metadata.name)).data);
        } catch {
          setSaveError(t("app.saveErrorReloadNeeded", { message: error.message }));
        }
        return false;
      }
      setSaveState("failure");
      setSaveError(errorMessage(error, t));
      return false;
    }
  }

  /** 文書ツリーから起こしたプラグインのコマンドを、入力を受け取ってから実行する */
  async function runTreeCommand(input: Record<string, PluginInputValue>) {
    const target = pluginCommand;
    setPluginCommand(undefined);
    if (!target) return;
    try {
      const created = await runPluginCommand(target.commandId, {
        pluginId: target.pluginId,
        input: { ...input, folder: target.parentPath },
        locale: requestedLocale ?? bootstrap?.project.requestedLocale
      });
      const command = bootstrap?.plugins?.documentTreeCommands.find((item) => item.id === target.commandId);
      if (command?.saveOnCreate) {
        // Saved at once, by the same path and checks as a draft's first save, then opened.
        const session: PendingResourceSession = { draft: created.draft, relativePath: created.relativePath };
        const blocks = pendingPageView(session, requestedLocale ?? bootstrap?.project.defaultLocale ?? "ja").knownBlocks;
        await createPluginResource(pendingDraftForSave(session, created.draft.title, created.draft.slug ?? created.draft.name, blocks, []));
        await loadList();
        commitNavigation(created.name);
        return;
      }
      // repositoryへはまだ存在しない。作成元だけを戻り先としてメモリに持つ。
      openPendingResource(created, selected);
    } catch (error) {
      setMessage(errorMessage(error, t));
    }
  }

  /** 直前の構造変更を戻す。選んでいたフォルダも一緒に元の位置へ連れて帰る */
  function undoStructureChange() {
    const pending = structureUndo;
    if (!pending) return;
    setStructureUndo(undefined);
    void undoStructure(pending.plan)
      .then((response) => {
        setPages(response.data.pages);
        setFolders(response.data.folders);
        const move = pending.folderMove;
        if (move) {
          setSelectedFolder((current) => {
            if (
              current === undefined ||
              (current !== move.to && !current.startsWith(`${move.to}/`))
            ) {
              return current;
            }
            return `${move.from}${current.slice(move.to.length)}`;
          });
        }
        setMessage(t("app.structureUndone"));
      })
      .catch((error) => {
        setMessage(errorMessage(error, t));
      });
  }

  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(
        editSession ? pageEditExport(editSession) : draftCopyText(title, blocks)
      );
      setCopyMessage(t("app.draftCopied"));
    } catch {
      setCopyMessage("");
      setSaveError(
        t("app.copyFailed")
      );
    }
  }

  async function renamePageFile(fileName: string) {
    if (!view || hasUnsavedChanges) return;
    const plan = (await previewStructure({
      type: "rename-page-file",
      pageId: view.page.metadata.name,
      fileName
    })).data;
    if (!plan.executable) {
      throw new Error(plan.conflict ?? t("app.renameFailed"));
    }
    const result = (await applyStructure(plan)).data;
    acceptStructureResult(plan, result);
  }

  if (!bootstrap) {
    return (
      <main className="startup-state">
        <p role={bootstrapError ? "alert" : "status"}>
          {bootstrapError || t("app.bootstrapLoading", { lng: bootstrapLanguage })}
        </p>
        {bootstrapError && (
          <Button onClick={() => void loadBootstrap()}>
            {t("app.bootstrapRetry", { lng: bootstrapLanguage })}
          </Button>
        )}
      </main>
    );
  }

  if (bootstrap.state === "setup") {
    return (
      <SetupWizard
        projectRoot={bootstrap.project.projectRoot}
        contentRoot={bootstrap.project.contentRoot}
        resolvedContentRoot={bootstrap.project.resolvedContentRoot}
        onComplete={() => void loadBootstrap()}
      />
    );
  }

  if (bootstrap.state === "config-error") {
    return (
      <main className="startup-state config-error">
        <div>
          <p className={setupStyles["setup-kicker"]}>{t("app.configErrorKicker", { lng: bootstrapLanguage })}</p>
          <h1>{t("app.configErrorTitle", { lng: bootstrapLanguage })}</h1>
          <p>{t("app.configErrorDescription", { lng: bootstrapLanguage })}</p>
          <ConfigErrorDiagnostics
            diagnostics={bootstrapDiagnostics}
            language={bootstrapLanguage}
          />
          <Button onClick={() => void loadBootstrap()}>
            {t("app.configErrorReload", { lng: bootstrapLanguage })}
          </Button>
        </div>
      </main>
    );
  }


  // 読み込みに失敗したプラグインは、名前と原因を1行で示す。
  const pluginRendererMessage = pluginRenderers.failures
    .map((failure) =>
      t("plugin.rendererUnavailable", {
        plugin: failure.pluginId,
        message: failure.message
      })
    )
    .join(" / ");

  const leaveDestination =
    pendingLeave?.kind === "navigate"
      ? pages.find((page) => page.name === pendingLeave.page)?.title
      : pendingLeave?.kind === "folder"
        ? folders.find((folder) => folder.path === pendingLeave.folderPath)?.title
        : pendingLeave?.kind === "settings"
          ? t("app.leaveSettings")
      : pendingLeave?.kind === "reload"
        ? t("app.leaveReload")
        : undefined;
  const activeDocument = view;
  const activeLocale =
    requestedLocale ?? bootstrap.project.requestedLocale;
  const activeSlug =
    view?.page.metadata.slug ??
    view?.page.metadata.name ??
    currentDocumentLocation().page ??
    selected;
  const languageSwitcher = activeDocument && activeSlug ? (
    <LanguageSwitcher
      page={activeDocument}
      currentLocale={activeLocale}
      uiLocale={bootstrap.project.uiLocale}
      slug={activeSlug}
      heading={currentDocumentLocation().heading}
    />
  ) : undefined;
  const editLanguageControls = editSession ? (
    <PageLanguagePanel
      session={editSession}
      uiLocale={bootstrap.project.uiLocale}
      disabled={saveState === "saving"}
      onChange={(next, draft) => {
        setEditSession(next);
        if (draft) {
          setTitle(draft.title);
          setBlocks(draft.blocks);
          if (draft.slug !== undefined) setSlug(draft.slug);
        }
        markDirty();
      }}
    />
  ) : undefined;
  /** A folder path's titles from the root down, as the breadcrumbs show them. */
  function folderTitles(folderPath: string): string[] {
    const parts = folderPath.split("/").filter(Boolean);
    return parts.map((part, index) =>
      folders.find((folder) => folder.path === parts.slice(0, index + 1).join("/"))?.title ?? part);
  }
  const folderChoices = [
    { path: "", label: t("nav.documentRoot") },
    ...folders.filter(folder => folder.path !== "").map(folder => ({
      path: folder.path,
      label: [t("nav.documentRoot"), ...folderTitles(folder.path)].join(" / ")
    }))
  ];
  const treeCommands = (bootstrap.plugins?.documentTreeCommands ?? []).filter(
    (command, index, commands) => commands.findIndex((item) => item.id === command.id) === index
  );
  // Plugin entries of the create menu, from what plugins declare (no kind is special here):
  // each tree command, with the templates of the kind it creates (the first command of a kind
  // takes them), then one entry per remaining template group.
  const claimedKinds = new Set<string>();
  const createOptions: Array<{ id: string; label: string; target?: CreateTarget; command?: { id: string; pluginId: string } }> = [
    ...treeCommands.map(command => {
      const label = resolveLocalizedText(command.title, bootstrap.project.uiLocale);
      const ref = {
        id: command.id, pluginId: command.pluginId,
        ...(command.blankLabel ? { blankLabel: resolveLocalizedText(command.blankLabel, bootstrap.project.uiLocale) } : {}),
        ...(command.createHint ? { createHint: resolveLocalizedText(command.createHint, bootstrap.project.uiLocale) } : {})
      };
      if (!command.createsKind || claimedKinds.has(command.createsKind)) {
        // No create dialog for it: the command's own dialog asks its inputs (or, for a second
        // command of a claimed kind, the dialog without that kind's templates).
        return command.createsKind
          ? { id: `${command.pluginId}:${command.id}`, label, target: { type: "resource" as const, label, command: ref } }
          : { id: `${command.pluginId}:${command.id}`, label, command: ref };
      }
      claimedKinds.add(command.createsKind);
      return { id: `${command.pluginId}:${command.id}`, label, target: { type: "resource" as const, label, resourceKind: command.createsKind, command: ref } };
    }),
    ...[...new Set((createCatalog?.resources ?? []).filter(item => !claimedKinds.has(item.kind)).map(item => item.group))]
      .map(group => ({ id: `group:${group}`, label: group, target: { type: "resource" as const, label: group, group } }))
  ];
  const unreadableDocumentCount = countUnreadableDocumentFiles(diagnostics);

  function openUnreadableDocuments() {
    const action: PendingLeave = { kind: "settings", focusProblems: true };
    if (hasUnsavedChanges) {
      setPendingLeave(action);
      return;
    }
    setSelectedFolder(undefined);
    setArea("settings");
    setFocusProblems(true);
  }

  // A plugin's detail view can take the whole area (`paperWidth: "workspace"`), while browsing.
  const workspaceView = !editing && !!view && pluginView?.descriptor.type === "detail"
    && pluginView.descriptor.paperWidth === "workspace" && selectedFolder === undefined;
  const workspaceFolder = workspaceView ? navigation.pages.find((page) => page.name === selected)?.breadcrumbs ?? [] : [];
  const workspaceFolderTitle = workspaceFolder.length
    ? folders.find((folder) => folder.path === workspaceFolder.join("/"))?.title ?? workspaceFolder.at(-1)!
    : t("nav.allDocuments");
  // Back returns to where the page was opened from in the app (a page or a folder), else to its
  // folder. Both are app navigations, so unsaved changes ask first, as in the tree.
  const openedFrom = workspaceView ? openedFromRef.current : undefined;
  const backFolder = openedFrom && "folder" in openedFrom ? openedFrom.folder : workspaceFolder.join("/");
  const backTitle = openedFrom && "page" in openedFrom
    ? pages.find((page) => page.name === openedFrom.page)?.title ?? openedFrom.page
    : backFolder ? folders.find((folder) => folder.path === backFolder)?.title ?? backFolder.split("/").at(-1)! : t("nav.allDocuments");
  const workspaceBack = workspaceView ? (
    <Button
      data-testid="workspace-back"
      aria-label={t("workspace.backTo", { name: openedFrom ? backTitle : workspaceFolderTitle })}
      onClick={() => {
        if (openedFrom && "page" in openedFrom) { navigate(openedFrom.page); return; }
        if (hasUnsavedChanges) { setPendingLeave({ kind: "folder", folderPath: backFolder }); return; }
        setSelectedFolder(backFolder);
        setArea("documents");
      }}
    >
      ← {t("workspace.back")}
    </Button>
  ) : undefined;

  return (
    // 種別ごとのアイコンはプラグインが渡したものだけを配る。
    // **hostが種別名から推測しない。**
    <UiLanguageContext.Provider value={uiLang}>
    <KindIconProvider value={bootstrap.plugins?.kindIcons ?? {}}>
      <WorkspaceShell
        workspace={workspaceView}
        navigation={navigation}
        pages={pages}
        folders={folders}
        projectRoot={bootstrap.project.projectRoot}
        selected={selectedFolder !== undefined ? undefined : selected}
        selectedFolder={selectedFolder}
        area={area}
        gitChanges={gitStatus.available ? { uncommitted: gitStatus.files.length, ahead: gitStatus.ahead } : undefined}
        diagnosticCount={diagnostics.length}
        headings={headings}
        structureAvailable={
          !hasUnsavedChanges && saveState !== "saving"
        }
        canSearch={bootstrap.capabilities.search}
        canManage={bootstrap.capabilities.structure}
        canConfigure={bootstrap.capabilities.structure}
        pluginCreateOptions={createOptions.map(({ id, label }) => ({ id, label }))}
        onCreatePage={folder => void openCreateDialog({ type: "page" }, folder)}
        onCreateOption={(id, parentPath) => {
          const option = createOptions.find(item => item.id === id);
          if (option?.target) void openCreateDialog(option.target, parentPath);
          else if (option?.command) setPluginCommand({ commandId: option.command.id, pluginId: option.command.pluginId, parentPath });
        }}
        onAddSet={parentPath => {
          void (createCatalog ? Promise.resolve(createCatalog) : fetchInitCatalog(bootstrap.project.uiLocale === "ja" ? "ja" : "en").then(response => response.data))
            .then(catalog => setTemplateAdd({ mode: { kind: "set" }, catalog, folder: parentPath, chooseParent: true }))
            .catch(error => setMessage(errorMessage(error, t)));
        }}
        uiLocale={bootstrap.project.uiLocale}
        currentLocale={activeLocale}
        onSelect={(name) => navigate(name)}
        onSelectFolder={(folderPath) => {
          if (hasUnsavedChanges) {
            setPendingLeave({ kind: "folder", folderPath });
            return;
          }
          setSelectedFolder(folderPath);
          setArea("documents");
        }}
        onAreaChange={(nextArea) => {
          if (hasUnsavedChanges && nextArea === "settings" && nextArea !== area) {
            setPendingLeave({ kind: "settings" });
            return;
          }
          setArea(nextArea);
          if (nextArea === "settings") setSelectedFolder(undefined);
        }}
        onNavigate={navigate}
        onHeadingSelect={(heading) => {
          if (selected) navigate(selected, heading);
        }}
        onMoveTreeItem={(sourceKey, targetKey, position) => {
          void moveTreeItem(sourceKey, targetKey, position);
        }}
        onStructureApplied={(
          plan: StructurePlan,
          result: StructureApplyResult
        ) => {
          acceptStructureResult(plan, result);
        }}
        onFolderApplied={(folder) => {
          setFolders((current) => current.map((item) =>
            item.path === folder.path ? { ...item, ...folder } : item
          ));
          void loadList();
        }}
      >
        {/* Match the rendered history, not a second copy of its URL state. */}
        <style>{`
        .${shellStyles.shell}:has([data-git-history]):not(:has([hidden] [data-git-history])) {
          display: grid; height: 100dvh; overflow: clip;
          grid-template: "rail header header header" 54px "rail navigation content outline" minmax(0, 1fr)
            / 52px var(--navigation-width) minmax(0, 1fr) 0px;
        }
        .${shellStyles.contentColumn}:has([data-git-history]):not(:has([hidden] [data-git-history])) { display: grid; grid-template-rows: auto minmax(0, 1fr); }
        .${shellStyles.contentColumn}:has([data-git-history]):not(:has([hidden] [data-git-history])) > details,
        .${shellStyles.shell}:has([data-git-history]):not(:has([hidden] [data-git-history])) > .${shellStyles.outlineColumn},
        .${shellStyles.content}:has([data-git-history]):not(:has([hidden] [data-git-history])) > .${shellStyles.pageTurner} { display: none; }
        .${shellStyles.content}:has([data-git-history]):not(:has([hidden] [data-git-history])) { overflow: hidden; }
        .${shellStyles.content}:has([data-git-history]):not(:has([hidden] [data-git-history])) > div:not([hidden]) { height: 100%; }
        .workspace:has(> .document-paper > [data-git-history]) { height: 100%; padding: 0; }
        .document-paper:has(> [data-git-history]) {
          width: 100%; max-width: none; height: 100%; min-height: 0;
          margin: 0; padding: 0; border: 0; box-shadow: none; background: transparent;
        }
        @media (min-width: 768px) and (max-width: 1023px) {
          .${shellStyles.shell}:has([data-git-history]):not(:has([hidden] [data-git-history])) { grid-template-columns: 52px 0 minmax(0, 1fr) 0; }
        }
        @media (max-width: 767px) {
          .${shellStyles.shell}:has([data-git-history]):not(:has([hidden] [data-git-history])) {
            grid-template: "header" 54px "content" minmax(0, 1fr) / minmax(0, 1fr);
          }
        }
      `}</style>
        {area === "changes" && gitStatus.available && (
          <GitChanges status={gitStatus} pages={pages} unsaved={hasUnsavedChanges} initialPath={changePath} refresh={refreshGit} onHistory={(page, hash) => {
            if (hasUnsavedChanges) { setPendingLeave({ kind: "navigate", page: page.name, historyHash: hash }); return; }
            navigateHistory(page.name, hash);
          }} />
        )}
        {/* Keep the editor alive while inspecting changes: its pending Markdown callbacks and undo state belong to the unsaved draft. */}
        <div hidden={area === "changes"}>
        {area === "settings" ? (
          <AdminView
            projectRoot={bootstrap.project.projectRoot}
            contentRoot={bootstrap.project.contentRoot}
            resolvedContentRoot={bootstrap.project.resolvedContentRoot}
            configPath={bootstrap.project.configPath}
            diagnostics={diagnostics}
            unknownKinds={unknownKinds}
            onOpenResource={(name) => { setArea("documents"); navigate(name); }}
            language={bootstrap.project.language}
            canManageStructure={bootstrap.capabilities.structure}
            onConfigApplied={() => {
              void loadBootstrap();
              void loadList();
            }}
          />
        ) : selectedFolder !== undefined || pages.length === 0 ? (
          <FolderView
            folder={selectedFolderNode}
            onSelectPage={navigate}
            onSelectFolder={setSelectedFolder}
            onCreatePage={
              bootstrap.capabilities.structure
                ? () => void openCreateDialog({ type: "page" }, selectedFolder ?? "")
                : undefined
            }
          />
        ) : !editing && pluginView && pluginView.descriptor.type === "list" && view ? (
          <PluginListPage
            notice={message || pluginRendererMessage || ""}
            uiLocale={bootstrap.project.uiLocale}
            diagnosticsNotice={unreadableDocumentCount > 0
              ? t("app.unreadableDocumentsMessage", { count: unreadableDocumentCount })
              : undefined}
            diagnosticsAction={unreadableDocumentCount > 0
              ? t("app.unreadableDocumentsAction")
              : undefined}
            onOpenDiagnostics={openUnreadableDocuments}
            renderer={pluginRenderers.byViewId.get(pluginView.viewId)}
            {...(pluginRenderContext ? { renderContext: pluginRenderContext } : {})}
            payload={pluginView}
            view={view}
            projectRoot={bootstrap.project.projectRoot}
            targetName={view.page.metadata.name}
            showAll={showAllRows}
            editable={bootstrap.capabilities.editing}
            onToggleShowAll={setShowAllRows}
            onNavigate={(name) => {
              detailOriginRef.current = {
                detailName: name,
                hostName: view.page.metadata.name,
                viewId: pluginView.viewId
              };
              navigate(name);
            }}
            onSwitchView={async (viewId) => {
              if (hasUnsavedChanges) { setPendingLeave({ kind: "view", viewId }); return; }
              pendingViewRef.current = { name: view.page.metadata.name, viewId };
              await loadPage(view.page.metadata.name, true);
            }}
            onRunCommand={async (commandId, input) => {
              try {
                const created = await runPluginCommand(commandId, {
                  pluginId: pluginView.pluginId,
                  target: view.page.metadata.name,
                  input,
                  locale: requestedLocale ?? bootstrap.project.requestedLocale
                });
                openPendingResource(created, view.page.metadata.name);
              } catch (error) {
                setMessage(errorMessage(error, t));
              }
            }}
            onBulkChange={async (change) => {
              const failed = await applyBulkChange(change);
              await loadPage(view.page.metadata.name, true);
              return failed;
            }}
            onBulkArchive={async (names) => {
              const failed = await applyBulkArchive(names);
              await loadPage(view.page.metadata.name, true);
              return failed;
            }}
          />
        ) : (
        <EditorWorkspace
          workspaceBack={workspaceBack}
          paperWidth={pluginView?.descriptor.type === "detail" ? pluginView.descriptor.paperWidth : undefined}
          showBody={pluginView?.descriptor.type !== "detail" || pluginView.descriptor.body !== "none"}
          focusRequest={editorFocusRequest}
          onOpenChanges={view && gitStatus.available && gitStatus.files.some((f) => f.path === view.relativePath) ? () => { setChangePath(view.relativePath); setArea("changes"); } : undefined}
          view={view}
          onNavigatePage={navigate}
          beforeBody={
            pluginView && view ? (
              <PluginDetailPanel
                payload={pluginView}
                view={view}
                onOpenResource={(name) => navigate(name)}
                uiLocale={bootstrap.project.uiLocale}
                editing={editing}
                renderer={pluginRenderers.byViewId.get(pluginView.viewId)}
                {...(pluginRenderContext ? { renderContext: pluginRenderContext } : {})}
                onChange={(changes) => {
                  setSpecChanges(changes);
                  // 元の値へ戻したときは未保存にしない。0件になったことは
                  // 未保存判定が拾い、保存状態はそちらで戻る。
                  if (changes.length) markDirty();
                }}
                onSave={async (changes) => {
                  try {
                    // 通常のPage保存経路を通す。非破壊往復も競合検出もそのまま効く。
                    await patchPage(view.page.metadata.name, {
                      baseHash: view.hash,
                      specValues: changes
                    });
                    await loadPage(view.page.metadata.name, true);
                    // **読み直したあとで結果を示す。** `applyView`が保存状態と
                    // メッセージを消すため、先に出すと読み直しで消える。
                    setSavedAt(Date.now());
                    setSaveState("success");
                  } catch (error) {
                    // 状態も併せて変える。`saveError`だけでは画面に出ない。
                    setSaveState("failure");
                    setSaveError(errorMessage(error, t));
                  }
                }}
              />
            ) : undefined
          }
          aboveSurface={
            pluginView ? (
              <PluginParentLink
                payload={pluginView}
                uiLocale={bootstrap.project.uiLocale}
                onBack={(name) => {
                  pendingViewRef.current = returnViewForParent(detailOriginRef.current, selected, name);
                  detailOriginRef.current = undefined;
                  if (name === selected) {
                    // **同じ資源のビューを変えるだけなので`navigate`では動かない。**
                    // 読み込みは`selected`の変化で起きるため、値が同じだと何も
                    // 起きない。設定と一覧は同じ`TicketTracker`の別のビューである。
                    void loadPage(name, true);
                    return;
                  }
                  navigate(name);
                }}
              />
            ) : undefined
          }
          draft={draft}
          conflictView={conflictView}
          title={title}
          slug={slug}
          blocks={blocks}
          pages={pages}
          editing={editing}
          canEdit={
            // 本文が無いだけで編集を塞がない。チケットは属性とタイトルが本体で
            // あり、本文はその下に付くものである。
            (editAssessment.supported || pluginDetailEditable) &&
            bootstrap.capabilities.editing
          }
          // プラグインの画面では、本文についてのCoreの理由を出さない。
          // 「編集できる本文ブロックがありません」は一覧や属性の画面では意味を持たない。
          editReasons={pluginView ? [] : editAssessment.reasons}
          blockAssessments={editAssessment.blocks}
          saveState={saveState}
          hasUnsavedChanges={hasUnsavedChanges}
          loadError={loadError}
          message={
            message ||
            // プラグインのブラウザ側が読み込めなかったことは黙って隠さない。
            // **他の機能は使える**ので、止めずに知らせるだけにする。
            pluginRendererMessage ||
            // 警告は「読み込めない」ではない。プラグインが出す注意で
            // 文書全体が壊れているかのように見せない。
            (diagnostics.some((item) => item.severity === "error")
              ? t("app.diagnosticsMessage")
              : "")
          }
          saveError={saveError}
          savedAt={savedAt}
          copyMessage={copyMessage}
          watchConnection={watchConnection}
          watchMessage={watchMessage}
          externalChange={externalChange}
          onStartEdit={() => {
            // The same rule as the Edit button: a plugin detail (fields above an optional body)
            // is editable even when the resource has no body blocks.
            if (editAssessment.supported || pluginDetailEditable) void startMultilingualEdit();
          }}
          onCancel={() => {
            if (hasUnsavedChanges) {
              setPendingLeave({ kind: "cancel" });
            } else if (view) {
              applyView(view);
            }
          }}
          onTitleChange={(value) => {
            setTitle(value);
            updateActiveLocale((draft) => ({ ...draft, title: value }));
            markDirty();
          }}
          onSlugChange={(value) => {
            setSlug(value);
            setEditSession((current) => current ? { ...current, slug: value } : current);
            markDirty();
          }}
          onBlockChange={(index, content) => {
            const block = blocks[index];
            if (!block) return;
            const next = [...blocks];
            next[index] = { ...block, content };
            setBlocks(next);
            updateActiveLocale((draft) => ({
              ...draft,
              blocks: draft.blocks.map((item, itemIndex) =>
                itemIndex === index ? { ...item, content } : item
              )
            }));
            markDirty();
          }}
          onSave={() => void save()}
          onRetry={() => void save()}
          onCopy={() => void copyDraft()}
          onKeepDraft={() => {
            if (!conflictView) return;
            setView(conflictView);
            setEditSession((current) => current ? rebasePageEditSession(current, conflictView.hash) : current);
            setConflictView(undefined);
            setExternalChange(false);
            setSaveState("dirty");
            setSaveError("");
            setCopyMessage(
              t("app.draftKept")
            );
          }}
          onReload={() => {
            if (!view) return;
            if (hasUnsavedChanges && saveState !== "conflict") {
              setPendingLeave({ kind: "reload" });
            } else {
              void loadPage(view.page.metadata.name, true);
            }
          }}
          onRenameFile={renamePageFile}
          languageSwitcher={languageSwitcher}
          editLanguageControls={editLanguageControls}
          editLocale={editSession?.activeLocale}
          localeDrafts={editSession?.locales
            .filter(({ removed }) => !removed)
            .map(({ locale, title, blocks }) => ({ locale, title, blocks }))}
          onLocaleTitleChange={editSession ? (locale, value) => {
            setEditSession((current) => current ? {
              ...current,
              locales: current.locales.map((draft) =>
                draft.locale === locale ? { ...draft, title: value } : draft
              )
            } : current);
            if (editSession.activeLocale === locale) setTitle(value);
            markDirty();
          } : undefined}
          onLocaleBlockChange={editSession ? (locale, index, content) => {
            setEditSession((current) => current ? {
              ...current,
              locales: current.locales.map((draft) =>
                draft.locale === locale
                  ? {
                      ...draft,
                      blocks: draft.blocks.map((block, blockIndex) =>
                        blockIndex === index ? { ...block, content } : block
                      )
                    }
                  : draft
              )
            } : current);
            if (editSession.activeLocale === locale) {
              setBlocks((current) => current.map((block, blockIndex) =>
                blockIndex === index ? { ...block, content } : block
              ));
            }
            markDirty();
          } : undefined}
        />
        )}
        </div>
      </WorkspaceShell>
      {templateAdd && <AddFromTemplateDialog
        {...templateAdd}
        folderChoices={templateAdd.chooseParent ? folderChoices : undefined}
        onFolderChange={folder => setTemplateAdd(current => current ? { ...current, folder } : current)}
        language={bootstrap.project.uiLocale === "ja" ? "ja" : "en"}
        onClose={() => setTemplateAdd(undefined)}
        onCreated={async name => {
          await loadList();
          if (name) {
            setSelectedFolder(undefined);
            navigate(name);
          }
        }}
      />}
      <AppOverlays
        create={createDialog ? {
          ...createDialog,
          pages,
          folderChoices,
          language: bootstrap.project.uiLocale === "ja" ? "ja" : "en",
          onClose: () => setCreateDialog(undefined),
          onPageApplied: acceptStructureResult,
          onCreated: async (name, edit) => {
            await loadList();
            if (edit) setPendingCreatedPageEdit(bootstrap.capabilities.editing ? name : undefined);
            setSelectedFolder(undefined);
            commitNavigation(name);
          },
          onCommand: async input => {
            const ref = createDialog.target.type === "resource" ? createDialog.target.command : undefined;
            if (!ref) throw new Error(t("templateAdd.failed"));
            const created = await runPluginCommand(ref.id, {
              pluginId: ref.pluginId, input, locale: requestedLocale ?? bootstrap.project.requestedLocale
            });
            const command = bootstrap.plugins?.documentTreeCommands.find(item => item.id === ref.id);
            if (command?.saveOnCreate) {
              const session: PendingResourceSession = { draft: created.draft, relativePath: created.relativePath };
              const blocks = pendingPageView(session, requestedLocale ?? bootstrap.project.defaultLocale ?? "ja").knownBlocks;
              await createPluginResource(pendingDraftForSave(session, created.draft.title, created.draft.slug ?? created.draft.name, blocks, []));
              await loadList();
              commitNavigation(created.name);
            } else openPendingResource(created, selected);
          }
        } : undefined}
        unsavedChanges={{
          isOpen: Boolean(pendingLeave),
          destination: leaveDestination,
          busy: saveState === "saving",
          onStay: () => {
            setPendingLeave(undefined);
            setEditorFocusRequest((request) => request + 1);
          },
          onSaveAndLeave: () => void saveAndLeave(),
          onDiscard: discardAndLeave
        }}
        pluginCommand={{
          command: (bootstrap.plugins?.documentTreeCommands ?? []).find(
            (item) => item.id === pluginCommand?.commandId
          ),
          locale: bootstrap.project.uiLocale,
          ...(pluginCommand ? { destination: [t("nav.allDocuments"), ...folderTitles(pluginCommand.parentPath)].join(" / ") } : {}),
          folderChoices,
          folder: pluginCommand?.parentPath,
          onFolderChange: parentPath => setPluginCommand(current => current ? { ...current, parentPath } : current),
          onCancel: () => setPluginCommand(undefined),
          onSubmit: (input) => void runTreeCommand(input)
        }}
        structureAction={{
          action: createAction,
          pages,
          folders,
          onOpenChange: (open) => {
            if (!open) setCreateAction(undefined);
          },
          onApplied: (plan, result) => {
            acceptStructureResult(plan, result);
            setCreateAction(undefined);
          }
        }}
        undo={
          structureUndo
            ? { message: structureUndo.message, onUndo: undoStructureChange }
            : undefined
        }
      />
    </KindIconProvider>
    </UiLanguageContext.Provider>
  );
}

export function ConfigErrorDiagnostics({
  diagnostics,
  language
}: {
  diagnostics: Diagnostic[];
  language: "ja" | "en";
}) {
  const { t, i18n } = useTranslation();
  return diagnostics.map((item, index) => {
    const translationKey = `error.${item.code}`;
    const hasTranslation = i18n.exists(translationKey, { lng: language });
    const originalMessage = resolveLocalizedText(item.message, language);
    return (
      <div
        className={setupStyles["setup-error"]}
        key={`${item.file}:${item.code}:${index}`}
      >
        <strong>■ {item.code}</strong>
        {hasTranslation && (
          <p>{t(translationKey, { lng: language })}</p>
        )}
        <pre className={setupStyles["setup-error-detail"]}>{originalMessage}</pre>
      </div>
    );
  });
}
