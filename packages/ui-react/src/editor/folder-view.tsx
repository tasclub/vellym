import type { DocumentNavigationFolder } from "@vellym-internal/core";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { Button as AriaButton, MenuTrigger } from "react-aria-components";
import { CreateMenu } from "../shell/document-tree.js";
import { CreateContext } from "../shell/workspace-shell.js";
import { Icon } from "../shared/icon.js";
import { KindIcon } from "../shared/kind-icon.js";
import { Button } from "../shared/button.js";
import styles from "./folder-view.module.css";

export function FolderView(props: {
  folder?: DocumentNavigationFolder;
  onSelectPage(name: string): void;
  onSelectFolder(path: string): void;
  onCreatePage?(): void;
}) {
  const { t } = useTranslation();
  const creation = useContext(CreateContext);
  const actions = creation?.enabled && <MenuTrigger>
    <AriaButton data-testid="folder-add" className={styles.addButton}>+ {t("nav.create")}</AriaButton>
    <CreateMenu label={t("nav.create")} options={creation.options}
      onCreate={kind => creation.create(kind, props.folder?.path ?? "")} />
  </MenuTrigger>;
  if (!props.folder) {
    return (
      <section className={styles.empty} aria-labelledby="empty-title">
        <p>{t("folder.empty.kicker")}</p>
        <h1 id="empty-title">{t("folder.empty.title")}</h1>
        {actions}
        {props.onCreatePage && (
          <Button
            className={styles.emptyCta}
            onClick={props.onCreatePage}
          >
            {t("folder.empty.createFirst")}
          </Button>
        )}
      </section>
    );
  }
  return (
    <section className={styles.folder} aria-labelledby="folder-title">
      <header>
        <div>
        <p>{t("folder.kicker")}</p>
        <h1 id="folder-title">{props.folder.title}</h1>
        </div>
        {actions}
      </header>
      {props.folder.children.length === 0 ? (
        <p className={styles.emptyRow}>{t("folder.emptyRow")}</p>
      ) : (
        <ul>
          {props.folder.children.map((child) => (
            <li key={child.kind === "folder" ? child.path : child.name}>
              <Button onClick={() => child.kind === "folder"
                ? props.onSelectFolder(child.path)
                : props.onSelectPage(child.name)}>
                <span className={styles.icon}>
                  {child.kind === "folder" ? (
                    <Icon name="folder" size={18} />
                  ) : (
                    <KindIcon resourceKind={child.resourceKind} size={18} />
                  )}
                </span>
                <strong>{child.title}</strong>
                <small>
                  {child.kind === "folder"
                    ? t("folder.kindFolder")
                    : t("folder.kindPage")}
                </small>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
