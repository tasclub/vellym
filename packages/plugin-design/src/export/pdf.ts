import type { DesignFont } from "../model/types.js";
import { SvgEmbedError } from "./svg.js";

export interface PdfPage { svg: string; width: number; height: number }
export interface PdfOptions {
  /** Register the canvas's TrueType fonts (the export dialog's font-embedding choice). */
  embedFonts: boolean;
  assetUrl: (path: string) => string | undefined;
}

async function base64(url: string): Promise<string | undefined> {
  try {
    const response = await fetch(url);
    if (!response.ok) return;
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  } catch { return; }
}

/**
 * One PDF with a page per exported SVG (each board its own page, at its size in px), drawn by
 * svg2pdf.js on jsPDF; both are loaded only now. The canvas's TrueType fonts are registered
 * (jsPDF reads TTF only: WOFF and WOFF2 texts use the PDF's standard font).
 */
export async function svgsToPdf(pages: readonly PdfPage[], fonts: readonly DesignFont[], options: PdfOptions): Promise<Blob> {
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import("jspdf"), import("svg2pdf.js")]);
  const first = pages[0];
  if (!first) throw new Error("Nothing to export");
  const orientation = (page: PdfPage) => page.width >= page.height ? "landscape" : "portrait";
  const pdf = new jsPDF({ unit: "px", format: [first.width, first.height], orientation: orientation(first), hotfixes: ["px_scaling"], compress: true });
  if (options.embedFonts) for (const font of fonts.filter(item => /\.ttf$/i.test(item.path))) {
    // The SVG was prepared with the same fonts; a second read that fails must be reported, not
    // silently replaced with the standard font.
    const url = options.assetUrl(font.path), data = url && await base64(url);
    if (!data) throw new SvgEmbedError("font", font.path);
    const file = `${font.family}-${font.weights.join("-")}.ttf`;
    pdf.addFileToVFS(file, data);
    for (const weight of font.weights) pdf.addFont(file, font.family, Number(weight) >= 600 ? "bold" : "normal");
  }
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-100000px;top:0;";
  document.body.append(host);
  try {
    for (const [i, page] of pages.entries()) {
      if (i) pdf.addPage([page.width, page.height], orientation(page));
      host.innerHTML = page.svg;
      const element = host.querySelector("svg")!;
      await svg2pdf(element, pdf, { x: 0, y: 0, width: page.width, height: page.height });
    }
  } finally {
    host.remove();
  }
  return pdf.output("blob");
}
