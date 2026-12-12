import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const contractDist = path.join(root, "packages/plugin-api/dist/ui");
const sharedIndex = path.join(root, "packages/ui-react/src/shared/index.ts");

function exportedNames(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of (match[1] ?? "").split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0];
      if (name) names.push(name);
    }
  }
  return names.sort();
}

describe("built @vellym/ui declarations", () => {
  it("declares exactly what the host implements", () => {
    const declared = exportedNames(readFileSync(path.join(contractDist, "index.d.ts"), "utf8"));
    const implemented = exportedNames(readFileSync(sharedIndex, "utf8"));
    expect(declared).toEqual(implemented);
  });

  it("lets plugins pass through their own attributes", () => {
    const button = readFileSync(path.join(contractDist, "button.d.ts"), "utf8");
    expect(button).toContain("ButtonHTMLAttributes");
    const table = readFileSync(path.join(contractDist, "table.d.ts"), "utf8");
    expect(table).toMatch(/cell\(/);
  });
});
