// Raportit → Kannattavuus ja Raportit → Kysyntä sekä etusivun varoitus liian pitkään myynnissä olevista kohteista.
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Avatar, PropertyStatusBadge } from "../../components/ui";
import { useMediaQuery } from "../../leadsStore";
import type { PropertyStatus } from "../../../shared/constants";
import {
  DEMAND_DIMENSIONS, DEMAND_DIMENSION_LABELS, DEMAND_SIGNAL_LABELS,
  type DemandDimension, type DemandReport, type EvaluateResult, type ProfitList, type ProfitRow, type ProfitSettings, type SaleTime,
} from "../../../shared/profit";
import { PROPERTY_TYPE_OPTIONS } from "../../../shared/sales";
import { Empty, KpiCard, Loading, Section, eur, num } from "../reports/common";
import { LevelPill, TimeBar } from "./PropertyProfit";
import "./profit.css";

export { PropertyProfitBox } from "./PropertyProfit";

function useLoad<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    api.get<T>(path).then((d) => alive && (setData(d), setError(null))).catch((e) => alive && setError((e as Error).message));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, n, ...deps]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

// ---------------------------------------------------------------------------
// Etusivu: liian pitkään myynnissä
// ---------------------------------------------------------------------------

interface AlertRow { id: number; title: string; city: string | null; owner_id: number | null; time: SaleTime; monthly_cost: number | null; margin: number | null }

