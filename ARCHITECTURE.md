# Architecture

This document explains how Vellym is put together and where to make a change. The
package boundaries described here are enforced by `tests/architecture.test.ts`, so a
change that crosses them fails CI rather than being caught in review.

## The one rule

**YAML under the configured content root is the source of truth. Everything else is
derived.** HTML, the static site, the search index, and the in-memory repository
snapshot are all generated from it and can be rebuilt at any time. No feature may
introduce a second place where document content lives.

## Packages

The repository is an npm workspaces monorepo. Public host packages are published
individually; host internals are bundled into `vellym` at build time. The ticket engine
is private and bundled into each ticket plugin that uses it.

| Package | Published | Responsibility |
| --- | --- | --- |
| `@vellym/plugin-api` | **yes** | The public plugin contract: host API types, record types, view descriptors, manifest schema |
| `@vellym/tickets` | **yes** | The official ticket management plugin. Not bundled — installed by the project that wants it |
| `@vellym/kanban` | **yes** | Optional Kanban view plugin for Ticket resources |
| `@vellym/wbs` | **yes** | Optional WBS view plugin for Ticket resources |
| `@vellym-internal/ticket-engine` | no | Shared Ticket schemas and projections, bundled into ticket plugins |
| `@vellym-internal/core` | no | Types, JSON Schema validation, navigation, search projection, editing rules |
| `@vellym-internal/runtime-node` | no | Filesystem access, repository loading, saving, structure changes, the local HTTP server |
| `@vellym-internal/ui-react` | no | The browser UI, used by both the dev server and the static build |
| `vellym` | **yes** | The CLI (`init` / `dev` / `validate` / `build` / `migrate`) and the static site builder |

The ticket plugins depend on the private ticket engine and bundle it into their own
Node and browser entries. Projects install the public plugins; they do not install or
resolve the private engine as a separate package.

### Dependency direction

```
vellym  ──▶  runtime-node  ──▶  core  ──▶  plugin-api
   │                             ▲            ▲
   └──────▶  ui-react  ──────────┘            │
                         ticket plugins ──▶ ticket-engine ──┘
                              └─────────────────────────────▶ plugin-api
```

Enforced constraints:

- **`core` depends on nothing of ours, and not on Node.js or React.** It must run in
  both the browser and Node. No `node:` imports, no `react` imports.
- **`runtime-node` never imports `ui-react`.** The server serves the built UI as
  static files; it does not know about components.
- **`ui-react` never imports `runtime-node`.** It talks to the server over HTTP, and
  in static mode reads baked JSON instead. This is why the same UI works for both.
- **`plugin-api` depends on nothing at all**, ours or otherwise. It is the contract;
  `core` imports it and implements it. Reversing that direction would turn our internals
  into the public contract. It must not import `core`, Node.js, or React — a plugin's
  browser entry uses the host's React through an import map, not a dependency.
- **`ticket-engine` is private domain logic.** Ticket plugins bundle it; neither the host
  nor project configuration loads it as a separate plugin.

## Personal settings

Personal preferences — anything one user chooses for their own screen, such as tree
width, expanded folders, a view's visible columns or filters — stay in the user's
browser `localStorage`. They are not part of the YAML source of truth and are not
shared with other users. Putting them in YAML would make one person's choice everyone's.

Every personal setting, from the host or from a plugin, uses one key shape. Each
component is `encodeURIComponent`-encoded, so a `:` inside a component cannot be
mistaken for a separator:

```text
vellym.user-settings.v2:<scope>:<owner>:<setting>[:<resourceName>]
```

| Component | Value |
| --- | --- |
| `scope` | The normalized absolute `projectRoot` from bootstrap when the value names or depends on project content (folder paths, resource names, field values, filters). `_device` when it does not (a width, whether a panel is open). |
| `owner` | The plugin ID for a plugin, `_host` for the host. Plugin IDs match `^[a-z0-9]+(?:-[a-z0-9]+)*$`, so neither `_host` nor `_device` can collide with one. |
| `setting` | For a plugin view, the view ID. For the host, a stable dotted ID such as `navigation.expanded`. |
| `resourceName` | The hosting resource's `metadata.name`, when the setting belongs to one resource (for example one TicketTracker). Omitted otherwise. |

