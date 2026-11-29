import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect } from "../fixtures.js";
import type { Download, Page } from "@playwright/test";

const test = base.extend({
  project: async ({ project }, use) => {
    await mkdir(path.join(project.content, "design/+boards"), { recursive: true });
    const write = (file: string, kind: string, name: string, spec: unknown) =>
      writeFile(path.join(project.content, `design/${file}.yaml`), stringify({
        apiVersion: "vellym.tasclub.com/v1", kind, metadata: { name, title: name }, spec
      }));
    await write("canvas", "DesignCanvas", "raster-canvas", { formatVersion: 1 });
    const board = (name: string, x: number, width: number, height: number) => write(`+boards/${name}`, "DesignBoard", name, { canvas: "raster-canvas", x, y: 40,
      root: { id: "root", type: "frame", width, height, fills: [{ color: "#ffffff" }], children: [
        { id: "box", type: "rectangle", x: 10, y: 10, width: 60, height: 40, radius: 6, fills: [{ color: "#3366cc" }] },
        { id: "label", type: "text", x: 10, y: 60, text: "PDF text", fontSize: 14, fontFamily: "sans-serif" }] } });
    await board("first", 40, 200, 120);
    await board("second", 300, 160, 240);
    await use(project);
  }
});
test.use({ plugins: ["design"] });

const png = (bytes: Buffer) => ({ signature: bytes.subarray(1, 4).toString(), width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });
async function exportAs(page: Page, format: string, scale: string, count: number, info: { outputPath(name: string): string }) {
  await page.getByTestId("design-export-format").selectOption(format);
  if (scale.startsWith("=")) await page.getByTestId("design-export-scale-value").fill(scale.slice(1));
  else await page.getByTestId("design-export-scale").selectOption(scale);
  const downloads: Download[] = [];
  const listener = (download: Download) => { downloads.push(download); };
  page.on("download", listener);
  await page.getByTestId("design-export-run").click();
  await expect.poll(() => downloads.length, { timeout: 20_000 }).toBe(count);
  page.off("download", listener);
  return Promise.all(downloads.map(async download => {
    const file = info.outputPath(download.suggestedFilename());
    await download.saveAs(file);
    return { name: download.suggestedFilename(), bytes: await readFile(file) };
  }));
}

test("PNG at the chosen scale and a PDF with one page per board @DESIGN-E02", async ({ page, server }, info) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(server);
  await page.getByRole("treegrid").getByRole("row", { name: /raster-canvas/ }).click();
  await expect(page.getByTestId("design-board-second")).toBeVisible();
  await page.getByTestId("design-export-open").click();
  await expect(page.getByTestId("design-export-range")).toHaveValue("page");

  // PNG: each board at 2×, then at a typed 1.5×.
  const twice = await exportAs(page, "png", "2", 2, info);
  expect(twice.map(file => [file.name, png(file.bytes)])).toEqual([
    ["first.png", { signature: "PNG", width: 400, height: 240 }], ["second.png", { signature: "PNG", width: 320, height: 480 }]]);
  const custom = await exportAs(page, "png", "=1.5", 2, info);
  expect(png(custom[0]!.bytes)).toMatchObject({ width: 300, height: 180 });

  // PDF: one file, a page per board, a whole document.
  await page.getByTestId("design-export-format").selectOption("pdf");
  await expect(page.getByTestId("design-export-pdf-note")).toBeVisible();
  expect((await new AxeBuilder({ page }).include('[data-testid="design-canvas"]').analyze()).violations).toEqual([]);
  const [pdf] = await exportAs(page, "pdf", "1", 1, info);
  const text = pdf!.bytes.toString("latin1");
  expect(pdf!.name).toBe("raster-canvas.pdf");
  expect(text.startsWith("%PDF-")).toBe(true);
  expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  expect(text).toContain("startxref");
  expect(text.match(/\/Type \/Page\b(?!s)/g)?.length).toBe(2);
  // The pages keep each board's size: CSS px in points (1px = 0.75pt), 200×120 and 160×240.
  expect(text).toMatch(/\/MediaBox \[0 0 150\.? 90\.?\]/);
  expect(text).toMatch(/\/MediaBox \[0 0 120\.? 180\.?\]/);
});
