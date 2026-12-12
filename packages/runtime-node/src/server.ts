import { access, readFile, realpath, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { watch, type FSWatcher } from "chokidar";
import {
  API_SCHEMA_VERSION,
  fileNameFromTitle,
  normalizeLocale,
  projectLocales,
  resolveDefaultLocale,
  type Diagnostic
} from "@vellym-internal/core";
import {
  applyContentRootChange,
  applyUiLanguage,
  loadConfig,
  planContentRootChange,
  type ContentRootPlan
} from "./config.js";
import { RuntimeError } from "./errors.js";
import { savePluginFile } from "./plugin-files.js";
import { readAsset, saveAsset, saveFontAsset } from "./assets.js";
import { fetchGoogleFont } from "./fonts.js";
import { readGitHistory } from "./git-history.js";
import { readGitChanges, writeGitChanges, readChangeDiff } from "./git-changes.js";
import {
  createPluginResource,
  deletePluginResource,
  parsePluginResourceDraft,
  pluginResourceRelativePath
} from "./plugin-resources.js";
import type {
  PluginInputValue,
  PluginResourceRecord
} from "@vellym/plugin-api";
import {
  buildPluginViewFromSnapshot,
  loadPlugins,
  pluginKinds,
  resolveCommandInputs,
  type PluginRegistry,
  type PluginViewRow
} from "./plugins.js";
import { parseFolderPatch, saveFolder } from "./folder-store.js";
import { parsePagePatch, savePage } from "./page-store.js";
import { isInside } from "./path-utils.js";
import {
  unknownKindGroups,
  editablePage,
  editableFolder,
  loadRepository,
  localizedFolderSummaries,
  localizedPage,
  localizedPageSummaries,
  localizedSearchRepository,
  pageSummaries
} from "./repository.js";
import { applyInit, planInit, type InitRequest } from "./setup-init.js";
import { applyAdd, planAdd, type AddRequest, type AddPlan } from "./setup-add.js";
import { loadCatalog } from "./catalog/load.js";
import { pluginResourceTemplates, pluginGuideSections, detectOfficialPlugins } from "./plugins.js";
import { appendGuideSection } from "./vellym-guide.js";
async function setupHostVersion(): Promise<string> {
  for (const relative of ["../package.json", "../../vellym/package.json"]) {
    try {
      const manifest = JSON.parse(await readFile(new URL(relative, import.meta.url), "utf8"));
      if (manifest.name === "vellym" && typeof manifest.version === "string") return manifest.version;
    } catch { /* Try the workspace location. */ }
  }
  throw new Error("Cannot determine the Vellym version");
}
import {
  applySlugMigration,
  planSlugMigration,
  type SlugMigrationPlan
} from "./slug-migration.js";
import {
  applyStructureUndo,
  applyStructureChange,
  listArchived,
  planStructureChange,
  type StructurePlan,
  type StructureUndoPlan
} from "./structure.js";
import type { LoadedConfig, RepositorySnapshot } from "./types.js";

// 応答すべてに付ける防御的なheader。
// nosniffはContent-Typeを厳密化した意味を保つために必須で、
// これがないとbrowserが中身を推測して別種のresourceとして解釈しうる。
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer"
} as const;

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(value));
}

function envelope(data: unknown, diagnostics: Diagnostic[] = []): unknown {
  return { apiSchemaVersion: API_SCHEMA_VERSION, data, diagnostics };
}

function localeRequest(
  url: URL,
  config: Pick<LoadedConfig["config"], "ui" | "i18n">
): { defaultLocale: string; requestedLocale: string; uiLocale: string } {
  const defaultLocale = resolveDefaultLocale(config);
  const raw = url.searchParams.get("locale") ?? defaultLocale;
  const normalized = normalizeLocale(raw);
  if (!normalized.valid) {
    throw new RuntimeError(
      `locale「${raw}」はVellymで利用できる形式ではありません`,
      400,
      "INVALID_LOCALE"
    );
  }
  const requestedLocale = normalized.canonical!;
  const uiLocale = requestedLocale === "ja" || requestedLocale === "en"
    ? requestedLocale
    : config.ui.language;
  return { defaultLocale, requestedLocale, uiLocale };
}

function availableProjectLocales(
  snapshot: RepositorySnapshot,
  defaultLocale: string
): string[] {
  return [...new Set([
    ...projectLocales(
      [],
      [...snapshot.folderResources.values()].map(({ resource }) => resource),
      defaultLocale
    ),
    ...snapshot.pages.flatMap((entry) => [
      ...(entry.configuredBaseLocale ? [entry.configuredBaseLocale] : []),
      ...(entry.availableLocales ?? [])
    ])
  ])];
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  if ((request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase() !== "application/json") {
    throw new RuntimeError("Expected application/json", 415, "INVALID_JSON");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 1024 * 1024) {
      throw new RuntimeError(
        "リクエストが大きすぎます",
        413,
        "BODY_LIMIT"
      );
    }
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RuntimeError(
      "JSONを解析できません",
      400,
      "INVALID_JSON"
    );
  }
}

// UI bundleが実際に含みうる拡張子だけを持つ。未知の拡張子は
// text/htmlとして解釈させず、ダウンロード扱いになる既定値へ落とす。
const CONTENT_TYPES = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"]
]);

function contentTypeFor(extension: string): string {
  return CONTENT_TYPES.get(extension) ?? "application/octet-stream";
}

// Viteのbundleは静的サイトのsubdirectory配信に備えて相対asset URLを持つ。
// dev serverのSPA fallbackでそのまま返すと、深いlocale URLでは
// /en/pages/<slug>/assets/... と解決されるため、動的版だけ配信rootへ固定する。
export function dynamicIndexHtml(body: Buffer): Buffer {
  return Buffer.from(
    body.toString("utf8")
      .replaceAll('href="./assets/', 'href="/assets/')
      .replaceAll('src="./assets/', 'src="/assets/')
      // import mapの値も同じ理由で配信rootへ固定する。**属性ではなく
      // script要素の本文にあるため、上の置換では拾えない。**
      // 相対のままだと`/ja/pages/<slug>`で`/ja/pages/assets/...`へ解決され、
      // プラグインからのReactの読み込みだけが静かに404になる。
      .replaceAll('"./assets/vellym-', '"/assets/vellym-')
      .replace('href="./favicon.png"', 'href="/favicon.png"'),
    "utf8"
  );
}

