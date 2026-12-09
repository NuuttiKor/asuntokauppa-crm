// Kohteen sivun "Myyntiaika ja kannattavuus" -osio.
// Myyntiaika näkyy kaikille, hankintahinta, kulut ja kate vain johdolle (tai kaikille, jos asetus sallii).
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { fmtDate } from "../../components/ui";
import {
  COST_CATEGORIES, COST_CATEGORY_LABELS, LISTED_SOURCE_LABELS,
  type CostCategory, type PropertyFinance, type PropertyProfitDetail,
} from "../../../shared/profit";
import { SITE_EVENT_LABELS, type SiteEvent } from "../../../shared/siteHistory";
import { PROPERTY_STATUS_LABELS } from "../../../shared/constants";
import { eur, num } from "../reports/common";
import "./profit.css";

const todayFi = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Helsinki" }).format(new Date());

export function TimeBar({ days, target, alert }: { days: number | null; target: number; alert: number }) {
  if (days == null) return null;
  const max = Math.max(alert * 1.15, days);
  return (
    <div className="pf-timebar" aria-label={`Myynnissä ${days} päivää, tavoite ${target} päivää`}>
      <span className={`pf-timebar-fill ${days >= alert ? "pf-bad" : days >= target ? "pf-warn" : "pf-ok"}`} style={{ width: `${Math.min(100, (days / max) * 100)}%` }} />
      <span className="pf-timebar-mark" style={{ left: `${(target / max) * 100}%` }} title={`Tavoite ${target} pv`} />
      <span className="pf-timebar-mark pf-timebar-mark-bad" style={{ left: `${(alert / max) * 100}%` }} title={`Raja ${alert} pv`} />
    </div>
  );
}

export function LevelPill({ level }: { level: string }) {
  if (level === "alert") return <span className="pf-pill pf-pill-bad">Liian kauan myynnissä</span>;
  if (level === "warn") return <span className="pf-pill pf-pill-warn">Yli tavoiteajan</span>;
  if (level === "ok") return <span className="pf-pill pf-pill-ok">Tavoiteajassa</span>;
  return null;
}

/** Numerokenttä, joka tallentaa, kun kentästä poistutaan. */
function FinField({ label, value, onSave, type = "number", placeholder, hint, suffix }: {
  label: string; value: string | number | null; onSave: (v: string | null) => void;
  type?: "number" | "date" | "text"; placeholder?: string; hint?: React.ReactNode; suffix?: string;
}) {
  const [v, setV] = useState(value == null ? "" : String(value));
  useEffect(() => setV(value == null ? "" : String(value)), [value]);
  const commit = () => {
    const cur = value == null ? "" : String(value);
    if (v.trim() === cur) return;
    onSave(v.trim() === "" ? null : type === "number" ? v.replace(/\s/g, "").replace(",", ".") : v.trim());
  };
  return (
    <label className="pf-field">
      <span className="pf-field-label">{label}</span>
      <span className="pf-field-input">
        <input value={v} type={type === "date" ? "date" : "text"} inputMode={type === "number" ? "decimal" : undefined}
          placeholder={placeholder ?? "–"} onChange={(e) => setV(e.target.value)} onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        {suffix && <span className="muted small">{suffix}</span>}
      </span>
      {hint && <span className="muted small">{hint}</span>}
    </label>
  );
}

