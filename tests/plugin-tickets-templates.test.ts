import { describe, expect, it } from "vitest";
import backlog from "../packages/plugin-tickets/templates/backlog.json";
import bug from "../packages/plugin-tickets/templates/bug.json";
import changeRequest from "../packages/plugin-tickets/templates/change-request.json";
import issue from "../packages/plugin-tickets/templates/issue.json";
import qa from "../packages/plugin-tickets/templates/qa.json";
import review from "../packages/plugin-tickets/templates/review.json";
import risk from "../packages/plugin-tickets/templates/risk.json";
import work from "../packages/plugin-tickets/templates/work.json";

type Locale = "ja" | "en";
type Option = { value: string; label: string };
type Field = { id: string; type: string; options?: Option[] };
type Template = { spec: Record<Locale, { fields: Field[] }> };

const templates: Record<string, Template> = {
  backlog,
  bug,
  "change-request": changeRequest,
  issue,
  qa,
  review,
  risk,
  work
};

const expectedOptions: Record<
  string,
  Record<string, { value: string; ja: string; en: string }[]>
> = {
  backlog: {
    priority: [
      { value: "high", ja: "高", en: "High" },
      { value: "medium", ja: "中", en: "Medium" },
      { value: "low", ja: "低", en: "Low" }
    ]
  },
  bug: {
    severity: [
      { value: "critical", ja: "致命的", en: "Critical" },
      { value: "major", ja: "重大", en: "Major" },
      { value: "minor", ja: "軽微", en: "Minor" }
    ],
    phase: [
      { value: "requirements", ja: "要件定義", en: "Requirements" },
      { value: "design", ja: "設計", en: "Design" },
      { value: "implementation", ja: "実装", en: "Implementation" },
      { value: "test", ja: "テスト", en: "Testing" },
      { value: "operation", ja: "運用", en: "Operations" }
    ]
  },
  "change-request": {
    costImpact: [
      { value: "large", ja: "大", en: "Large" },
      { value: "medium", ja: "中", en: "Medium" },
      { value: "small", ja: "小", en: "Small" },
      { value: "none", ja: "なし", en: "None" }
    ],
    scheduleImpact: [
      { value: "large", ja: "大", en: "Large" },
      { value: "medium", ja: "中", en: "Medium" },
      { value: "small", ja: "小", en: "Small" },
      { value: "none", ja: "なし", en: "None" }
    ]
  },
  issue: {
    priority: [
      { value: "high", ja: "高", en: "High" },
      { value: "medium", ja: "中", en: "Medium" },
      { value: "low", ja: "低", en: "Low" }
    ]
  },
  review: {
    severity: [
      { value: "critical", ja: "致命的", en: "Critical" },
      { value: "major", ja: "重大", en: "Major" },
      { value: "minor", ja: "軽微", en: "Minor" }
    ]
  },
  risk: {
    likelihood: [
      { value: "high", ja: "高", en: "High" },
      { value: "medium", ja: "中", en: "Medium" },
      { value: "low", ja: "低", en: "Low" }
    ],
    impact: [
      { value: "high", ja: "高", en: "High" },
      { value: "medium", ja: "中", en: "Medium" },
      { value: "low", ja: "低", en: "Low" }
    ]
  },
  work: {
    priority: [
      { value: "high", ja: "高", en: "High" },
      { value: "medium", ja: "中", en: "Medium" },
      { value: "low", ja: "低", en: "Low" }
    ]
  }
};

const freeTextFields: Record<string, string[]> = {
  backlog: ["sprint", "assignee"],
  bug: ["assignee", "version"],
  "change-request": ["requester", "approver"],
  issue: ["assignee", "reporter"],
  qa: ["recipient", "respondent"],
  review: ["reviewer", "assignee"],
  risk: ["assignee"],
  work: ["assignee", "version"]
};

function fieldFor(templateId: string, locale: Locale, fieldId: string): Field {
  const field = templates[templateId]?.spec[locale].fields.find(({ id }) => id === fieldId);
  if (!field) throw new Error(`Missing ${locale} field ${templateId}.${fieldId}`);
  return field;
}

describe("ticket-management templates", () => {
  it("covers all eight templates and gives each option a unique value and bilingual label", () => {
    expect(Object.keys(templates).sort()).toEqual([
      "backlog",
      "bug",
      "change-request",
      "issue",
      "qa",
      "review",
      "risk",
      "work"
    ]);

    for (const [templateId, template] of Object.entries(templates)) {
      const japaneseFields = template.spec.ja.fields;
      const englishFields = template.spec.en.fields;
      expect(englishFields.map(({ id, type }) => [id, type])).toEqual(
        japaneseFields.map(({ id, type }) => [id, type])
      );
      expect(englishFields.filter(({ options }) => options !== undefined).map(({ id }) => id))
        .toEqual(japaneseFields.filter(({ options }) => options !== undefined).map(({ id }) => id));

      for (const japaneseField of japaneseFields) {
        if (japaneseField.type === "select") {
          expect(japaneseField.options?.length ?? 0).toBeGreaterThan(0);
        }
        if (japaneseField.options === undefined) continue;
        const englishField = englishFields.find(({ id }) => id === japaneseField.id);
        expect(japaneseField.type).toBe("select");
        expect(englishField?.type).toBe("select");

        for (const field of [japaneseField, englishField!]) {
          const options = field.options ?? [];
          const values = options.map(({ value }) => value);
          expect(options.length).toBeGreaterThan(0);
          expect(new Set(values).size).toBe(values.length);
          expect(options.every(({ label }) => label.trim().length > 0)).toBe(true);
        }
        expect(englishField?.options?.map(({ value }) => value)).toEqual(
          japaneseField.options.map(({ value }) => value)
        );
      }

      for (const fieldId of freeTextFields[templateId] ?? []) {
        expect(fieldFor(templateId, "ja", fieldId).type).toBe("text");
        expect(fieldFor(templateId, "en", fieldId).type).toBe("text");
      }
    }
  });

  it("uses the required selectable values and localized labels", () => {
    for (const [templateId, fields] of Object.entries(expectedOptions)) {
      for (const [fieldId, expected] of Object.entries(fields)) {
        for (const locale of ["ja", "en"] as const) {
          const field = fieldFor(templateId, locale, fieldId);
          expect(field.type).toBe("select");
          expect(field.options).toEqual(
            expected.map(({ value, ja, en }) => ({
              value,
              label: locale === "ja" ? ja : en
            }))
          );
        }
      }
    }
  });
});
