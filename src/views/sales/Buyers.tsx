// Ostajat: aikajana toteutuneista kaupoista ostajineen. Rajaukset (aika, talotyyppi, huoneet, alue, hinta, koko, myyjä,
// markkinointilupa) ovat osoiterivillä, joten rajatun näkymän voi tallentaa kirjanmerkiksi tai jakaa tiimille.
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Icon } from "../../components/icons";
import { EmptyState, Modal, fmtDate, fmtEur } from "../../components/ui";
import { bumpLeads, useApiData } from "../../leadsStore";
import { LIcon, fmtPhone } from "../leads/common";
import { parseCsv, readCsvFile } from "../integrations/csv";
import { DEAL_IMPORT_FIELDS, DEAL_TAG_PRESETS, PROPERTY_TYPE_OPTIONS, type BuyerRow, type BuyersData, type ImportMatch } from "../../../shared/sales";
import { DealModal, TagList, todayIso } from "./common";

type Filters = {
  from: string; to: string; types: string[]; tags: string[]; rooms: string; areas: string; price_min: string; price_max: string;
  size_min: string; size_max: string; owner: string; marketing: boolean; repeat: boolean; nodate: boolean; q: string;
};
const EMPTY: Filters = { from: "", to: "", types: [], tags: [], rooms: "", areas: "", price_min: "", price_max: "", size_min: "", size_max: "", owner: "", marketing: false, repeat: false, nodate: false, q: "" };

const monthsAgo = (n: number) => { const d = new Date(); d.setMonth(d.getMonth() - n); return d.toISOString().slice(0, 10); };
const PRESETS = [
  { key: "3", label: "3 kk", from: () => monthsAgo(3) },
  { key: "6", label: "6 kk", from: () => monthsAgo(6) },
  { key: "12", label: "12 kk", from: () => monthsAgo(12) },
  { key: "y", label: "Tämä vuosi", from: () => `${new Date().getFullYear()}-01-01` },
  { key: "all", label: "Kaikki", from: () => "" },
];
const ROOMS = ["1", "2", "3", "4", "5+"];

function readUrl(): Filters {
  const p = new URLSearchParams(location.search);
  if (![...p.keys()].length) return { ...EMPTY, from: monthsAgo(6) };
  return {
    ...EMPTY,
    from: p.get("from") ?? "", to: p.get("to") ?? "", types: (p.get("types") ?? "").split(",").filter(Boolean),
    tags: (p.get("tags") ?? "").split(",").filter(Boolean), rooms: p.get("rooms") ?? "",
    areas: p.get("areas") ?? "", price_min: p.get("price_min") ?? "", price_max: p.get("price_max") ?? "",
    size_min: p.get("size_min") ?? "", size_max: p.get("size_max") ?? "", owner: p.get("owner") ?? "",
    marketing: p.get("marketing") === "1", repeat: p.get("repeat") === "1", nodate: p.get("nodate") === "1", q: p.get("q") ?? "",
  };
}

function toQuery(f: Filters, forApi = false) {
  const p = new URLSearchParams();
  const put = (k: string, v: string) => v && p.set(k, v);
  put("from", f.from); put("to", f.to); put("types", f.types.join(",")); put("tags", f.tags.join(","));
  if (forApi && f.rooms) { if (f.rooms === "5+") p.set("rooms_min", "5"); else { p.set("rooms_min", f.rooms); p.set("rooms_max", f.rooms); } }
  else put("rooms", f.rooms);
  put("areas", f.areas); put("price_min", f.price_min.replace(/\s/g, "")); put("price_max", f.price_max.replace(/\s/g, ""));
  put("size_min", f.size_min); put("size_max", f.size_max); put("owner", f.owner); put("q", f.q.trim());
  if (f.marketing) p.set("marketing", "1");
  if (f.repeat) p.set("repeat", "1");
  if (f.nodate) p.set("nodate", "1");
  if (!forApi && ![...p.keys()].length) p.set("from", "");
  return p.toString();
}

const NO_DATE = "ei-paivaa";

