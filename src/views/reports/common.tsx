// Raporttien yhteiset osat: ajanjakson valinta, datan haku, tunnusluvut ja kaaviot.
import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { api } from "../../api";
import { Link } from "../../router";
import { fmtEur } from "../../components/ui";
import { PERIOD_PRESETS, type Kpi, type PeriodKey } from "../../../shared/reports";
import "./reports.css";

// ---------------------------------------------------------------------------
// Ajanjakso (muistetaan selaimessa)
// ---------------------------------------------------------------------------

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const shift = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

export interface PeriodState { key: PeriodKey; from: string; to: string }

export function presetRange(key: PeriodKey, custom?: { from: string; to: string }): { from: string; to: string } {
  const now = new Date();
  const today = iso(now);
  switch (key) {
    case "7": return { from: iso(shift(now, -6)), to: today };
    case "90": return { from: iso(shift(now, -89)), to: today };
    case "365": return { from: iso(shift(now, -364)), to: today };
    case "kk": return { from: today.slice(0, 8) + "01", to: today };
    case "ekk": {
      const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const last = new Date(now.getFullYear(), now.getMonth(), 0);
      return { from: iso(first), to: iso(last) };
    }
    case "vuosi": return { from: `${now.getFullYear()}-01-01`, to: today };
    case "oma": return custom && custom.from <= custom.to ? custom : { from: iso(shift(now, -29)), to: today };
    default: return { from: iso(shift(now, -29)), to: today };
  }
}

const STORE_KEY = "raportit.jakso";
let periodState: PeriodState = (() => {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") as PeriodState | null;
    if (s?.key) return { ...s, ...presetRange(s.key, s) };
  } catch { /* oletus */ }
  return { key: "30", ...presetRange("30") };
})();
const listeners = new Set<() => void>();

export function usePeriod(): [PeriodState, (p: PeriodState) => void] {
  const [p, setP] = useState(periodState);
  useEffect(() => {
    const on = () => setP(periodState);
    listeners.add(on);
    return () => { listeners.delete(on); };
  }, []);
  const set = (np: PeriodState) => {
    periodState = np;
    localStorage.setItem(STORE_KEY, JSON.stringify(np));
    listeners.forEach((l) => l());
  };
  return [p, set];
}

