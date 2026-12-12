import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function packageJson(relative: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(root, relative), "utf8"));
}

describe("@vellym/ui", () => {
  it("ships as a subpath of the contract, not a separate package", () => {
    /*
     * **UI部品の実装は`vellym`に同梱されている。** 別パッケージにすると
     * 「実装が入っていないのにインストールさせる」形になって分かりにくい。
     * プラグイン作者はどのみち`@vellym/plugin-api`へ依存するので、
     * 型はそのsubpathへ置く。`/react`と同じ形である。
     */
    const manifest = packageJson("packages/plugin-api/package.json");
    const exports = manifest.exports as Record<string, unknown>;
    expect(exports["./ui"]).toBeDefined();
    expect(manifest.dependencies).toBeUndefined();
  });

  it("fails loudly if a plugin forgets to mark it external", () => {
    const runtime = readFileSync(
      path.join(root, "packages/plugin-api/src/ui/runtime.ts"),
      "utf8"
    );
    expect(runtime).toContain("throw new Error");
    expect(runtime).toContain("external");
  });

  it("does not leak generated declarations into any source tree", () => {
    /*
     * 生成の設定を誤ると、**全パッケージのsrcへ宣言ファイルを書き出す。**
     * 実際に95ファイル書き出してしまった。コミット直前に気づいた。
     *
     * `css.d.ts`だけは手で書いたambient宣言なので正当である。
     */
    const strays: string[] = [];
    // **`packages/`だけでなく`tests/`も見る。** 実際に両方へ書き出した。
    for (const base of ["packages", "tests"]) {
      const from = path.join(root, base);
      for (const entry of readdirSync(from, { withFileTypes: true, recursive: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".d.ts")) continue;
        const full = path.join(entry.parentPath, entry.name);
        // Look at the path inside the repository only: the checkout itself may sit under a folder named src.
        if (base === "packages" && !path.relative(root, full).split(path.sep).includes("src")) continue;
        if (entry.name === "css.d.ts") continue;
        strays.push(path.relative(root, full));
      }
    }
    expect(strays, strays.join("\n")).toEqual([]);
  });
});
