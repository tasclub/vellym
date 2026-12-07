import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  DocumentHeading,
  DocumentNavigation,
  DocumentNavigationFolder,
  DocumentNavigationPage,
  FolderSummary,
  PageSummary
} from "@vellym-internal/core";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
  Tooltip,
  TooltipTrigger,
  type DropPosition
} from "react-aria-components";
import { Icon } from "../shared/icon.js";
import { Button as AppButton } from "../shared/button.js";
import { DocumentTree } from "./document-tree.js";
import { DocumentOutline } from "./document-outline.js";
import type {
  StructureApplyResult,
  StructurePlan
} from "../shared/api.js";
import { SearchDialog } from "./search-dialog.js";
import {
  StructureActionDialog,
  type StructureAction
} from "../editor/structure-dialog.js";
import {
  DEVICE_SCOPE,
  HOST_OWNER,
  userSettingsKey
} from "../shared/user-settings.js";
import styles from "./workspace-shell.module.css";
import { useUiLang } from "../shared/ui-language.js";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog.js";
import { ShortcutContext, isMacPlatform, matchShortcut, type ShortcutId } from "./shortcuts.js";

const DEFAULT_TREE_WIDTH = 268;
const MIN_TREE_WIDTH = 220;
const MAX_TREE_WIDTH = 420;
const TREE_WIDTH_KEY = userSettingsKey(DEVICE_SCOPE, HOST_OWNER, "navigation.width");
const TREE_OPEN_KEY = userSettingsKey(DEVICE_SCOPE, HOST_OWNER, "navigation.open");
const LEGACY_TREE_WIDTH_KEY = "vellym.navigation.width";
const LEGACY_TREE_OPEN_KEY = "vellym.navigation.open";

function navigationStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

// 規則より前の鍵。幅と開閉はプロジェクトの内容を含まないので、値は端末単位の
// 新しい鍵へ1対1で移せる。旧鍵は掃除し、以降読まない。
function migrateLegacyNavigationValue(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  legacyKey: string,
  newKey: string
): void {
  const legacy = storage.getItem(legacyKey);
  if (legacy !== null && storage.getItem(newKey) === null) {
    storage.setItem(newKey, legacy);
  }
  storage.removeItem(legacyKey);
}

export function storedTreeWidth(): number {
  const storage = navigationStorage();
  if (!storage) return DEFAULT_TREE_WIDTH;
  try {
    migrateLegacyNavigationValue(storage, LEGACY_TREE_WIDTH_KEY, TREE_WIDTH_KEY);
    const value = Number(storage.getItem(TREE_WIDTH_KEY));
    return Number.isFinite(value)
      ? Math.min(MAX_TREE_WIDTH, Math.max(MIN_TREE_WIDTH, value))
      : DEFAULT_TREE_WIDTH;
  } catch {
    return DEFAULT_TREE_WIDTH;
  }
}

export function storedTreeOpen(): boolean {
  const storage = navigationStorage();
  if (!storage) return true;
  try {
    migrateLegacyNavigationValue(storage, LEGACY_TREE_OPEN_KEY, TREE_OPEN_KEY);
    return storage.getItem(TREE_OPEN_KEY) !== "false";
  } catch {
    return true;
  }
}

// アイコンのみのボタンは意味が伝わりにくいので、ホバー／フォーカスでラベルを出す
// tooltipを添えて発見性を上げる。aria-labelは各ボタン側に既にある。
function IconTooltip(props: { label: string; children: ReactNode }) {
  return (
    <TooltipTrigger delay={400}>
      {props.children}
      <Tooltip className={styles.tooltip} offset={6}>
        {props.label}
      </Tooltip>
    </TooltipTrigger>
  );
}

