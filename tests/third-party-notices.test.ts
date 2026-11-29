import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error The script is plain JavaScript without declarations.
import { bundledPackages } from "../scripts/third-party-notices.mjs";

describe("bundled packages from esbuild metafiles", () => {
  it("finds each package once, scoped and nested ones included, and skips our own sources", () => {
    const base = path.resolve("/repo/packages/plugin-design");
    const found = bundledPackages([
      { inputs: { "src/browser.ts": {}, "../../node_modules/paper/dist/paper-core.js": {}, "../../node_modules/paper/dist/node/self.js": {} } },
      { inputs: { "../../node_modules/@babel/runtime/helpers/esm/typeof.js": {},
        "../../node_modules/jspdf/node_modules/fflate/esm/browser.js": {}, "(disabled):fs": {} } }
    ], base) as { name: string; directory: string }[];
    expect(found.map(item => [item.name, path.relative("/repo", item.directory).split(path.sep).join("/")])).toEqual([
      ["@babel/runtime", "node_modules/@babel/runtime"],
      ["fflate", "node_modules/jspdf/node_modules/fflate"],
      ["paper", "node_modules/paper"]
    ]);
  });
});
