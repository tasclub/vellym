import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Dialog } from "@vellym/plugin-api/ui";
import { designText } from "../i18n.js";
import type { FontsApi } from "../canvas/use-fonts.js";
import { TextInput } from "../panels/component-properties.js";

interface CatalogEntry { family: string; weights: number[]; category: string; license: string; subsets: string[] }
const CATEGORIES = ["SANS_SERIF", "SERIF", "DISPLAY", "HANDWRITING", "MONOSPACE"] as const;
const LIMIT = 60;
const size = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * Fonts: the canvas's saved families (marked when a file is missing), Google Fonts from the bundled
 * list (search, category, Japanese) with the chosen weights' total size before adding, and a font
 * file of one's own with its family name and weight.
 */
export function FontsDialog({ locale, api, onClose }: { locale: "ja" | "en"; api: FontsApi; onClose(): void }) {
  const t = (key: keyof typeof designText) => designText[key][locale];
  const [catalog, setCatalog] = useState<CatalogEntry[]>();
  const [query, setQuery] = useState(""), [category, setCategory] = useState(""), [japanese, setJapanese] = useState(false);
  const [family, setFamily] = useState<string>(), [weights, setWeights] = useState<number[]>([]);
  const [bytes, setBytes] = useState<number>(), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<{ file?: File; family: string; weight: number }>({ family: "", weight: 400 });
  const fileField = useRef<HTMLInputElement>(null);
  // The list is loaded only when the dialog opens (about 2,000 families).
  useEffect(() => { void import("../fonts/google-fonts.json").then(module => setCatalog((module.default ?? module) as unknown as CatalogEntry[])); }, []);
  const matches = useMemo(() => (catalog ?? []).filter(entry => (!query || entry.family.toLowerCase().includes(query.toLowerCase()))
    && (!category || entry.category === category) && (!japanese || entry.subsets.includes("japanese"))), [catalog, query, category, japanese]);
  const chosen = catalog?.find(entry => entry.family === family);
  const pick = (name: string) => { setFamily(name); setWeights([]); setBytes(undefined); setMessage(""); };
  const run = async (task: () => Promise<void>) => { setBusy(true); setMessage(""); try { await task(); } finally { setBusy(false); } };
  return <Dialog actions={<Button type="button" data-testid="design-fonts-close" disabled={busy} onClick={onClose}>{t("closeDialog")}</Button>} isOpen size="large" title={t("fontsTitle")} dismissable={!busy} onClose={() => { if (!busy) onClose(); }}>
    <div className="design-dialog" data-testid="design-fonts-dialog">
      <h3 className="design-subheading">{t("fontsSaved")}</h3>
      {api.families.length ? <ul className="design-override-list">{api.families.map(name => <li key={name} data-testid={`design-font-saved-${name}`}>
        <span style={{ fontFamily: JSON.stringify(name) }}>{name}</span>
        <span className="design-token-value">{api.fonts.filter(font => font.family === name).flatMap(font => font.weights).filter((w, i, all) => all.indexOf(w) === i).join(", ")}</span>
        {api.missingFamilies.has(name) && <span className="design-font-missing" data-testid={`design-font-missing-${name}`}>{t("fontMissing")}</span>}
      </li>)}</ul> : <p className="design-inspector-note">{t("noFontsYet")}</p>}
      {api.editable && <>
        <h3 className="design-subheading">{t("fontsGoogle")}</h3>
        <p className="design-inspector-note" data-testid="design-fonts-external">{t("fontsExternal")}</p>
        <div className="design-field-grid">
          <TextInput label={t("fontsSearch")} value={query} testId="design-fonts-search" onCommit={setQuery} />
          <div className="design-field">
            <label htmlFor="design-fonts-category">{t("fontsCategory")}</label>
            <select id="design-fonts-category" data-testid="design-fonts-category" value={category} onChange={event => setCategory(event.target.value)}>
              <option value="">{t("fontsAll")}</option>
              {CATEGORIES.map(value => <option key={value} value={value}>{value.toLowerCase().replace("_", "-")}</option>)}
            </select>
          </div>
        </div>
        <div className="design-checks">
          <label><input type="checkbox" data-testid="design-fonts-japanese" checked={japanese} onChange={event => setJapanese(event.target.checked)} />{t("fontsJapanese")}</label>
        </div>
        {!catalog ? <p className="design-inspector-note">{t("fontsLoading")}</p> : <ul className="design-board-list design-font-list" aria-label={t("fontsGoogle")}>
          {matches.slice(0, LIMIT).map(entry => <li key={entry.family}>
            <button type="button" aria-pressed={entry.family === family} data-testid={`design-font-${entry.family}`} onClick={() => pick(entry.family)}>
              <span>{entry.family}</span><span className="design-token-value">{entry.category.toLowerCase().replace("_", "-")} · {entry.license}</span>
            </button>
          </li>)}
          {matches.length > LIMIT && <li className="design-inspector-note">{t("fontsMore").replace("{count}", String(matches.length - LIMIT))}</li>}
        </ul>}
        {chosen && <div className="design-font-choice">
          <div className="design-checks" role="group" aria-label={t("fontsWeights")}>
            {chosen.weights.map(weight => <label key={weight}><input type="checkbox" data-testid={`design-font-weight-${weight}`} checked={weights.includes(weight)}
              onChange={event => { setBytes(undefined); setWeights(list => event.target.checked ? [...list, weight].sort((a, b) => a - b) : list.filter(w => w !== weight)); }} />{weight}</label>)}
          </div>
          <div className="design-checks">
            <Button type="button" data-testid="design-font-size" disabled={!weights.length || busy} onClick={() => { void run(async () => {
              const result = await api.googleSize(chosen.family, weights);
              if (result.ok) setBytes(result.data.totalBytes); else setMessage(result.message);
            }); }}>{t("fontsCheckSize")}</Button>
            {bytes !== undefined && <span data-testid="design-font-bytes">{t("fontsTotal").replace("{size}", size(bytes))}</span>}
            <Button type="button" data-testid="design-font-add" disabled={bytes === undefined || busy} onClick={() => { void run(async () => {
              const result = await api.addGoogle(chosen.family, weights);
              if (!result.ok) setMessage(result.message); else { setFamily(undefined); setBytes(undefined); }
            }); }}>{t("fontsAdd")}</Button>
          </div>
        </div>}
        <h3 className="design-subheading">{t("fontsLocal")}</h3>
        <div className="design-field-grid">
          <div className="design-field">
            <span className="design-field-label">{t("fontsFile")}</span>
            <Button data-testid="design-font-file-pick" onClick={() => fileField.current?.click()}>{t("fontsChooseFile")}</Button>
            <span className="design-token-value" data-testid="design-font-file-name">{local.file?.name || t("tokensImportNone")}</span>
            <input ref={fileField} id="design-font-file" type="file" data-testid="design-font-file" accept=".woff2,.woff,.ttf,.otf" hidden aria-label={t("fontsFile")}
              onChange={event => { const file = event.target.files?.[0]; setLocal(previous => ({ ...previous, file, family: previous.family || file?.name.replace(/\.[^.]+$/, "") || "" })); }} />
          </div>
          <TextInput label={t("fontsFamilyName")} value={local.family} testId="design-font-family" onCommit={value => setLocal(previous => ({ ...previous, family: value }))} />
          <div className="design-field">
            <label htmlFor="design-font-local-weight">{t("fontWeight")}</label>
            <select id="design-font-local-weight" data-testid="design-font-local-weight" value={local.weight} onChange={event => setLocal(previous => ({ ...previous, weight: Number(event.target.value) }))}>
              {[100, 200, 300, 400, 500, 600, 700, 800, 900].map(weight => <option key={weight} value={weight}>{weight}</option>)}
            </select>
          </div>
        </div>
        <div className="design-checks">
          <Button type="button" data-testid="design-font-upload" disabled={!local.file || !local.family || busy} onClick={() => { void run(async () => {
            const result = await api.addLocal(local.file!, local.family, local.weight);
            if (!result.ok) setMessage(result.message); else setLocal({ family: "", weight: 400 });
          }); }}>{t("fontsUpload")}</Button>
        </div>
      </>}
      {message && <p role="alert" className="design-inspector-note">{message}</p>}
    </div>
  </Dialog>;
}
