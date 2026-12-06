/** Make a safe filename stem from a visible title. */
export function fileNameFromTitle(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(value.normalize("NFKC"))) {
    return value.normalize("NFKC").toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  }
  // eslint-disable-next-line no-control-regex
  const name = value.normalize("NFC").replace(/[/\\:*?"<>|\p{Cc}\s]/gu, "-")
    .replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return Array.from(name).slice(0, 60).join("").replace(/[-.]+$/g, "");
}
