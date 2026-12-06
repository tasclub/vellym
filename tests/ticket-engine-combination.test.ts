import { describe, expect, it } from "vitest";
import type { PluginResourceRecord } from "@vellym/plugin-api";
import { initialTicketSpec, readTrackers, validateTrackerCombinations } from "../packages/ticket-engine/src/definitions.js";
import { buildTicketDraft } from "../packages/ticket-engine/src/commands.js";
import { projectTicket } from "../packages/ticket-engine/src/projection.js";

const statuses = [{ id: "open", category: "open" }, { id: "done", category: "closed" }];
function tracker(relativePath: string, spec: Record<string, unknown> = {}): PluginResourceRecord {
  return { kind: "TicketTracker", name: relativePath, title: relativePath, relativePath, readOnly: false,
    spec: { statuses, ...spec } };
}
function check(records: PluginResourceRecord[]) {
  return validateTrackerCombinations([], { records: () => records });
}

describe("tracker combination warnings", () => {
  it("compares status sets only across nested ticket folders, ignoring order and siblings", () => {
    const root = tracker("root.yaml");
    const middle = tracker("a/tracker.yaml", { statuses: [...statuses].reverse() });
    const child = tracker("a/b/tracker.yaml");
    expect(check([root, middle, child])).toEqual([]);
    const changedId = tracker("a/b/tracker.yaml", { statuses: [{ id: "other", category: "open" }] });
    const changedCategory = tracker("a/b/tracker.yaml", { statuses: [statuses[0], { id: "done", category: "open" }] });
    for (const changed of [changedId, changedCategory]) {
      // Tracker ancestry alone no longer makes the child appear in higher lists.
      expect(check([root, middle, changed])).toEqual([]);
      const warnings = check([
        { ...root, spec: { ...root.spec, ticketFolder: "a" } },
        { ...middle, spec: { ...middle.spec, ticketFolder: "b" } },
        changed
      ]);
      expect(warnings).toHaveLength(2);
      expect(warnings.every(w => w.file === changed.relativePath && w.severity === "warning" &&
        w.code === "TICKET_TRACKER_STATUSES_MISMATCH" && typeof w.message !== "string" &&
        w.message.ja && w.message.en)).toBe(true);
    }
    expect(check([tracker("a/tracker.yaml"), tracker("ab/tracker.yaml", { statuses: [] })])).toEqual([]);
  });

  it("warns only when Kanban and WBS use the same order field", () => {
    expect(check([tracker("tracker.yaml")])).toEqual([]);
    expect(check([tracker("tracker.yaml", { fields: [{ id: "order", type: "number" }] })])).toEqual([]);

    const warnings = check([tracker("tracker.yaml", {
      fields: [{ id: "order", type: "number" }],
      wbs: { orderField: "order" }
    })]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ file: "tracker.yaml", severity: "warning", code: "TICKET_ORDER_FIELD_CONFLICT" });
    expect(warnings[0]!.message).toMatchObject({ ja: expect.any(String), en: expect.any(String) });

    expect(check([tracker("tracker.yaml", {
      fields: [{ id: "order", type: "number" }],
      kanban: { orderField: "order" }
    })])).toEqual([]);
    expect(check([tracker("tracker.yaml", {
      fields: [{ id: "rank", type: "number" }],
      kanban: { orderField: "rank" },
      wbs: { orderField: "rank" }
    })])).toHaveLength(1);
    expect(check([tracker("tracker.yaml", {
      fields: [{ id: "rank", type: "number" }, { id: "tree", type: "number" }],
      kanban: { orderField: "rank" },
      wbs: { orderField: "tree" }
    })])).toEqual([]);
  });
});

describe("TICKET-MANUAL-B definition/draft boundaries", () => {
  const fields = [
    { id: "priority", type: "select", required: true, listColumn: true, options: [{ value: "high" }, { value: "low" }] },
    { id: "owner", type: "text", required: true },
    { id: "flag", type: "boolean" },
    { id: "due", type: "date", listColumn: true },
    { id: "points", type: "number", listColumn: true }
  ];
  const definition = (ordered = statuses) => readTrackers({ records: () => [
    tracker("work/tracker.yaml", { statuses: ordered, fields })
  ] })[0]!;

  it("B01/B01b creates flat typed defaults in the owning +tickets folder with a ULID", () => {
    const owner = definition();
    const before = structuredClone(owner);
    const draft = buildTicketDraft(owner, undefined, "ja");
    expect(draft).toMatchObject({ kind: "Ticket", folder: "work/+tickets",
      spec: { status: "open", fields: { priority: "high", flag: false } } });
    expect(draft.name).toMatch(/^ticket-[0-9a-hjkmnp-tv-z]{26}$/);
    expect(draft.spec).not.toHaveProperty("ticket");
    expect(draft.spec.fields).toEqual({ priority: "high", flag: false });
    expect(initialTicketSpec(definition([...statuses].reverse()))).toEqual({
      status: "done", fields: { priority: "high", flag: false }
    });
    expect(owner).toEqual(before);
    expect(draft.spec.status).toBe("open"); // Existing draft is not rewritten by reordered definitions.
  });

  it("B01c/B08 resolves column order and defaults without promoting non-list fields", () => {
    expect(definition().fields.filter(f => f.listColumn).map(f => f.id)).toEqual(["priority", "due", "points"]);
    expect(definition().fields.find(f => f.id === "owner")).toMatchObject({ required: true, listColumn: false });
    const empty = readTrackers({ records: () => [tracker("empty/tracker.yaml", { statuses: [], fields: [] })] })[0]!;
    expect(empty.fields).toEqual([]);
    expect(empty.statuses).toEqual([]);
    expect(initialTicketSpec(empty)).toEqual({});
  });

  it.each([undefined, "unknown", "open", "done"])("B01d/B06 indexes status %s and missing required values without mutating the record", status => {
    const record: PluginResourceRecord = { kind: "Ticket", name: "ticket-example", title: "Example",
      relativePath: "work/+tickets/ticket-example.yaml", readOnly: false,
      spec: { ...(status === undefined ? {} : { status }), fields: { priority: "low", points: 9, due: "2026-09-01" } } };
    const before = structuredClone(record);
    const result = projectTicket([definition()], record)!;
    expect(result.values).toMatchObject({ status: status ?? "", "field:points": 9, "field:due": "2026-09-01" });
    expect(result.values.statusCategory).toBe(status === "done" ? "closed" : status === "open" ? "open" : undefined);
    expect(result.diagnostics?.every(d => d.severity === "warning")).toBe(true);
    expect(record).toEqual(before);
  });
});