/** Kauppapäivän täydennys suoraan aikajanalta vanhalle kaupalle, jolta päivä puuttuu. */
function DateFill({ id, onSaved }: { id: number; onSaved: () => void }) {
  const { toast } = useStore();
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!v) return;
    setBusy(true);
    try { await api.patch(`/sales/deals/${id}`, { closing_date: v }); toast("Kauppapäivä tallennettu"); onSaved(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <span className="sl-datefill">
      <input type="date" value={v} max={todayIso()} onChange={(e) => setV(e.target.value)} aria-label="Kauppapäivä" />
      <button className="btn btn-small" disabled={!v || busy} onClick={save}>Tallenna päivä</button>
    </span>
  );
}

const MONTHS = ["tammikuu", "helmikuu", "maaliskuu", "huhtikuu", "toukokuu", "kesäkuu", "heinäkuu", "elokuu", "syyskuu", "lokakuu", "marraskuu", "joulukuu"];

function describe(r: BuyerRow) {
  return [
    r.property_type ? r.property_type[0].toUpperCase() + r.property_type.slice(1) : null,
    r.rooms_n ? `${r.rooms_n} h` : null,
    r.size_m2 ? `${r.size_m2.toLocaleString("fi-FI")} m²` : null,
    [r.district, r.city].filter(Boolean).join(", ") || null,
  ].filter(Boolean).join(" · ");
}

