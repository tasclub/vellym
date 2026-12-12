import { describe, expect, it } from "vitest";
import { isImeComposing as uiIme } from "../packages/ui-react/src/shared/keyboard.js";
import { isImeComposing as designIme } from "../packages/plugin-design/src/keyboard.js";

describe.each([uiIme, designIme])("IME keyboard guard", (guard) => {
  it("recognizes native and React composition, including Safari keyCode 229", () => {
    expect(guard({})).toBe(false);
    expect(guard({ isComposing: true })).toBe(true);
    expect(guard({ keyCode: 229 })).toBe(true);
    expect(guard({ nativeEvent: { isComposing: true, keyCode: 13 } as KeyboardEvent })).toBe(true);
    expect(guard({ nativeEvent: { isComposing: false, keyCode: 229 } as KeyboardEvent })).toBe(true);
    expect(guard({ nativeEvent: { isComposing: false, keyCode: 13 } as KeyboardEvent })).toBe(false);
  });
});
