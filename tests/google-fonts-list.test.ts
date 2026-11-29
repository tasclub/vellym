import { describe, expect, it } from "vitest";
// @ts-expect-error The script is plain JavaScript without declarations.
import { parseGoogleFontsMetadata } from "../scripts/google-fonts-list.mjs";

const metadata = (extra: string, fonts = [400]) => `name: "Sample Sans"
license: "OFL"
category: "SANS_SERIF"
subsets: "latin"
${extra}
${fonts.map(weight => `fonts {
  name: "Sample Sans"
  style: "normal"
  weight: ${weight}
  filename: "SampleSans.ttf"
  copyright: "Copyright 2026 The Sample Project Authors"
}`).join("\n")}
`;

describe("google fonts catalog weights", () => {
  it("gives a variable font every multiple of 100 in its wght axis", () => {
    const parsed = parseGoogleFontsMetadata(metadata(`axes {
  tag: "wght"
  min_value: 100.0
  max_value: 900.0
}`));
    expect(parsed.weights).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900]);
  });
  it("rounds a range that does not start or end on a hundred inwards, and ignores other axes", () => {
    const parsed = parseGoogleFontsMetadata(metadata(`axes {
  tag: "opsz"
  min_value: 8.0
  max_value: 144.0
}
axes {
  tag: "wght"
  min_value: 250.0
  max_value: 780.0
}`));
    expect(parsed.weights).toEqual([300, 400, 500, 600, 700]);
  });
  it("keeps a static family's weights as listed", () => {
    expect(parseGoogleFontsMetadata(metadata("", [400, 700])).weights).toEqual([400, 700]);
  });
  it("refuses a broken wght axis", () => {
    expect(() => parseGoogleFontsMetadata(metadata(`axes {
  tag: "wght"
  min_value: 900.0
  max_value: 100.0
}`))).toThrow(/invalid wght axis/);
  });
});
