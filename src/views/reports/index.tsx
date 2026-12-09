// Raportit: yleiskuva, lähteet, myyntiputki, kohteet ja tiimi. Polut /raportit, /raportit/:tab ja /raportit/kohteet/:id.
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, match, useRouter } from "../../router";
import {
  REPORT_CHANNEL_LABELS, TARGET_LABELS, TARGET_METRICS,
  type ReportsOverview, type TargetMetric, type TargetProgress,
} from "../../../shared/reports";
import { LEAD_STAGE_LABELS } from "../../../shared/leads";
import {
  BarList, ColumnChart, Empty, KpiCard, Loading, PeriodPicker, Section, eur, hoursFmt, num, pctFmt, useReport,
} from "./common";
import { SourcesTab } from "./Sources";
import { PipelineTab } from "./Pipeline";
import { PropertiesTab } from "./PropertiesReport";
import { PropertyReportView } from "./PropertyReport";
import { TeamTab } from "./TeamReport";
import { DemandTab, ProfitTab } from "../profit";
import { DealsTab, ResultTab } from "../sales";
import { RoleSummary } from "../../components/RoleSummary";

// Päävälilehdet; Myynti ja Kohteet jakautuvat alanäkymiin. Vanhat osoitteet (/raportit/putki, /tiimi,
// /kannattavuus) toimivat edelleen ja avaavat oikean alanäkymän.
const TABS = [
  { key: "", label: "Yleiskuva", subs: [] },
  { key: "lahteet", label: "Lähteet", subs: [] },
  { key: "myynti", label: "Myynti", subs: [
    { key: "myynti", label: "Tulos ja ennuste" },
    { key: "putki", label: "Myyntiputki" },
    { key: "tiimi", label: "Tiimi" },
    { key: "kaupat", label: "Kaupat" },
  ] },
  { key: "kohteet", label: "Kohteet", subs: [
    { key: "kohteet", label: "Katselut ja yhteydenotot" },
    { key: "kannattavuus", label: "Kannattavuus" },
  ] },
  { key: "kysynta", label: "Kysyntä", subs: [] },
] as const;

export function ReportsRoutes({ path }: { path: string }) {
  const m = match("/raportit/kohteet/:id", path);
  if (m) return <PropertyReportView key={m.id} id={Number(m.id)} />;
  const tab = match("/raportit/:tab", path)?.tab ?? "";
  return <ReportsView tab={tab} />;
}