A plugin view's key is therefore
`vellym.user-settings.v2:<projectRoot>:<pluginId>:<viewId>:<resourceName>`.

Why these choices:

- **`projectRoot`, not the origin.** Two projects can run on the same port, and changing
  a port must not reset a project's preferences. `contentRoot` is not used because
  moving the content directory does not change project identity. Moving the project
  directory does create a new scope.
- **When in doubt, scope to the project.** A device-scoped value that turns out to
  contain project content leaks between projects; a project-scoped value that could have
  been device-wide only costs the user one extra choice per project.
- **The value is JSON, and reading it may fail.** A missing, unparseable, or unavailable
  entry falls back to the default, and a failed write is ignored. Personal settings must
  never block a screen. A reader also drops stored entries that no longer match the
  project (for example a folder that was removed).
- **Raise the `v2` segment only when existing keys would be misread.** Adding a new
  setting needs no new version. Old keys are migrated only when they can be assigned to
  exactly one new key; otherwise they are ignored and the preference resets once, with a
  `CHANGELOG` entry. The project-agnostic v1 plugin keys are not migrated for this reason:
  they cannot be assigned unambiguously to a project or resource.
- **One place builds keys.** Both plugin view keys and host settings build their
  keys through `userSettingsKey` in `packages/ui-react/src/shared/user-settings.ts`,
  never through hand-written strings.

Inside the workspace, `@vellym/plugin-api` resolves to its TypeScript source through the
`vellym-source` export condition, so nothing has to be built before `typecheck` or the
tests run. Published consumers get `dist` instead. The condition is declared in three
places that must agree: `tsconfig.json` (`customConditions`), `scripts/build.mjs`
(esbuild `conditions`), and `vitest.config.ts` (an alias, because Vite resolves
conditions differently for client and SSR).

## Where things live

| If you are changing… | Start here |
| --- | --- |
| The Page/Folder schema | `packages/core/schemas/`, `packages/core/src/validation.ts` |
| What plugins are allowed to do | `packages/plugin-api/src/` |
| The plugin manifest format | `packages/plugin-api/schemas/plugin-manifest.schema.json` |
| What counts as an editable block | `packages/core/src/editing.ts` |
| Search behaviour | `packages/core/src/search.ts` |
| Tree, breadcrumbs, previous/next | `packages/core/src/navigation.ts` |
| Reading YAML from disk | `packages/runtime-node/src/repository.ts` |
| Saving a page | `packages/runtime-node/src/page-store.ts` |
| Create / move / reorder / archive | `packages/runtime-node/src/structure.ts` |
| HTTP endpoints | `packages/runtime-node/src/server.ts` |
| First-run setup and templates | `packages/runtime-node/src/setup.ts` |
| Ticket schemas and projections shared by ticket plugins | `packages/ticket-engine/src/` |
| Screens and interactions | `packages/ui-react/src/` |
| CLI commands and messages | `packages/vellym/src/cli.ts`, `cli-messages.ts` |
| Static site output | `packages/vellym/src/static-builder.ts` |

## Reading path

`loadRepository()` walks the content root, parses each YAML file, validates it, and
produces a `RepositorySnapshot`. A file that fails to parse or validate becomes a
diagnostic attached to that file; **it never stops the rest of the repository from
loading.** This isolation is deliberate: one broken document must not take down the
whole project.

The snapshot is the only thing the HTTP layer and the static builder read from.

## Writing path

Plugin renderers can use the optional `createResourceNow` to create a resource without
opening a draft or navigating away. It uses the same server path as a draft's first
save, including content-root boundaries, validation and same-name conflict handling,
then refreshes the current view. Static output cannot create resources.

Saving is deliberately conservative, because the file on disk is the source of truth
and may contain things Vellym does not understand yet.

1. Resolve the real path and confirm it is inside the content root
2. Confirm the file is a regular file, not a symlink
3. Compare a hash of the current file against the hash the client started from —
   a mismatch is a conflict, never an overwrite
4. Edit the parsed YAML document **in place**, touching only known nodes, so
   comments, unknown keys, and unknown blocks survive