export function PropertyProfitBox({ propertyId }: { propertyId: number }) {
  const { toast } = useStore();
  const [d, setD] = useState<PropertyProfitDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editTime, setEditTime] = useState(false);
  const load = useCallback(() => {
    api.get<PropertyProfitDetail>(`/profit/properties/${propertyId}`).then((x) => { setD(x); setErr(null); }).catch((e) => setErr((e as Error).message));
  }, [propertyId]);
  useEffect(() => { load(); }, [load]);

  const save = async (patch: Partial<Record<keyof PropertyFinance, unknown>>) => {
    try {
      await api.patch(`/profit/properties/${propertyId}`, patch);
      load();
    } catch (e) { toast((e as Error).message); }
  };

  if (err) return <section className="pf-box"><h3 className="section-title">Myyntiaika ja kannattavuus</h3><p className="muted small">Ei voitu ladata: {err}</p></section>;
  if (!d) return null;
  const { row, finance: f } = d;
  const t = row.time;
  const sold = row.status === "myyty";

  return (
    <section className="pf-box">
      <div className="section-head">
        <h3 className="section-title">Myyntiaika ja kannattavuus</h3>
        <LevelPill level={t.level} />
      </div>

      <div className="pf-time">
        <div>
          <div className="pf-big">{t.days_on_market != null ? `${t.days_on_market} pv` : "–"}</div>
          <div className="muted small">{t.text}</div>
        </div>
        <div className="pf-time-meta small">
          <div>
            {t.listed_on ? <>Myyntiin {fmtDate(t.listed_on)} <span className="muted">({LISTED_SOURCE_LABELS[t.listed_source!]})</span></> : <span className="muted">Myyntiin tulon päivää ei tiedetä</span>}
            {" · "}<button className="link-btn" onClick={() => setEditTime((x) => !x)}>{editTime ? "Valmis" : "Muuta"}</button>
          </div>
          {d.comparables.avg_days != null && (
            <div className="muted">Vastaavat kohteet ovat menneet kaupaksi keskimäärin {num(d.comparables.avg_days)} päivässä ({d.comparables.count} kpl).</div>
          )}
        </div>
      </div>
      <TimeBar days={t.days_on_market} target={t.target_days} alert={t.alert_days} />
      {t.listed_source === "arvio" && !editTime && (
        <p className="small pf-note">Myyntiin tulon päivä on arvio kohteen lisäyspäivästä. <button className="link-btn" onClick={() => setEditTime(true)}>Korjaa päivä</button>, jotta myyntiaika on oikein.</p>
      )}
      {t.listed_source === "sivuhistoria_arvio" && !editTime && (
        <p className="small pf-note">Sivusto tietää vain, että kohde oli sivuilla viimeistään {fmtDate(t.listed_on!)}. Jos tiedät oikean päivän, <button className="link-btn" onClick={() => setEditTime(true)}>korjaa se</button>.</p>
      )}
      {editTime && (
        <div className="pf-fields">
          <FinField label="Myyntiin tulo" type="date" value={f?.listed_on ?? null} onSave={(v) => save({ listed_on: v })}
            hint={f?.listed_on ? "Kirjattu käsin" : "Tyhjä = päätellään tilamuutoksista"} />
          <FinField label="Myyntiaikatavoite" value={f?.target_days ?? null} placeholder={String(d.settings.warn_days)} suffix="pv"
            onSave={(v) => save({ target_days: v })} hint={`Tyhjä = yleinen tavoite ${d.settings.warn_days} pv`} />
        </div>
      )}

      <SiteHistory events={d.site_events ?? []} />

      {!d.can_see_money ? (
        <p className="muted small">Hankintahinta, kulut ja kate näkyvät johdolle.</p>
      ) : (
        <MoneyPart d={d} save={save} reload={load} sold={sold} />
      )}
      {f?.updated_at && <p className="muted small">Päivitetty {fmtDate(f.updated_at)}</p>}
    </section>
  );
}

