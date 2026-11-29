import { designText } from "../i18n.js";

/** Remembered per viewer with `setViewSettings` (the modes picked last time for this canvas). */
export function initialModes(settings: unknown, modifiers: Readonly<Record<string, readonly string[]>>): Record<string, string> {
  const saved = settings && typeof settings === "object" ? (settings as { modes?: unknown }).modes : undefined;
  if (!saved || typeof saved !== "object") return {};
  return Object.fromEntries(Object.entries(saved as Record<string, unknown>).filter(([modifier, value]) =>
    typeof value === "string" && (modifiers[modifier] ?? []).includes(value)) as [string, string][]);
}

/** The toolbar's mode selects (one per Resolver modifier: theme, density…). Empty uses the default. */
export function ModeSwitch({ modifiers, modes, locale, onChange }: {
  modifiers: Readonly<Record<string, readonly string[]>>; modes: Readonly<Record<string, string>>; locale: "ja" | "en";
  onChange(modes: Record<string, string>): void;
}) {
  return <>{Object.entries(modifiers).map(([modifier, options]) => <label key={modifier} className="design-mode">
    <span className="design-mode-name">{modifier}</span>
    <select data-testid={`design-mode-${modifier}`} value={modes[modifier] ?? ""} onChange={event => {
      const next = { ...modes };
      if (event.target.value) next[modifier] = event.target.value;
      else delete next[modifier];
      onChange(next);
    }}>
      <option value="">{designText.defaultMode[locale]}</option>
      {options.map(option => <option key={option} value={option}>{option}</option>)}
    </select>
  </label>)}</>;
}