5. Re-validate the serialised result before writing
6. Write to a temporary file, validate that file, then rename over the original

Two consequences worth knowing before you change this code:

- **The write path edits the original document tree, not a serialised model.** This is
  what makes non-destructive round-tripping possible. Do not replace it with
  "deserialise, mutate, re-serialise".
- **Structure changes never delete.** Removing something moves it under `_archive/`.
  Real deletion is out of scope for the normal UI.

## The two runtime modes

The same React application serves both modes, with a flag deciding which:

- **`vellym dev`** — the UI calls the local HTTP API. Editing, structure changes, and
  search are available. File changes on disk are pushed to the browser over SSE.
- **`vellym build`** — the UI is shipped with the data baked in as JSON. It is
  read-only: no editing, no structure changes, no server. It can be hosted on any
  static file server.

Keeping one UI for both modes is a constraint, not an accident. A feature that cannot
degrade to read-only needs to be behind a capability flag rather than forked into a
second UI.

## Local server model

The server binds to loopback by default and has **no authentication**. Its safety
comes from being local:

- While bound to loopback, the `Host` header is restricted, which blocks DNS
  rebinding from an external site
- State-changing requests check `Origin`
- All responses carry `nosniff`, `DENY`, and `no-referrer`
- Application HTML uses a CSP with hashes for its own inline scripts; static builds use a CSP meta tag.
- Writes are confined to the content root by real-path checks

| Threat | Defense | Test |
| --- | --- | --- |
| DNS rebinding | Loopback Host allowlist | `tests/security/http-boundary.integration.test.ts` |
| Cross-site writes | Origin validation; resource deletion requires Origin | `tests/security/http-boundary.integration.test.ts` |
| Cross-origin reads | No CORS grants | `tests/security/http-boundary.integration.test.ts` |
| Content sniffing, framing, referrer leakage | Security response headers | `tests/security/http-boundary.integration.test.ts` |
| Script execution from document content | Content Security Policy and safe rendering | `e2e/security/csp.spec.ts` |
| Git option injection through paths | Treat requested paths as paths, not Git options | `tests/security/git-arguments.integration.test.ts` |
| Path traversal through APIs | Validate paths and confine filesystem access | `tests/security/path-boundary.integration.test.ts` |
| Absolute path disclosure in errors | Avoid exposing local paths in responses and diagnostics | `tests/security/information-leak.integration.test.ts` |
| Setup writes and font downloads outside intended boundaries | Confine writes, exclude generated folders and restrict font hosts | `tests/security/setup-boundary.integration.test.ts` |
| Accidental network exposure | Loopback bind by default; warning for public bind | `tests/security/cli-defaults.integration.test.ts` |

If you add an endpoint, it inherits the header and origin handling from the shared
helpers — but the path boundary check is per-operation and must be written explicitly.

## Read-only Git endpoints (dynamic server only)

`GET /api/v1/git/history?path=…&limit=50` returns newest-first commits
(`hash`, `date`, `author`, `subject`). `content?path=…&revision=<hash>` returns raw
YAML as `source`; `diff?path=…&from=<hash>&to=<hash>` returns unified `diff`.
Omitting `to` compares with the working file; omitting both revisions compares
the last commit with the working file. `recent?limit=50` returns content-root
commits and their changed `files` (`path`, `status`). Limits are 1–100.
All use the existing envelope. Data has `available: false` when Git/history is
unavailable, otherwise `available: true`, `shallow`, and operation-specific data.
File operations also return `boundaryTruncated` when rename following stops at
the content-root boundary. They follow the first-parent history from HEAD;
revisions must be ancestors of HEAD. A rename outside the root terminates the
chain permanently, even if older history re-enters the root. Historical symlinks
and submodules are not read. Request paths use the write path's realpath boundary
check; historical paths are checked in the Git tree, not today's filesystem.
No Git paths outside the content root are returned. This independent read path
does not alter repository loading, writing, bootstrap or static output.

## Version identifiers

Several independent contracts carry their own version. They are **not** meant to move
together, so each one is named for what it versions. Never reuse a bare `schemaVersion`
for a new contract.