export function contentSecurityPolicy(html: string, frameAncestors = true): string {
  const hashes = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)]
    .filter((match) => !/\bsrc\s*=/i.test(match[1]!))
    .map((match) => `'sha256-${createHash("sha256").update(match[2]!).digest("base64")}'`);
  return [
    "default-src 'self'",
    `script-src 'self'${hashes.length ? ` ${[...new Set(hashes)].join(" ")}` : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(frameAncestors ? ["frame-ancestors 'none'"] : [])
  ].join("; ");
}

export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

// Hostヘッダのhost部分だけを取り出す。"127.0.0.1:4173"→"127.0.0.1"、
// "[::1]:4173"→"[::1]"。portは許可判定に使わない。
function hostName(header: string | undefined): string {
  const value = (header ?? "").trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end < 0 ? value : value.slice(0, end + 1);
  }
  const separator = value.indexOf(":");
  return separator < 0 ? value : value.slice(0, separator);
}

// loopbackへbindしている間は、DNS rebindingで外部サイトから
// ローカルのAPIへ到達されないようHostを限定する。
// 利用者が明示的に外部bindを選んだ場合は到達に使うhost名を決められないため、
// 起動時の警告へ委ねて許可する。
function assertAllowedHost(
  header: string | undefined,
  allowed: ReadonlySet<string>
): void {
  if (!allowed.size) return;
  if (allowed.has(hostName(header))) return;
  throw new RuntimeError(
    "許可されていないHostです",
    403,
    "HOST"
  );
}

function assertAllowedOrigin(
  method: string | undefined,
  origin: string | undefined,
  host: string | undefined
): void {
  if (method === "GET" || !origin) return;
  try {
    if (host && new URL(origin).host === host) return;
  } catch {
    // 不正なOriginは下で拒否する。
  }
  throw new RuntimeError(
    "許可されていないOriginです",
    403,
    "ORIGIN"
  );
}

function reloadFailureSnapshot(
  current: RepositorySnapshot,
  error: unknown
): RepositorySnapshot {
  return {
    ...current,
    diagnostics: [
      ...current.diagnostics.filter(
        (item) => item.code !== "REPOSITORY_RELOAD"
      ),
      {
        file: ".",
        severity: "error",
        code: "REPOSITORY_RELOAD",
        message: error instanceof Error ? error.message : String(error)
      }
    ]
  };
}

function objectInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RuntimeError("入力が不正です", 400, "SETUP_INPUT");
  }
  return value as Record<string, unknown>;
}

function assertPlanHash(value: unknown): asserts value is string {
  if (typeof value !== "string") {
    throw new RuntimeError("plan hashが必要です", 400, "SETUP_PLAN_HASH");
  }
}

/** Localize catalog presentation without interpreting contributed resource kinds. */
function localizedCatalog(value: unknown, language: "ja" | "en"): unknown {
  if (Array.isArray(value)) return value.map(item => localizedCatalog(item, language));
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("ja" in record && "en" in record) return record[language];
    return Object.fromEntries(Object.entries(record).map(([key, item]) =>
      [key, localizedCatalog(item, language)]));
  }
  return value;
}

function diagnostic(
  code: string,
  message: string,
  itemPath?: string
): Diagnostic {
  return {
    file: ".",
    severity: "error",
    code,
    message,
    ...(itemPath ? { path: itemPath } : {})
  };
}

export async function startDevServer(options: {
  configPath: string;
  uiRoot: string;
  host?: string;
  port: number;
  /** Embedders may disable image writes independently of read access. */
  editorPolicy?: { images: boolean };
  /**
   * 実行中のVellym本体のversion。`engines.vellym`の判定に使う。
   * 省略するとプラグインを読み込まない。
   */
  hostVersion?: string;
  /** Package names of the official plugins the initial setup uses when the project has them installed. */
  officialPlugins?: readonly string[];
}): Promise<{ url: string; close(): Promise<void> }> {
  // The served index.html and its CSP (hashes of its inline scripts), made again only when the file changes.
  let indexCache: { source: Buffer; body: Buffer; csp: string } | undefined;
  const servedIndex = (source: Buffer) => {
    if (!indexCache?.source.equals(source)) {
      const body = dynamicIndexHtml(source);
      indexCache = { source, body, csp: contentSecurityPolicy(body.toString("utf8")) };
    }
    return indexCache;
  };
  const host = options.host ?? "127.0.0.1";
  const allowedHosts: ReadonlySet<string> = isLoopbackHost(host)
    ? new Set(["localhost", "127.0.0.1", "[::1]", host.toLowerCase()])
    : new Set<string>();
  let configPath = path.resolve(options.configPath);
  const projectRoot = path.dirname(configPath);
  let loadedConfig: LoadedConfig | undefined;
  let snapshot: RepositorySnapshot | undefined;
  // プラグインが解釈できるkindと、そのうち文書ツリーへ出すもの。
  // 読み込み直すたびに解決し直す。
  let kindOptions: ReturnType<typeof pluginKinds> = {
    knownKinds: new Set<string>(),
    treeKinds: new Set<string>(),
    projections: new Map(),
    recordSetValidators: new Map(),
    kindSchemas: new Map()
  };
  let pluginDiagnostics: Diagnostic[] = [];
  let pluginRegistry: PluginRegistry | undefined;
  let state: "setup" | "config-error" | "ready" = "setup";
  let configDiagnostics: Diagnostic[] = [];
  let watcher: FSWatcher | undefined;
  let watcherState: "connecting" | "connected" | "error" = "connecting";
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcherRetryTimer: ReturnType<typeof setTimeout> | undefined;
  const clients = new Set<ServerResponse>();

  const publishChange = (kind = "repository-change") => {
    version += 1;
    for (const client of clients) {
      client.write(
        `data: ${JSON.stringify({
          version,
          kind,
          watcher: watcherState
        })}\n\n`
      );
    }
  };

  const closeWatcher = async () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (watcherRetryTimer) clearTimeout(watcherRetryTimer);
    watcherRetryTimer = undefined;
    if (watcher) await watcher.close();
    watcher = undefined;
    watcherState = "connecting";
  };

  const startWatcher = () => {
    if (!loadedConfig || watcher) return;
    watcherState = "connecting";
    // External asset stores (including NAS mounts) are intentionally not watched.
    // Only files below contentRoot participate in repository invalidation.
    const activeWatcher = watch(loadedConfig.contentRoot, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: [/(^|[/\\])\.[^/\\]*\.vellym-[^/\\]*\.tmp$/, /(^|[/\\])\.git([/\\]|$)/]
    });
    watcher = activeWatcher;
    activeWatcher.once("ready", () => {
      if (watcher !== activeWatcher) return;
      watcherState = "connected";
      publishChange("watcher-ready");
    });
    activeWatcher.on("all", () => {
      if (watcher !== activeWatcher) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!loadedConfig || !snapshot) return;
        try {
          snapshot = await loadRepository(loadedConfig.contentRoot, snapshot, kindOptions);
        } catch (error) {
          snapshot = reloadFailureSnapshot(snapshot, error);
        }
        publishChange();
      }, 100);
    });
    activeWatcher.on("error", (error) => {
      if (watcher !== activeWatcher) return;
      if (snapshot) snapshot = reloadFailureSnapshot(snapshot, error);
      watcherState = "error";
      publishChange("watcher-error");
      if (watcherRetryTimer) clearTimeout(watcherRetryTimer);
      watcherRetryTimer = setTimeout(async () => {
        watcherRetryTimer = undefined;
        if (watcher !== activeWatcher) return;
        await activeWatcher.close();
        watcher = undefined;
        startWatcher();
      }, 1000);
    });
  };

  const activateReady = async () => {
    const nextConfig = await loadConfig(configPath);
    // プラグインの失敗は診断になるだけで、serverの起動を妨げない。
    const registry = options.hostVersion
      ? await loadPlugins({
          configDir: path.dirname(nextConfig.configPath),
          packageNames: nextConfig.config.plugins,
          hostVersion: options.hostVersion
        })
      : undefined;
    const nextKinds: ReturnType<typeof pluginKinds> = registry
      ? pluginKinds(registry)
      : {
          knownKinds: new Set<string>(),
          treeKinds: new Set<string>(),
          projections: new Map(),
          recordSetValidators: new Map(),
          kindSchemas: new Map()
        };
    // Plugin validators may ask whether an asset (a font file) is there.
    nextKinds.assetsRoot = nextConfig.assetsRoot;
    const nextSnapshot = await loadRepository(
      nextConfig.contentRoot,
      undefined,
      nextKinds
    );
    await closeWatcher();
    loadedConfig = nextConfig;
    kindOptions = nextKinds;
    pluginDiagnostics = registry?.diagnostics ?? [];
    pluginRegistry = registry;
    snapshot = nextSnapshot;
    configDiagnostics = [];
    state = "ready";
    startWatcher();
  };

  try {
    await access(configPath);
    try {
      await activateReady();
    } catch (error) {
      const runtime =
        error instanceof RuntimeError
          ? error
          : new RuntimeError(
              error instanceof Error ? error.message : String(error),
              500,
              "CONFIG_ERROR"
            );
      state = "config-error";
      configDiagnostics = [
        diagnostic(
          runtime.code,
          runtime.message.replaceAll(projectRoot, ".")
        )
      ];
    }
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      state = "setup";
    } else {
      state = "config-error";
      configDiagnostics = [
        diagnostic(
          "CONFIG_ACCESS",
          "設定ファイルへアクセスできません"
        )
      ];
    }
  }

  const requireReady = (): {
    loadedConfig: LoadedConfig;
    snapshot: RepositorySnapshot;
  } => {
    if (state !== "ready" || !loadedConfig || !snapshot) {
      throw new RuntimeError(
        "プロジェクトは利用可能な状態ではありません",
        409,
        "PROJECT_NOT_READY"
      );
    }
    return { loadedConfig, snapshot };
  };

  const requireSetup = () => {
    if (state !== "setup") {
      throw new RuntimeError(
        "セットアップを開始できる状態ではありません",
        409,
        "SETUP_NOT_AVAILABLE"
      );
    }
  };

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      assertAllowedHost(request.headers.host, allowedHosts);
      assertAllowedOrigin(
        request.method,
        request.headers.origin,
        request.headers.host
      );
      if (url.pathname === "/api/v1/fonts/google" && request.method === "POST") {
        const { loadedConfig: config } = requireReady();
        json(response, 200, envelope(await fetchGoogleFont(config, await readJson(request))));
        return;
      }
      if (url.pathname === "/api/v1/assets" && request.method === "GET") {
        const { loadedConfig: config } = requireReady();
        const asset = await readAsset(config.assetsRoot, url.searchParams.get("path") ?? "");
        response.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": asset.mime, "Content-Length": asset.body.length });
        response.end(asset.body);
        return;
      }
      if (url.pathname === "/api/v1/assets" && request.method === "POST") {
        const { loadedConfig: config } = requireReady();
        const mime = (request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
        const isFontAsset = mime.startsWith("font/") || mime === "text/plain";
        if (options.editorPolicy?.images === false && !isFontAsset) {
          throw new RuntimeError("Image writes are disabled", 403, "ASSET_DISABLED");
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > config.assetsMaxBytes) throw new RuntimeError("Image is too large", 413, "ASSET_LIMIT");
          chunks.push(Buffer.from(chunk));
        }
        const families = url.searchParams.getAll("family");
        if (families.length > 1) throw new RuntimeError("Invalid font family", 400, "ASSET_PATH");
        const body = Buffer.concat(chunks);
        const saved = isFontAsset
          ? await saveFontAsset(config, body, mime, families[0])
          : await saveAsset(config, body, mime);
        json(response, 201, envelope(saved));
        return;
      }
      if (
        url.pathname === "/api/v1/bootstrap" &&
        request.method === "GET"
      ) {
        const localeState = localeRequest(
          url,
          loadedConfig?.config ?? { ui: { language: "ja" } }
        );
        json(
          response,
          200,
          envelope(
            {
              state,
              project: {
                projectRoot,
                contentRoot:
                  loadedConfig?.config.contentRoot ?? "docs",
                resolvedContentRoot:
                  loadedConfig?.contentRoot ?? path.join(projectRoot, "docs"),
                language: loadedConfig?.config.ui.language ?? "ja",
                defaultLocale: localeState.defaultLocale,
                requestedLocale: localeState.requestedLocale,
                resolvedLocale: localeState.requestedLocale,
                uiLocale: localeState.uiLocale,
                availableLocales: snapshot
                  ? availableProjectLocales(snapshot, localeState.defaultLocale)
                  : [localeState.defaultLocale],
                configPath: path.relative(projectRoot, configPath) || "vellym.config.yaml"
              },
              // 文書ツリーの追加メニューへ並べるプラグインのコマンドと、
              // 種別ごとのアイコン。**hostは種別名からアイコンを推測しない。**
              plugins: {
                // ブラウザ側の`activate(host)`へ渡す版。プラグインが
                // 自分で振る舞いを変えたいときの手掛かりになる。
                ...(options.hostVersion ? { hostVersion: options.hostVersion } : {}),
                // ブラウザ側エントリの読み込み先。**同一originの相対URL。**
                // 宣言していないプラグインは並ばない。
                browserEntries: (pluginRegistry?.plugins ?? [])
                  .filter((plugin) => plugin.browserEntry)
                  .map((plugin) => ({
                    id: plugin.id,
                    url: `/plugins/${plugin.id}/${plugin.browserEntry}`,
                    ...(plugin.browserStyles?.length
                      ? { styles: plugin.browserStyles.map((style) => `/plugins/${plugin.id}/${style}`) }
                      : {})
                  })),
                kindIcons: Object.fromEntries(
                  (pluginRegistry?.plugins ?? []).flatMap((plugin) =>
                    plugin.kinds
                      .filter((contribution) => contribution.icon)
                      .map((contribution) => [contribution.kind, contribution.icon!])
                  )
                ),
                documentTreeCommands: (pluginRegistry?.plugins ?? []).flatMap((plugin) =>
                  plugin.commands
                    .filter((command) => command.placement === "document-tree")
                    .map((command) => {
                      // ツリーの追加メニューには対象が無い。開いている資源に
                      // 依存しない入力だけが宣言できる。
                      const inputs = resolveCommandInputs(command, {
                        locale: localeState.uiLocale,
                        isStatic: false,
                        records: (kind) =>
                          (snapshot?.definitionRecords ?? []).filter(
                            (record) => record.kind === kind
                          )
                      });
                      return {
                        id: command.id,
                        pluginId: plugin.id,
                        title: command.title,
                        ...(command.saveOnCreate ? { saveOnCreate: true } : {}),
                        ...(command.createsKind ? { createsKind: command.createsKind } : {}),
                        ...(command.blankLabel ? { blankLabel: command.blankLabel } : {}),
                        ...(command.createHint ? { createHint: command.createHint } : {}),
                        ...(inputs ? { inputs } : {})
                      };
                    })
                )
              },
              capabilities: {
                repository: state === "ready",
                editing: state === "ready",
                search: state === "ready",
                structure: state === "ready",
                setup: state === "setup",
                live: true
              }
            },
            // プラグインの失敗も状態として返す。起動は妨げないが、
            // 「入れたのに出てこない」理由を利用者が知れるようにする。
            [...configDiagnostics, ...pluginDiagnostics]
          )
        );
        return;
      }
      if (
        url.pathname === "/api/v1/setup/catalog" &&
        request.method === "GET"
      ) {
        if (state !== "setup" && state !== "ready") requireSetup();
        const language = url.searchParams.get("language") === "en" ? "en" : "ja";
        const resources = pluginResourceTemplates(pluginRegistry?.plugins ?? []);
        json(response, 200, envelope(localizedCatalog(loadCatalog(resources), language)));
        return;
      }
      if (
        url.pathname === "/api/v1/setup/plan" &&
        request.method === "POST"
      ) {
        requireSetup();
        const input = objectInput(await readJson(request));
        const plugins = detectOfficialPlugins(projectRoot, options.officialPlugins ?? []);
        const base = await planInit(projectRoot, {
          ...input as unknown as InitRequest,
          plugins: plugins.installed,
          guideSections: [],
          ...(options.hostVersion ? { hostVersion: options.hostVersion } : {})
        });
        const registry = await loadPlugins({ configDir: path.join(projectRoot, base.request.root), packageNames: base.request.plugins.map(p => typeof p === "string" ? p : p.name), hostVersion: options.hostVersion ?? base.request.hostVersion ?? await setupHostVersion() });
        const plan = await planInit(projectRoot, { ...base.request, guideSections: pluginGuideSections(registry.plugins, base.request.language) });
        const nextConfigPath = path.join(projectRoot, plan.request.root, "vellym.config.yaml");
        json(response, 200, envelope({ ...plan, plugins, configPath: nextConfigPath }));
        return;
      }
      if (
        url.pathname === "/api/v1/setup/apply" &&
        request.method === "POST"
      ) {
        requireSetup();
        const raw = objectInput(await readJson(request));
        assertPlanHash(raw.planHash);
        const input = objectInput(raw.request);
        const plugins = detectOfficialPlugins(projectRoot, options.officialPlugins ?? []);
        const base = await planInit(projectRoot, {
          ...input as unknown as InitRequest,
          plugins: plugins.installed,
          guideSections: [],
          ...(options.hostVersion ? { hostVersion: options.hostVersion } : {})
        });
        const registry = await loadPlugins({ configDir: path.join(projectRoot, base.request.root), packageNames: base.request.plugins.map(p => typeof p === "string" ? p : p.name), hostVersion: options.hostVersion ?? base.request.hostVersion ?? await setupHostVersion() });
        const plan = await planInit(projectRoot, { ...base.request, guideSections: pluginGuideSections(registry.plugins, base.request.language) });
        if (plan.planHash !== raw.planHash) {
          throw new RuntimeError(
            "preview後に対象が変更されました。もう一度確認してください",
            409,
            "SETUP_PLAN_CONFLICT"
          );
        }
        await applyInit(plan);
        configPath = path.join(projectRoot, plan.request.root, "vellym.config.yaml");
        await activateReady();
        publishChange("setup-complete");
        json(
          response,
          200,
          envelope({
            state: "ready",
            created: plan.files.filter((file) => file.status === "create"),
            skipped: plan.files.filter((file) => file.status === "skip")
          })
        );
        return;
      }
      if (
        (url.pathname === "/api/v1/templates/plan" ||
          url.pathname === "/api/v1/templates/apply") &&
        request.method === "POST"
      ) {
        const { loadedConfig: config } = requireReady();
        const raw = objectInput(await readJson(request));
        const resources = pluginResourceTemplates(pluginRegistry?.plugins ?? []);
        if (url.pathname.endsWith("/plan")) {
          if (raw.locale === undefined && raw.language === undefined) raw.language = localeRequest(url, config.config).uiLocale;
          const plan = await planAdd(config, raw as unknown as AddRequest, { resources });
          const available = await access(path.join(path.dirname(config.configPath), "VELLYM.md"))
            .then(() => true, () => false);
          json(response, 200, envelope({ ...plan, guide: { ...plan.guide, available } }));
          return;
        }
        assertPlanHash(raw.planHash);
        objectInput(raw.request);
        if (!Array.isArray(raw.files) || !Array.isArray(raw.identities) ||
            raw.identities.some(item => typeof item !== "string")) {
          throw new RuntimeError("計画が不正です", 400, "ADD_REQUEST");
        }
        const plan = raw as unknown as AddPlan;
        // Availability belongs to the HTTP preview, not the signed write plan.
        if (raw.guide && typeof raw.guide === "object" && "available" in raw.guide) {
          const { available: _available, ...guide } = raw.guide;
          if (Object.keys(guide).length) plan.guide = guide as { append: boolean };
          else delete plan.guide;
        }
        await applyAdd(config, plan, { resources });
        if (plan.request.guide) {
          const catalog = loadCatalog(resources);
          const definition = plan.request.kind === "set"
            ? catalog.sets.find(item => item.id === plan.request.id)
            : [...catalog.templates, ...catalog.resources].find(item => item.id === plan.request.id);
          if (definition) {
            const language = plan.request.language;
            const body = "guideText" in definition && definition.guideText
              ? definition.guideText[language] : definition.description[language];
            const kind = plan.request.kind === "resource" ? "template" : plan.request.kind;
            await appendGuideSection(path.join(path.dirname(config.configPath), "VELLYM.md"), {
              id: `add-${kind}-${plan.request.id}`, title: definition.title[language], body
            });
          }
        }
        await activateReady();
        publishChange("template-add");
        json(response, 200, envelope({
          state: "ready",
          created: plan.files.filter(file => file.status !== "skip"),
          skipped: plan.files.filter(file => file.status === "skip")
        }));
        return;
      }
      if (url.pathname.startsWith("/api/v1/setup/") || url.pathname.startsWith("/api/v1/templates/")) {
        throw new RuntimeError("Not found", 404, "NOT_FOUND");
      }
      if (request.method === "GET" && url.pathname === "/api/v1/git/status") {
        json(response, 200, envelope(await readGitChanges(requireReady().loadedConfig.contentRoot)));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/v1/git/change-diff") {
        json(response, 200, envelope(await readChangeDiff(requireReady().loadedConfig.contentRoot, url.searchParams.get("path") ?? "")));
        return;
      }
      if (request.method === "POST" && /^\/api\/v1\/git\/(commit|push)$/.test(url.pathname)) {
        const body = await readJson(request);
        if (!body || typeof body !== "object") throw new RuntimeError("Invalid request", 400, "INVALID_NAME");
        if (url.pathname.endsWith("/push") && (Array.isArray(body) || Object.keys(body).length !== 0)) {
          throw new RuntimeError("Push accepts no parameters", 400, "INVALID_NAME");
        }
        const result = await writeGitChanges(requireReady().loadedConfig.contentRoot, url.pathname.endsWith("/commit") ? "commit" : "push", body);
        if (result.ok) publishChange("git-write");
        json(response, 200, envelope(result));
        return;
      }
      if (request.method === "GET" && /^\/api\/v1\/git\/(history|diff|content|recent|mentions)$/.test(url.pathname)) {
        const ready = requireReady();
        // Mentions are looked up by a resource name; only names that exist in the content root.
        if (url.pathname.endsWith("/mentions")) {
          const name = url.searchParams.get("name") ?? "";
          if (/^[A-Za-z0-9._-]{1,200}$/.test(name) && !ready.snapshot.byName.has(name)) {
            throw new RuntimeError("リソースがありません", 404, "NOT_FOUND");
          }
        }
        json(response, 200, envelope(await readGitHistory(
          ready.loadedConfig.contentRoot, url.pathname.split("/").at(-1)!, url.searchParams
        )));
        return;
      }
      if (
        url.pathname === "/api/v1/repository" &&
        request.method === "GET"
      ) {
        const ready = requireReady();
        const localeState = localeRequest(url, ready.loadedConfig.config);
        json(
          response,
          200,
          envelope(
            {
              locale: localeState.requestedLocale,
              defaultLocale: localeState.defaultLocale,
              availableLocales: availableProjectLocales(
                ready.snapshot,
                localeState.defaultLocale
              ),
              pages: localizedPageSummaries(
                ready.snapshot,
                localeState.requestedLocale,
                localeState.defaultLocale
              ),
              folders: localizedFolderSummaries(
                ready.snapshot,
                localeState.requestedLocale,
                localeState.defaultLocale
              ),
              unknownKinds: unknownKindGroups(ready.snapshot)
            },
            ready.snapshot.diagnostics
          )
        );
        return;
      }
      if (
        url.pathname === "/api/v1/config/content-root/plan" &&
        request.method === "POST"
      ) {
        requireReady();
        const raw = await readJson(request);
        const contentRoot =
          raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>).contentRoot
            : undefined;
        if (typeof contentRoot !== "string") {
          throw new RuntimeError("contentRootが必要です", 400, "CONTENT_ROOT");
        }
        json(
          response,
          200,
          envelope(await planContentRootChange(configPath, contentRoot))
        );
        return;
      }
      if (
        url.pathname === "/api/v1/config/content-root/apply" &&
        request.method === "POST"
      ) {
        requireReady();
        const raw = await readJson(request);
        const plan =
          raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>).plan
            : undefined;
        if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
          throw new RuntimeError("contentRoot planが必要です", 400, "CONTENT_ROOT");
        }
        const previous = await applyContentRootChange(
          configPath,
          plan as ContentRootPlan
        );
        try {
          await activateReady();
        } catch (error) {
          await writeFile(configPath, previous.previousSource, "utf8");
          await activateReady();
          throw error;
        }
        publishChange("config-change");
        const localeState = localeRequest(url, loadedConfig!.config);
        json(response, 200, envelope({
          state: "ready",
          project: {
            projectRoot,
            contentRoot: loadedConfig!.config.contentRoot,
            resolvedContentRoot: loadedConfig!.contentRoot,
            language: loadedConfig!.config.ui.language,
            defaultLocale: localeState.defaultLocale,
            requestedLocale: localeState.requestedLocale,
            resolvedLocale: localeState.requestedLocale,
            uiLocale: localeState.uiLocale,
            availableLocales: availableProjectLocales(
              snapshot!,
              localeState.defaultLocale
            ),
            configPath: path.relative(projectRoot, configPath) || "vellym.config.yaml"
          }
        }));
        return;
      }
      if (
        url.pathname === "/api/v1/config/ui-language" &&
        request.method === "POST"
      ) {
        requireReady();
        const raw = await readJson(request);
        const language =
          raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>).language
            : undefined;
        if (language !== "ja" && language !== "en") {
          throw new RuntimeError("languageはjaまたはenで指定してください", 400, "UI_LANGUAGE");
        }
        const previous = await applyUiLanguage(configPath, language);
        try {
          await activateReady();
        } catch (error) {
          await writeFile(configPath, previous.previousSource, "utf8");
          await activateReady();
          throw error;
        }
        publishChange("config-change");
        const localeState = localeRequest(url, loadedConfig!.config);
        json(response, 200, envelope({
          state: "ready",
          project: {
            projectRoot,
            contentRoot: loadedConfig!.config.contentRoot,
            resolvedContentRoot: loadedConfig!.contentRoot,
            language: loadedConfig!.config.ui.language,
            defaultLocale: localeState.defaultLocale,
            requestedLocale: localeState.requestedLocale,
            resolvedLocale: localeState.requestedLocale,
            uiLocale: localeState.uiLocale,
            availableLocales: availableProjectLocales(
              snapshot!,
              localeState.defaultLocale
            ),
            configPath: path.relative(projectRoot, configPath) || "vellym.config.yaml"
          }
        }));
        return;
      }
      if (
        url.pathname === "/api/v1/pages/slug-migration/plan" &&
        request.method === "POST"
      ) {
        const ready = requireReady();
        json(
          response,
          200,
          envelope(await planSlugMigration(ready.loadedConfig.contentRoot))
        );
        return;
      }
      if (
        url.pathname === "/api/v1/pages/slug-migration/apply" &&
        request.method === "POST"
      ) {
        const ready = requireReady();
        const body = await readJson(request);
        const plan =
          body && typeof body === "object" && "plan" in body
            ? (body as { plan: unknown }).plan
            : undefined;
        if (!plan || typeof plan !== "object") {
          throw new RuntimeError(
            "slug migration planが必要です",
            400,
            "SLUG_MIGRATION"
          );
        }
        const result = await applySlugMigration(
          ready.loadedConfig.contentRoot,
          plan as SlugMigrationPlan
        );
        snapshot = await loadRepository(
          ready.loadedConfig.contentRoot,
          snapshot,
          kindOptions
        );
        publishChange("repository-change");
        json(response, 200, envelope(result));
        return;
      }
      if (
        url.pathname === "/api/v1/structure/archived" &&
        request.method === "GET"
      ) {
        const ready = requireReady();
        json(
          response,
          200,
          envelope({
            entries: await listArchived(ready.loadedConfig.contentRoot)
          })
        );
        return;
      }
      if (
        url.pathname === "/api/v1/structure/plan" &&
        request.method === "POST"
      ) {
        const ready = requireReady();
        const raw = objectInput(await readJson(request));
        const uiLocale = localeRequest(url, ready.loadedConfig.config).uiLocale;
        if (raw.type === "create-page" && raw.locale === undefined) raw.locale = uiLocale;
        // Default-language folders keep the existing metadata-free creation.
        // Other languages need an explicit Folder document.
        if (raw.type === "create-folder" && raw.locale === uiLocale) delete raw.locale;
        const plan = await planStructureChange(
          ready.loadedConfig.contentRoot,
          raw
        );
        json(response, 200, envelope(plan));
        return;
      }
      if (
        url.pathname === "/api/v1/structure/apply" &&
        request.method === "POST"
      ) {
        const ready = requireReady();
        const raw = await readJson(request);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new RuntimeError(
            "構成変更planが不正です",
            400,
            "STRUCTURE_PLAN"
          );
        }
        const plan = (raw as Record<string, unknown>).plan;
        if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
          throw new RuntimeError(
            "構成変更planが必要です",
            400,
            "STRUCTURE_PLAN"
          );
        }
        const expected = plan as StructurePlan;
        if (
          typeof expected.planHash !== "string" ||
          !Array.isArray(expected.changes) ||
          !expected.input
        ) {
          throw new RuntimeError(
            "構成変更planが不正です",
            400,
            "STRUCTURE_PLAN"
          );
        }
        const applied = await applyStructureChange(
          ready.loadedConfig.contentRoot,
          expected
        );
        snapshot = await loadRepository(
          ready.loadedConfig.contentRoot,
          snapshot,
          kindOptions
        );
        publishChange("repository-change");
        json(
          response,
          200,
          envelope({
            applied: expected.changes,
            ...(applied.undoPlan ? { undoPlan: applied.undoPlan } : {}),
            pages: pageSummaries(snapshot),
            folders: snapshot.folders
          }, snapshot.diagnostics)
        );
        return;
      }
      if (
        url.pathname === "/api/v1/structure/undo" &&
        request.method === "POST"
      ) {
        const ready = requireReady();
        const raw = await readJson(request);
        const plan =
          raw && typeof raw === "object" && !Array.isArray(raw) && "plan" in raw
            ? (raw as { plan: unknown }).plan
            : undefined;
        if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
          throw new RuntimeError(
            "undo planが必要です",
            400,
            "STRUCTURE_UNDO"
          );
        }
        await applyStructureUndo(
          ready.loadedConfig.contentRoot,
          plan as StructureUndoPlan
        );
        snapshot = await loadRepository(
          ready.loadedConfig.contentRoot,
          snapshot,
          kindOptions
        );
        publishChange("repository-change");
        json(
          response,
          200,
          envelope({
            pages: pageSummaries(snapshot),
            folders: snapshot.folders
          }, snapshot.diagnostics)
        );
        return;
      }
      if (
        url.pathname === "/api/v1/search" &&
        request.method === "GET"
      ) {
        const ready = requireReady();
        const localeState = localeRequest(url, ready.loadedConfig.config);
        const query = url.searchParams.get("q")?.trim() ?? "";
        if (!query) {
          throw new RuntimeError(
            "検索語を指定してください",
            400,
            "SEARCH_QUERY"
          );
        }
        json(
          response,
          200,
          envelope(
            localizedSearchRepository(
              ready.snapshot,
              query,
              localeState.requestedLocale,
              localeState.defaultLocale
            ),
            ready.snapshot.diagnostics
          )
        );
        return;
      }
      if (
        url.pathname === "/api/v1/folders" &&
        request.method === "PATCH"
      ) {
        const ready = requireReady();
        const patch = parseFolderPatch(await readJson(request));
        const saved = await saveFolder(
          ready.loadedConfig.contentRoot,
          patch,
          resolveDefaultLocale(ready.loadedConfig.config)
        );
        snapshot = await loadRepository(
          ready.loadedConfig.contentRoot,
          snapshot,
          kindOptions
        );
        publishChange("repository-change");
        json(response, 200, envelope(saved, snapshot.diagnostics));
        return;
      }
      const pageEditMatch = url.pathname.match(
        /^\/api\/v1\/pages\/([a-z0-9-]+)\/edit$/
      );
      if (url.pathname === "/api/v1/folders/edit" && request.method === "GET") {
        const ready = requireReady();
        const folderPath = url.searchParams.get("path") ?? "";
        const editable = editableFolder(
          ready.snapshot,
          folderPath,
          resolveDefaultLocale(ready.loadedConfig.config)
        );
        if (!editable) {
          throw new RuntimeError("Folderが見つかりません", 404, "NOT_FOUND");
        }
        json(response, 200, envelope(editable, ready.snapshot.diagnostics));
        return;
      }
      if (pageEditMatch && request.method === "GET") {
        const ready = requireReady();
        const editable = await editablePage(
          ready.snapshot,
          pageEditMatch[1]!,
          resolveDefaultLocale(ready.loadedConfig.config)
        );
        if (!editable) {
          throw new RuntimeError("Pageが見つかりません", 404, "NOT_FOUND");
        }
        json(response, 200, envelope(editable, ready.snapshot.diagnostics));
        return;
      }
      // プラグインが登録したコマンド。作成のような操作をここから起こす。
      const commandMatch = url.pathname.match(
        /^\/api\/v1\/plugins\/commands\/([a-zA-Z0-9._-]+)$/
      );
      if (commandMatch && request.method === "POST") {
        const ready = requireReady();
        const localeState = localeRequest(url, ready.loadedConfig.config);
        const body = (await readJson(request)) as {
          pluginId?: unknown;
          target?: unknown;
          input?: unknown;
        };
        const targetName = typeof body?.target === "string" ? body.target : undefined;
        // 宣言した型のまま渡す。すべてを文字列へ潰すと、真偽値のfalseと未入力、
        // 数値の0と空欄がプラグイン側で区別できなくなる。
        const input: Record<string, PluginInputValue> = {};
        if (body?.input && typeof body.input === "object" && !Array.isArray(body.input)) {
          for (const [key, value] of Object.entries(body.input as Record<string, unknown>)) {
            if (
              typeof value === "string" ||
              typeof value === "number" ||
              typeof value === "boolean"
            ) {
              input[key] = value;
            } else if (
              Array.isArray(value) &&
              value.every((item) => typeof item === "string")
            ) {
              input[key] = value as string[];
            }
          }
        }
        // The host owns the file-name rule: plugins receive the normalized stem (no ".yaml").
        if (typeof input.fileName === "string") input.fileName = fileNameFromTitle(input.fileName);
        const requestedPluginId = typeof body?.pluginId === "string" ? body.pluginId : undefined;
        const command = pluginRegistry?.plugins
          .filter((plugin) => !requestedPluginId || plugin.id === requestedPluginId)
          .flatMap((plugin) => plugin.commands)
          .find((item) => item.id === commandMatch[1]);
        if (!command) {
          throw new RuntimeError("コマンドが見つかりません", 404, "NOT_FOUND");
        }
        const definitions = ready.snapshot.definitionRecords ?? [];
        const targetEntry = targetName
          ? ready.snapshot.byName.get(targetName)
          : undefined;
        const result = await command.run({
          locale: localeState.requestedLocale ?? localeState.defaultLocale,
          input,
          records: (kind) => definitions.filter((record) => record.kind === kind),
          ...(targetEntry
            ? {
                target:
                  definitions.find((record) => record.name === targetEntry.name) ?? {
                    kind: targetEntry.kind,
                    name: targetEntry.name,
                    title: targetEntry.title,
                    relativePath: targetEntry.relativePath,
                    spec: {},
                    readOnly: targetEntry.readOnly
                  }
              }
            : {}),
          createResource: async (draft) => {
            const pending = {
              ...draft,
              // 名前を決めないプラグインでも同じ未作成編集経路へ入れる。
              name: draft.name ?? `resource-${randomUUID().replaceAll("-", "").slice(0, 24)}`
            };
            pluginResourceRelativePath(pending);
            return { ok: true, name: pending.name, draft: pending };
          }
        });
        if (!result.ok) {
          json(response, 422, envelope(null, [...result.diagnostics]));
          return;
        }
        const relativePath = pluginResourceRelativePath(result.draft);
        const draftRecord: PluginResourceRecord = {
          kind: result.draft.kind,
          name: result.draft.name,
          title: result.draft.title,
          ...(result.draft.slug === undefined ? {} : { slug: result.draft.slug }),
          ...(result.draft.labels === undefined ? {} : { labels: result.draft.labels }),
          ...(result.draft.annotations === undefined
            ? {}
            : { annotations: result.draft.annotations }),
          relativePath,
          spec: result.draft.spec,
          readOnly: false
        };
        let draftIndexRow: Readonly<Record<string, import("@vellym/plugin-api").PluginIndexValue>>
          | undefined;
        const owner = pluginRegistry?.kinds.get(result.draft.kind);
        const createProjector = owner?.projections.get(result.draft.kind);
        if (createProjector) {
          try {
            draftIndexRow = createProjector({
              records: (kind) => definitions.filter((record) => record.kind === kind)
            })(draftRecord)?.values;
          } catch {
            // 作成画面の索引化に失敗してもドラフトそのものは編集できる。
          }
        }
        const pluginView = buildPluginViewFromSnapshot({
          registry: pluginRegistry,
          snapshot: {
            pages: [
              ...ready.snapshot.pages,
              {
                kind: draftRecord.kind,
                name: draftRecord.name,
                title: draftRecord.title,
                relativePath,
                readOnly: false,
                ...(draftIndexRow ? { indexRow: draftIndexRow } : {})
              }
            ],
            diagnostics: ready.snapshot.diagnostics,
            definitionRecords: [...definitions, draftRecord]
          },
          name: result.name,
          locale: localeState.requestedLocale ?? localeState.defaultLocale,
          isStatic: false,
          ...(result.openView ? { viewId: result.openView } : {})
        });
        // コマンドではrepositoryを読み直さず、watchも通知しない。まだ正本に変化はない。
        json(
          response,
          200,
          envelope(
            { ...result, relativePath, ...(pluginView ? { pluginView } : {}) },
            ready.snapshot.diagnostics
          )
        );
        return;
      }
      // 未作成Resourceの初回保存。commandとは分け、離脱だけでは到達しない。
      if (url.pathname === "/api/v1/plugins/files" && request.method === "PUT") {
        if (!request.headers.origin) throw new RuntimeError("Originが必要です", 403, "ORIGIN");
        assertAllowedOrigin(request.method, request.headers.origin, request.headers.host);
        const ready = requireReady();
        const body = (await readJson(request)) as { pluginId?: unknown; relativePath?: unknown; baseHash?: unknown; value?: unknown };
        if (typeof body.pluginId !== "string" || typeof body.relativePath !== "string" ||
            !(body.baseHash === null || (typeof body.baseHash === "string" && /^[a-f0-9]{64}$/.test(body.baseHash))) ||
            !Object.hasOwn(body, "value")) {
          throw new RuntimeError("保存の指定が不正です", 400, "INVALID_JSON");
        }
        const result = await savePluginFile(ready.loadedConfig.contentRoot, body.relativePath, body.value, body.baseHash, kindOptions.fileKinds?.get(body.pluginId) ?? []);
        snapshot = await loadRepository(ready.loadedConfig.contentRoot, snapshot, kindOptions);
        publishChange();
        json(response, 200, envelope(result, snapshot.diagnostics));
        return;
      }
      const deleteResourceMatch = url.pathname.match(/^\/api\/v1\/plugins\/resources\/([a-z0-9-]+)$/);
      if (deleteResourceMatch && request.method === "DELETE") {
        if (!request.headers.origin) {
          throw new RuntimeError("Originが必要です", 403, "ORIGIN");
        }
        assertAllowedOrigin(request.method, request.headers.origin, request.headers.host);
        const ready = requireReady();
        const body = (await readJson(request)) as { pluginId?: unknown; baseHash?: unknown };
        if (typeof body.pluginId !== "string" || typeof body.baseHash !== "string" || !/^[a-f0-9]{64}$/.test(body.baseHash)) {
          throw new RuntimeError("削除の指定が不正です", 400, "INVALID_JSON");
        }
        const entry = ready.snapshot.byName.get(deleteResourceMatch[1]!);
        if (!entry) throw new RuntimeError("リソースが見つかりません", 404, "NOT_FOUND");
        if (pluginRegistry?.kinds.get(entry.kind)?.id !== body.pluginId) {
          throw new RuntimeError("このkindの削除は許可されていません", 403, "READ_ONLY");
        }
        await deletePluginResource(ready.loadedConfig.contentRoot, entry.relativePath, body.baseHash);
        snapshot = await loadRepository(ready.loadedConfig.contentRoot, snapshot, kindOptions);
        publishChange();
        json(response, 200, envelope({ name: deleteResourceMatch[1] }, snapshot.diagnostics));
        return;
      }
      if (url.pathname === "/api/v1/plugins/resources" && request.method === "POST") {
        const ready = requireReady();
        const body = (await readJson(request)) as { baseHash?: unknown; draft?: unknown };
        if (body.baseHash !== null) {
          throw new RuntimeError(
            "未作成ResourceのbaseHashはnullで指定してください",
            400,
            "INVALID_CREATE_BASELINE"
          );
        }
        const draft = parsePluginResourceDraft(body.draft);
        if (!pluginRegistry?.kinds.has(draft.kind)) {
          throw new RuntimeError("登録されていないkindは作成できません", 422, "PLUGIN_KIND_NOT_REGISTERED");
        }
        const created = await createPluginResource(ready.loadedConfig.contentRoot, draft);
        snapshot = await loadRepository(
          ready.loadedConfig.contentRoot,
          snapshot,
          kindOptions
        );
        publishChange();
        json(response, 201, envelope(created, snapshot.diagnostics));
        return;
      }
      // プラグインが登録したビュー。開いたリソースのkindで決まる。
      // 資源そのものが無ければ404。資源はあるが対応するビューが無いのは
      // 正常な結果なので、200で`data: null`を返し、SPAは通常の表示へ戻る。
      const viewMatch = url.pathname.match(/^\/api\/v1\/plugins\/views\/([a-z0-9-]+)$/);
      if (viewMatch && request.method === "GET") {
        const ready = requireReady();
        const localeState = localeRequest(url, ready.loadedConfig.config);
        const entry = ready.snapshot.byName.get(viewMatch[1]!);
        if (!entry) {
          throw new RuntimeError("ビューが見つかりません", 404, "NOT_FOUND");
        }
        // **静的生成と同じ経路を通す。** 索引行の集め方や注意の分け方が
        // 2箇所に分かれると、静的版だけ挙動が違うという状態が生まれる。
        const payload = buildPluginViewFromSnapshot({
          registry: pluginRegistry,
          snapshot: ready.snapshot,
          name: viewMatch[1]!,
          locale: localeState.requestedLocale ?? localeState.defaultLocale,
          isStatic: false,
          ...(url.searchParams.get("view")
            ? { viewId: url.searchParams.get("view")! }
            : {})
        });
        if (!payload) {
          json(response, 200, envelope(null, ready.snapshot.diagnostics));
          return;
        }
        json(response, 200, envelope(payload, ready.snapshot.diagnostics));
        return;
      }
      const pageMatch = url.pathname.match(
        /^\/api\/v1\/pages\/([a-z0-9-]+)$/
      );
      if (pageMatch && request.method === "GET") {
        const ready = requireReady();
        const localeState = localeRequest(url, ready.loadedConfig.config);
        const requestedPage = pageMatch[1]!;
        const pageId = ready.snapshot.byName.has(requestedPage)
          ? requestedPage
          : ready.snapshot.pages.find((entry) => entry.slug === requestedPage)?.name;
        const localized = await localizedPage(
          ready.snapshot,
          pageId ?? requestedPage,
          localeState.requestedLocale,
          localeState.defaultLocale
        );
        if (!localized) {
          throw new RuntimeError(
            "Pageが見つかりません",
            404,
            "NOT_FOUND"
          );
        }
        json(response, 200, envelope(localized, ready.snapshot.diagnostics));
        return;
      }
      if (pageMatch && request.method === "PATCH") {
        const ready = requireReady();
        const loaded = ready.snapshot.byName.get(pageMatch[1]!);
        if (!loaded) {
          throw new RuntimeError(
            "Pageが見つかりません",
            404,
            "NOT_FOUND"
          );
        }
        const patch = parsePagePatch(await readJson(request));
        const saved = await savePage(
          ready.loadedConfig.contentRoot,
          loaded,
          patch,
          resolveDefaultLocale(ready.loadedConfig.config),
          ready.snapshot
        );
        snapshot = await loadRepository(
          ready.loadedConfig.contentRoot,
          snapshot,
          kindOptions
        );
        json(response, 200, envelope(saved, snapshot.diagnostics));
        return;
      }
      if (
        url.pathname === "/api/v1/events" &&
        request.method === "GET"
      ) {
        requireReady();
        response.writeHead(200, {
          ...SECURITY_HEADERS,
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
        });
        response.write(
          `retry: 1000\ndata: ${JSON.stringify({
            version,
            kind: "connected",
            watcher: watcherState
          })}\n\n`
        );
        clients.add(response);
        request.on("close", () => clients.delete(response));
        return;
      }
      if (request.method !== "GET") {
        throw new RuntimeError("Not found", 404, "NOT_FOUND");
      }
      /*
       * プラグインのブラウザ側資産を**同一originで**配る。
       *
       * 外部URLからは読み込まない。同一originに限ることは
       * [[plugin-installation-requirement]]で決めた要件である。
       *
       * 配る範囲はそのプラグインが`exports["./browser"]`で示した先の
       * ディレクトリだけとし、realpathで確かめる。symlinkでその外へ
       * 抜ける経路を残さない。
       */
      const pluginAsset = /^\/plugins\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (pluginAsset && request.method === "GET") {
        const [, pluginId, assetPath] = pluginAsset;
        const owner = (pluginRegistry?.plugins ?? []).find(
          (plugin) => plugin.id === pluginId && plugin.browserRoot
        );
        if (!owner?.browserRoot) {
          throw new RuntimeError("Not found", 404, "NOT_FOUND");
        }
        let assetFile: string;
        try {
          assetFile = path.resolve(owner.browserRoot, decodeURIComponent(assetPath ?? ""));
        } catch {
          throw new RuntimeError("Not found", 404, "NOT_FOUND");
        }
        if (!isInside(owner.browserRoot, assetFile)) {
          throw new RuntimeError("Not found", 404, "NOT_FOUND");
        }
        let assetBody: Buffer;
        try {
          const root = await realpath(owner.browserRoot);
          const resolved = await realpath(assetFile);
          if (!isInside(root, resolved)) throw new Error("Outside plugin root");
          assetBody = await readFile(resolved);
        } catch {
          throw new RuntimeError("Not found", 404, "NOT_FOUND");
        }
        response.writeHead(200, {
          ...SECURITY_HEADERS,
          "Content-Type": contentTypeFor(path.extname(assetFile).toLowerCase())
        });
        response.end(assetBody);
        return;
      }

      let requested: string;
      try {
        requested =
          url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
      } catch {
        throw new RuntimeError("Not found", 404, "NOT_FOUND");
      }
      const uiRoot = path.resolve(options.uiRoot);
      const candidate = path.resolve(uiRoot, requested);
      const filePath = isInside(uiRoot, candidate)
        ? candidate
        : path.join(uiRoot, "index.html");
      const extension = path.extname(filePath).toLowerCase();
      let body: Buffer;
      let served = filePath;
      try {
        body = await readFile(filePath);
      } catch {
        // 拡張子を持つ要求はアセットとして扱い、SPAのindex.htmlで代替しない。
        // 代替するとimageやfontの取得失敗が200のHTMLとして返り、原因が分からなくなる。
        if (extension && extension !== ".html") {
          throw new RuntimeError("Not found", 404, "NOT_FOUND");
        }
        served = path.join(uiRoot, "index.html");
        body = await readFile(served);
      }
      const index = served === path.join(uiRoot, "index.html") ? servedIndex(body) : undefined;
      if (index) body = index.body;
      response.writeHead(200, {
        ...SECURITY_HEADERS,
        ...(index ? { "Content-Security-Policy": index.csp } : {}),
        "Content-Type": contentTypeFor(path.extname(served).toLowerCase())
      });
      response.end(body);
    } catch (error) {
      if (error instanceof RuntimeError) {
        json(
          response,
          error.status,
          envelope(null, [
            diagnostic(
              error.code,
              error.message.replaceAll(projectRoot, "."),
              error.path
            )
          ])
        );
        return;
      }
      // 想定外の例外は原因をそのまま返さない。fsのerror等はprojectRoot外の
      // 絶対pathを含みうるため、詳細は起動した端末のstderrへ出し、
      // 応答は固定文言に留める。
      process.stderr.write(
        `[vellym] 予期しないエラー: ${
          error instanceof Error ? (error.stack ?? error.message) : String(error)
        }\n`
      );
      json(
        response,
        500,
        envelope(null, [
          diagnostic(
            "INTERNAL",
            "サーバー内部でエラーが発生しました。詳細は起動した端末の出力を確認してください"
          )
        ])
      );
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port, host, resolve);
    });
  } catch (error) {
    await closeWatcher();
    throw error;
  }
  const address = server.address();
  const actualPort =
    typeof address === "object" && address ? address.port : options.port;
  const accessHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  return {
    url: `http://${accessHost}:${actualPort}`,
    async close() {
      await closeWatcher();
      for (const client of clients) client.end();
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
      // Keep-alive connections (browsers, fetch) would otherwise hold close() open.
      server.closeAllConnections();
      await closed;
    }
  };
}
