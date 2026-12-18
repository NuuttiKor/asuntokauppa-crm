import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { fmtEur } from "../../components/ui";
import { ISSUE_STATUS_LABELS, PRIORITY_LABELS, PROPERTY_STATUS_LABELS, type IssueStatus, type PropertyStatus } from "../../../shared/constants";
import { CONTACT_KINDS, CONTACT_KIND_LABELS, type ContactKind } from "../../../shared/leads";
import { parseCsv, readCsvFile } from "./csv";
import { FIELDS, TARGET_LABELS, TARGET_SOURCE, guessMapping, mapRow, type Target } from "./mapping";
import { addressKey, addressOnlyKey, resolveHoldingUse, sameApartment } from "../../../shared/propertyImport";
import { HOLDING_LABEL } from "../../../shared/holdings";
import { useHoldingUses } from "../holdings";

const TARGETS: { key: Target; desc: string; how: string }[] = [
  { key: "properties", desc: "Kohdelista Google Sheetsistä", how: "Sheets: Tiedosto → Lataa → CSV" },
  { key: "issues", desc: "Tehtävät Linearin CSV-viennistä", how: "Linear: Settings → Import / Export → Export CSV" },
  { key: "contacts", desc: "Ostajat ja myyjät taulukosta", how: "Sheets: Tiedosto → Lataa → CSV" },
];

const ENDPOINT: Record<Target, string> = { properties: "/import/properties", issues: "/import/issues", contacts: "/import/contacts" };
// Pienet erät pitävät yhden pyynnön tietokantakyselyt Cloudflaren rajoissa.
const CHUNK: Record<Target, number> = { properties: 10, issues: 25, contacts: 25 };
const PREVIEW_ROWS = 100;

interface Result { created: number; skipped: number; duplicates: number; linked: number; holdings: number; failed: number; error?: string }

