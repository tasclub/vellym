/** Make a safe filename stem from a visible title. */
export function fileNameFromTitle(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(value.normalize("NFKC"))) {
    return value.normalize("NFKC").toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, "-").split("-").filter(Boolean).join("-").slice(0, 40);
  }
  // eslint-disable-next-line no-control-regex
  const name = trimChars(value.normalize("NFC").replace(/[/\\:*?"<>|\p{Cc}\s]/gu, "-")
    .replace(/-{2,}/g, "-"), "-.");
  return trimChars(Array.from(name).slice(0, 60).join(""), "-.", false);
}

/**
 * Drop the given characters from the ends. A loop, not `/^[…]+|[…]+$/`: that pattern
 * backtracks quadratically on long runs of the character inside the text.
 */
function trimChars(value: string, chars: string, start = true): string {
  let from = 0;
  let to = value.length;
  if (start) while (from < to && chars.includes(value[from]!)) from++;
  while (to > from && chars.includes(value[to - 1]!)) to--;
  return value.slice(from, to);
}
