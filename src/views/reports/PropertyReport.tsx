// Kohteen raportti: tilahistoria, viikoittainen kehitys, kanavat ja liidit.
// Myyjäraportti: tulostettava kooste kohteen myyjälle ilman ostajien henkilötietoja.
import { useEffect, useState } from "react";
import { Link, useRouter } from "../../router";
import { useStore } from "../../store";
import { Avatar, PropertyStatusBadge, fmtDate } from "../../components/ui";
import { PROPERTY_STATUS_LABELS } from "../../../shared/constants";
import { LEAD_STAGE_LABELS } from "../../../shared/leads";
import { CHANNEL_LABELS, CHANNEL_STATUS_LABELS, EVENT_TYPE_LABELS, type Channel, type ChannelStatus, type EventType } from "../../../shared/marketing";
import { REPORT_CHANNEL_LABELS, type PropertyReport } from "../../../shared/reports";
import { StageBadge, leadKindText } from "../leads/common";
import { BarList, ColumnChart, Empty, KpiCard, Loading, PeriodPicker, Section, Table, eur, num, useReport } from "./common";
import { Flags } from "./PropertiesReport";

export function PropertyReportView({ id }: { id: number }) {
  const { data: d, error } = useReport<PropertyReport>(`/reports/properties/${id}`);
  const { users, me } = useStore();
  const { navigate } = useRouter();
  const [seller, setSeller] = useState(false);
  const [note, setNote] = useState("");
  const [metric, setMetric] = useState<"views" | "contacts" | "showings">("views");
  useEffect(() => {
    document.body.classList.toggle("rp-printing", seller);
    return () => document.body.classList.remove("rp-printing");
  }, [seller]);
  if (!d) return <><header className="page-head"><h1>Kohteen raportti</h1></header><Loading error={error} /></>;
  const p = d.property;
  const totalContacts = d.weekly.reduce((a, w) => a + w.leads + w.calls, 0);
  const pts = d.weekly.map((w) => ({
    label: w.label, title: `${w.label} (alkaen ${fmtDate(w.start)})`,
    value: metric === "views" ? w.views : metric === "contacts" ? w.leads + w.calls : w.showings,
  }));
  const marketing = d.marketing.filter((m) => m.status !== "suunnitteilla");

  if (seller) {
    const viewsAll = d.weekly.reduce((a, w) => a + w.views, 0);
    const showings = d.funnel.find((f) => f.stage === "naytto")?.reached ?? 0;
    const presentations = d.events.filter((e) => e.type === "esittely");
    return (
      <div className="rp-seller">
        <div className="rp-seller-bar no-print">
          <button className="btn" onClick={() => setSeller(false)}>← Takaisin</button>
          <span className="muted small">Raportissa ei näy ostajien nimiä eikä yhteystietoja.</span>
          <span className="spacer" />
          <button className="btn btn-primary" onClick={() => window.print()}>Tulosta tai tallenna PDF</button>
        </div>
        <article className="rp-seller-doc">
          <header className="rp-seller-head">
            <img src="/img/logo-white.png" alt="Asuntokauppa.com" />
            <div>
              <h1>Markkinointiraportti</h1>
              <div className="muted">{p.title}{p.address ? `, ${p.address}` : ""}{p.city ? `, ${p.city}` : ""}</div>
              <div className="muted small">Laadittu {fmtDate(new Date().toISOString())} · {me?.name}</div>
            </div>
          </header>
          <div className="rp-seller-kpis">
            <div><span className="big">{num(p.views_total)}</span><span>kohdesivun katselua yhteensä</span></div>
            <div><span className="big">{num(p.views_7d)}</span><span>katselua viimeisen 7 päivän aikana</span></div>
            <div><span className="big">{num(p.leads_total + d.weekly.reduce((a, w) => a + w.calls, 0))}</span><span>yhteydenottoa ostajilta</span></div>
            {p.interest_total > 0 && <div><span className="big">{num(p.interest_total)}</span><span>muuta kiinnostuksen merkkiä (esim. hakuvahti, suosikki)</span></div>}
            <div><span className="big">{num(showings + presentations.length)}</span><span>näyttöä ja esittelyä</span></div>
            <div><span className="big">{num(d.offers_summary.count)}</span><span>tarjousta tai tarjousneuvottelua</span></div>
            <div><span className="big">{p.days_on_market != null ? num(p.days_on_market) : "–"}</span><span>päivää markkinoinnissa</span></div>
          </div>
          <h2>Kiinnostus viikoittain</h2>
          <ColumnChart points={d.weekly.map((w) => ({ label: w.label, value: w.views }))} unit="katselua" height={120} />
          {viewsAll === 0 && <p className="muted small">Katselutietoja ei ole vielä kertynyt.</p>}
          {marketing.length > 0 && (
            <>
              <h2>Missä kohdetta markkinoidaan</h2>
              <table className="rp-seller-table">
                <thead><tr><th>Kanava</th><th>Tila</th><th className="num">Näyttökerrat</th><th className="num">Klikkaukset</th></tr></thead>
                <tbody>
                  {marketing.map((m) => (
                    <tr key={m.channel}>
                      <td>{CHANNEL_LABELS[m.channel as Channel] ?? m.channel}</td>
                      <td>{CHANNEL_STATUS_LABELS[m.status as ChannelStatus] ?? m.status}</td>
                      <td className="num">{num(m.impressions)}</td>
                      <td className="num">{num(m.clicks)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {presentations.length > 0 && (
            <>
              <h2>Esittelyt</h2>
              <ul>{presentations.map((e, i) => <li key={i}>{fmtDate(e.date)} {e.title}</li>)}</ul>
            </>
          )}
          <h2>Välittäjän kommentti</h2>
          <textarea className="rp-seller-note no-print" rows={5} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="Kirjoita myyjälle lyhyt tilannekatsaus ja seuraavat askeleet. Teksti tulostuu raporttiin." />
          <p className="rp-seller-note-print">{note || "–"}</p>
          <footer className="muted small">Asuntokauppa.com · Luvut perustuvat kohdesivun katseluihin ja CRM:ään kirjattuihin yhteydenottoihin.</footer>
        </article>
      </div>
    );
  }

  return (
    <>
      <header className="page-head rp-head">
        <button className="icon-btn" onClick={() => navigate("/raportit/kohteet")} aria-label="Takaisin">←</button>
        <h1>{p.title}</h1>
        <PropertyStatusBadge status={p.status} />
        <span className="spacer" />
        <PeriodPicker />
        <Link to={`/kohteet/${p.id}`} className="btn btn-small">Avaa kohde</Link>
        <button className="btn btn-small btn-primary" onClick={() => setSeller(true)}>Myyjäraportti</button>
      </header>
      <div className="rp-page">
        <div className="muted rp-subline">
          {[p.address, p.city, p.rooms, p.size_m2 ? `${num(p.size_m2, 1)} m²` : null, p.price ? eur(p.price) : null].filter(Boolean).join(" · ")}
          {" · "}{PROPERTY_STATUS_LABELS[p.status].toLowerCase()} {p.days_in_status} pv
          {p.owner_id && <> · <Avatar user={users.find((u) => u.id === p.owner_id)} size={16} /> {users.find((u) => u.id === p.owner_id)?.name}</>}
        </div>
        <Flags r={p} />
        <div className="rp-kpis">
          <KpiCard label="Katselut yhteensä" value={num(p.views_total)} />
          <KpiCard label="Katselut 7 pv" value={num(p.views_7d)} k={{ value: p.views_7d, prev: p.views_prev_7d }} hint="vs. edellinen viikko" />
          <KpiCard label="Yhteydenotot jaksolla" value={num(p.leads_period + p.calls_period)} />
          <KpiCard label="Kiinnostuksen merkit" value={num(p.interest_period)} hint={`${num(p.interest_total)} yhteensä`} />
          <KpiCard label="Yhteydenotot yhteensä" value={num(p.leads_total)} hint={`${p.open_leads} liidiä avoinna`} />
          <KpiCard label="Näytöt" value={num(p.showings)} />
          <KpiCard label="Tarjoukset" value={num(p.offers)} hint={d.offers_summary.latest_at ? `viimeisin ${fmtDate(d.offers_summary.latest_at)}` : undefined} />
          <KpiCard label="Myyntiaika" value={p.days_on_market != null ? `${p.days_on_market} pv` : "–"} hint="markkinoinnin alusta" />
          <KpiCard label="Markkinointikulut" value={eur(p.spend)} hint={p.spend && p.leads_total ? `${eur(Math.round(p.spend / p.leads_total))} / yhteydenotto` : undefined} />
        </div>

        <Section title="Viikoittainen kehitys" action={
          <div className="tabs tabs-scroll rp-mini-tabs">
            {([["views", "Katselut"], ["contacts", "Yhteydenotot"], ["showings", "Näytöt"]] as const).map(([k, l]) => (
              <button key={k} className={`tab ${metric === k ? "tab-active" : ""}`} onClick={() => setMetric(k)}>{l}</button>
            ))}
          </div>
        }>
          <div className="rp-card">
            <ColumnChart points={pts} unit={metric === "views" ? "katselua" : metric === "contacts" ? "yhteydenottoa" : "näyttöä"} />
            {metric === "contacts" && totalContacts === 0 && <p className="muted small">Kohteeseen ei ole vielä kytketty yhteydenottoja.</p>}
          </div>
        </Section>

        <div className="rp-two">
          <Section title="Tilahistoria">
            <div className="rp-card">
              <ol className="rp-history">
                {[...d.history].reverse().map((h, i) => (
                  <li key={i} className={`rp-history-item ${!h.to ? "rp-history-now" : ""}`}>
                    <span className={`dot dot-${h.status}`} />
                    <div>
                      <strong>{PROPERTY_STATUS_LABELS[h.status]}</strong> <span className="muted">· {h.days} pv{!h.to ? " (nyt)" : ""}</span>
                      <div className="muted small">{fmtDate(h.from)}{h.to ? ` – ${fmtDate(h.to)}` : " alkaen"}{h.by ? ` · ${users.find((u) => u.id === h.by)?.name ?? ""}` : ""}</div>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </Section>
          <Section title="Ostajien eteneminen">
            <div className="rp-card">
              <BarList rows={d.funnel.map((f) => ({ key: f.stage, label: LEAD_STAGE_LABELS[f.stage], value: f.reached }))} empty="Kohteella ei ole vielä liidejä." />
            </div>
          </Section>
        </div>

        <div className="rp-two">
          <Section title="Mistä kiinnostuneet tulevat">
            <div className="rp-card">
              <BarList rows={d.channels.map((c) => ({
                key: c.channel, label: REPORT_CHANNEL_LABELS[c.channel], value: c.leads + c.calls,
                sub: `yhteydenottoa${c.interest ? ` · ${num(c.interest)} kiinnostuksen merkkiä` : ""}${c.visitors ? ` · ${num(c.visitors)} kävijää` : ""}`,
              }))} empty="Ei vielä tietoa lähteistä." />
            </div>
          </Section>
          <Section title="Markkinointi">
            <div className="rp-card">
              {d.marketing.length ? (
                <Table>
                  <thead><tr><th>Kanava</th><th>Tila</th><th className="num">Kulut</th><th className="num">Näytöt</th><th className="num">Klikit</th><th className="num">Liidit</th></tr></thead>
                  <tbody>
                    {d.marketing.map((m) => (
                      <tr key={m.channel}>
                        <td>{CHANNEL_LABELS[m.channel as Channel] ?? m.channel}</td>
                        <td>{CHANNEL_STATUS_LABELS[m.status as ChannelStatus] ?? m.status}</td>
                        <td className="num">{eur(m.spend)}</td>
                        <td className="num">{num(m.impressions)}</td>
                        <td className="num">{num(m.clicks)}</td>
                        <td className="num">{num(m.leads)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : <Empty>Kanavia ei ole vielä kirjattu. Lisää ne kohteen sivun Markkinointi-osiossa.</Empty>}
            </div>
          </Section>
        </div>

        <Section title={`Liidit (${d.leads.length})`}>
          {d.leads.length ? (
            <div className="mini-list">
              {d.leads.map((l) => (
                <Link key={l.id} to={`/liidit/${l.id}`} className="mini-row rp-lead-row">
                  <span><strong>{l.name ?? `L-${l.id}`}</strong> <span className={`intent-badge intent-${l.intent}`}>{leadKindText(l)}</span> <span className="muted small">{REPORT_CHANNEL_LABELS[l.channel]} · {fmtDate(l.created_at)}</span></span>
                  <span className="rp-lead-right"><Avatar user={users.find((u) => u.id === l.owner_id)} size={18} /><StageBadge stage={l.stage} /></span>
                </Link>
              ))}
            </div>
          ) : <Empty>Kohteelle ei ole vielä tullut liidejä.</Empty>}
        </Section>

        {d.events.length > 0 && (
          <Section title="Esittelyt ja tapahtumat">
            <div className="mini-list">
              {d.events.map((e, i) => (
                <div key={i} className="mini-row"><span>{e.title}</span><span className="muted">{EVENT_TYPE_LABELS[e.type as EventType] ?? e.type} · {fmtDate(e.date)}</span></div>
              ))}
            </div>
          </Section>
        )}
      </div>
    </>
  );
}
