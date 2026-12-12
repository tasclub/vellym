// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { isSvgFile, isSvgText, sanitizeSvg, svgSize } from "../packages/plugin-design/src/import/svg-import.js";

describe("SVG import: what is read", () => {
  it("removes what could run or load something, and counts what was drawn but cannot be kept", () => {
    const clean = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 16 16">
      <script>alert(2)</script>
      <foreignObject><div>html</div></foreignObject>
      <a href="javascript:alert(3)"><path d="M0 0H4"/></a>
      <image href="https://example.com/x.png" width="4" height="4"/>
      <text x="1" y="10">Hi</text>
      <use href="https://example.com/sprite.svg#icon"/>
      <path d="M1 1H8" stroke="currentColor" onclick="alert(4)" style="fill: currentColor"/>
      <path d="M2 2H8" fill="url(#g)" xlink:href="#g" xmlns:xlink="http://www.w3.org/1999/xlink"/>
    </svg>`)!;
    const text = new XMLSerializer().serializeToString(clean.svg);
    expect(text).not.toMatch(/script|foreignObject|onload|onclick|alert|example\.com|<a |<image|<text|<use/i);
    expect(text).toContain('stroke="#000000"');
    expect(text).toContain("fill: #000000");
    // A reference inside the file stays.
    expect(text).toContain('xlink:href="#g"');
    // image, text, use and foreignObject were drawn; script and the link are not counted.
    expect(clean.skipped).toBe(4);
  });
  it("is not an SVG", () => {
    expect(sanitizeSvg("<html><body/></html>")).toBeUndefined();
    expect(sanitizeSvg("<svg><path></svg")).toBeUndefined();
    expect(sanitizeSvg("not svg")).toBeUndefined();
  });
  it("takes the size from width/height, else the viewBox, and scales the viewBox to it", () => {
    const size = (attributes: string) => svgSize(sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}/>`)!.svg);
    expect(size('width="20" height="20" viewBox="0 0 16 16"')).toEqual({ width: 20, height: 20, scale: 1.25 });
    expect(size('viewBox="0 0 24 12"')).toEqual({ width: 24, height: 12, scale: 1 });
    expect(size('width="48px" viewBox="0 0 24 12"')).toEqual({ width: 48, height: 24, scale: 2 });
    expect(size("")).toEqual({ width: 100, height: 100, scale: 1 });
  });
  it("knows SVG text and files", () => {
    expect(isSvgText('<?xml version="1.0"?>\n<!-- icon -->\n<svg viewBox="0 0 1 1"/>')).toBe(true);
    expect(isSvgText("  <svg>")).toBe(true);
    expect(isSvgText("<svgx>")).toBe(false);
    expect(isSvgText("design: <svg>")).toBe(false);
    expect(isSvgFile(new File([""], "icon.SVG"))).toBe(true);
    expect(isSvgFile(new File([""], "a.png", { type: "image/png" }))).toBe(false);
  });
});
