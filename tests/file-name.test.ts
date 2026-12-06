import { describe, expect, it } from "vitest";
import { fileNameFromTitle } from "@vellym-internal/core";

describe("fileNameFromTitle", () => {
  it.each([
    ["QA 設計", "QA-設計"],
    ["Ｆｉｘ API!", "fix-api"],
    ["設計/../外", "設計-..-外"],
    ["<>", ""],
    ["", ""]
  ])("normalizes %s", (input, expected) => {
    expect(fileNameFromTitle(input)).toBe(expected);
  });
});
