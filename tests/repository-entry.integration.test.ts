import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  deriveRepositoryEntryIndex,
  extractPageEntry,
  type PageEntry
} from "../packages/runtime-node/src/repository-entry.js";
import { loadRepository } from "../packages/runtime-node/src/repository.js";
import { readTrackers } from "../packages/ticket-engine/src/definitions.js";
import { projectTicket } from "../packages/ticket-engine/src/projection.js";
import type { PluginRecordProjectorFactory } from "@vellym/plugin-api";

function extract(source: string) {
  return extractPageEntry({
    sourcePath: "/project/docs/page.yaml",
    relativePath: "page.yaml",
    source,
    mtimeMs: 123,
    size: Buffer.byteLength(source)
  });
}

describe("repository page entry extraction", () => {
  it("derives a self-contained searchable entry without retaining markdown", () => {
    const result = extract(`apiVersion: vellym.tasclub.com/v1alpha1
kind: Page
metadata:
  name: search-page
  title: 検索の設計
  slug: search-design
  labels: { area: core }
spec:
  documentType: architecture-decision
  locale: ja
  blocks:
    - id: body
      type: rich-text
      format: commonmark
      content: |
        ## 方針

        [[linked-page]]へ進む。\n
  translations:
    en:
      title: Search design
      blocks:
        - id: body
          type: rich-text
          format: commonmark
          content: "## Policy\\n\\nSearch the normalized text."
`);
    expect(result.kind).toBe("entry");
    if (result.kind !== "entry") return;
    expect(result.entry).toMatchObject({
      name: "search-page",
      slug: "search-design",
      kind: "Page",
      configuredBaseLocale: "ja",
      labels: { area: "core" },
      availableLocales: ["en"],
      mtimeMs: 123
    });
    expect(result.entry.outgoingReferences).toEqual([
      {
        sourcePageId: "search-page",
        sourceLocale: "",
        sourceBlockId: "body",
        target: "linked-page"
      }
    ]);
    expect(result.entry.base.normalizedText).toBe("方針\n[[linked-page]]へ進む。");
    expect(result.entry.base.headingData).toEqual([0, "方針", "方針"]);
    expect(result.entry.translations?.get("en")?.normalizedTitle).toBe("search design");
    expect(JSON.stringify(result.entry)).not.toContain("## Policy");
  });

  it("isolates malformed YAML as diagnostics", () => {
    const result = extract("kind: Page\nmetadata: [\n");
    expect(result.kind).toBe("invalid");
    expect(result.diagnostics[0]).toMatchObject({ code: "YAML_PARSE", file: "page.yaml" });
  });

  it("marks aliases and multiple documents read-only without source tokens", () => {
    const result = extract(`apiVersion: vellym.tasclub.com/v1alpha1
kind: Page
metadata: &metadata
  name: alias-page
  title: Alias
spec:
  blocks:
    - id: body
      type: rich-text
      format: commonmark
      content: Body
---
ignored: true
`);
    expect(result.kind).toBe("entry");
    if (result.kind !== "entry") return;
    expect(result.entry.readOnly).toBe(true);
    expect(result.entry.readOnlyReasons).toContain("複数YAML documentを含むため編集できません");
    expect(result.entry.readOnlyReasons).toContain("anchorを含むため編集できません");
  });
});