export function PeriodPicker() {
  const [p, setP] = usePeriod();
  return (
    <div className="rp-period">
      <select value={p.key} aria-label="Ajanjakso"
        onChange={(e) => { const key = e.target.value as PeriodKey; setP({ key, ...presetRange(key, p) }); }}>
        {PERIOD_PRESETS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
        <option value="oma">Valitse päivät…</option>
      </select>
      {p.key === "oma" && (
        <>
          <input type="date" value={p.from} max={p.to} aria-label="Alkaen" onChange={(e) => e.target.value && setP({ ...p, from: e.target.value })} />
          <span className="muted">–</span>
          <input type="date" value={p.to} min={p.from} aria-label="Päättyen" onChange={(e) => e.target.value && setP({ ...p, to: e.target.value })} />
        </>
      )}
    </div>
  );
}

/** Hakee raportin valitulta ajanjaksolta ja uudelleen, kun ajanjakso vaihtuu tai ikkuna saa fokuksen. */
export function useReport<T>(path: string | null) {
  const [p] = usePeriod();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = path ? `${path}${path.includes("?") ? "&" : "?"}from=${p.from}&to=${p.to}` : null;
  useEffect(() => {
    if (!url) return;
    let alive = true;
    const load = () => api.get<T>(url).then((d) => { if (alive) { setData(d); setError(null); } }).catch((e) => alive && setError((e as Error).message));
    load();
    window.addEventListener("focus", load);
    return () => { alive = false; window.removeEventListener("focus", load); };
  }, [url]);
  return { data, error, url, period: p };
}

export function Loading({ error }: { error?: string | null }) {
  return <div className="rp-loading">{error ? `Raporttia ei voitu ladata: ${error}` : "Lasketaan…"}</div>;
}

// ---------------------------------------------------------------------------
// Muotoilu
// ---------------------------------------------------------------------------

export const num = (n: number | null | undefined, digits = 0) =>
  n == null ? "–" : n.toLocaleString("fi-FI", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
export const pctFmt = (n: number | null | undefined) => (n == null ? "–" : `${num(n, 1)} %`);
export const eur = (n: number | null | undefined) => (n == null ? "–" : fmtEur(n));
export function hoursFmt(h: number | null | undefined) {
  if (h == null) return "–";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${num(h, h < 10 ? 1 : 0)} t`;
  return `${num(h / 24, 1)} pv`;
}
export const fmtShortDate = (d: string) => { const [, m, dd] = d.slice(0, 10).split("-").map(Number); return `${dd}.${m}.`; };

// ---------------------------------------------------------------------------
// Tunnusluku ja muutos edelliseen jaksoon
// ---------------------------------------------------------------------------

export function Delta({ k, invert, unit = "%" }: { k: Kpi; invert?: boolean; unit?: "%" | "abs" }) {
  if (k.value == null || k.prev == null) return null;
  const d = k.value - k.prev;
  if (d === 0) return <span className="rp-delta rp-delta-flat">± 0</span>;
  const good = invert ? d < 0 : d > 0;
  const text = unit === "abs" || k.prev === 0 ? `${d > 0 ? "+" : "−"}${num(Math.abs(d), 1)}` : `${d > 0 ? "+" : "−"}${num(Math.abs((d / k.prev) * 100))} %`;
  return (
    <span className={`rp-delta ${good ? "rp-delta-good" : "rp-delta-bad"}`} title={`Edellinen jakso: ${num(k.prev, 1)}`}>
      {d > 0 ? "▲" : "▼"} {text}
    </span>
  );
}

export function KpiCard({ label, value, k, invert, hint, to, unit }: {
  label: string; value: string; k?: Kpi; invert?: boolean; hint?: string; to?: string; unit?: "%" | "abs";
}) {
  const body = (
    <>
      <span className="rp-kpi-label">{label}</span>
      <span className="rp-kpi-value">{value}</span>
      <span className="rp-kpi-foot">
        {k && <Delta k={k} invert={invert} unit={unit} />}
        {hint && <span className="muted small">{hint}</span>}
      </span>
    </>
  );
  return to ? <Link to={to} className="rp-kpi">{body}</Link> : <div className="rp-kpi">{body}</div>;
}

export function Section({ title, children, action, className }: { title: string; children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <section className={`rp-section ${className ?? ""}`}>
      <div className="rp-section-head"><h3 className="section-title">{title}</h3>{action}</div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rp-empty">{children}</div>;
}

// ---------------------------------------------------------------------------
// Kaaviot (yksi sävy, hiirellä ja kosketuksella näkyvä arvo)
// ---------------------------------------------------------------------------

export function ColumnChart({ points, format = (n) => num(n), height = 150, unit }: {
  points: { label: string; value: number; title?: string }[];
  format?: (n: number) => string;
  height?: number;
  unit?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...points.map((p) => p.value));
  const total = points.reduce((a, p) => a + p.value, 0);
  const every = Math.max(1, Math.ceil(points.length / 8));
  const h = hover != null ? points[hover] : null;
  return (
    <div className="rp-colchart">
      <div className="rp-colchart-head">
        {h ? <span><strong>{format(h.value)}</strong> {unit} · <span className="muted">{h.title ?? h.label}</span></span>
          : <span><strong>{format(total)}</strong> {unit} <span className="muted">yhteensä · suurin {format(max === 1 && total === 0 ? 0 : max)}</span></span>}
      </div>
      <div className="rp-cols" style={{ height }} onMouseLeave={() => setHover(null)}>
        <span className="rp-cols-grid" aria-hidden />
        {points.map((p, i) => (
          <button key={i} type="button" className={`rp-col ${hover === i ? "rp-col-on" : ""}`}
            onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onClick={() => setHover(i)}
            aria-label={`${p.title ?? p.label}: ${format(p.value)} ${unit ?? ""}`}>
            <span className="rp-col-bar" style={{ height: p.value ? `${Math.max(3, (p.value / max) * 100)}%` : 0 }} />
          </button>
        ))}
      </div>
      <div className="rp-cols-x" aria-hidden>
        {points.map((p, i) => <span key={i}>{i % every === 0 ? p.label : ""}</span>)}
      </div>
    </div>
  );
}

export function BarList({ rows, format = (n) => num(n), empty }: {
  rows: { key: string; label: ReactNode; value: number; sub?: ReactNode; to?: string; title?: string; onClick?: () => void }[];
  format?: (n: number) => string;
  empty?: ReactNode;
}) {
  if (!rows.length) return <Empty>{empty ?? "Ei vielä dataa tältä ajanjaksolta."}</Empty>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="rp-barlist">
      {rows.map((r) => {
        const inner = (
          <>
            <span className="rp-barlist-top">
              <span className="rp-barlist-label">{r.label}</span>
              <span className="rp-barlist-val">{format(r.value)}{r.sub && <span className="muted small"> {r.sub}</span>}</span>
            </span>
            <span className="rp-barlist-track"><span style={{ width: `${(r.value / max) * 100}%` }} /></span>
          </>
        );
        if (r.onClick) return <button key={r.key} type="button" className="rp-barlist-row rp-barlist-btn" title={r.title ?? "Näytä erittely"} onClick={r.onClick}>{inner}</button>;
        return r.to
          ? <Link key={r.key} to={r.to} className="rp-barlist-row">{inner}</Link>
          : <div key={r.key} className="rp-barlist-row" title={r.title}>{inner}</div>;
      })}
    </div>
  );
}

export function Spark({ values, title }: { values: number[]; title?: string }) {
  const max = Math.max(1, ...values);
  return (
    <span className="rp-spark" title={title ?? values.join(" · ")} aria-label={title}>
      {values.map((v, i) => <span key={i} style={{ height: `${v ? Math.max(8, (v / max) * 100) : 4}%` }} className={v ? "" : "rp-spark-zero"} />)}
    </span>
  );
}

const WD_SHORT = ["ma", "ti", "ke", "to", "pe", "la", "su"];

export function Heatmap({ grid }: { grid: number[][] }) {
  const [hover, setHover] = useState<[number, number] | null>(null);
  const max = Math.max(1, ...grid.flat());
  const total = grid.flat().reduce((a, b) => a + b, 0);
  if (!total) return <Empty>Kun yhteydenottoja tulee, tästä näkee, mihin aikaan niitä tulee eniten.</Empty>;
  return (
    <div className="rp-heat-wrap">
      <div className="rp-heat-head muted small">
        {hover ? `${WD_SHORT[hover[0]]} klo ${hover[1]}–${hover[1] + 1}: ${grid[hover[0]][hover[1]]} yhteydenottoa` : "Viikonpäivä ja kellonaika (Suomen aikaa). Tummempi = enemmän."}
      </div>
      <div className="rp-heat" onMouseLeave={() => setHover(null)}>
        <span />
        {Array.from({ length: 24 }, (_, h) => <span key={h} className="rp-heat-h">{h % 3 === 0 ? h : ""}</span>)}
        {grid.map((row, wd) => (
          <Fragment key={wd}>
            <span className="rp-heat-wd">{WD_SHORT[wd]}</span>
            {row.map((v, h) => (
              <span key={`${wd}-${h}`} className="rp-heat-cell" onMouseEnter={() => setHover([wd, h])} onClick={() => setHover([wd, h])}
                style={{ "--a": v ? 0.15 + 0.85 * (v / max) : 0 } as CSSProperties} title={`${WD_SHORT[wd]} ${h}–${h + 1}: ${v}`} />
            ))}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

/** Taulukko, joka vierii vaakasuunnassa pienellä näytöllä. */
export function Table({ children }: { children: ReactNode }) {
  return <div className="rp-table-wrap"><table className="rp-table">{children}</table></div>;
}