function MoneyPart({ d, save, reload, sold }: {
  d: PropertyProfitDetail; save: (p: Partial<Record<keyof PropertyFinance, unknown>>) => void; reload: () => void; sold: boolean;
}) {
  const { toast } = useStore();
  const p = d.row.profit!;
  const f = d.finance;
  const [open, setOpen] = useState(!p.complete);
  const [cost, setCost] = useState<{ category: CostCategory; amount: string; cost_date: string; description: string }>({ category: "remontti", amount: "", cost_date: todayFi(), description: "" });
  const addCost = async () => {
    try {
      await api.post(`/profit/properties/${d.row.id}/costs`, cost);
      setCost({ ...cost, amount: "", description: "" });
      reload();
    } catch (e) { toast((e as Error).message); }
  };
  const delCost = async (id: number) => {
    if (!confirm("Poistetaanko kulu?")) return;
    try { await api.del(`/profit/costs/${id}`); reload(); } catch (e) { toast((e as Error).message); }
  };
  const monthly = Math.round(p.daily_cost * 30.44);
  const fees = (d.monthly_fees.maintenance_fee ?? 0) + (d.monthly_fees.financing_fee ?? 0);
  const priceLabel = p.sale_price_source === "kauppa" ? (sold ? "Myyntihinta" : "Sovittu hinta") : p.sale_price_source === "tavoite" ? "Tavoitehinta" : "Pyyntihinta";

  return (
    <>
      {p.complete ? (
        <div className="pf-kpis">
          <div className="pf-kpi"><span className="pf-kpi-label">{sold ? "Kate" : "Kate nyt"}</span>
            <span className={`pf-kpi-value ${p.margin != null && p.margin < 0 ? "pf-neg" : ""}`}>{eur(p.margin)}</span>
            <span className="muted small">{p.margin_pct != null ? `${num(p.margin_pct, 1)} % kustannuksista` : "myyntihinta puuttuu"}</span></div>
          {!sold && p.margin_at_target != null && (
            <div className="pf-kpi"><span className="pf-kpi-label">Kate tavoiteajassa</span>
              <span className={`pf-kpi-value ${p.margin_at_target < 0 ? "pf-neg" : ""}`}>{eur(p.margin_at_target)}</span>
              <span className="muted small">jos myydään {d.row.time.target_days} päivän kohdalla</span></div>
          )}
          <div className="pf-kpi"><span className="pf-kpi-label">{priceLabel}</span><span className="pf-kpi-value">{eur(p.sale_price)}</span>
            <span className="muted small">velaton</span></div>
          <div className="pf-kpi"><span className="pf-kpi-label">Kustannukset yhteensä</span><span className="pf-kpi-value">{eur(p.total_cost)}</span>
            <span className="muted small">{sold ? "toteutuneet" : "= kannattavuusraja tänään"}</span></div>
          <div className="pf-kpi"><span className="pf-kpi-label">Pitokulut</span><span className="pf-kpi-value">{eur(p.holding_cost)}</span>
            <span className="muted small">{p.holding_days} pv · {eur(monthly)}/kk</span></div>
        </div>
      ) : (
        <p className="small pf-note">Kirjaa hankintahinta, niin CRM laskee katteen, pitokulut ja kannattavuusrajan.</p>
      )}

      {p.complete && (
        <div className="pf-breakdown small">
          <span>Hankinta {eur(p.purchase_price)}</span>
          <span>Varainsiirtovero {eur(p.transfer_tax)}</span>
          <span>Kulut {eur(p.costs_total)}</span>
          <span>Mainonta {eur(p.marketing_spend)}</span>
          <span>Pitokulut {eur(p.holding_cost)}</span>
        </div>
      )}
      {!sold && p.complete && monthly > 0 && (
        <p className="small">Jokainen lisäkuukausi myynnissä maksaa noin <strong>{eur(monthly)}</strong>{p.interest_monthly ? ` (vastikkeet ja muut ${eur(p.monthly_cost)}, pääoma ${eur(p.interest_monthly)})` : ""}.</p>
      )}

      <button className="link-btn small" onClick={() => setOpen((x) => !x)}>{open ? "Piilota luvut" : "Muokkaa lukuja ja kuluja"}</button>
      {open && (
        <>
          <div className="pf-fields">
            <FinField label="Hankintahinta (velaton)" value={f?.purchase_price ?? null} suffix="€" onSave={(v) => save({ purchase_price: v })} />
            <FinField label="Ostopäivä" type="date" value={f?.purchase_date ?? null} onSave={(v) => save({ purchase_date: v })}
              hint="Pitokulut lasketaan tästä (muuten myyntiin tulosta)" />
            <FinField label="Varainsiirtovero" value={f?.transfer_tax ?? null} suffix="€" onSave={(v) => save({ transfer_tax: v })}
              hint={d.suggested_transfer_tax != null && d.suggested_transfer_tax !== f?.transfer_tax
                ? <button className="link-btn" onClick={() => save({ transfer_tax: d.suggested_transfer_tax })}>Käytä ehdotusta {eur(d.suggested_transfer_tax)}</button>
                : "Osake 1,5 %, kiinteistö 3 %"} />
            <FinField label="Tavoitehinta (velaton)" value={f?.target_price ?? null} suffix="€" onSave={(v) => save({ target_price: v })}
              hint="Tyhjä = kohteen pyyntihinta" />
            <FinField label="Muut kuukausikulut" value={f?.monthly_extra ?? null} suffix="€/kk" onSave={(v) => save({ monthly_extra: v })}
              hint={`Vastikkeet ${eur(fees)}/kk tulevat kohteen tiedoista`} />
            <FinField label="Vuokratulo myyntiaikana" value={f?.monthly_income ?? null} suffix="€/kk" onSave={(v) => save({ monthly_income: v })} />
            <FinField label="Pääoman hinta" value={f?.interest_pct ?? null} suffix="%/v" placeholder={d.settings.interest_pct != null ? String(d.settings.interest_pct).replace(".", ",") : "0"}
              onSave={(v) => save({ interest_pct: v })} hint="Lainan korko tai oman pääoman tuottovaatimus" />
            <FinField label="Muistiinpanot" type="text" value={f?.notes ?? null} onSave={(v) => save({ notes: v })} />
          </div>

          <h4 className="pf-subtitle">Kulut</h4>
          {d.costs.length ? (
            <div className="mini-list">
              {d.costs.map((c) => (
                <div key={c.id} className="mini-row pf-cost">
                  <span>
                    <strong>{COST_CATEGORY_LABELS[c.category] ?? c.category}</strong>{c.description ? ` · ${c.description}` : ""}
                    <span className="muted small"> {c.cost_date ? fmtDate(c.cost_date) : ""} · {c.created_by_name ?? "–"}</span>
                  </span>
                  <span className="pf-cost-right">{eur(c.amount)}
                    <button className="icon-btn" aria-label="Poista kulu" onClick={() => delCost(c.id)}>×</button></span>
                </div>
              ))}
            </div>
          ) : <p className="muted small">Ei kirjattuja kuluja. Mainoskulut tulevat markkinoinnista automaattisesti.</p>}
          <div className="pf-costform">
            <select value={cost.category} onChange={(e) => setCost({ ...cost, category: e.target.value as CostCategory })} aria-label="Kulun laji">
              {COST_CATEGORIES.map((k) => <option key={k} value={k}>{COST_CATEGORY_LABELS[k]}</option>)}
            </select>
            <input inputMode="decimal" placeholder="Summa €" value={cost.amount} onChange={(e) => setCost({ ...cost, amount: e.target.value })} aria-label="Summa" />
            <input type="date" value={cost.cost_date} onChange={(e) => setCost({ ...cost, cost_date: e.target.value })} aria-label="Päivä" />
            <input placeholder="Selite (valinnainen)" value={cost.description} onChange={(e) => setCost({ ...cost, description: e.target.value })} aria-label="Selite" />
            <button className="btn btn-primary" disabled={!cost.amount.trim()} onClick={addCost}>Lisää kulu</button>
          </div>
        </>
      )}
    </>
  );
}

