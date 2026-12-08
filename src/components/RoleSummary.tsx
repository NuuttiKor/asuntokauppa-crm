// Etusivun tilannekooste rooleittain: johto, markkinointi ja myynti.
import { useState } from "react";
import { useStore } from "../store";
import { Link } from "../router";
import { fmtDate, fmtEur } from "./ui";
import { Progress, daysBetween, fmtNum, todayIso, useMarketingOverview } from "./marketingUi";
import { AlertList, CalendarList, MarketingKpis } from "../views/Marketing";
import { ROLES, ROLE_LABELS, type Role } from "../../shared/constants";
import type { MarketingOverview } from "../../shared/marketing";

function Kpi({ value, label, to }: { value: string; label: string; to?: string }) {
  const body = <><span className="big">{value}</span><span className="muted small">{label}</span></>;
  return to ? <Link to={to} className="stat-card">{body}</Link> : <div className="stat-card">{body}</div>;
}

function Johto({ d }: { d: MarketingOverview }) {
  const { properties } = useStore();
  const count = (s: string) => properties.filter((p) => p.status === s).length;
  const t = d.totals;
  return (
    <>
      <section className="mk-kpi-row">
        <Kpi value={`${t.sold_30d}`} label={`myyty 30 pv · ${fmtEur(t.sold_value_30d)}`} to="/markkinointi" />
        <Kpi value={`${count("varattu")}`} label={`varattu · ${fmtEur(t.reserved_value)}`} to="/markkinointi" />
        <Kpi value={`${count("markkinoinnissa")}`} label={`markkinoinnissa · ${fmtEur(t.marketing_value)}`} to="/markkinointi" />
        <Kpi value={t.avg_days_to_sale != null ? `${t.avg_days_to_sale} pv` : "–"} label="keskim. myyntiaika (6 kk)" />
      </section>
      <section className="mk-kpi-row mk-kpi-row-3">
        <Kpi value={`${count("tuleva")}`} label="tulevaa kohdetta" to="/markkinointi" />
        <Kpi value={fmtEur(t.spend_eur)} label={t.budget_eur ? `markkinointikulut / ${fmtEur(t.budget_eur)}` : "markkinointikulut"} />
        <Kpi value={fmtNum(t.leads)} label="yhteydenottoa kanavista" />
      </section>
      <section>
        <h3 className="section-title">Huomiot</h3>
        <AlertList alerts={d.alerts.filter((a) => a.roles.includes("johto"))} limit={5} />
      </section>
    </>
  );
}

function Markkinointi({ d }: { d: MarketingOverview }) {
  const { properties } = useStore();
  const t = todayIso();
  const upcoming = d.summaries
    .filter((s) => properties.find((p) => p.id === s.property_id)?.status === "tuleva")
    .sort((a, b) => (a.publish_date ?? "9999").localeCompare(b.publish_date ?? "9999"))
    .slice(0, 6);
  const ns = d.next_send;
  return (
    <>
      <MarketingKpis data={d} />
      <section>
        <h3 className="section-title">Huomiot</h3>
        <AlertList alerts={d.alerts.filter((a) => a.roles.includes("markkinointi"))} limit={5} />
      </section>
      <div className="mk-two">
        <section>
          <h3 className="section-title">Seuraavat 14 päivää</h3>
          <CalendarList items={d.upcoming.filter((i) => !i.done)} compact />
        </section>
        <section>
          <h3 className="section-title">Sähköpostilista</h3>
          <Link to="/markkinointi/sahkoposti" className="mini-list mk-block-link">
            <div className="mini-row">
              <span>{ns ? <><strong>{ns.title}</strong>{ns.planned_date ? ` · ${fmtDate(ns.planned_date)}` : ""}</> : "Ei suunniteltua lähetystä"}</span>
              <span className="muted">{ns ? `${ns.property_ids.length} kohdetta` : ""}</span>
            </div>
            <div className="mini-row"><span>Ehdokkaita listalle</span><span className="muted">{d.candidates}</span></div>
          </Link>
          <h3 className="section-title mk-gap">Tulevat kohteet</h3>
          <div className="mini-list">
            {upcoming.map((s) => {
              const p = properties.find((x) => x.id === s.property_id)!;
              return (
                <Link key={s.property_id} to={`/kohteet/${s.property_id}`} className="mini-row">
                  <span>{p.title}<div className="muted small">{s.publish_date ? `Julkaisu ${fmtDate(s.publish_date)} (${daysBetween(t, s.publish_date)} pv)` : "Julkaisupäivä puuttuu"}</div></span>
                  {s.checklist_total > 0 && <Progress done={s.checklist_done} total={s.checklist_total} />}
                </Link>
              );
            })}
            {!upcoming.length && <div className="mini-row muted small">Ei tulevia kohteita.</div>}
          </div>
        </section>
      </div>
    </>
  );
}

