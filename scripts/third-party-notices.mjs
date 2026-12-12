// 配布物のcli.mjsとui/はesbuild・viteで第三者コードを取り込んだ単一bundleになる。
// MIT・ISC・BSDは配布時に著作権表示とライセンス本文の保持を求めるため、
// package-lock.jsonのproduction依存からNOTICEを生成してtarballへ同梱する。
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([-_.].*)?$/i;

// These published tarballs omit their LICENSE files. Keep the package version in
// the key so an upgrade requires review instead of silently reusing old terms.
const LICENSE_TEXT_OVERRIDES = new Map([
  ["client-only@0.0.1", { license: "MIT", copyright: "Facebook, Inc. and its affiliates." }],
  ["react-remove-scroll-bar@2.3.8", { license: "MIT", copyright: "Anton Korzunov <thekashey@gmail.com>" }]
]);

function mitLicenseText(copyright) {
  return `MIT License

Copyright (c) ${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
}

async function licenseText(packageDirectory) {
  let entries;
  try {
    entries = await readdir(packageDirectory, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const found = entries
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!found.length) return undefined;
  const parts = [];
  for (const name of found) {
    const text = await readFile(path.join(packageDirectory, name), "utf8");
    parts.push(text.trim());
  }
  return parts.join("\n\n");
}

/** One section per package: name, version, declared licence and the licence text. */
async function noticeSections(packages) {
  const missing = [];
  const sections = [];
  for (const item of packages) {
    const publishedText = await licenseText(item.directory);
    const override = LICENSE_TEXT_OVERRIDES.get(`${item.name}@${item.version}`);
    const text = publishedText ?? (
      override && override.license === item.license
        ? mitLicenseText(override.copyright)
        : undefined
    );
    if (!text) missing.push(item.name);
    const heading = `## ${item.name} ${item.version}`.trimEnd();
    const declared = item.license ? `\nLicense: ${item.license}\n` : "\n";
    sections.push(
      `${heading}\n${declared}\n${
        text
          ? `\`\`\`\n${text.replaceAll("```", "'''")}\n\`\`\``
          : "License text was not published with this package. See the package registry entry for the full terms."
      }\n`
    );
  }
  return { sections, missing };
}

/**
 * The packages an esbuild bundle embeds, from its metafiles' inputs: each input under
 * `node_modules/` belongs to the package after the last `node_modules/` (`@scope/name` too).
 * Returns name and directory (resolved from `baseDirectory`, esbuild's working directory).
 */
export function bundledPackages(metafiles, baseDirectory) {
  const found = new Map();
  for (const metafile of metafiles) {
    for (const input of Object.keys(metafile.inputs ?? {})) {
      const normalized = input.replaceAll("\\", "/");
      const at = normalized.lastIndexOf("node_modules/");
      if (at < 0 || normalized.includes(":")) continue;
      const rest = normalized.slice(at + "node_modules/".length).split("/");
      const name = rest[0]?.startsWith("@") ? `${rest[0]}/${rest[1] ?? ""}` : rest[0] ?? "";
      if (!name || name.endsWith("/")) continue;
      const directory = path.resolve(baseDirectory, normalized.slice(0, at + "node_modules/".length + name.length));
      found.set(directory, { name, directory });
    }
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name) || left.directory.localeCompare(right.directory));
}

const declaredLicense = (manifest) => typeof manifest.license === "string" ? manifest.license
  : manifest.license?.type ?? (Array.isArray(manifest.licenses) ? manifest.licenses.map((item) => item.type ?? item).join(" OR ") : "");

/**
 * THIRD-PARTY-NOTICES.md for an official plugin, from the bundles' metafiles. Without embedded
 * third-party code the file is not written (and an old one is removed). Our own packages
 * (`@vellym/*`, `@vellym-internal/*`) are not listed. A package without a licence text is listed
 * with a note and returned in `missing` (the build warns).
 */
export async function generateBundleNotices(packageDirectory, metafiles, outputFile, packageName) {
  const packages = [];
  for (const item of bundledPackages(metafiles, packageDirectory)) {
    if (item.name.startsWith("@vellym/") || item.name.startsWith("@vellym-internal/")) continue;
    const manifest = JSON.parse(await readFile(path.join(item.directory, "package.json"), "utf8"));
    packages.push({ name: item.name, version: manifest.version ?? "", license: declaredLicense(manifest), directory: item.directory });
  }
  if (!packages.length) {
    await rm(outputFile, { force: true });
    return { count: 0, missing: [] };
  }
  const { sections, missing } = await noticeSections(packages);
  const notices = `# Third-party notices

${packageName} is distributed with bundles that embed the third-party packages
listed below. Each package remains under its own license and copyright. This
file is generated by \`scripts/build-plugin-notices.mjs\` from the esbuild
metafiles of the build.

Packages: ${packages.length}

${sections.join("\n")}`;
  await writeFile(outputFile, notices, "utf8");
  return { count: packages.length, missing };
}

export async function generateThirdPartyNotices(root, outputFile) {
  const lock = JSON.parse(
    await readFile(path.join(root, "package-lock.json"), "utf8")
  );
  const packages = [];
  for (const [location, entry] of Object.entries(lock.packages ?? {})) {
    if (!location.startsWith("node_modules/")) continue;
    // devDependenciesは配布物へ入らない。workspace linkは自前のコード。
    if (entry.dev || entry.link) continue;
    const name = location.slice(location.lastIndexOf("node_modules/") + "node_modules/".length);
    if (name.startsWith("@vellym-internal/")) continue;
    packages.push({
      name,
      version: entry.version ?? "",
      license: entry.license ?? "",
      directory: path.join(root, location)
    });
  }
  packages.sort((left, right) => left.name.localeCompare(right.name));

  const { sections, missing } = await noticeSections(packages);

  if (missing.length) {
    throw new Error(
      `THIRD-PARTY-NOTICES: ライセンス本文が見つからないpackage ${missing.length}件: ${missing.join(", ")}`
    );
  }

  const notices = `# Third-party notices

Vellym is distributed as a bundle that embeds the third-party packages listed
below. Each package remains under its own license and copyright. This file is
generated by \`scripts/third-party-notices.mjs\` from \`package-lock.json\`.

Packages: ${packages.length}

${sections.join("\n")}`;
  await writeFile(outputFile, notices, "utf8");
  return { count: packages.length, missing };
}