function ReportsView({ tab }: { tab: string }) {
  const { navigate } = useRouter();
  const current = TABS.find((t) => t.key === tab || t.subs.some((s) => s.key === tab)) ?? TABS[0];
  const sub = current.subs.length ? (current.subs.find((s) => s.key === tab) ?? current.subs[0]).key : current.key;
  const noPeriod = ["kannattavuus", "kysynta", "myynti", "kaupat"].includes(sub);
  return (
    <>
      <header className="page-head rp-head">
        <h1>Raportit</h1>
        <div className="tabs tabs-scroll">
          {TABS.map((t) => (
            <button key={t.key} className={`tab ${current.key === t.key ? "tab-active" : ""}`}
              onClick={() => navigate(t.key ? `/raportit/${t.key}` : "/raportit")}>{t.label}</button>
          ))}
        </div>
        {!noPeriod && <PeriodPicker />}
      </header>
      {current.subs.length > 0 && (
        <div className="rp-subtabs" role="tablist">
          {current.subs.map((s) => (
            <button key={s.key} role="tab" aria-selected={sub === s.key} className={`rp-subtab ${sub === s.key ? "on" : ""}`}
              onClick={() => navigate(`/raportit/${s.key}`)}>{s.label}</button>
          ))}
        </div>
      )}
      <div className="rp-page">
        {sub === "" && <><RoleSummary /><OverviewTab /></>}
        {sub === "lahteet" && <SourcesTab />}
        {sub === "myynti" && <div className="sl-page rp-embed"><ResultTab /></div>}
        {sub === "putki" && <PipelineTab />}
        {sub === "tiimi" && <TeamTab />}
        {sub === "kaupat" && <div className="sl-page rp-embed"><DealsTab /></div>}
        {sub === "kohteet" && <PropertiesTab />}
        {sub === "kannattavuus" && <ProfitTab />}
        {sub === "kysynta" && <DemandTab />}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Yleiskuva
// ---------------------------------------------------------------------------

type SeriesKey = "contacts" | "interest" | "views" | "showings" | "deals";
const SERIES: { key: SeriesKey; label: string; unit: string }[] = [
  { key: "contacts", label: "Yhteydenotot", unit: "yhteydenottoa" },
  { key: "interest", label: "Kiinnostuksen merkit", unit: "kiinnostuksen merkkiä" },
  { key: "views", label: "Kohdekatselut", unit: "katselua" },
  { key: "showings", label: "Näytöt", unit: "näyttöä" },
  { key: "deals", label: "Kaupat", unit: "kauppaa" },
];

function OverviewTab() {
  const { data: d, error } = useReport<ReportsOverview>("/reports/overview");
  const [series, setSeries] = useState<SeriesKey>("contacts");
  if (!d) return <Loading error={error} />;
  const k = d.kpis;
  const s = SERIES.find((x) => x.key === series)!;
  const pts = d.series.map((p) => ({
    label: p.label,
    title: d.period.bucket === "day" ? p.label : `${p.label} (alkaen ${p.start.slice(8, 10)}.${Number(p.start.slice(5, 7))}.)`,
    value: series === "contacts" ? p.leads + p.calls : series === "interest" ? p.interest : series === "views" ? p.views : series === "showings" ? p.showings : p.deals,
  }));
  const nothing = !k.contacts_total.value && !k.views.value && !k.visitors.value && !k.open_leads.value;
  return (
    <>
      {nothing && (
        <div className="rp-welcome">
          <strong>Raportit täyttyvät sitä mukaa, kun dataa kertyy.</strong>
          <span>Yhteydenotot, puhelinklikkaukset ja kohdekatselut tulevat sivustolta automaattisesti, kun WordPress-lisäosa on kytketty
            ja kohteille on asetettu sivustotunniste. Käsin lisätyt liidit näkyvät heti.</span>
        </div>
      )}
      <Insights d={d} />
      <div className="rp-kpis">
        <KpiCard label="Yhteydenotot" value={num(k.contacts_total.value)} k={k.contacts_total} hint="lomakkeet, puhelut, sähköpostit" to="/raportit/lahteet" />
        <KpiCard label="Kiinnostuksen merkit" value={num(k.interest.value)} k={k.interest} hint="lataukset, hakuvahdit, uutiskirjeet" to="/raportit/lahteet" />
        <KpiCard label="Puhelinklikkaukset" value={num(k.calls.value)} k={k.calls} to="/asiakkaat/puhelut" />
        <KpiCard label="Näytöt" value={num(k.showings.value)} k={k.showings} hint="liidi edennyt näyttöön" to="/raportit/putki" />
        <KpiCard label="Tarjoukset" value={num(k.offers.value)} k={k.offers} to="/raportit/putki" />
        <KpiCard label="Kaupat" value={num(k.deals.value)} k={k.deals} to="/raportit/putki" />
        <KpiCard label="Myydyt kohteet" value={num(k.sold_count.value)} k={k.sold_count} hint={k.sold_value.value ? eur(k.sold_value.value) : undefined} to="/raportit/kohteet" />
        <KpiCard label="Sivuston kävijät" value={num(k.visitors.value)} k={k.visitors} hint="uudet kävijät" />
        <KpiCard label="Kohdekatselut" value={num(k.views.value)} k={k.views} to="/raportit/kohteet" />
        <KpiCard label="Markkinointikulut" value={eur(k.spend.value)} k={k.spend} invert hint="arvio jaksolle" to="/raportit/lahteet" />
        <KpiCard label="Hinta / yhteydenotto" value={eur(k.cpl.value)} k={k.cpl} invert hint="maksetut kanavat" to="/raportit/lahteet" />
        <KpiCard label="Ostajasta näyttöön" value={pctFmt(k.lead_to_showing.value)} k={k.lead_to_showing} unit="abs" />
        <KpiCard label="Vasteaika" value={hoursFmt(k.response_hours.value)} k={k.response_hours} invert unit="abs" hint="sivustoliidiin, mediaani" to="/raportit/tiimi" />
        <KpiCard label="Avoimet liidit" value={num(k.open_leads.value)} hint={k.stale_leads.value ? `${k.stale_leads.value} ei päivitetty 7 pv` : "kaikki ajan tasalla"} to="/asiakkaat/putki" />
      </div>

      <Targets targets={d.targets} />

      <Section title="Kehitys" action={
        <div className="tabs tabs-scroll rp-mini-tabs">
          {SERIES.map((x) => <button key={x.key} className={`tab ${series === x.key ? "tab-active" : ""}`} onClick={() => setSeries(x.key)}>{x.label}</button>)}
        </div>
      }>
        <div className="rp-card"><ColumnChart points={pts} unit={s.unit} /></div>
      </Section>

      <div className="rp-two">
        <Section title="Mistä yhteydenotot tulevat" action={<Link to="/raportit/lahteet" className="rp-more">Kaikki lähteet →</Link>}>
          <div className="rp-card">
            <BarList
              rows={d.channels.filter((c) => c.leads + c.calls > 0).slice(0, 8).map((c) => ({
                key: c.channel, label: REPORT_CHANNEL_LABELS[c.channel], value: c.leads + c.calls,
                sub: [c.interest ? `+ ${c.interest} kiinnostuksen merkkiä` : null, c.qualified ? `${c.qualified} näyttöön` : null].filter(Boolean).map((x) => `· ${x}`).join(" ") || undefined,
              }))}
              empty="Ei yhteydenottoja tältä ajanjaksolta."
            />
          </div>
        </Section>
        <Section title="Myyntiputki (jakson liidit)" action={<Link to="/raportit/putki" className="rp-more">Putki →</Link>}>
          <div className="rp-card">
            <BarList rows={(d.funnel[0]?.reached ? d.funnel : []).map((f) => ({ key: f.stage, label: LEAD_STAGE_LABELS[f.stage], value: f.reached, sub: f.pct_total != null && f.stage !== "uusi" ? `· ${pctFmt(f.pct_total)}` : undefined }))}
              empty="Ei liidejä tältä ajanjaksolta." />
          </div>
        </Section>
      </div>

      <div className="rp-two">
        <Section title="Kiinnostavimmat kohteet" action={<Link to="/raportit/kohteet" className="rp-more">Kaikki kohteet →</Link>}>
          <div className="rp-card">
            <BarList rows={d.top_properties.map((p) => ({
              key: String(p.property_id), label: p.title, value: p.leads + p.calls, to: `/raportit/kohteet/${p.property_id}`,
              sub: `yhteydenottoa${p.interest ? ` · ${num(p.interest)} kiinnostuksen merkkiä` : ""} · ${num(p.views)} katselua`,
            }))} empty="Kohteille ei ole vielä tullut katseluja tai yhteydenottoja tällä ajanjaksolla." />
          </div>
        </Section>
        <Section title="Datan laatu">
          <div className="rp-card">
            {d.quality.length ? (
              <ul className="rp-quality">
                {d.quality.map((q) => (
                  <li key={q.key}>
                    {q.to ? <Link to={q.to}><strong>{q.count}</strong> {q.text}</Link> : <span><strong>{q.count}</strong> {q.text}</span>}
                  </li>
                ))}
              </ul>
            ) : <Empty>Kaikki kunnossa: liideillä on kohde, vastuuhenkilö ja lähde.</Empty>}
          </div>
        </Section>
      </div>
      <p className="muted small rp-foot">
        Jakso {d.period.from.split("-").reverse().join(".")}–{d.period.to.split("-").reverse().join(".")} ({d.period.days} pv). Muutos verrattuna edelliseen yhtä pitkään jaksoon.
        Kaikki ajat Suomen aikaa. Markkinointikulut jaetaan tasaisesti kampanjan ajalle.
      </p>
    </>
  );
}

function Insights({ d }: { d: ReportsOverview }) {
  const [all, setAll] = useState(false);
  if (!d.insights.length) return null;
  const shown = all ? d.insights : d.insights.slice(0, 6);
  return (
    <div className="rp-insights">
      {shown.map((i, n) => {
        const body = <><span className={`rp-ins-dot rp-ins-${i.level}`} aria-hidden>{i.level === "warn" ? "!" : i.level === "good" ? "✓" : "i"}</span><span>{i.text}</span></>;
        return i.to ? <Link key={n} to={i.to} className="rp-insight">{body}</Link> : <div key={n} className="rp-insight">{body}</div>;
      })}
      {d.insights.length > 6 && <button className="rp-link-btn" onClick={() => setAll(!all)}>{all ? "Näytä vähemmän" : `Näytä kaikki ${d.insights.length} havaintoa`}</button>}
    </div>
  );
}

const MONTHS = ["Tammikuu", "Helmikuu", "Maaliskuu", "Huhtikuu", "Toukokuu", "Kesäkuu", "Heinäkuu", "Elokuu", "Syyskuu", "Lokakuu", "Marraskuu", "Joulukuu"];

function Targets({ targets }: { targets: TargetProgress[] }) {
  const { me, toast } = useStore();
  const [edit, setEdit] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [local, setLocal] = useState<TargetProgress[] | null>(null);
  const list = local ?? targets;
  const canEdit = !!me && (me.is_admin === 1 || me.role === "johto");
  const month = list[0]?.month ?? "";
  const monthName = month ? MONTHS[Number(month.slice(5, 7)) - 1] : "";
  const anySet = list.some((t) => t.target != null);
  if (!anySet && !canEdit) return null;

  const save = async () => {
    try {
      for (const m of TARGET_METRICS) {
        if (!(m in vals)) continue;
        const raw = vals[m].replace(/\s/g, "").replace(",", ".");
        await api.post("/reports/targets", { month, metric: m, target: raw === "" ? null : Number(raw) });
      }
      setLocal(list.map((t) => (t.metric in vals ? { ...t, target: vals[t.metric].trim() === "" ? null : Number(vals[t.metric].replace(/\s/g, "").replace(",", ".")) } : t)));
      setEdit(false);
      setVals({});
      toast("Tavoitteet tallennettu");
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <Section title={`${monthName}n tavoitteet`} action={canEdit && !edit ? <button className="btn btn-small" onClick={() => setEdit(true)}>{anySet ? "Muokkaa" : "Aseta tavoitteet"}</button> : undefined}>
      {edit ? (
        <div className="rp-card rp-target-form">
          {TARGET_METRICS.map((m: TargetMetric) => (
            <label key={m}>
              <span className="muted small">{TARGET_LABELS[m]}</span>
              <input inputMode="numeric" placeholder="–" defaultValue={list.find((t) => t.metric === m)?.target ?? ""}
                onChange={(e) => setVals({ ...vals, [m]: e.target.value })} />
            </label>
          ))}
          <div className="rp-target-actions">
            <button className="btn" onClick={() => { setEdit(false); setVals({}); }}>Peruuta</button>
            <button className="btn btn-primary" onClick={save}>Tallenna</button>
          </div>
        </div>
      ) : !anySet ? (
        <Empty>Aseta kuukaudelle tavoitteet (yhteydenotot, näytöt, kaupat, myyty arvo), niin näet täältä, ollaanko aikataulussa.</Empty>
      ) : (
        <div className="rp-targets">
          {list.filter((t) => t.target != null).map((t) => {
            const pct = t.target ? Math.min(100, (t.actual / t.target) * 100) : 0;
            const exp = t.target && t.expected_by_now != null ? Math.min(100, (t.expected_by_now / t.target) * 100) : null;
            const behind = t.expected_by_now != null && t.actual < t.expected_by_now * 0.85;
            const f = t.metric === "sold_value" ? eur : (n: number | null) => num(n);
            return (
              <div key={t.metric} className="rp-target">
                <div className="rp-target-top">
                  <span>{TARGET_LABELS[t.metric]}</span>
                  <span><strong>{f(t.actual)}</strong> <span className="muted">/ {f(t.target)}</span></span>
                </div>
                <div className="rp-target-track">
                  <span className="rp-target-fill" style={{ width: `${pct}%` }} />
                  {exp != null && <span className="rp-target-exp" style={{ left: `${exp}%` }} title="Tavoite tähän päivään mennessä" />}
                </div>
                <div className="muted small">{t.actual >= (t.target ?? 0) ? "✓ Tavoite saavutettu" : behind ? `▼ Jäljessä: tähän mennessä tavoite ${f(Math.round(t.expected_by_now ?? 0))}` : "Aikataulussa"}</div>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}

// Etusivun pieni kooste
export function ReportsTeaser() {
  const { data: d } = useReport<ReportsOverview>("/reports/overview");
  if (!d) return null;
  const k = d.kpis;
  const top = d.channels.find((c) => c.leads + c.calls > 0);
  return (
    <Link to="/raportit" className="rp-teaser">
      <span className="rp-teaser-title">Raportit · {d.period.days} pv</span>
      <span className="rp-teaser-nums">
        <span><strong>{num(k.contacts_total.value)}</strong> yhteydenottoa</span>
        {!!k.interest.value && <span><strong>{num(k.interest.value)}</strong> kiinnostuksen merkkiä</span>}
        <span><strong>{num(k.showings.value)}</strong> näyttöä</span>
        <span><strong>{num(k.deals.value)}</strong> kauppaa</span>
        {top && <span className="muted">Eniten: {REPORT_CHANNEL_LABELS[top.channel]}</span>}
      </span>
      <span className="rp-more">Avaa →</span>
    </Link>
  );
}