function Myynti({ d }: { d: MarketingOverview }) {
  const { properties, me } = useStore();
  const showings = d.upcoming.filter((i) => i.type === "esittely" && !i.done);
  const reserved = properties.filter((p) => p.status === "varattu");
  const hot = d.summaries
    .filter((s) => properties.find((p) => p.id === s.property_id)?.status === "markkinoinnissa")
    .sort((a, b) => b.views_7d - a.views_7d)
    .slice(0, 5);
  const mine = properties.filter((p) => p.owner_id === me?.id && (p.status === "markkinoinnissa" || p.status === "tuleva")).length;
  return (
    <>
      <section className="mk-kpi-row">
        <Kpi value={`${showings.length}`} label="esittelyä 14 pv" to="/markkinointi/kalenteri" />
        <Kpi value={`${reserved.length}`} label="varattua kohdetta" to="/kohteet" />
        <Kpi value={`${mine}`} label="omaa kohdetta myynnissä" to="/kohteet" />
        <Kpi value={fmtNum(d.totals.leads)} label="yhteydenottoa kanavista" />
      </section>
      <section>
        <h3 className="section-title">Huomiot</h3>
        <AlertList alerts={d.alerts.filter((a) => a.roles.includes("myynti"))} limit={5} />
      </section>
      <div className="mk-two">
        <section>
          <h3 className="section-title">Tulevat esittelyt</h3>
          <CalendarList items={showings} compact />
        </section>
        <section>
          <h3 className="section-title">Kiinnostavimmat nyt (katselut 7 pv)</h3>
          <div className="mini-list">
            {hot.map((s) => {
              const p = properties.find((x) => x.id === s.property_id)!;
              const tr = s.views_prev_7d ? Math.round(((s.views_7d - s.views_prev_7d) / s.views_prev_7d) * 100) : null;
              return (
                <Link key={s.property_id} to={`/kohteet/${s.property_id}`} className="mini-row">
                  <span>{p.title}</span>
                  <span className="muted">{fmtNum(s.views_7d)}{tr !== null && <span className={tr >= 0 ? "mk-up" : "mk-down"}> {tr >= 0 ? "↑" : "↓"}{Math.abs(tr)}%</span>}</span>
                </Link>
              );
            })}
            {!hot.length && <div className="mini-row muted small">Ei markkinoinnissa olevia kohteita.</div>}
          </div>
          {reserved.length > 0 && (
            <>
              <h3 className="section-title mk-gap">Varatut</h3>
              <div className="mini-list">
                {reserved.map((p) => (
                  <Link key={p.id} to={`/kohteet/${p.id}`} className="mini-row"><span>{p.title}</span><span className="muted">{fmtEur(p.price)}</span></Link>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}

export function RoleSummary() {
  const { me } = useStore();
  const [role, setRole] = useState<Role>(me?.role ?? "johto");
  const { data, error } = useMarketingOverview();
  return (
    <section className="mk-summary">
      <div className="section-head">
        <h3 className="section-title">Tilannekuva</h3>
        <div className="tabs">
          {ROLES.map((r) => (
            <button key={r} className={`tab ${role === r ? "tab-active" : ""}`} onClick={() => setRole(r)}>{ROLE_LABELS[r]}</button>
          ))}
        </div>
      </div>
      {error && <div className="muted small">{error}</div>}
      {!data && !error && <div className="muted small">Ladataan…</div>}
      {data && role === "johto" && <Johto d={data} />}
      {data && role === "markkinointi" && <Markkinointi d={data} />}
      {data && role === "myynti" && <Myynti d={data} />}
    </section>
  );
}