describe("repository entry cross-file derivation", () => {
  function entry(
    name: string,
    slug: string,
    relativePath: string,
    body = "[[target-page]]"
  ): PageEntry {
    const result = extract(`apiVersion: vellym.tasclub.com/v1alpha1
kind: Page
metadata: { name: ${name}, title: ${name}, slug: ${slug} }
spec:
  blocks:
    - { id: body, type: rich-text, format: commonmark, content: ${JSON.stringify(body)} }
`);
    if (result.kind !== "entry") throw new Error("fixture extraction failed");
    return { ...result.entry, relativePath };
  }

  it("derives duplicate diagnostics and backlinks without file access", () => {
    const index = deriveRepositoryEntryIndex([
      entry("first-page", "shared", "b.yaml"),
      entry("second-page", "shared", "a.yaml"),
      entry("first-page", "other", "c.yaml"),
      entry("target-page", "target-page", "d.yaml", "no links here")
    ]);
    expect(index.pages.map(({ relativePath }) => relativePath))
      .toEqual(["a.yaml", "b.yaml", "d.yaml"]);
    expect(index.diagnostics.filter(({ code }) => code === "DUPLICATE_PAGE_ID")).toHaveLength(2);
    expect(index.diagnostics.filter(({ code }) => code === "DUPLICATE_PAGE_SLUG")).toHaveLength(2);
    expect(index.byName.get("first-page")?.readOnly).toBe(true);
    // pagesはrelativePath順（a.yaml=second-page, b.yaml=first-page）で走査するため、
    // 逆参照もその順で安定する。
    expect(
      index.backlinksByTarget.get("target-page")?.map(({ sourcePageId }) => sourcePageId)
    ).toEqual(["second-page", "first-page"]);
  });

  it("removes cross-file read-only state when a duplicate is resolved", () => {
    const duplicated = deriveRepositoryEntryIndex([
      entry("first-page", "shared", "a.yaml"),
      entry("second-page", "shared", "b.yaml")
    ]);
    expect(duplicated.byName.get("first-page")?.readOnly).toBe(true);

    const resolved = deriveRepositoryEntryIndex([
      duplicated.byName.get("first-page")!
    ]);
    expect(resolved.byName.get("first-page")?.readOnly).toBe(false);
    expect(resolved.byName.get("first-page")?.readOnlyReasons).toBeUndefined();
    expect(resolved.diagnostics).toEqual([]);
  });
});

