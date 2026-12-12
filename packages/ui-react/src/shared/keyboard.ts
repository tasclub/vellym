/** Handles React keyboard events and native events, including Safari's IME keyCode. */
export function isImeComposing(event: { nativeEvent?: KeyboardEvent; isComposing?: boolean; keyCode?: number }): boolean {
  return !!(event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229 || event.isComposing || event.keyCode === 229);
}