const fmtDateTime = (iso: string) =>
  new Intl.DateTimeFormat("fi-FI", { timeZone: "Europe/Helsinki", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

function eventText(e: SiteEvent): string {
  const st = (s: string | null) => (s ? PROPERTY_STATUS_LABELS[s as keyof typeof PROPERTY_STATUS_LABELS] ?? s : "?");
  if (e.kind === "status") return `Tila sivustolla: ${st(e.status_from)} → ${st(e.status_to)}`;
  if (e.kind === "reserved_paid") return `${SITE_EVENT_LABELS.reserved_paid}${e.ref ? ` (tilaus ${e.ref})` : ""}`;
  return SITE_EVENT_LABELS[e.kind] ?? e.kind;
}

/** Sivuston julkaisu- ja tilahistoria (WordPress-lisäosa 4.48.0). */
function SiteHistory({ events }: { events: SiteEvent[] }) {
  const [open, setOpen] = useState(false);
  if (!events.length) return null;
  return (
    <div className="pf-site-history">
      <button className="link-btn small" onClick={() => setOpen((x) => !x)}>
        {open ? "Piilota sivuston historia" : `Näytä sivuston historia (${events.length})`}
      </button>
      {open && (
        <ul className="pf-site-events small">
          {events.map((e, i) => (
            <li key={i}>
              <span className="pf-site-when">{e.precise ? fmtDateTime(e.at) : `viimeistään ${fmtDate(e.at)}`}</span>
              <span>{eventText(e)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