export function ImportPage() {
  const { me, users, properties, reload } = useStore();
  const [target, setTarget] = useState<Target>("properties");
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [linkProps, setLinkProps] = useState(true);
  const [defaultKind, setDefaultKind] = useState<ContactKind>("ostaja");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const parsed = useMemo(() => (text.trim() ? parseCsv(text) : null), [text]);
  const headersKey = parsed?.headers.join("\u0001") ?? "";
  useEffect(() => {
    setMapping(parsed ? guessMapping(target, parsed.headers) : {});
    setResult(null);
  }, [headersKey, target]);

  const mappedRaw = useMemo(
    () => (parsed ? parsed.rows.map((r) => mapRow(target, mapping, r, { defaultKind })) : []),
    [parsed, target, mapping, defaultKind],
  );
  const { uses: holdingUses, label: holdingName } = useHoldingUses();
  // Kohteet: merkitään esikatselussa jo CRM:ssä olevat (sama tunniste tai osoite) ja tuntemattomat käyttötavat.
  const known = useMemo(() => {
    const refs = new Set(properties.filter((p) => p.source_ref).map((p) => String(p.source_ref).toLowerCase()));
    const addrs = new Map<string, string>();
    for (const p of properties) {
      const k = addressKey(p.address, p.city);
      if (k) addrs.set(k, p.title);
      const k2 = addressOnlyKey(p.address);
      if (k2 && !addrs.has(k2)) addrs.set(k2, p.title);
    }
    return { refs, addrs };
  }, [properties]);
  const mapped = useMemo(() => {
    if (target !== "properties") return mappedRaw;
    return mappedRaw.map((m) => {
      if (m.skip) return m;
      const v = m.value;
      const h = resolveHoldingUse(v.holding_use, holdingUses);
      if (h === undefined) return { ...m, skip: `Tuntematon käyttötapa "${String(v.holding_use)}"` };
      if (v.source_ref && known.refs.has(String(v.source_ref).toLowerCase())) return { ...m, dup: "Jo CRM:ssä (sama tunniste)" };
      const k = addressKey(v.address, v.city);
      const hit = (k && known.addrs.get(k)) || (!v.city && v.address ? known.addrs.get(addressOnlyKey(v.address)!) : undefined);
      if (hit) return { ...m, dup: `Jo CRM:ssä: ${hit}` };
      const near = v.address ? properties.find((p) => sameApartment(p, { address: v.address, city: v.city })) : undefined;
      return near ? { ...m, dup: `Jo CRM:ssä: ${near.title} (${near.address})` } : m;
    });
  }, [mappedRaw, target, holdingUses, known, properties]);
  const importable = mapped.filter((m) => !m.skip && !m.dup);

  if (!me?.is_admin) {
    return (
      <div className="integ-page">
        <section className="integ-card integ-card-wide">
          <h2 className="integ-h2">Vain ylläpitäjälle</h2>
          <p className="muted">Tietojen tuonti on rajattu ylläpitäjille. Pyydä ylläpitäjää tuomaan tiedot tai antamaan sinulle oikeudet Tiimi-sivulla.</p>
        </section>
      </div>
    );
  }

  const loadFile = async (f: File | undefined | null) => {
    if (!f) return;
    setText(await readCsvFile(f));
    setFileName(f.name);
  };

  const run = async () => {
    const rows = importable.map((m) => m.value);
    const size = CHUNK[target];
    const dupCount = mapped.filter((m) => !m.skip && m.dup).length;
    const res: Result = { created: 0, skipped: mapped.length - rows.length - dupCount, duplicates: dupCount, linked: 0, holdings: 0, failed: 0 };
    setProgress({ done: 0, total: rows.length });
    setResult(null);
    for (let i = 0; i < rows.length; i += size) {
      const chunk = rows.slice(i, i + size);
      const body: Record<string, unknown> = { source: TARGET_SOURCE[target], rows: chunk };
      if (target === "issues") body.link_properties = linkProps;
      try {
        const r = await api.post<{ created: number; skipped: number; duplicates?: number; linked?: number; holdings?: number }>(ENDPOINT[target], body);
        res.holdings += r.holdings ?? 0;
        res.created += r.created;
        // /import/properties kertoo tuplat osana ohitettuja
        if (r.duplicates != null) { res.duplicates += r.duplicates; res.skipped += r.skipped; }
        else res.duplicates += r.skipped;
        res.linked += r.linked ?? 0;
      } catch (e) {
        res.failed += chunk.length;
        res.error = (e as Error).message;
      }
      setProgress({ done: Math.min(rows.length, i + size), total: rows.length });
    }
    setProgress(null);
    setResult(res);
    reload();
  };

  const isMapped = (k: string) => (mapping[k] ?? -1) >= 0;
  // Esikatselussa näytetään lopputulos: kohteen nimi aina, henkilön etu- ja sukunimi yhdistettynä Nimi-sarakkeena.
  const usedFields = FIELDS[target].filter((f) => {
    if (target === "properties" && f.key === "title") return true;
    if (target === "contacts" && (f.key === "first_name" || f.key === "last_name")) return false;
    if (target === "contacts" && f.key === "name") return isMapped("name") || isMapped("first_name") || isMapped("last_name");
    return isMapped(f.key);
  });

  return (
    <div className="integ-page">
      <section className="integ-step">
        <div className="integ-step-head"><span className="integ-step-no">1</span><h2 className="integ-h2">Mitä tuodaan?</h2></div>
        <div className="integ-targets" role="radiogroup" aria-label="Tuotavat tiedot">
          {TARGETS.map((t) => (
            <button key={t.key} role="radio" aria-checked={target === t.key}
              className={`integ-target ${target === t.key ? "integ-target-active" : ""}`} onClick={() => setTarget(t.key)}>
              <b>{TARGET_LABELS[t.key]}</b>
              <span>{t.desc}</span>
              <span className="integ-target-how">{t.how}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="integ-step">
        <div className="integ-step-head"><span className="integ-step-no">2</span><h2 className="integ-h2">CSV-tiedosto</h2></div>
        <div className={`integ-drop ${dragOver ? "integ-drop-over" : ""}`}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); loadFile(e.dataTransfer.files[0]); }}>
          <input ref={fileInput} type="file" accept=".csv,.tsv,.txt,text/csv" hidden onChange={(e) => { loadFile(e.target.files?.[0]); e.target.value = ""; }} />
          <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>Valitse tiedosto</button>
          <span className="muted small">tai vedä CSV tähän, tai liitä sisältö alle</span>
        </div>
        <textarea className="integ-paste" rows={5} spellCheck={false} placeholder={"Osoite;Kaupunki;Velaton hinta\nMannerheimintie 1 A 2;Helsinki;315 000"}
          value={text} onChange={(e) => { setText(e.target.value); setFileName(null); }} />
        {parsed && (
          <div className="integ-parseinfo small">
            {fileName && <span className="chip">{fileName}</span>}
            <span>{parsed.rows.length} riviä</span>·
            <span>{parsed.headers.length} saraketta</span>·
            <span>erotin {parsed.delimiter === "\t" ? "sarkain" : `"${parsed.delimiter}"`}</span>
            <button className="btn btn-small integ-clear" onClick={() => { setText(""); setFileName(null); }}>Tyhjennä</button>
          </div>
        )}
      </section>

      {parsed && (
        <section className="integ-step">
          <div className="integ-step-head"><span className="integ-step-no">3</span><h2 className="integ-h2">Sarakkeet</h2></div>
          <p className="muted small integ-step-desc">Sarakkeet on arvattu otsikoiden perusteella. Korjaa tarvittaessa.</p>
          <div className="integ-mapping">
            {FIELDS[target].map((f) => {
              const idx = mapping[f.key] ?? -1;
              const sample = idx >= 0 ? parsed.rows.find((r) => r[idx]?.trim())?.[idx] ?? "" : "";
              return (
                <label key={f.key} className="integ-map-row">
                  <span className="integ-map-label">{f.label}{f.hint && <span className="muted small">{f.hint}</span>}</span>
                  <select value={idx} onChange={(e) => setMapping({ ...mapping, [f.key]: Number(e.target.value) })}>
                    <option value={-1}>– ei tuoda –</option>
                    {parsed.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
                  </select>
                  <span className="integ-map-sample muted small" title={sample}>{sample}</span>
                </label>
              );
            })}
          </div>
          {target === "issues" && (
            <label className="integ-check">
              <input type="checkbox" checked={linkProps} onChange={(e) => setLinkProps(e.target.checked)} />
              Kytke tehtävä kohteeseen, jos tunniste tai projekti on sama kuin kohteen nimi tai osoite
            </label>
          )}
          {target === "contacts" && (
            <label className="integ-check">
              Jos tyyppi puuttuu, käytä
              <select value={defaultKind} onChange={(e) => setDefaultKind(e.target.value as ContactKind)}>
                {CONTACT_KINDS.map((k) => <option key={k} value={k}>{CONTACT_KIND_LABELS[k]}</option>)}
              </select>
            </label>
          )}
        </section>
      )}

      {parsed && (
        <section className="integ-step">
          <div className="integ-step-head">
            <span className="integ-step-no">4</span><h2 className="integ-h2">Esikatselu</h2>
            <span className="muted small">{Math.min(PREVIEW_ROWS, mapped.length)} / {mapped.length} riviä</span>
          </div>
          <div className="integ-table-wrap">
            <table className="integ-table">
              <thead>
                <tr>
                  <th>#</th>
                  {usedFields.map((f) => <th key={f.key}>{f.label}</th>)}
                  {target === "issues" && linkProps && <th>Kohde</th>}
                  {mapped.slice(0, PREVIEW_ROWS).some((m) => m.skip || m.dup) && <th>Huom.</th>}
                </tr>
              </thead>
              <tbody>
                {mapped.slice(0, PREVIEW_ROWS).map((m, i) => (
                  <tr key={i} className={m.skip || m.dup ? "integ-row-skip" : ""}>
                    <td className="muted">{i + 1}</td>
                    {usedFields.map((f) => (
                      <td key={f.key}>{f.key === "status" && m.value.holding_use
                        ? <span className="badge">{HOLDING_LABEL}</span>
                        : f.key === "holding_use"
                        ? (m.value.holding_use ? <>{HOLDING_LABEL}: {holdingName(resolveHoldingUse(m.value.holding_use, holdingUses) ?? String(m.value.holding_use))}</> : <span className="muted">Myyntikohde</span>)
                        : <Cell target={target} field={f.key} v={m.value} users={users} />}</td>
                    ))}
                    {target === "issues" && linkProps && (
                      <td>{matchProperty(m.value, properties) ?? <span className="muted">–</span>}</td>
                    )}
                    {m.skip ? <td className="integ-skip-reason">Ohitetaan: {m.skip}</td>
                      : m.dup ? <td className="integ-skip-reason">Ohitetaan: {m.dup}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {parsed && (
        <section className="integ-step integ-run">
          <button className="btn btn-primary integ-run-btn" disabled={!importable.length || !!progress} onClick={run}>
            {progress ? `Tuodaan… ${progress.done} / ${progress.total}` : `Tuo ${importable.length} riviä: ${TARGET_LABELS[target]}`}
          </button>
          {progress && <div className="integ-progress"><div style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} /></div>}
          <span className="muted small">Jo aiemmin tuodut rivit tunnistetaan ja ohitetaan. Jokainen tuonti kirjautuu tapahtumalokiin nimelläsi.</span>
          {result && (
            <div className={`integ-result ${result.failed ? "integ-result-warn" : ""}`} role="status">
              <b>Valmis.</b> Lisättiin {result.created}
              {result.holdings > 0 && <> ({result.holdings} Ei myynnissä -välilehdelle)</>}
              {result.duplicates > 0 && <>, jo olemassa {result.duplicates}</>}
              {result.skipped > 0 && <>, ohitettiin puutteellisina {result.skipped}</>}
              {target === "issues" && result.linked > 0 && <>, kohteeseen kytkettiin {result.linked}</>}
              {result.failed > 0 && <>. Epäonnistui {result.failed}: {result.error}</>}.
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function matchProperty(v: Record<string, unknown>, properties: { id: number; title: string; address: string | null }[]) {
  const names = [...((v.labels as string[]) ?? []), ...(v.project ? [String(v.project)] : [])].map((s) => s.trim().toLowerCase());
  const p = properties.find((p) => names.includes(p.title.trim().toLowerCase()) || (p.address && names.includes(p.address.trim().toLowerCase())));
  return p?.title ?? null;
}

function Cell({ target, field, v, users }: {
  target: Target; field: string; v: Record<string, unknown>; users: { email: string; name: string }[];
}) {
  const val = v[field];
  if (target === "properties") {
    if (field === "price") return <>{val != null ? fmtEur(val as number) : <Empty />}</>;
    if (field === "size_m2") return <>{val != null ? `${(val as number).toLocaleString("fi-FI")} m²` : <Empty />}</>;
    if (field === "status") return <span className={`badge badge-${val}`}>{PROPERTY_STATUS_LABELS[val as PropertyStatus]}</span>;
  }
  if (target === "issues") {
    if (field === "status") return <>{ISSUE_STATUS_LABELS[val as IssueStatus]}</>;
    if (field === "priority") return <>{PRIORITY_LABELS[val as number]}</>;
    if (field === "labels") return (val as string[]).length ? <span className="integ-labels">{(val as string[]).map((l) => <span key={l} className="label">{l}</span>)}</span> : <Empty />;
    if (field === "assignee") {
      const raw = (v.assignee_email ?? v.assignee_name) as string | undefined;
      if (!raw) return <Empty />;
      const u = users.find((u) => u.email.toLowerCase() === raw.toLowerCase() || u.name.toLowerCase() === raw.toLowerCase());
      return u ? <>{u.name}</> : <span className="muted" title="Käyttäjää ei löydy CRM:stä, tehtävä jää ilman vastuuhenkilöä">{raw} (ei löydy)</span>;
    }
  }
  if (target === "contacts") {
    if (field === "kind") return <>{CONTACT_KIND_LABELS[val as ContactKind]}</>;
    if (field === "marketing_ok") return <>{val ? "Kyllä" : "Ei"}</>;
  }
  if (val == null || val === "") return <Empty />;
  return <span className="integ-cell" title={String(val)}>{String(val)}</span>;
}

const Empty = () => <span className="muted">–</span>;