function toCsv(rows: BuyerRow[], userName: (id: number | null) => string) {
  const head = ["Kauppapäivä", "Ostajat", "Sähköpostit", "Puhelimet", "Markkinointilupa", "Käyttötarkoitus", "Kohde", "Osoite", "Postinumero", "Kaupunki", "Kaupunginosa", "Talotyyppi", "Huoneita", "Pinta-ala m²", "Velaton hinta €", "€/m²", "Myyntiaika pv", "Myyjä"];
  const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = rows.map((r) => [fmtDate(r.closing_date), r.buyers.map((b) => b.name).filter(Boolean).join(", "), r.buyers.map((b) => b.email).filter(Boolean).join(", "),
    r.buyers.map((b) => fmtPhone(b.phone)).filter(Boolean).join(", "), r.buyers.some((b) => b.marketing_ok) ? "kyllä" : "ei", r.tags.join(", "),
    r.title, r.address, r.postal_code, r.city, r.district, r.property_type, r.rooms_n, r.size_m2?.toString().replace(".", ","), r.price_eff, r.price_m2, r.days_on_market,
    r.owner_id ? userName(r.owner_id) : ""].map(esc).join(";"));
  return "﻿" + [head.join(";"), ...lines].join("\r\n");
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BuyersTab() {
  const { users, userName, toast } = useStore();
  const [f, setF] = useState<Filters>(readUrl);
  const [more, setMore] = useState(() => !!(f.size_min || f.size_max || f.owner || f.repeat || f.price_min));
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const apiQ = toQuery(f, true);
  const { data, reload } = useApiData<BuyersData>(`/sales/buyers?${apiQ}`);

  useEffect(() => {
    const t = setTimeout(() => history.replaceState(null, "", `${location.pathname}?${toQuery(f)}`), 300);
    return () => clearTimeout(t);
  }, [f]);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF((x) => ({ ...x, [k]: v }));
  const preset = PRESETS.find((p) => p.from() === f.from && !f.to)?.key ?? (f.from || f.to ? "custom" : "all");
  const typeOptions = useMemo(() => [...new Set([...PROPERTY_TYPE_OPTIONS, ...(data?.types ?? [])])], [data?.types]);
  const rows = data?.rows ?? [];
  const groups = useMemo(() => {
    const m = new Map<string, BuyerRow[]>();
    for (const r of rows) { const k = r.closing_date ? r.closing_date.slice(0, 7) : NO_DATE; m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.entries()];
  }, [rows]);
  const okEmails = [...new Set(rows.flatMap((r) => r.buyers.filter((b) => b.marketing_ok && b.email).map((b) => b.email!)))];
  const tagOptions = useMemo(() => [...new Set([...DEAL_TAG_PRESETS, ...(data?.tags ?? []).map((t) => t.tag), ...f.tags])], [data?.tags, f.tags]);
  const active = JSON.stringify({ ...f, from: "" }) !== JSON.stringify({ ...EMPTY });

  const copy = async () => {
    const text = okEmails.join(", ");
    try { await navigator.clipboard.writeText(text); toast(`${okEmails.length} sähköpostiosoitetta kopioitu`); }
    catch { window.prompt("Kopioi osoitteet:", text); }
  };

  return (
    <>
      <div className="sl-filters">
        <div className="sl-filter-row">
          <span className="sl-filter-label">Aika</span>
          <div className="sl-seg">
            {PRESETS.map((p) => (
              <button key={p.key} className={`sl-seg-btn ${preset === p.key ? "sl-seg-on" : ""}`} onClick={() => setF((x) => ({ ...x, from: p.from(), to: "" }))}>{p.label}</button>
            ))}
          </div>
          <div className="sl-inline sl-dates">
            <input type="date" value={f.from} onChange={(e) => set("from", e.target.value)} aria-label="Alkaen" />
            <span className="muted">–</span>
            <input type="date" value={f.to} onChange={(e) => set("to", e.target.value)} aria-label="Asti" />
          </div>
        </div>
        <div className="sl-filter-row">
          <span className="sl-filter-label">Talotyyppi</span>
          <div className="sl-seg sl-seg-wrap">
            {typeOptions.map((t) => (
              <button key={t} className={`sl-seg-btn ${f.types.includes(t) ? "sl-seg-on" : ""}`}
                onClick={() => set("types", f.types.includes(t) ? f.types.filter((x) => x !== t) : [...f.types, t])}>{t}</button>
            ))}
          </div>
        </div>
        <div className="sl-filter-row">
          <span className="sl-filter-label">Käyttötarkoitus</span>
          <div className="sl-seg sl-seg-wrap sl-seg-tags">
            {tagOptions.map((t) => (
              <button key={t} className={`sl-seg-btn ${f.tags.includes(t) ? "sl-seg-on" : ""}`}
                onClick={() => set("tags", f.tags.includes(t) ? f.tags.filter((x) => x !== t) : [...f.tags, t])}>{t}</button>
            ))}
          </div>
        </div>
        <div className="sl-filter-row">
          <span className="sl-filter-label">Huoneita</span>
          <div className="sl-seg">
            <button className={`sl-seg-btn ${!f.rooms ? "sl-seg-on" : ""}`} onClick={() => set("rooms", "")}>Kaikki</button>
            {ROOMS.map((r) => <button key={r} className={`sl-seg-btn ${f.rooms === r ? "sl-seg-on" : ""}`} onClick={() => set("rooms", f.rooms === r ? "" : r)}>{r === "1" ? "Yksiö" : r === "2" ? "Kaksio" : r === "3" ? "Kolmio" : `${r} h`}</button>)}
          </div>
        </div>
        <div className="sl-filter-row">
          <span className="sl-filter-label">Alue</span>
          <input className="sl-filter-input" value={f.areas} onChange={(e) => set("areas", e.target.value)} placeholder="esim. Kallio, Vallila, Espoo (pilkulla useampi)" />
          <span className="sl-filter-label">Hinta enintään</span>
          <input className="sl-filter-num" inputMode="numeric" value={f.price_max} onChange={(e) => set("price_max", e.target.value)} placeholder="€" />
        </div>
        {more && (
          <div className="sl-filter-row">
            <span className="sl-filter-label">Hinta vähintään</span>
            <input className="sl-filter-num" inputMode="numeric" value={f.price_min} onChange={(e) => set("price_min", e.target.value)} placeholder="€" />
            <span className="sl-filter-label">m²</span>
            <div className="sl-inline">
              <input className="sl-filter-num" inputMode="decimal" value={f.size_min} onChange={(e) => set("size_min", e.target.value)} placeholder="väh." />
              <input className="sl-filter-num" inputMode="decimal" value={f.size_max} onChange={(e) => set("size_max", e.target.value)} placeholder="enint." />
            </div>
            <span className="sl-filter-label">Myyjä</span>
            <select value={f.owner} onChange={(e) => set("owner", e.target.value)}>
              <option value="">Kaikki</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
            <label className="check"><input type="checkbox" checked={f.repeat} onChange={(e) => set("repeat", e.target.checked)} />Ostanut useamman kerran</label>
          </div>
        )}
        <div className="sl-filter-row">
          <input className="sl-filter-input" value={f.q} onChange={(e) => set("q", e.target.value)} placeholder="Hae ostajan nimellä, numerolla, osoitteella tai tägillä" />
          <label className="check"><input type="checkbox" checked={f.marketing} onChange={(e) => set("marketing", e.target.checked)} />Vain markkinointiluvan antaneet</label>
          <button className="link-btn small" onClick={() => setMore(!more)}>{more ? "Vähemmän rajauksia" : "Lisää rajauksia"}</button>
          <label className="check"><input type="checkbox" checked={f.nodate} onChange={(e) => set("nodate", e.target.checked)} />Vain kaupat, joilta päivä puuttuu</label>
          {active && <button className="link-btn small" onClick={() => setF({ ...EMPTY, from: f.from, to: f.to })}>Tyhjennä rajaukset</button>}
        </div>
      </div>

      {data && (
        <div className="sl-buyer-sum">
          <span><strong>{data.summary.deals}</strong> kauppaa</span>
          <span><strong>{data.summary.buyers}</strong> ostajaa, joista <strong>{data.summary.marketing_ok}</strong> markkinointiluvalla</span>
          {data.summary.without_date > 0 && <span className="sl-nodate-pill">{data.summary.without_date} ilman kauppapäivää</span>}
          {data.summary.avg_price != null && <span>keskihinta <strong>{fmtEur(data.summary.avg_price)}</strong></span>}
          {data.summary.avg_price_m2 != null && <span><strong>{fmtEur(data.summary.avg_price_m2)}</strong>/m²</span>}
          <span className="spacer" />
          <div className="sl-actions">
            {okEmails.length > 0 && <button className="btn btn-small" onClick={copy}><LIcon name="mail" size={12} />Kopioi {okEmails.length} osoitetta</button>}
            {rows.length > 0 && <button className="btn btn-small" onClick={() => download(`ostajat-${todayIso()}.csv`, toCsv(rows, userName))}>Lataa taulukkona</button>}
            <button className="btn btn-small" onClick={() => setImporting(true)}>Tuo vanhat kaupat</button>
            <button className="btn btn-small btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={12} />Kauppa</button>
          </div>
        </div>
      )}

      {data && data.total_all === 0 && (
        <EmptyState title="Kauppoja ei ole vielä kirjattu">
          Aikajana täyttyy, kun kauppoja kirjataan CRM:ään. Vanhat kaupat saat mukaan tuomalla ne taulukosta (Google Sheets tai Excel) painikkeella <b>Tuo vanhat kaupat</b>.
        </EmptyState>
      )}
      {data && data.total_all > 0 && !rows.length && <EmptyState title="Ei kauppoja näillä rajauksilla">Kokeile pidempää aikaväliä tai poista jokin rajaus.</EmptyState>}

      <div className="sl-timeline">
        {groups.map(([month, list]) => (
          <section key={month} className="sl-tl-month">
            {month === NO_DATE
              ? <h3 className="sl-tl-head"><span className="sl-tl-month-name" style={{ textTransform: "none" }}>Kauppapäivä puuttuu</span> <span className="muted small">{list.length} kauppaa · täydennä päivä, kun se selviää</span></h3>
              : <h3 className="sl-tl-head"><span className="sl-tl-month-name">{MONTHS[Number(month.slice(5, 7)) - 1]} {month.slice(0, 4)}</span> <span className="muted small">{list.length} kauppaa</span></h3>}
            <ul>
              {list.map((r) => (
                <li key={r.id} className="sl-tl-item">
                  <span className="sl-tl-date">{r.closing_date ? `${Number(r.closing_date.slice(8, 10))}.${Number(r.closing_date.slice(5, 7))}.` : "–"}</span>
                  <span className="sl-tl-dot" aria-hidden />
                  <div className="sl-tl-body">
                    <div className="sl-tl-top">
                      {r.buyers.length ? r.buyers.map((b, i) => (
                        <span key={b.id} className="sl-tl-buyer">
                          {i > 0 && <span className="muted">ja</span>}
                          <Link to={`/henkilot/${b.id}`} className="sl-link"><strong>{b.name || b.email || fmtPhone(b.phone)}</strong></Link>
                          {b.marketing_ok ? <span className="sl-ok-pill" title="Markkinointilupa">Lupa</span> : null}
                          {b.purchases > 1 && <span className="sl-badge sl-deal-ennuste">{b.purchases} ostosta</span>}
                        </span>
                      )) : <span className="muted">Ostaja ei tiedossa</span>}
                      <TagList tags={r.tags} />
                      <span className="sl-tl-price">{fmtEur(r.price_eff)}</span>
                    </div>
                    <div className="sl-tl-prop">
                      {r.property_id ? <Link to={`/kohteet/${r.property_id}`} className="sl-link">{r.title || r.address}</Link> : <span>{r.title || r.address}</span>}
                      {r.source === "tuonti" && <span className="sl-no-pill">tuotu</span>}
                      {!r.closing_date && <span className="sl-nodate-pill">päivä puuttuu</span>}
                    </div>
                    {!r.closing_date && <DateFill id={r.id} onSaved={reload} />}
                    <div className="muted small">
                      {describe(r)}{r.price_m2 ? ` · ${fmtEur(r.price_m2)}/m²` : ""}{r.days_on_market != null ? ` · myyntiaika ${r.days_on_market} pv` : ""}{r.owner_id ? ` · ${userName(r.owner_id)}` : ""}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {importing && <ImportModal onClose={() => setImporting(false)} onDone={() => { reload(); bumpLeads(); }} />}
      {adding && <DealModal defaults={{ status: "toteutunut" }} onClose={() => setAdding(false)} onSaved={reload} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Vanhojen kauppojen tuonti
// ---------------------------------------------------------------------------

const normH = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9²]+/g, " ").trim();

function guessMapping(headers: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  const used = new Set<number>();
  // Ensin täsmälliset otsikot kaikille kentille, sitten osittaiset osumat (esim. "Sähköposti 2" ei vie ensimmäisen ostajan saraketta).
  for (const exact of [true, false]) {
    for (const fld of DEAL_IMPORT_FIELDS) {
      if (fld.key in out) continue;
      const g = fld.guesses.map(normH);
      const idx = headers.findIndex((h, i) => !used.has(i) && (exact ? g.includes(normH(h)) : g.some((x) => x.length > 3 && normH(h).includes(x))));
      if (idx >= 0) { out[fld.key] = idx; used.add(idx); }
    }
  }
  return out;
}

const TEMPLATE = "Kauppapäivä;Kohde;Osoite;Postinumero;Kaupunki;Kaupunginosa;Talotyyppi;Huoneita;Pinta-ala m²;Velaton hinta €;Kauppahinta €;Pyyntihinta €;Ostajan nimi;Ostajan sähköposti;Ostajan puhelin;Toinen ostaja;Ostaja 2 sähköposti;Ostaja 2 puhelin;Käyttötarkoitus;Markkinointilupa\r\n15.3.2025;Kaksio, Kallio;Fleminginkatu 5 A 3;00530;Helsinki;Kallio;kerrostalo;2;52,5;312000;268500;319000;Matti Meikäläinen;matti@example.com;040 123 4567;Maija Meikäläinen;maija@example.com;040 765 4321;Omaan käyttöön;kyllä\r\n";

type ImportResult = { created: number; skipped: number; updated?: number; linked: number; buyers_created: number; errors: { row: number; error: string }[]; matches?: ImportMatch[] };

const STATUS_FI: Record<string, string> = { myyty: "myyty", arkisto: "arkistossa", varattu: "varattu" };

function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useStore();
  const [text, setText] = useState("");
  const [map, setMap] = useState<Record<string, number>>({});
  const [check, setCheck] = useState<ImportResult | null>(null);
  // Rivikohtainen CRM-kohteen valinta: kohteen id, "none" = ei kytketä
  const [pick, setPick] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => (text.trim() ? parseCsv(text) : null), [text]);
  useEffect(() => { if (parsed) setMap(guessMapping(parsed.headers)); setCheck(null); }, [parsed]);

  const rows = useMemo(() => (parsed ? parsed.rows.filter((r) => r.some((c) => c.trim())).map((r) => {
    const o: Record<string, string> = {};
    for (const [k, i] of Object.entries(map)) if (i >= 0) o[k] = r[i] ?? "";
    return o;
  }) : []), [parsed, map]);

  const run = async (dry: boolean) => {
    setBusy(true);
    try {
      const send = rows.map((r, i) => (pick[i + 1] ? { ...r, property_id: pick[i + 1] } : r));
      const r = await api.post<ImportResult>("/sales/deals/import", { rows: send, dry_run: dry });
      if (dry) {
        setCheck(r);
        setPick(Object.fromEntries((r.matches ?? []).map((m) => [m.row, m.property_id ? String(m.property_id) : "none"])));
      }
      else {
        toast(`Tuotu ${r.created} kauppaa${r.updated ? `, ${r.updated} vanhaan kauppaan lisätty puuttuvat tiedot` : ""}${r.skipped ? `, ${r.skipped} oli jo CRM:ssä` : ""}`);
        onDone();
        if (!r.errors.length) onClose(); else setCheck(r);
      }
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const missingReq = DEAL_IMPORT_FIELDS.filter((x) => x.required && map[x.key] == null);
  const noDates = rows.filter((r) => !String(r.closing_date ?? "").trim()).length;
  const noProp = map.title == null && map.address == null;

  return (
    <Modal title="Tuo vanhat kaupat taulukosta" onClose={onClose}>
      <div className="form">
        {!parsed ? (
          <>
            <p className="small">Kopioi rivit Google Sheetsistä tai Excelistä otsikkoriveineen ja liitä alle, tai valitse CSV-tiedosto. Jokaisesta rivistä tulee toteutunut kauppa ostajan nimiin. Ostaja yhdistetään sähköpostin tai puhelinnumeron perusteella CRM:ssä jo olevaan henkilöön, muuten hänestä tehdään uusi henkilö.</p>
            <textarea className="sl-paste" rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder="Liitä tähän (Ctrl+V / ⌘V)…" autoFocus />
            <div className="sl-actions">
              <label className="btn btn-small">Valitse tiedosto<input type="file" accept=".csv,text/csv,.txt" hidden onChange={async (e) => { const file = e.target.files?.[0]; if (file) setText(await readCsvFile(file)); }} /></label>
              <button className="btn btn-small" onClick={() => download("kauppahistoria-pohja.csv", "﻿" + TEMPLATE)}>Lataa mallitaulukko</button>
            </div>
            <p className="muted small">Pakollinen on vain kohteen nimi tai osoite. Kauppapäivän voi jättää tyhjäksi ja täydentää myöhemmin Ostajat-näkymässä. Hyödyllisiä: talotyyppi, huoneita, pinta-ala, kaupunginosa, velaton hinta ja ostajan yhteystiedot. Markkinointilupa merkitään vain, jos sarakkeessa lukee esim. "kyllä".</p>
          </>
        ) : (
          <>
            <p className="small">{rows.length} riviä. Tarkista, että sarakkeet osuvat oikeisiin kenttiin.</p>
            <div className="sl-map">
              {DEAL_IMPORT_FIELDS.map((fld) => (
                <label key={fld.key} className="sl-field">
                  <span>{fld.label}{fld.required ? " *" : ""}</span>
                  <select value={map[fld.key] ?? -1} onChange={(e) => setMap({ ...map, [fld.key]: Number(e.target.value) })}>
                    <option value={-1}>–</option>
                    {parsed.headers.map((h, i) => <option key={i} value={i}>{h || `Sarake ${i + 1}`}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <div className="sl-preview">
              <table className="sl-table">
                <thead><tr><th>Päivä</th><th>Kohde</th><th>Tyyppi</th><th>h</th><th>Hinta</th><th>Ostaja</th></tr></thead>
                <tbody>{rows.slice(0, 5).map((r, i) => (
                  <tr key={i}><td>{r.closing_date || <span className="muted">puuttuu</span>}</td><td>{r.title || r.address}</td><td>{r.property_type}</td><td>{r.room_count}</td><td>{r.debt_free_price}</td><td>{r.buyer_name || r.buyer_email}</td></tr>
                ))}</tbody>
              </table>
            </div>
            {check && (
              <div className={`sl-note ${check.errors.length ? "sl-note-warn" : ""}`}>
                {check.created} kauppaa voidaan tuoda{check.updated ? `, ${check.updated} on jo CRM:ssä ja niihin lisätään puuttuvat tiedot (esim. hinnat)` : ""}{check.skipped ? `, ${check.skipped} on jo CRM:ssä (ohitetaan)` : ""}.
                {noDates > 0 && <> {noDates} riviltä puuttuu kauppapäivä, ne tuodaan merkinnällä "päivä puuttuu".</>}
                {check.errors.length > 0 && <> {check.errors.length} riviä ei kelpaa: {check.errors.slice(0, 5).map((e) => `rivi ${e.row}: ${e.error}`).join("; ")}{check.errors.length > 5 ? " …" : ""}</>}
              </div>
            )}
            {check && (check.matches ?? []).length > 0 && (
              <div className="sl-matches">
                <p className="small"><b>Kytkentä CRM:n kohteisiin.</b> Kauppa liitetään kohteelle, jolloin se näkyy kohteen sivulla. Ehdotukset ovat myytyjä kohteita, joille ei ole vielä kirjattu kauppaa. Tarkista ja vaihda tarvittaessa.</p>
                <table className="sl-table">
                  <thead><tr><th>Rivi</th><th>Tuotava kauppa</th><th>CRM-kohde</th></tr></thead>
                  <tbody>{check.matches!.map((m) => {
                    const r = rows[m.row - 1] ?? {};
                    return (
                      <tr key={m.row}>
                        <td>{m.row}</td>
                        <td>{r.title || r.address}<div className="muted small">{r.buyer_name || r.buyer_email}</div></td>
                        <td>
                          {m.how === "osoite" ? <span>Sama osoite, kytketään</span> : (
                            <select value={pick[m.row] ?? "none"} onChange={(e) => setPick({ ...pick, [m.row]: e.target.value })}>
                              <option value="none">Ei kytketä kohteeseen</option>
                              {m.candidates.map((c) => (
                                <option key={c.id} value={c.id}>{c.address || c.title}{c.rooms ? ` · ${c.rooms} h` : ""} · {STATUS_FI[c.status] ?? c.status}</option>
                              ))}
                            </select>
                          )}
                          {m.how !== "osoite" && m.candidates.length > 1 && !m.property_id && <div className="muted small">{m.candidates.length} mahdollista kohdetta, valitse oikea</div>}
                        </td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            )}
            <div className="modal-foot">
              <button className="btn" onClick={() => setText("")}>Takaisin</button>
              <div className="sl-actions">
                <button className="btn" disabled={busy || !!missingReq.length || noProp} onClick={() => run(true)}>Tarkista</button>
                <button className="btn btn-primary" disabled={busy || !check || !check.created} onClick={() => run(false)}>{busy ? "Tuodaan…" : `Tuo ${check?.created ?? ""} kauppaa`}</button>
              </div>
            </div>
            {(missingReq.length > 0 || noProp) && <p className="muted small">Valitse ainakin kohde tai osoite.</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
