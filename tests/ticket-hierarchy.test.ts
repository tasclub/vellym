import { describe, expect, it } from "vitest";
import type { PluginIndexRow, PluginResourceRecord } from "@vellym/plugin-api";
import { buildTicketHierarchy, readTrackers, trackerDefinitionDiagnostics, trackerFor, trackersFor, projectTicket } from "../packages/ticket-engine/src/index.js";

const definition: PluginResourceRecord = {
  kind: "TicketTracker", name: "tracker", title: "Tracker", relativePath: "tracker.yaml",
  readOnly: false,
  spec: { fields: [{ id: "parent", type: "reference" }], hierarchy: { parentField: "parent" } }
};
const tracker = readTrackers({ records: () => [definition] })[0]!;
const row = (name: string, parent?: string): PluginIndexRow => ({
  name, title: name, values: parent ? { "field:parent": parent } : {}
});

describe("legacy C placement and invalid-data contracts", () => {
  const resource = (name: string, relativePath: string, spec: Record<string, unknown> = {}): PluginResourceRecord =>
    ({ kind: "Ticket", name, title: name, relativePath, readOnly: false, spec });
  const definitions = [
    { ...definition, name: "z", relativePath: "dev/z.yaml" },
    { ...definition, name: "a", relativePath: "dev/a.yaml" },
    { ...definition, name: "ui", relativePath: "dev/ui/tracker.yaml" },
    { ...definition, name: "qa", relativePath: "qa/tracker.yaml" }
  ];
  const trackers = readTrackers({ records: () => definitions });

  it("C04/C05/C06/C06b uses name order, nearest ancestor and segment boundaries", () => {
    expect(trackerFor(trackers, "dev/+tickets/t.yaml")?.name).toBe("a");
    expect(trackersFor(trackers, "dev/ui/deep/t.yaml").map(t => t.name)).toEqual(["ui", "a", "z"]);
    expect(trackerFor(trackers, "dev/by-area/api/t.yaml")?.name).toBe("a");
    expect(trackerFor(trackers, "qa/t.yaml")?.name).toBe("qa");
    expect(trackerFor(trackers, "development/t.yaml")).toBeUndefined();
    expect(trackerFor([], "dev/t.yaml")).toBeUndefined();
  });

  it.each(["_hidden/t.yaml", "dev/_drafts/t.yaml", "dev/_archive/t.yaml"])(
    "C08b/C09 excludes %s from membership, projection and diagnostics", relativePath => {
      expect(trackersFor(trackers, relativePath)).toEqual([]);
      expect(projectTicket(trackers, resource("hidden", relativePath, { status: "mystery" }))).toBeUndefined();
    });

  it("C01/C02 warns on invalid data without normalizing or mutating unknown fields", () => {
    const records = [{ ...definition, relativePath: "dev/tracker.yaml", spec: {
      statuses: [{ id: "open", label: "Open", category: "open" }],
      fields: [{ id: "priority", type: "select", required: true, options: [{ value: "high", label: "High" }] }]
    } }];
    const own = readTrackers({ records: () => records });
    const input = resource("invalid", "dev/t.yaml", { status: "mystery", fields: { unknown: { nested: ["keep", 42] } }, extra: "keep" });
    const before = structuredClone(input);
    const result = projectTicket(own, input)!;
    expect(result.diagnostics?.map(d => d.code)).toEqual([
      "TICKET_STATUS_UNDEFINED", "TICKET_FIELD_UNDEFINED", "TICKET_FIELD_REQUIRED_MISSING"
    ]);
    expect(result.diagnostics?.every(d => d.severity === "warning")).toBe(true);
    expect(input).toEqual(before);
    for (const status of [undefined, 123, "open"]) {
      const projected = projectTicket(own, resource("typed", "dev/t.yaml", { status, fields: { priority: "outside" } }))!;
      expect(projected.diagnostics?.map(d => d.code)).toContain("TICKET_FIELD_OPTION_UNDEFINED");
      if (status === undefined) expect(projected.diagnostics?.map(d => d.code)).toContain("TICKET_STATUS_MISSING");
      if (status === 123) expect(projected.diagnostics?.map(d => d.code)).toContain("TICKET_STATUS_INVALID");
    }
  });

  it("C07/C08 recomputes ownership on moves and preserves an unowned record", () => {
    expect(trackerFor(trackers, "dev/t.yaml")?.name).toBe("a");
    expect(trackerFor(trackers, "qa/t.yaml")?.name).toBe("qa");
    const input = resource("orphan", "notes/t.yaml", { status: "open", fields: { unknown: "keep" } });
    const before = structuredClone(input);
    expect(projectTicket(trackers, input)?.diagnostics?.map(d => d.code)).toContain("TICKET_TRACKER_MISSING");
    expect(input).toEqual(before);
  });
});

describe("Tracker-declared parent field", () => {
  it("builds an arbitrary-depth hierarchy without a fixed Ticket.spec.parent", () => {
    const entries = Array.from({ length: 2500 }, (_, index) => row(String(index), index ? String(index - 1) : undefined));
    const result = buildTicketHierarchy(tracker, entries);
    expect(result.diagnostics).toEqual([]);
    let current = result.roots[0];
    let depth = 0;
    while (current) { depth++; current = current.children[0]; }
    expect(depth).toBe(2500);
  });

  it("keeps missing parents and cycle members visible with diagnostics", () => {
    const result = buildTicketHierarchy(tracker, [row("orphan", "missing"), row("a", "b"),
      row("b", "a"), row("child", "a")]);
    expect(result.roots.map((node) => node.row.name)).toEqual(["orphan", "a", "b"]);
    expect(result.roots[1]?.children.map((node) => node.row.name)).toEqual(["child"]);
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      "TICKET_PARENT_UNRESOLVED", "TICKET_PARENT_CYCLE", "TICKET_PARENT_CYCLE"
    ]);
  });

  it("does not interpret undeclared or wrongly typed parent fields", () => {
    const invalid: PluginResourceRecord = {
      ...definition,
      spec: { fields: [{ id: "parent", type: "text" }], hierarchy: { parentField: "parent" } }
    };
    const parsed = readTrackers({ records: () => [invalid] })[0]!;
    expect(parsed.parentField).toBeUndefined();
    expect(trackerDefinitionDiagnostics([invalid]).map((item) => item.code))
      .toContain("TICKET_PARENT_FIELD_INVALID");
    expect(buildTicketHierarchy(parsed, [row("a", "b"), row("b", "a")]).roots).toHaveLength(2);
  });
});