describe("repository incremental reload", () => {
  it("keeps other plugin projection warnings separate from recomputed set diagnostics", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "vellym-plugin-warning-reload-"));
    try {
      const file = path.join(root, "plugin.yaml");
      const source = (status: string) => `apiVersion: vellym.tasclub.com/v1
kind: Example
metadata: { name: example, title: Example }
spec: { status: ${status} }
`;
      await writeFile(file, source("bad"));
      let projected = 0;
      let validated = 0;
      const factory: PluginRecordProjectorFactory = () => record => {
        projected++;
        return {
          values: { status: String(record.spec.status) },
          diagnostics: record.spec.status === "bad" ? [{
            file: record.relativePath, code: "EXAMPLE_WARNING",
            severity: "warning", message: "Bad status"
          }] : []
        };
      };
      const options = {
        knownKinds: new Set(["Example"]),
        projections: new Map([["Example", factory]]),
        recordSetValidators: new Map([["Example", [() => {
          validated++;
          return [{
            file: ".", code: "SET_WARNING", severity: "warning" as const,
            message: `Check ${validated}`
          }];
        }]]])
      };
      const first = await loadRepository(root, undefined, options);
      const second = await loadRepository(root, first, options);
      expect(projected).toBe(1);
      expect(second.diagnostics).toEqual([
        expect.objectContaining({ code: "EXAMPLE_WARNING" }),
        expect.objectContaining({ code: "SET_WARNING", message: "Check 2" })
      ]);
      await writeFile(file, source("good"));
      const third = await loadRepository(root, second, options);
      expect(projected).toBe(2);
      expect(third.diagnostics).toEqual([
        expect.objectContaining({ code: "SET_WARNING", message: "Check 3" })
      ]);
    } finally {
      await rm(root, { recursive: true });
    }
  });

  it("retains only reusable projection diagnostics and recomputes changed ownership", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "vellym-orphan-reload-"));
    try {
      await mkdir(path.join(root, "dev/+tickets"), { recursive: true });
      await mkdir(path.join(root, "notes"));
      const tracker = `apiVersion: vellym.tasclub.com/v1
kind: TicketTracker
metadata: { name: dev, title: Development }
spec:
  statuses: [{ id: open, label: Open, category: open }]
  fields: []
`;
      const ticket = (name: string, status = "open") => `apiVersion: vellym.tasclub.com/v1
kind: Ticket
metadata: { name: ${name}, title: ${name} }
spec: { status: ${status}, fields: {}, blocks: [] }
`;
      await writeFile(path.join(root, "dev/tracker.yaml"), tracker);
      await writeFile(path.join(root, "dev/+tickets/normal.yaml"), ticket("normal"));
      await writeFile(path.join(root, "notes/orphan.yaml"), ticket("orphan"));
      let projected = 0;
      const factory: PluginRecordProjectorFactory = context => {
        const trackers = readTrackers(context);
        return record => {
          projected++;
          return projectTicket(trackers, record);
        };
      };
      const options = {
        knownKinds: new Set(["Ticket", "TicketTracker"]),
        projections: new Map([["Ticket", factory]])
      };
      const fresh = await loadRepository(root, undefined, options);
      const warning = { file: "notes/orphan.yaml", code: "TICKET_TRACKER_MISSING" };
      expect(fresh.diagnostics).toEqual([expect.objectContaining(warning)]);
      projected = 0;
      await writeFile(path.join(root, "dev/+tickets/normal.yaml"), ticket("normal", "mystery"));
      const updated = await loadRepository(root, fresh, options);
      expect(updated.diagnostics).toContainEqual(expect.objectContaining(warning));
      expect(updated.diagnostics).toContainEqual(expect.objectContaining({
        file: "dev/+tickets/normal.yaml", code: "TICKET_STATUS_UNDEFINED"
      }));
      expect(projected).toBe(1);
      expect(updated.byName.get("orphan")?.base).toBe(fresh.byName.get("orphan")?.base);
      // A second reload must not drop or duplicate either cached warning.
      const stable = await loadRepository(root, updated, options);
      expect(stable.diagnostics).toHaveLength(updated.diagnostics.length);
      expect(stable.diagnostics).toEqual(expect.arrayContaining(updated.diagnostics));
      expect(projected).toBe(1);
      await rename(path.join(root, "notes/orphan.yaml"), path.join(root, "dev/+tickets/orphan.yaml"));
      await writeFile(path.join(root, "dev/+tickets/normal.yaml"), ticket("normal"));
      const moved = await loadRepository(root, stable, options);
      expect(moved.diagnostics).toEqual([]);
      // Definitions invalidate unchanged rows and their diagnostics too.
      await writeFile(path.join(root, "dev/tracker.yaml"), tracker.replace("id: open", "id: closed"));
      const redefined = await loadRepository(root, moved, options);
      expect(redefined.diagnostics.filter(d => d.code === "TICKET_STATUS_UNDEFINED")).toHaveLength(2);
      await writeFile(path.join(root, "dev/tracker.yaml"), tracker);
      const restored = await loadRepository(root, redefined, options);
      expect(restored.diagnostics).toEqual([]);
      await rename(path.join(root, "dev/+tickets/orphan.yaml"), path.join(root, "notes/orphan.yaml"));
      const unowned = await loadRepository(root, restored, options);
      expect(unowned.diagnostics).toEqual([expect.objectContaining(warning)]);
      await rm(path.join(root, "notes/orphan.yaml"));
      expect((await loadRepository(root, unowned, options)).diagnostics).toEqual([]);
    } finally {
      await rm(root, { recursive: true });
    }
  });

  const yaml = (name: string, body: string) => `apiVersion: vellym.tasclub.com/v1alpha1
kind: Page
metadata: { name: ${name}, title: ${name} }
spec:
  blocks:
    - { id: body, type: rich-text, format: commonmark, content: ${JSON.stringify(body)} }
`;

  it("reuses unchanged file entries and replaces only changed files", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "vellym-entry-reload-"));
    await writeFile(path.join(root, "first.yaml"), yaml("first", "before"));
    await writeFile(path.join(root, "second.yaml"), yaml("second", "stable"));
    const first = await loadRepository(root);
    const oldFirst = first.entryIndex.byName.get("first");
    const oldSecond = first.entryIndex.byName.get("second");

    await writeFile(path.join(root, "first.yaml"), yaml("first", "after with a new size"));
    const second = await loadRepository(root, first);
    expect(second.entryIndex.byName.get("first")?.base).not.toBe(oldFirst?.base);
    expect(second.entryIndex.byName.get("second")?.base).toBe(oldSecond?.base);
    expect(second.entryIndex.byName.get("first")?.base.normalizedText)
      .toContain("after with a new size");
  });
});
