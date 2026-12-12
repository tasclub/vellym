import { describe, expect, it } from "vitest";
import { loadCatalog } from "../packages/runtime-node/src/catalog/load.js";
import { loadPlugins, pluginResourceTemplates } from "../packages/runtime-node/src/plugins.js";
import work from "../packages/plugin-tickets/templates/work.json";
import { projectTicket, readTrackers, trackerDefinitionDiagnostics } from "../packages/ticket-engine/src/index.js";

// These load the built @vellym/tickets package the way the host does, so they need `npm run build` (integration).
const resources = [{ ...work, id: "tickets:work", pluginId: "tickets",
  group: { ja: "チケット管理を作る", en: "Create ticket management" } }];

describe("catalog with plugin templates", () => {
  it("loads namespaced templates only from enabled plugins without caching them", async () => {
    const registry = await loadPlugins({ configDir: process.cwd(), packageNames: ["@vellym/tickets"], hostVersion: "0.5.0-beta" });
    expect(registry.plugins).toHaveLength(1);
    const loaded = pluginResourceTemplates(registry.plugins);
    expect(loaded).toHaveLength(8);
    expect(loaded.find(item => item.id === "tickets:work")).toEqual(resources[0]);
    expect(loadCatalog(loaded).resources).toEqual(loaded);
    expect(loadCatalog().resources).toEqual([]);
    expect(pluginResourceTemplates([])).toEqual([]);
    expect(loadCatalog().sets.find(s => s.id === "sprint")!.repeat?.page).toBe("sprint");
  });
  it("provides complete sets and valid localized tracker definitions", async () => {
    const registry = await loadPlugins({ configDir: process.cwd(), packageNames: ["@vellym/tickets"], hostVersion: "0.5.0-beta" });
    const templates = pluginResourceTemplates(registry.plugins);
    const catalog = loadCatalog(templates);
    const expected: Record<string, string[]> = {
      start: ["project-charter", "background-and-problem", "stakeholders", "glossary"],
      planning: ["roadmap", "current-status", "scope", "tickets:work", "tickets:risk"],
      predictive: ["project-plan", "communication-plan", "tickets:issue", "tickets:qa", "tickets:change-request"],
      iterative: ["tickets:backlog"], requirements: ["functional-requirements", "non-functional-requirements"],
      design: ["architecture-overview", "decision", "screen-design", "data-design"],
      "quality-release": ["test-plan", "acceptance-scenario", "release-record", "tickets:bug"],
      operations: ["operations-design", "incident-response"], sprint: [], phase: ["tickets:review"]
    };
    expect(catalog.sets).toHaveLength(10);
    for (const set of catalog.sets) {
      expect(set.items.map(item => "template" in item ? item.template : item.resource)).toEqual(expected[set.id]);
    }
    expect(catalog.sets.find(s => s.id === "phase")?.repeat?.page).toBe("phase");
    for (const template of templates) for (const locale of ["ja", "en"] as const) {
      const spec = template.spec[locale];
      const record = { kind: "TicketTracker", name: "tracker", title: "Tracker", relativePath: "tracker.yaml", readOnly: false, spec };
      expect(trackerDefinitionDiagnostics([record]), `${template.id} ${locale}`).toEqual([]);
      if (["tickets:work", "tickets:backlog", "tickets:bug"].includes(template.id)) {
        const trackers = readTrackers({ records: () => [record] });
        const ticket = { ...record, kind: "Ticket", name: "ticket", relativePath: "ticket.yaml", spec: { status: "done", fields: {} } };
        expect(projectTicket(trackers, ticket)?.diagnostics?.map(d => d.code)).toContain("TICKET_RULE_VIOLATION");
        expect(projectTicket(trackers, { ...ticket, spec: { status: "done", fields: { updatedDocuments: "None needed" } } })?.diagnostics ?? []).toEqual([]);
      }
    }
    // The CLI validate of every template runs in catalog-validate.integration.test.ts.
  });
});
