import { describe, expect, it, vi } from "vitest";
import type { PluginCommandContext, PluginResourceRecord } from "@vellym/plugin-api";
import {
  buildTicketDraft, createTicketCommand, projectTicket, readTrackers,
  trackerDefinitionDiagnostics, trackerFor, trackersFor, validateTrackerCombinations
} from "../packages/ticket-engine/src/index.js";

function definition(name: string, relativePath: string, spec: Record<string, unknown> = {}): PluginResourceRecord {
  return { kind: "TicketTracker", name, title: name, relativePath, readOnly: false,
    spec: { statuses: [{ id: name, label: name, category: "open" }], fields: [], ...spec } };
}
const context = (records: PluginResourceRecord[]) => ({ records: () => records });
const ticket = (relativePath: string): PluginResourceRecord => ({
  kind: "Ticket", name: "ticket", title: "Ticket", relativePath, readOnly: false, spec: { status: "a" }
});
const membership = (records: PluginResourceRecord[], file: string) =>
  projectTicket(readTrackers(context(records)), ticket(file))?.values;

describe("Ticket folder ownership", () => {
  it("isolates sibling trackers and creates with the explicitly opened tracker's defaults", async () => {
    const records = [definition("a", "work/a.yaml", { ticketFolder: "bugs" }),
      definition("z", "work/z.yaml", { ticketFolder: "risks", fields: [
        { id: "severity", type: "select", options: [{ value: "high" }] }
      ] })];
    expect(membership(records, "work/bugs/sub/t.yaml")).toMatchObject({ tracker: "a", trackers: ["a"] });
    expect(membership(records, "work/risks/t.yaml")).toMatchObject({ tracker: "z", trackers: ["z"] });
    expect(validateTrackerCombinations([], context(records))).toEqual([]);
    const createResource = vi.fn().mockResolvedValue({ ok: true });
    await createTicketCommand().run({
      ...context(records), target: records[1], locale: "en", createResource
    } as unknown as PluginCommandContext);
    expect(createResource).toHaveBeenCalledWith(expect.objectContaining({
      folder: "work/risks", spec: expect.objectContaining({ status: "z", fields: { severity: "high" } })
    }));
    createResource.mockClear();
    await createTicketCommand().run({
      ...context(records), target: ticket("work/risks/t.yaml"), locale: "en", createResource
    } as unknown as PluginCommandContext);
    expect(createResource).toHaveBeenCalledWith(expect.objectContaining({ folder: "work/risks" }));
  });

  it("warns on shared default folders and deterministically uses the first name", () => {
    const records = [definition("z", "work/z.yaml"), definition("a", "work/a.yaml")];
    expect(membership(records, "work/+tickets/t.yaml")).toMatchObject({ tracker: "a", trackers: ["a", "z"] });
    const warnings = validateTrackerCombinations([], context(records));
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).toMatchObject({ code: "TICKET_TRACKER_FOLDER_SHARED", severity: "warning", path: "/spec/ticketFolder",
        message: { ja: expect.stringContaining("ticketFolder"), en: expect.stringContaining("ticketFolder") } });
    }
    expect(trackerFor(readTrackers(context(records)).reverse(), "work/+tickets/t.yaml")?.name).toBe("a");
  });

  it("preserves a single tracker with +tickets, including subfolders", () => {
    const records = [definition("a", "work/tracker.yaml")];
    const tracker = readTrackers(context(records))[0]!;
    expect(tracker.ticketsPath).toBe("work/+tickets");
    expect(membership(records, "work/+tickets/sub/t.yaml")).toMatchObject({ tracker: "a", trackers: ["a"] });
    expect(buildTicketDraft(tracker, undefined, "en").folder).toBe("work/+tickets");
    expect(readTrackers(context([definition("root", "tracker.yaml")]))[0]?.ticketsPath).toBe("+tickets");
  });

  it("falls back only to the nearest ancestor outside ticket folders and respects boundaries/exclusions", () => {
    const records = [definition("root", "tracker.yaml"), definition("a", "work/a.yaml"), definition("b", "work/sub/b.yaml")];
    expect(membership(records, "work/sub/legacy/t.yaml")).toMatchObject({ tracker: "b", trackers: ["b"] });
    expect(membership(records, "work/+tickets-other/t.yaml")).toMatchObject({ tracker: "a", trackers: ["a"] });
    expect(membership(records, "work-other/t.yaml")).toMatchObject({ tracker: "root", trackers: ["root"] });
    expect(membership(records, "work/_hidden/t.yaml")).toBeUndefined();
    expect(trackerFor(readTrackers(context(records.slice(1))), "other/t.yaml")).toBeUndefined();
  });

  it("prefers the deepest ticket folder over tracker ancestry and excludes all higher lists", () => {
    const records = [definition("a", "work/a.yaml"),
      definition("b", "work/other/b.yaml", { ticketFolder: "deep" }),
      definition("c", "work/c.yaml", { ticketFolder: "+tickets/nested" }),
      definition("d", "work/+tickets/unrelated/d.yaml")];
    const trackers = readTrackers(context(records));
    expect(trackersFor(trackers, "work/+tickets/nested/t.yaml").map(t => t.name)).toEqual(["c", "a"]);
    expect(membership(records, "work/+tickets/nested/t.yaml")).toMatchObject({ tracker: "c", trackers: ["c"] });
    expect(membership(records, "work/+tickets/unrelated/legacy.yaml")).toMatchObject({ tracker: "a", trackers: ["a"] });
    expect(membership(records, "work/other/deep/t.yaml")).toMatchObject({ tracker: "b", trackers: ["b"] });
    expect(validateTrackerCombinations([], context(records)).filter(d => d.code === "TICKET_TRACKER_STATUSES_MISMATCH")
      .map(d => d.file)).toEqual(["work/c.yaml", "work/+tickets/unrelated/d.yaml"]);
  });

  it.each(["", " ", "..", "../other", "nested/../other", "/absolute", "C:\\absolute", "\\\\host\\share", 42, null])(
    "warns and uses +tickets for invalid ticketFolder %j", ticketFolder => {
      const record = definition("a", "work/a.yaml", { ticketFolder });
      expect(readTrackers(context([record]))[0]?.ticketsPath).toBe("work/+tickets");
      expect(trackerDefinitionDiagnostics([record])).toEqual([expect.objectContaining({
        code: "TICKET_TRACKER_FOLDER_INVALID", severity: "warning", path: "/spec/ticketFolder"
      })]);
    });

  it("normalizes relative paths so equivalent destinations also produce shared-folder warnings", () => {
    const records = [definition("a", "work/a.yaml", { ticketFolder: "./tickets//nested/" }),
      definition("b", "work/b.yaml", { ticketFolder: "tickets/nested" })];
    expect(readTrackers(context(records)).map(t => t.ticketsPath)).toEqual(["work/tickets/nested", "work/tickets/nested"]);
    expect(validateTrackerCombinations([], context(records)).every(d => d.code === "TICKET_TRACKER_FOLDER_SHARED")).toBe(true);
    expect(trackerDefinitionDiagnostics(records)).toEqual([]);
  });
});