| Identifier | Where | Versions what | Who writes it |
| --- | --- | --- | --- |
| package `version` | `packages/vellym/package.json` | The released product (semver) | Maintainers |
| `engines.vellym` | a plugin's `package.json` | Which product versions the plugin supports | Plugin authors |
| `apiVersion` | Page / Folder YAML | The canonical document format | Users' files |
| `engineVersion` | a registered plugin kind | The kind's schema / engine contract (semver) | Plugin authors |
| `schemaVersion` | `vellym.config.yaml` | The config file format | Users' files |
| `apiSchemaVersion` | HTTP responses and baked static data | The response envelope shape | Server / static builder |
| `buildSchemaVersion` | `vellym-build.json` | The static build manifest | Static builder |
| `packSchemaVersion` | setup pack manifest | The setup pack definition format | Setup packs |
| `packVersion` | setup pack manifest | The pack's own content | Setup packs |

Two rules follow from this table.

`apiVersion` is raised **only when existing files stop being readable**. Relaxations —
removing a required field, making one optional — do not break existing files and do not
justify a new version. Raising it forces every user through a migration for no benefit.

There is deliberately **no separate plugin API version**. A plugin declares the product
versions it supports in `engines.vellym`, and the host checks that range with
`includePrerelease` so beta versions match. A second number would be one more contract to
keep aligned for no benefit while the product itself is pre-1.0.

`apiSchemaVersion` must be identical in the dynamic API and the static build. The same
SPA reads both, so the two envelopes are one contract. It is defined once in
`packages/core/src/types.ts` and imported; do not inline the literal.

## Errors

`RuntimeError` carries a message, an HTTP status, and a **stable `code`**. The code is
the contract; the message is a fallback. The browser UI looks up `error.<CODE>` in its
locale files so the same failure reads correctly in Japanese and English. When you add
an error, add the code to both `packages/ui-react/src/locales/*.json`.

Unexpected exceptions are never returned verbatim: they are logged to the terminal
that started the server, and the response is a fixed `INTERNAL` message. Filesystem
errors can contain absolute paths outside the project.

## Testing

| Command | Covers |
| --- | --- |
| `npm test` | Unit and integration tests, including package boundaries |
| `npm run test:unit` | Unit tests |
| `npm run test:integration` | Build and run integration tests |
| `npm run test:e2e` | Build and run Playwright E2E tests in `e2e/` |
| `npm run test:e2e:smoke` | Build and run the critical `@smoke` journeys |
| `npx playwright test <spec>` | One E2E spec, using already-built artifacts |
| `npm run coverage` | Same, with coverage reporting |
| `npx playwright test e2e/core/verify-core-legacy.spec.ts` | Real browser: accessibility, keyboard, committed Japanese text, CommonMark round-trip at 100 pages |
| `npm run test:e2e:perf` | Isolated search response and other performance checks |
| `npm run pack:smoke` | Packed CLI and libraries: publint, attw, and isolated core, individual plugin, and all-plugin browser checks |
| `npm run site:verify` | The generated static site, in a real browser |

Unit tests use memory and may read repository files; they do not start processes or
servers or create temporary files. Integration tests use files, processes or servers
and are named `tests/**/*.integration.test.ts`; other `tests/**/*.test.ts` are unit tests.

Playwright E2E tests exercise the actual UI with isolated projects and servers.
CI separates Unit/typecheck (Node 22/24), Integration/Security, six packed-consumer
configurations (core, tickets, kanban, wbs, design, all), and functional E2E.
PRs run `@smoke`; `main`/`release/**` pushes run all functional E2E.
The auxiliary job retains locale, scale and generated-site checks on PRs.
Browser and acceptance tests use Playwright in `e2e/`, rather than independent runners.
Release-candidate manual CI adds the remaining full regression and runs `@perf`
alone after all other jobs. Publishing requires successful evidence from that
exact commit, in addition to the retained pre-publish checks.
Weekly/manual benchmarks are trend evidence, not a substitute for candidate
regression or performance. CodeQL runs separately with restricted permissions;
Playwright reports and retry traces are retained as artifacts.
A UI change that passes `npm test` alone is not yet verified.