function Breadcrumbs(props: {
  page?: DocumentNavigationPage;
  folders: FolderSummary[];
  onSelectFolder(path: string): void;
}) {
  const { t } = useTranslation();
  const { page } = props;
  if (!page) return <div className={styles.breadcrumbPlaceholder} />;
  if (page.breadcrumbs.length === 0) {
    return <div className={styles.breadcrumbPlaceholder} />;
  }
  return (
    <nav className={styles.breadcrumbs} aria-label={t("nav.breadcrumb")}>
      <ol>
        <li><AppButton onClick={() => props.onSelectFolder("")}>{t("nav.allDocuments")}</AppButton></li>
        {page.breadcrumbs.map((item, index) => (
          <li key={`${item}:${index}`}>
            <AppButton
              onClick={() => props.onSelectFolder(page.breadcrumbs.slice(0, index + 1).join("/"))}
            >
              {props.folders.find((folder) =>
                folder.path === page.breadcrumbs.slice(0, index + 1).join("/")
              )?.title ?? item}
            </AppButton>
          </li>
        ))}
        <li aria-current="page">{page.title}</li>
      </ol>
    </nav>
  );
}

export function WorkspaceShell(props: {
  navigation: DocumentNavigation;
  pages: PageSummary[];
  folders: FolderSummary[];
  /** 展開状態の個人設定をプロジェクト単位で分けるための絶対パス。 */
  projectRoot: string;
  selected?: string;
  selectedFolder?: string;
  area: "documents" | "changes" | "settings";
  gitChanges?: { uncommitted: number; ahead: number };
  diagnosticCount: number;
  headings: DocumentHeading[];
  /** A plugin's workspace view: no document tree, breadcrumbs, outline or page turner. */
  workspace?: boolean;
  structureAvailable: boolean;
  canSearch: boolean;
  canManage: boolean;
  canConfigure: boolean;
  /** プラグインが文書ツリーの追加メニューへ出すもの */
  pluginCreateOptions?: Array<{ id: string; commandId: string; pluginId: string; label: string }>;
  onRunTreeCommand?(commandId: string, pluginId: string, parentPath: string): void;
  onAddTemplate?(kind: "template" | "set"): void;
  onCreatePage?(parentPath: string): void;
  uiLocale: string;
  currentLocale: string;
  onSelect(name: string): void;
  onSelectFolder(path: string): void;
  onAreaChange(area: "documents" | "changes" | "settings"): void;
  onNavigate(name: string, headingId?: string): void;
  onHeadingSelect(id: string): void;
  onMoveTreeItem(
    sourceKey: string,
    targetKey: string,
    position: DropPosition
  ): void;
  onStructureApplied(
    plan: StructurePlan,
    result: StructureApplyResult
  ): void;
  onFolderApplied(folder: FolderSummary): void;
  children: ReactNode;
}) {
  const uiLang = useUiLang();
  const { t } = useTranslation();
  const [treeOpen, setTreeOpen] = useState(storedTreeOpen);
  const [treeWidth, setTreeWidth] = useState(storedTreeWidth);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [structureAction, setStructureAction] = useState<StructureAction>();
  const dragStart = useRef<{ x: number; width: number } | undefined>(undefined);
  const selectedPage = useMemo(
    () => props.navigation.pages.find((page) => page.name === props.selected),
    [props.navigation.pages, props.selected]
  );
  const selectedFolder = props.selectedFolder === ""
    ? {
        kind: "folder" as const,
        name: "",
        title: t("nav.allDocuments"),
        path: "",
        children: props.navigation.tree
      }
    : props.navigation.tree
    .flatMap(function collect(node): DocumentNavigationFolder[] {
      return node.kind === "folder"
        ? [node, ...node.children.flatMap(collect)]
        : [];
    })
    .find((folder) => folder.path === props.selectedFolder);

  useEffect(() => {
    try {
      navigationStorage()?.setItem(TREE_OPEN_KEY, String(treeOpen));
    } catch {
      // 個人設定を保存できなくてもツリーの操作は続けられる。
    }
  }, [treeOpen]);

  useEffect(() => {
    try {
      navigationStorage()?.setItem(TREE_WIDTH_KEY, String(treeWidth));
    } catch {
      // 個人設定を保存できなくてもツリーの操作は続けられる。
    }
  }, [treeWidth]);

  // One keydown listener for every default shortcut (shortcuts.ts). Screens register save,
  // edit and view switching while they are shown; the shell handles search, tree and help.
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const shortcutHandlers = useRef(new Map<ShortcutId, () => void>());
  const shortcutRegistry = useMemo(() => ({
    register(id: ShortcutId, handler: () => void) {
      shortcutHandlers.current.set(id, handler);
      return () => {
        if (shortcutHandlers.current.get(id) === handler) shortcutHandlers.current.delete(id);
      };
    },
    openHelp: () => setShortcutHelpOpen(true)
  }), []);
  const shortcutState = useRef({ canSearch: props.canSearch, area: props.area });
  shortcutState.current = { canSearch: props.canSearch, area: props.area };
  useEffect(() => {
    const isMac = isMacPlatform();
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const id = matchShortcut(event, isMac);
      if (!id) return;
      const state = shortcutState.current;
      if (id === "search") {
        if (!state.canSearch) return;
        event.preventDefault();
        setSearchOpen(true);
      } else if (id === "help") {
        event.preventDefault();
        setShortcutHelpOpen(true);
      } else if (id === "toggleTree") {
        if (state.area !== "documents" || window.innerWidth < 768) return;
        event.preventDefault();
        setTreeOpen((open) => !open);
      } else {
        const handler = shortcutHandlers.current.get(id);
        // Without a handler the browser keeps its own behaviour (Mod+S saves the page).
        if (!handler) return;
        event.preventDefault();
        handler();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function selectFromDrawer(name: string) {
    props.onSelect(name);
    setDrawerOpen(false);
  }

  function resizeBy(delta: number) {
    setTreeWidth((current) =>
      Math.min(MAX_TREE_WIDTH, Math.max(MIN_TREE_WIDTH, current + delta))
    );
  }

  function itemAction(
    action: "edit" | "move" | "archive",
    itemKey: string
  ) {
    if (itemKey.startsWith("page:")) {
      const pageId = itemKey.slice("page:".length);
      if (action === "move") setStructureAction({ type: "move-page", pageId });
      if (action === "archive") {
        setStructureAction({ type: "archive-page", pageId });
      }
      return;
    }
    const folderPath = itemKey.slice("folder:".length);
    if (action === "edit") {
      setStructureAction({ type: "update-folder", folderPath });
    }
    if (action === "move") {
      setStructureAction({ type: "move-folder", folderPath });
    }
    if (action === "archive") {
      setStructureAction({ type: "archive-folder", folderPath });
    }
  }

  return (
    <ShortcutContext.Provider value={shortcutRegistry}>
    <div
      className={`${styles.shell} ${props.area !== "documents" || props.workspace ? styles.adminShell : ""} ${props.workspace && props.area === "documents" ? styles.workspaceShell : ""}`}
      style={
        {
          "--navigation-width":
            props.area === "documents" && !props.workspace && treeOpen ? `${treeWidth}px` : "0px"
        } as React.CSSProperties
      }
    >
      <a className={styles.skipLink} href="#document-content">
        {t("nav.skipToContent")}
      </a>
      <aside lang={uiLang} className={styles.productRail} aria-label={t("nav.productRail")}>
        <div className={styles.productMark} aria-hidden="true">V</div>
        <IconTooltip label={t("nav.documents")}>
          <Button
            className={styles.railButton}
            aria-label={
              props.area === "documents" && !treeOpen
                ? t("nav.openDocumentNav")
                : t("nav.documents")
            }
            aria-pressed={props.area === "documents"}
            onPress={() => {
              if (props.area !== "documents") props.onAreaChange("documents");
              if (!treeOpen) setTreeOpen(true);
            }}
          ><Icon name="documents" size={20} /></Button>
        </IconTooltip>
        {props.gitChanges && <IconTooltip label={t("changes.title")}>
            <Button className={`${styles.railButton} ${styles.changeButton}`} aria-label={t("changes.rail", { count: props.gitChanges.uncommitted, ahead: props.gitChanges.ahead })} aria-pressed={props.area === "changes"} onPress={() => props.onAreaChange("changes")}>
              <Icon name="gitBranch" size={20} />
              {(props.gitChanges.uncommitted > 0 || props.gitChanges.ahead > 0) && <span className={styles.changeDot} aria-hidden="true" />}
            </Button>
        </IconTooltip>}
        {props.canConfigure && (
          <IconTooltip label={t("nav.settings")}>
            <Button
              className={styles.railButton}
              aria-label={`${t("nav.settings")}${props.diagnosticCount ? t("nav.diagnosticsSuffix", { count: props.diagnosticCount }) : ""}`}
              aria-pressed={props.area === "settings"}
              onPress={() => props.onAreaChange("settings")}
            ><Icon name="settings" size={20} /></Button>
          </IconTooltip>
        )}
      </aside>
      <header lang={uiLang} className={styles.header}>
        <div className={styles.headerLeading}>
          {props.gitChanges && <Button className={`${styles.mobileMenu} ${styles.changeButton}`} aria-label={t("changes.rail", { count: props.gitChanges.uncommitted, ahead: props.gitChanges.ahead })} onPress={() => props.onAreaChange("changes")}>
            <Icon name="gitBranch" size={18} />
            {(props.gitChanges.uncommitted > 0 || props.gitChanges.ahead > 0) && <span className={styles.changeDot} aria-hidden="true" />}
          </Button>}
          <Button
            className={styles.mobileMenu}
            aria-label={t("nav.openDocumentNav")}
            onPress={() => setDrawerOpen(true)}
          >
            <Icon name="menu" size={18} />
          </Button>
          {props.canConfigure && (
            <Button
              className={styles.mobileSettings}
              aria-label={
                props.area === "settings"
                  ? t("nav.documents")
                  : t("nav.settings")
              }
              onPress={() =>
                props.onAreaChange(props.area === "settings" ? "documents" : "settings")
              }
            ><Icon name={props.area === "settings" ? "documents" : "settings"} size={18} /></Button>
          )}
          <div>
            <strong>Vellym</strong>
            <span>{t("product.workspace")}</span>
          </div>
        </div>
        {props.canSearch && (
          <Button
            className={styles.searchButton}
            aria-label={t("search.openFullText")}
            onPress={() => setSearchOpen(true)}
          >
            <Icon name="search" size={16} />
            <span className={styles.searchLabel}>
              {t("search.open")}
            </span>
            <kbd>⌘ K</kbd>
          </Button>
        )}
      </header>
      {props.area === "documents" && !props.workspace && <aside lang={uiLang}
        className={styles.navigation}
        aria-label={t("nav.documentNav")}
        aria-hidden={!treeOpen}
      >
        <div className={styles.navigationContent}>
          <div className={styles.navigationHeader}>
            <IconTooltip label={t("nav.closeDocumentNav")}>
              <Button
                className={styles.desktopToggle}
                aria-label={t("nav.closeDocumentNav")}
                onPress={() => setTreeOpen(false)}
              >
                <Icon name="chevronLeft" size={18} />
              </Button>
            </IconTooltip>
            <h2>{t("nav.documents")}</h2>
            <div>
              <span>{props.navigation.pages.length}</span>
              {props.canManage && (
                <MenuTrigger>
                  <Button
                    className={`${styles.manageButton} create-action`}
                    isDisabled={!props.structureAvailable}
                    aria-label={t("nav.create")}
                  >
                    <Icon name="create" size={16} />
                  </Button>
                  <Popover lang={uiLang} className={styles.createPopover}>
                    <Menu
                      className={`${styles.createMenu} create-action`}
                      aria-label={t("nav.create")}
                      onAction={(key) => {
                        const id = String(key);
                        if (id === "page" && props.onCreatePage) { props.onCreatePage(""); return; }
                        if (id === "template" || id === "set") {
                          props.onAddTemplate?.(id);
                          return;
                        }
                        if (id !== "page" && id !== "folder") {
                          const command = props.pluginCreateOptions?.find((item) => item.id === id);
                          if (command) {
                            props.onRunTreeCommand?.(command.commandId, command.pluginId, "");
                          }
                          return;
                        }
                        setStructureAction({
                          type: id === "page" ? "create-page" : "create-folder",
                          parentPath: "",
                          chooseParent: true
                        });
                      }}
                    >
                      <MenuItem id="page" className={styles.createMenuItem}>
                        {t("nav.page")}
                      </MenuItem>
                      <MenuItem id="folder" className={styles.createMenuItem}>
                        {t("nav.folder")}
                      </MenuItem>
                      <MenuItem id="template" className={styles.createMenuItem}>{t("nav.createFromTemplate")}</MenuItem>
                      <MenuItem id="set" className={styles.createMenuItem}>{t("nav.createSet")}</MenuItem>
                      {(props.pluginCreateOptions ?? []).map((option) => (
                        <MenuItem
                          key={option.id}
                          id={option.id}
                          className={styles.createMenuItem}
                        >
                          {option.label}
                        </MenuItem>
                      ))}
                    </Menu>
                  </Popover>
                </MenuTrigger>
              )}
            </div>
          </div>
          <DocumentTree
            nodes={props.navigation.tree}
            projectRoot={props.projectRoot}
            selected={props.selected}
            selectedFolder={props.selectedFolder}
            canManage={props.canManage}
            onSelect={props.onSelect}
            onSelectFolder={props.onSelectFolder}
            createOptions={props.pluginCreateOptions ?? []}
            onCreate={(kind, parentPath) => {
              if (kind === "page" && props.onCreatePage) { props.onCreatePage(parentPath); return; }
              if (kind !== "page" && kind !== "folder") {
                const command = props.pluginCreateOptions?.find((item) => item.id === kind);
                if (command) props.onRunTreeCommand?.(command.commandId, command.pluginId, parentPath);
                return;
              }
              setStructureAction({
                type: kind === "page" ? "create-page" : "create-folder",
                parentPath
              });
            }}
            onItemAction={itemAction}
            onMoveItem={
              props.structureAvailable ? props.onMoveTreeItem : undefined
            }
          />
        </div>
        {treeOpen && (
          <div
            className={styles.resizeHandle}
            role="separator"
            aria-label={t("nav.documentNavWidth")}
            aria-orientation="vertical"
            aria-valuemin={MIN_TREE_WIDTH}
            aria-valuemax={MAX_TREE_WIDTH}
            aria-valuenow={treeWidth}
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                resizeBy(-12);
              }
              if (event.key === "ArrowRight") {
                event.preventDefault();
                resizeBy(12);
              }
            }}
            onPointerDown={(event) => {
              dragStart.current = { x: event.clientX, width: treeWidth };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = dragStart.current;
              if (!start) return;
              setTreeWidth(
                Math.min(
                  MAX_TREE_WIDTH,
                  Math.max(MIN_TREE_WIDTH, start.width + event.clientX - start.x)
                )
              );
            }}
            onPointerUp={(event) => {
              dragStart.current = undefined;
              event.currentTarget.releasePointerCapture(event.pointerId);
            }}
          />
        )}
      </aside>}
      <div className={styles.contentColumn}>
        {props.workspace && props.area === "documents" ? null : props.area === "documents" ? (
          selectedFolder ? (
            selectedFolder.path ? <nav className={styles.breadcrumbs} aria-label={t("nav.breadcrumb")}>
              <ol>
                <li><AppButton onClick={() => props.onSelectFolder("")}>{t("nav.allDocuments")}</AppButton></li>
                {selectedFolder.path.split("/").map((item, index, all) => (
                  <li key={`${item}:${index}`} aria-current={index === all.length - 1 ? "page" : undefined}>
                    {index === all.length - 1 ? selectedFolder.title : (
                      <AppButton
                        onClick={() => props.onSelectFolder(all.slice(0, index + 1).join("/"))}
                      >
                        {props.folders.find((folder) =>
                          folder.path === all.slice(0, index + 1).join("/")
                        )?.title ?? item}
                      </AppButton>
                    )}
                  </li>
                ))}
              </ol>
            </nav> : <div className={styles.breadcrumbPlaceholder} />
          ) : <Breadcrumbs
            page={selectedPage}
            folders={props.folders}
            onSelectFolder={props.onSelectFolder}
          />
        ) : <div className={styles.breadcrumbPlaceholder} />}
        {props.area === "documents" && !props.workspace && props.headings.length > 0 && <DocumentOutline
          compact
          headings={props.headings}
          pageId={props.selected}
          onSelect={props.onHeadingSelect}
        />}
        <main id="document-content" className={styles.content} tabIndex={-1}>
          {props.children}
          {props.area === "documents" && !props.workspace && selectedPage && !props.selectedFolder && (
            <nav className={styles.pageTurner} aria-label={t("nav.previousDocuments")}>
              {selectedPage.previous ? (
                <AppButton onClick={() => props.onNavigate(selectedPage.previous!.name)}>
                  <small>{t("nav.previous")}</small><strong>← {selectedPage.previous.title}</strong>
                </AppButton>
              ) : <span />}
              {selectedPage.next ? (
                <AppButton onClick={() => props.onNavigate(selectedPage.next!.name)}>
                  <small>{t("nav.next")}</small><strong>{selectedPage.next.title} →</strong>
                </AppButton>
              ) : <span />}
            </nav>
          )}
        </main>
      </div>
      {props.area === "documents" && !props.workspace && props.headings.length > 0 && <aside className={styles.outlineColumn}>
        <DocumentOutline
          headings={props.headings}
          pageId={props.selected}
          onSelect={props.onHeadingSelect}
        />
      </aside>}
      <ModalOverlay
        className={styles.overlay}
        isOpen={drawerOpen}
        onOpenChange={setDrawerOpen}
        isDismissable
      >
        <Modal lang={uiLang} className={styles.drawer}>
          <Dialog aria-label={t("nav.documentNav")} className={styles.dialog}>
            <div className={styles.drawerHeader}>
              <h2>{t("nav.documents")}</h2>
              <Button
                className={styles.closeButton}
                aria-label={t("nav.closeDocumentNav")}
                onPress={() => setDrawerOpen(false)}
              >
                <Icon name="close" size={18} />
              </Button>
            </div>
            <DocumentTree
              nodes={props.navigation.tree}
              projectRoot={props.projectRoot}
              selected={props.selected}
              selectedFolder={props.selectedFolder}
              canManage={props.canManage}
              onSelect={selectFromDrawer}
              onSelectFolder={(path) => {
                props.onSelectFolder(path);
                setDrawerOpen(false);
              }}
              createOptions={props.pluginCreateOptions ?? []}
              onCreate={(kind, parentPath) => {
                setDrawerOpen(false);
                if (kind === "page" && props.onCreatePage) { props.onCreatePage(parentPath); return; }
                if (kind !== "page" && kind !== "folder") {
                  const command = props.pluginCreateOptions?.find((item) => item.id === kind);
                  if (command) props.onRunTreeCommand?.(command.commandId, command.pluginId, parentPath);
                  return;
                }
                setStructureAction({
                  type: kind === "page" ? "create-page" : "create-folder",
                  parentPath
                });
              }}
              onItemAction={(action, itemKey) => {
                setDrawerOpen(false);
                itemAction(action, itemKey);
              }}
              onMoveItem={
                props.structureAvailable ? props.onMoveTreeItem : undefined
              }
            />
          </Dialog>
        </Modal>
      </ModalOverlay>
      {props.canSearch && (
        <SearchDialog
          isOpen={searchOpen}
          onOpenChange={setSearchOpen}
          onSelect={props.onNavigate}
          locale={props.currentLocale}
        />
      )}
      <StructureActionDialog
        action={structureAction}
        pages={props.pages}
        folders={props.folders}
        uiLocale={props.uiLocale}
        onOpenChange={(open) => {
          if (!open) setStructureAction(undefined);
        }}
        onApplied={props.onStructureApplied}
        onFolderApplied={props.onFolderApplied}
      />
      <KeyboardShortcutsDialog isOpen={shortcutHelpOpen} onClose={() => setShortcutHelpOpen(false)} />
    </div>
    </ShortcutContext.Provider>
  );
}
