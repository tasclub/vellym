import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { cliPath, test, expect } from "../fixtures.js";

test("published images load under a subdirectory and unpublished assets are excluded", async ({
  project, staticServer, page, request
}) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  await mkdir(path.join(project.root, "assets/images"), { recursive: true });
  for (const name of ["images/used.png", "unused.png", "draft-only.png"]) {
    await writeFile(path.join(project.root, "assets", name), png);
  }
  await writeFile(project.config, stringify({
    schemaVersion: "1.0", contentRoot: "content", outputDir: "dist/site",
    ui: { language: "ja" }, i18n: { defaultLocale: "ja" }, plugins: []
  }));
  await writeFile(project.pageFile, stringify({
    apiVersion: "vellym.tasclub.com/v1", kind: "Page",
    metadata: { name: "page", title: "画像のページ" },
    spec: {
      locale: "ja",
      blocks: [{ id: "body", type: "rich-text", content: "![図](asset:images/used.png)" }],
      translations: { en: { visibility: "draft", title: "Image page",
        blocks: [{ id: "body", type: "rich-text", content: "![Draft figure](asset:draft-only.png)" }] } }
    }
  }));
  const result = JSON.parse(execFileSync(process.execPath, [cliPath, "build", "--config", project.config, "--json"], {
    cwd: project.root, encoding: "utf8"
  })) as { data: { outputDir: string } };
  const output = result.data.outputDir;
  expect(await readFile(path.join(output, "media/images/used.png"))).toEqual(png);
  for (const name of ["unused.png", "draft-only.png"]) {
    await expect(readFile(path.join(output, "media", name))).rejects.toMatchObject({ code: "ENOENT" });
  }
  const origin = await staticServer(output, "/manual");
  const responses: Array<{ url: string; status: number }> = [];
  page.on("response", response => responses.push({ url: response.url(), status: response.status() }));
  const imageUrl = `${origin}/manual/media/images/used.png`;
  await page.goto(`${origin}/manual/pages/page/`, { waitUntil: "networkidle" });
  const image = page.getByRole("img", { name: "図", exact: true });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(await image.evaluate((img: HTMLImageElement) => img.src)).toBe(imageUrl);
  expect(responses.some(({ url, status }) => url === imageUrl && status === 200)).toBe(true);
  const asset = await request.get(imageUrl);
  expect(asset.status()).toBe(200);
  expect(await asset.body()).toEqual(png);
  for (const name of ["unused.png", "draft-only.png"]) {
    expect((await request.get(`${origin}/manual/media/${name}`)).status()).toBe(404);
  }
  await page.goto(`${origin}/manual/`, { waitUntil: "networkidle" });
  await page.goto(`${origin}/manual/pages/page/`, { waitUntil: "networkidle" });
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(await image.evaluate((img: HTMLImageElement) => img.src)).toBe(imageUrl);
});
