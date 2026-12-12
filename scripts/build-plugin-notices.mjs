// The official plugins bundle their devDependencies with esbuild. Each plugin's build writes
// the bundles' metafiles to .build/; this writes THIRD-PARTY-NOTICES.md next to its package.json
// (only for a plugin that embeds third-party code). Run after the plugins' builds.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateBundleNotices } from "./third-party-notices.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const packagesRoot = path.join(root, "packages");
for (const entry of (await readdir(packagesRoot, { withFileTypes: true })).filter((item) => item.isDirectory() && item.name.startsWith("plugin-")).sort((a, b) => a.name.localeCompare(b.name))) {
  const directory = path.join(packagesRoot, entry.name);
  const manifest = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
  const metaDirectory = path.join(directory, ".build");
  const names = (await readdir(metaDirectory).catch(() => [])).filter((name) => /^meta-.*\.json$/.test(name)).sort();
  if (!names.length) continue;
  const metafiles = await Promise.all(names.map(async (name) => JSON.parse(await readFile(path.join(metaDirectory, name), "utf8"))));
  const result = await generateBundleNotices(directory, metafiles, path.join(directory, "THIRD-PARTY-NOTICES.md"), manifest.name);
  if (result.missing.length) {
    process.stdout.write(`THIRD-PARTY-NOTICES (${manifest.name}): ライセンス本文が見つからないpackage ${result.missing.length}件: ${result.missing.join(", ")}\n`);
  }
  if (result.count) process.stdout.write(`THIRD-PARTY-NOTICES (${manifest.name}): ${result.count}件\n`);
}