export function SlowSellers() {
  const { data } = useLoad<{ can_see_money: boolean; rows: AlertRow[] }>("/profit/alerts");
  const { users } = useStore();
  if (!data || !data.rows.length) return null;
  const burn = data.rows.reduce((a, r) => a + (r.monthly_cost ?? 0), 0);
  return (
    <section className="pf-slow">
      <div className="section-head">
        <h3 className="section-title">Liian kauan myynnissä ({data.rows.length})</h3>
        <Link to="/raportit/kannattavuus" className="small">Kannattavuus →</Link>
      </div>
      {data.can_see_money && burn > 0 && <p className="small muted pf-slow-sum">Näiden pitokulut yhteensä noin {eur(burn)} kuukaudessa.</p>}
      <div className="mini-list">
        {data.rows.slice(0, 6).map((r) => (
          <Link key={r.id} to={`/kohteet/${r.id}`} className="mini-row pf-slow-row">
            <span className="pf-slow-title">
              <Avatar user={users.find((u) => u.id === r.owner_id)} size={18} />
              <span>{r.title}{r.city ? <span className="muted small"> {r.city}</span> : null}</span>
            </span>
            <span className={`pf-days ${r.time.level === "alert" ? "pf-bad-text" : "pf-warn-text"}`}>
              {r.time.days_on_market} pv{data.can_see_money && r.monthly_cost ? <span className="muted small"> · {eur(r.monthly_cost)}/kk</span> : null}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Raportit → Kannattavuus
// ---------------------------------------------------------------------------

const STATUS_FILTERS = [
  { key: "myynnissa", label: "Myynnissä ja tulossa", test: (s: string) => ["tuleva", "markkinoinnissa", "varattu"].includes(s) },
  { key: "myydyt", label: "Myydyt 12 kk", test: (s: string) => s === "myyty" },
  { key: "kaikki", label: "Kaikki", test: () => true },
] as const;

export function ProfitTab() {
  const { data, error, reload } = useLoad<ProfitList>("/profit/properties");
  const { users } = useStore();
  const mobile = useMediaQuery("(max-width: 860px)");
  const [filter, setFilter] = useState<(typeof STATUS_FILTERS)[number]["key"]>("myynnissa");
  const rows = useMemo(() => {
    const f = STATUS_FILTERS.find((x) => x.key === filter)!;
    const lv = { alert: 0, warn: 1, ok: 2, none: 3 } as const;
    return (data?.rows ?? []).filter((r) => f.test(r.status))
      .sort((a, b) => lv[a.time.level] - lv[b.time.level] || (b.time.days_on_market ?? -1) - (a.time.days_on_market ?? -1));
  }, [data, filter]);
  if (!data) return <Loading error={error} />;
  const s = data.summary;
  const money = data.can_see_money;
  const missing = money ? data.rows.filter((r) => ["tuleva", "markkinoinnissa", "varattu"].includes(r.status) && !r.profit?.complete).length : 0;

  return (
    <>
      <div className="rp-kpis">
        <KpiCard label="Myynnissä nyt" value={num(s.on_market)} hint={s.avg_days_on_market != null ? `keskim. ${num(s.avg_days_on_market)} pv` : undefined} />
        <KpiCard label="Yli tavoiteajan" value={num(s.warn + s.alert)} hint={s.alert ? `${s.alert} yli ${data.settings.alert_days} pv` : `tavoite ${data.settings.warn_days} pv`} />
        <KpiCard label="Myyntiaika (myydyt 12 kk)" value={s.avg_days_to_sell != null ? `${num(s.avg_days_to_sell)} pv` : "–"} hint={`${s.sold_count_12m} myyty`} />
        {money && <KpiCard label="Pitokulut kuukaudessa" value={eur(s.monthly_burn)} hint="myymättömät kohteet" />}
        {money && <KpiCard label="Sidottu pääoma" value={eur(s.capital_tied)} hint="hankinta + kulut, myymättömät" />}
        {money && <KpiCard label="Kate (myydyt 12 kk)" value={eur(s.sold_margin_12m)} hint={`${s.sold_count_12m} kohdetta`} />}
      </div>
      {!money && <p className="muted small">Hankintahinnat, kulut ja kate näkyvät johdolle. Myyntiajat näet kaikista kohteista.</p>}
      {money && missing > 0 && <p className="small pf-note">{missing} myymättömältä kohteelta puuttuu hankintahinta. Lisää se kohteen sivulla kohdassa Myyntiaika ja kannattavuus.</p>}

      <div className="rp-filters">
        <div className="tabs tabs-scroll rp-mini-tabs">
          {STATUS_FILTERS.map((f) => <button key={f.key} className={`tab ${filter === f.key ? "tab-active" : ""}`} onClick={() => setFilter(f.key)}>{f.label}</button>)}
        </div>
        <span className="muted small">{rows.length} kohdetta</span>
      </div>

      {!rows.length ? (
        <Empty>{data.rows.length ? "Ei kohteita tällä valinnalla." : "Kun kohteita on lisätty, tässä näkyy kunkin myyntiaika ja kannattavuus."}</Empty>
      ) : mobile ? (
        <div className="rp-prop-cards">
          {rows.map((r) => (
            <Link key={r.id} to={`/kohteet/${r.id}`} className="rp-prop-card">
              <div className="rp-prop-card-top"><strong>{r.title}</strong><PropertyStatusBadge status={r.status as PropertyStatus} /></div>
              <div className="small">{r.time.text} <LevelPill level={r.time.level} /></div>
              <TimeBar days={r.time.days_on_market} target={r.time.target_days} alert={r.time.alert_days} />
              {r.profit && (
                <div className="rp-prop-nums">
                  {r.profit.complete ? <>
                    <span>Kate <strong className={r.profit.margin != null && r.profit.margin < 0 ? "pf-neg" : ""}>{eur(r.profit.margin)}</strong></span>
                    <span>Hinta <strong>{eur(r.profit.sale_price)}</strong></span>
                    <span>Pitokulut <strong>{eur(r.profit.holding_cost)}</strong></span>
                    <span><strong>{eur(Math.round(r.profit.daily_cost * 30.44))}</strong>/kk</span>
                  </> : <span className="muted">Hankintahinta puuttuu</span>}
                </div>
              )}
            </Link>
          ))}
        </div>
      ) : (
        <div className="rp-table-wrap">
          <table className="rp-table">
            <thead>
              <tr>
                <th>Kohde</th><th>Tila</th><th className="num">Myyntiaika</th><th>Suhteessa tavoitteeseen</th>
                {money && <><th className="num">Hankinta</th><th className="num">Kulut</th><th className="num">Pitokulut</th><th className="num">€/kk</th>
                  <th className="num">Hinta</th><th className="num">Kate</th><th className="num">Kate %</th></>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => <ProfitTr key={r.id} r={r} money={money} owner={users.find((u) => u.id === r.owner_id)} />)}
            </tbody>
          </table>
        </div>
      )}
      {data.can_edit_settings && <SettingsCard settings={data.settings} onSaved={reload} />}
    </>
  );
}

function ProfitTr({ r, money, owner }: { r: ProfitRow; money: boolean; owner: Parameters<typeof Avatar>[0]["user"] }) {
  const p = r.profit;
  return (
    <tr>
      <td>
        <Link to={`/kohteet/${r.id}`} className="rp-prop-link">
          <Avatar user={owner} size={20} />
          <span><strong>{r.title}</strong><span className="muted small"> {r.city ?? ""}</span></span>
        </Link>
      </td>
      <td><PropertyStatusBadge status={r.status as PropertyStatus} /></td>
      <td className="num">{r.time.days_on_market != null ? `${r.time.days_on_market} pv` : "–"}{r.time.listed_source === "arvio" || r.time.listed_source === "sivuhistoria_arvio" ? <span className="muted" title="Myyntiin tulon päivä on arvio"> *</span> : null}</td>
      <td className="pf-td-bar"><TimeBar days={r.time.days_on_market} target={r.time.target_days} alert={r.time.alert_days} /> <LevelPill level={r.time.level} /></td>
      {money && (p?.complete ? <>
        <td className="num">{eur(p.purchase_price)}</td>
        <td className="num">{eur(p.costs_total + p.marketing_spend + p.transfer_tax)}</td>
        <td className="num">{eur(p.holding_cost)}</td>
        <td className="num">{eur(Math.round(p.daily_cost * 30.44))}</td>
        <td className="num">{eur(p.sale_price)}</td>
        <td className={`num ${p.margin != null && p.margin < 0 ? "pf-neg" : ""}`}><strong>{eur(p.margin)}</strong></td>
        <td className="num">{p.margin_pct != null ? `${num(p.margin_pct, 1)} %` : "–"}</td>
      </> : <td colSpan={7} className="muted small">Hankintahinta puuttuu</td>)}
    </tr>
  );
}

function SettingsCard({ settings, onSaved }: { settings: ProfitSettings; onSaved: () => void }) {
  const { me, toast } = useStore();
  const [s, setS] = useState({ warn_days: String(settings.warn_days), alert_days: String(settings.alert_days), interest_pct: settings.interest_pct == null ? "" : String(settings.interest_pct).replace(".", ","), visibility: settings.visibility });
  const save = async () => {
    try {
      await api.patch("/profit/settings", {
        warn_days: Number(s.warn_days), alert_days: Number(s.alert_days),
        interest_pct: s.interest_pct.trim() === "" ? null : s.interest_pct.replace(",", "."),
        ...(me?.is_admin ? { visibility: s.visibility } : {}),
      });
      toast("Asetukset tallennettu");
      onSaved();
    } catch (e) { toast((e as Error).message); }
  };
  return (
    <details className="pf-settings">
      <summary>Asetukset: myyntiaikatavoite, pääoman hinta ja näkyvyys</summary>
      <div className="pf-fields">
        <label className="pf-field"><span className="pf-field-label">Tavoiteaika (keltainen)</span>
          <span className="pf-field-input"><input inputMode="numeric" value={s.warn_days} onChange={(e) => setS({ ...s, warn_days: e.target.value })} /><span className="muted small">pv</span></span></label>
        <label className="pf-field"><span className="pf-field-label">Liian kauan (punainen)</span>
          <span className="pf-field-input"><input inputMode="numeric" value={s.alert_days} onChange={(e) => setS({ ...s, alert_days: e.target.value })} /><span className="muted small">pv</span></span></label>
        <label className="pf-field"><span className="pf-field-label">Pääoman hinta</span>
          <span className="pf-field-input"><input inputMode="decimal" placeholder="0" value={s.interest_pct} onChange={(e) => setS({ ...s, interest_pct: e.target.value })} /><span className="muted small">%/v</span></span>
          <span className="muted small">Käytetään, jos kohteelle ei ole omaa</span></label>
        <label className="pf-field"><span className="pf-field-label">Hankintahinnat ja kate näkyvät</span>
          <select value={s.visibility} disabled={!me?.is_admin} onChange={(e) => setS({ ...s, visibility: e.target.value as ProfitSettings["visibility"] })}>
            <option value="johto">Vain johdolle ja ylläpitäjälle</option>
            <option value="kaikki">Kaikille käyttäjille</option>
          </select>
          {!me?.is_admin && <span className="muted small">Vain ylläpitäjä voi muuttaa</span>}</label>
      </div>
      <button className="btn btn-primary" onClick={save}>Tallenna</button>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Raportit → Kysyntä
// ---------------------------------------------------------------------------

const CONFIDENCE_TEXT: Record<DemandReport["confidence"], string> = {
  vahainen: "Dataa on vielä vähän, joten pidä lukuja suuntaa-antavina. Arvio tarkentuu, kun hakutoiveita, yhteydenottoja ja kauppoja kertyy.",
  kohtalainen: "Dataa on kohtalaisesti. Suunnat ovat jo käyttökelpoisia, mutta yksittäiset luvut voivat heilua.",
  hyva: "Dataa on hyvin, joten erot ovat todennäköisesti todellisia.",
};

export function DemandTab() {
  const [months, setMonths] = useState(12);
  const { data, error } = useLoad<DemandReport>(`/profit/demand?months=${months}`);
  const [dim, setDim] = useState<DemandDimension>("area");
  const mobile = useMediaQuery("(max-width: 860px)");
  if (!data) return <Loading error={error} />;
  const t = data.totals;
  const empty = !t.buyers && !t.deals && !t.contacts && !t.listings;
  const rows = data.dimensions[dim];
  return (
    <>
      <div className="rp-filters">
        <select value={months} onChange={(e) => setMonths(Number(e.target.value))} aria-label="Ajanjakso">
          <option value={6}>Viimeiset 6 kk</option>
          <option value={12}>Viimeiset 12 kk</option>
          <option value={24}>Viimeiset 24 kk</option>
        </select>
        <span className="muted small">{t.buyers} aktiivista hakijaa · {t.listings} kohdetta · {t.contacts} yhteydenottoa · {t.deals} kauppaa</span>
      </div>
      <div className={`pf-confidence pf-conf-${data.confidence}`}>{CONFIDENCE_TEXT[data.confidence]}</div>

      {empty ? (
        <Empty>
          Kysyntätieto syntyy CRM:n omasta datasta: ostajien hakutoiveista, sivuston hakuvahdeista, kohteiden katseluista,
          yhteydenotoista ja toteutuneista kaupoista. Kun niitä kertyy, tässä näkyy, millaisia asuntoja kannattaa ostaa seuraavaksi.
          Arvioi ostokohde -laskuria voit käyttää jo nyt.
        </Empty>
      ) : (
        <>
          <Section title="Mitä kannattaa ostaa seuraavaksi">
            {data.ideas.length ? (
              <div className="pf-ideas">
                {data.ideas.map((i, n) => (
                  <div key={n} className="pf-idea">
                    <div className="pf-idea-top"><strong>{i.title}</strong><span className="pf-score" title="Kysyntäpisteet 0–100">{i.score}</span></div>
                    <ul className="pf-reasons">{i.reasons.map((r, k) => <li key={k}>{r}</li>)}</ul>
                    {i.avg_eur_m2 != null && <div className="muted small">Toteutuneet kaupat keskimäärin {num(i.avg_eur_m2)} €/m²</div>}
                  </div>
                ))}
              </div>
            ) : <Empty>Ei vielä tarpeeksi hakutoiveita tai kauppoja yhdistelmien muodostamiseen.</Empty>}
          </Section>

          {data.unmet.length > 0 && (
            <Section title="Hakijoita, mutta ei kohteita myynnissä">
              <div className="pf-chips">
                {data.unmet.map((u) => <span key={u.area} className="pf-chip">{u.area} <strong>{u.buyers}</strong></span>)}
              </div>
            </Section>
          )}

          <Section title="Kysyntä ominaisuuksittain" action={
            <div className="tabs tabs-scroll rp-mini-tabs">
              {DEMAND_DIMENSIONS.map((d) => <button key={d} className={`tab ${dim === d ? "tab-active" : ""}`} onClick={() => setDim(d)}>{DEMAND_DIMENSION_LABELS[d]}</button>)}
            </div>
          }>
            {!rows.length ? <Empty>Ei vielä dataa.</Empty> : mobile ? (
              <div className="rp-prop-cards">
                {rows.map((r) => (
                  <div key={r.key} className="rp-prop-card">
                    <div className="rp-prop-card-top"><strong>{r.label}</strong><span className={`pf-signal pf-signal-${r.signal}`}>{DEMAND_SIGNAL_LABELS[r.signal]}</span></div>
                    <div className="rp-prop-nums">
                      <span><strong>{r.buyers}</strong> hakijaa</span>
                      <span><strong>{r.listings_now}</strong> myynnissä</span>
                      <span><strong>{r.contacts}</strong> yhteydenottoa</span>
                      <span><strong>{r.deals}</strong> kauppaa{r.avg_days != null ? `, ${r.avg_days} pv` : ""}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rp-table-wrap">
                <table className="rp-table">
                  <thead>
                    <tr>
                      <th>{DEMAND_DIMENSION_LABELS[dim]}</th><th>Kysyntä</th>
                      <th className="num" title="Aktiiviset hakutoiveet ja hakuvahdit">Hakijat</th>
                      <th className="num" title="Nyt myynnissä tai tulossa">Myynnissä</th>
                      <th className="num" title="Katselut kohdetta kohden viikossa">Katselut/vk</th>
                      <th className="num">Yhteydenotot</th>
                      <th className="num" title="Yhteydenotot kohdetta kohden">/kohde</th>
                      <th className="num">Suosikit</th><th className="num">Näytöt</th><th className="num">Tarjoukset</th>
                      <th className="num">Kaupat</th><th className="num">Myyntiaika</th><th className="num">€/m²</th>
                      {data.can_see_money && <th className="num">Kate %</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key} title={r.reasons.join(", ")}>
                        <td><strong>{r.label}</strong></td>
                        <td><span className={`pf-signal pf-signal-${r.signal}`}>{DEMAND_SIGNAL_LABELS[r.signal]}</span></td>
                        <td className="num">{r.buyers}</td><td className="num">{r.listings_now}</td>
                        <td className="num">{r.views_per_week != null ? num(r.views_per_week, 1) : "–"}</td>
                        <td className="num">{r.contacts}</td>
                        <td className="num">{r.contacts_per_listing != null ? num(r.contacts_per_listing, 1) : "–"}</td>
                        <td className="num">{r.favorites}</td><td className="num">{r.showings}</td><td className="num">{r.offers}</td>
                        <td className="num">{r.deals}</td>
                        <td className="num">{r.avg_days != null ? `${r.avg_days} pv` : "–"}</td>
                        <td className="num">{r.avg_eur_m2 != null ? num(r.avg_eur_m2) : "–"}</td>
                        {data.can_see_money && <td className="num">{r.avg_margin_pct != null ? `${num(r.avg_margin_pct, 1)} %` : "–"}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
      <Evaluate />
    </>
  );
}

function Evaluate() {
  const { toast } = useStore();
  const [f, setF] = useState({ property_type: "kerrostalo", room_count: "", area: "", size_m2: "", purchase_price: "", renovation: "", expected_price: "", monthly_fee: "" });
  const [res, setRes] = useState<EvaluateResult | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { setRes(await api.post<EvaluateResult>("/profit/evaluate", f)); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const field = (k: keyof typeof f, label: string, opts: { suffix?: string; mode?: "numeric" | "decimal"; placeholder?: string } = {}) => (
    <label className="pf-field"><span className="pf-field-label">{label}</span>
      <span className="pf-field-input"><input value={f[k]} inputMode={opts.mode} placeholder={opts.placeholder ?? ""} onChange={(e) => setF({ ...f, [k]: e.target.value })}
        onKeyDown={(e) => e.key === "Enter" && run()} />{opts.suffix && <span className="muted small">{opts.suffix}</span>}</span></label>
  );
  const pr = res?.estimate.profit;
  return (
    <Section title="Arvioi ostokohde">
      <div className="rp-card">
        <p className="muted small pf-eval-intro">Kirjoita harkitsemasi asunnon tiedot. CRM kertoo, ketkä hakijat sopivat siihen, kuinka nopeasti vastaavat ovat menneet kaupaksi ja paljonko kohteeseen jää katetta.</p>
        <div className="pf-fields">
          <label className="pf-field"><span className="pf-field-label">Talotyyppi</span>
            <select value={f.property_type} onChange={(e) => setF({ ...f, property_type: e.target.value })}>
              {PROPERTY_TYPE_OPTIONS.map((t) => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
            </select></label>
          {field("room_count", "Huoneita", { mode: "numeric", placeholder: "esim. 2" })}
          {field("area", "Alue", { placeholder: "kaupunki tai kaupunginosa" })}
          {field("size_m2", "Pinta-ala", { mode: "decimal", suffix: "m²" })}
          {field("purchase_price", "Hankintahinta (velaton)", { mode: "numeric", suffix: "€" })}
          {field("renovation", "Remontti ja muut kulut", { mode: "numeric", suffix: "€" })}
          {field("expected_price", "Arvioitu myyntihinta", { mode: "numeric", suffix: "€", placeholder: "tyhjä = vertailukaupoista" })}
          {field("monthly_fee", "Vastikkeet", { mode: "decimal", suffix: "€/kk" })}
        </div>
        <button className="btn btn-primary" onClick={run} disabled={busy}>{busy ? "Lasketaan…" : "Arvioi"}</button>

        {res && (
          <div className="pf-eval">
            <div className={`pf-verdict pf-verdict-${res.verdict.level}`}>{res.verdict.text}</div>
            <div className="pf-kpis">
              <div className="pf-kpi"><span className="pf-kpi-label">Sopivat hakijat</span><span className="pf-kpi-value">{res.buyers_total}</span></div>
              <div className="pf-kpi"><span className="pf-kpi-label">Arvioitu myyntiaika</span><span className="pf-kpi-value">{res.estimate.days} pv</span>
                <span className="muted small">{res.estimate.days_source === "vertailukohteet" ? "vastaavista kaupoista" : res.estimate.days_source === "kaikki_kaupat" ? "kaikista kaupoista" : "yleinen tavoite"}</span></div>
              {res.estimate.eur_m2 != null && <div className="pf-kpi"><span className="pf-kpi-label">Vertailuhinta</span><span className="pf-kpi-value">{num(res.estimate.eur_m2)} €/m²</span>
                <span className="muted small">{res.estimate.price_from_comps ? `≈ ${eur(res.estimate.price_from_comps)}` : ""}</span></div>}
              {pr && <>
                <div className="pf-kpi"><span className="pf-kpi-label">Arvioitu kate</span>
                  <span className={`pf-kpi-value ${pr.margin != null && pr.margin < 0 ? "pf-neg" : ""}`}>{eur(pr.margin)}</span>
                  <span className="muted small">{pr.margin_pct != null ? `${num(pr.margin_pct, 1)} %` : "myyntihinta puuttuu"}</span></div>
                <div className="pf-kpi"><span className="pf-kpi-label">Kustannukset</span><span className="pf-kpi-value">{eur(pr.total_cost)}</span>
                  <span className="muted small">sis. varainsiirtovero {eur(pr.transfer_tax)}, pitokulut {eur(pr.holding_cost)}</span></div>
              </>}
            </div>
            {res.buyers.length > 0 && (
              <>
                <h4 className="pf-subtitle">Hakijat, jotka etsivät tällaista</h4>
                <div className="mini-list">
                  {res.buyers.map((b) => (
                    <Link key={b.contact_id} to={`/henkilot/${b.contact_id}`} className="mini-row">
                      <span>{b.name ?? "Nimetön"} <span className="muted small">{b.reasons.join(" · ")}</span></span>
                      <span className="muted small">{b.score} %</span>
                    </Link>
                  ))}
                </div>
              </>
            )}
            {res.comparables.length > 0 && (
              <>
                <h4 className="pf-subtitle">Vertailukaupat</h4>
                <div className="mini-list">
                  {res.comparables.map((c, i) => {
                    const inner = <>
                      <span>{c.title}<span className="muted small"> {c.size_m2 ? `${num(c.size_m2)} m²` : ""}{c.closing_date ? ` · ${c.closing_date.slice(8, 10)}.${Number(c.closing_date.slice(5, 7))}.${c.closing_date.slice(0, 4)}` : ""}</span></span>
                      <span className="small">{eur(c.price)}{c.days != null ? <span className="muted"> · {c.days} pv</span> : null}</span>
                    </>;
                    return c.id ? <Link key={i} to={`/kohteet/${c.id}`} className="mini-row">{inner}</Link> : <div key={i} className="mini-row">{inner}</div>;
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}
