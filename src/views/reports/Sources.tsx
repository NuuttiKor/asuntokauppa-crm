// Lähteet: kanavat, yhteydenottotavat, kiinnostuksen merkit ja kampanjat. Rivit ja luvut aukeavat erittelyksi (SourceDrill).
import { useState, type ReactNode } from "react";
import { fmtDate } from "../../components/ui";
import { sourceLabel } from "../leads/common";
import { INTEREST_TYPE_LABELS } from "../../../shared/leads";
import { SourceDrillModal, type Drill, type DrillFilter, type DrillTab } from "./SourceDrill";
import {
  PAID_REPORT_CHANNELS, REPORT_CHANNELS, REPORT_CHANNEL_HELP, REPORT_CHANNEL_LABELS, type ReportsOverview,
} from "../../../shared/reports";
import { BarList, Empty, Loading, Section, Table, eur, num, pctFmt, useReport } from "./common";

export function SourcesTab() {
  const { data: d, error, period } = useReport<ReportsOverview>("/reports/overview");
  const [help, setHelp] = useState(false);
  const [drill, setDrill] = useState<Drill | null>(null);
  if (!d) return <Loading error={error} />;
  const open = (title: string, tab: DrillTab, filter: DrillFilter) => setDrill({ title, tab, filter });
  /** Luku, jota klikkaamalla aukeaa erittely. Nolla ei avaa mitään. */
  const Cell = ({ n, children, title, tab, filter }: { n: number; children?: ReactNode; title: string; tab: DrillTab; filter: DrillFilter }) =>
    n > 0
      ? <button type="button" className="rp-num-btn" onClick={(e) => { e.stopPropagation(); open(title, tab, filter); }} aria-label={`Näytä erittely: ${title}`}>{children ?? num(n)}</button>
      : <>{children ?? num(n)}</>;
  const totalContacts = d.channels.reduce((a, c) => a + c.leads + c.calls, 0);
  const paid = d.channels.filter((c) => PAID_REPORT_CHANNELS.includes(c.channel) || c.spend);
  return (
    <>
      <Section title="Kanavat" action={
        <a className="btn btn-small" href={`/api/reports/leads.csv?from=${period.from}&to=${period.to}`} download>Lataa liidit CSV:nä</a>
      }>
        {d.channels.length ? (
          <Table>
            <thead>
              <tr>
                <th>Kanava</th>
                <th className="num" title="Uudet kävijät sivustolla, ensimmäisen käynnin lähteen mukaan">Kävijät</th>
                <th className="num" title="Ostajan oma yhteydenotto: tietopyyntö, yhteydenottolomake, puhelu, sähköposti">Yhteydenotot</th>
                <th className="num" title="Kiinnostuksen merkit: asiakirjan lataus, laskuri, uutiskirjeen tilaus, hakuvahti, suosikki. Eivät ole yhteydenottoja.">Kiinnostus</th>
                <th className="num" title="Puhelinklikkaukset, joista ei ole tehty liidiä">Puhelut</th>
                <th className="num" title="Kanavan osuus kaikista yhteydenotoista ja puheluista">Osuus</th>
                <th className="num" title="Kävijöistä yhteydenoton jättäneet (kiinnostuksen merkit eivät mukana)">Kävijä → yht.</th>
                <th className="num" title="Yhteydenotoista ja kiinnostuksen merkeistä edennyt vähintään näyttöön">→ Näyttö</th>
                <th className="num">Tarjous</th>
                <th className="num">Kaupat</th>
                <th className="num">Kulut</th>
                <th className="num">€ / yht.</th>
                <th className="num">€ / kauppa</th>
              </tr>
            </thead>
            <tbody>
              {d.channels.map((c) => {
                const contacts = c.leads + c.calls;
                const incoming = c.leads + c.interest;
                const name = REPORT_CHANNEL_LABELS[c.channel];
                const f = { channel: c.channel };
                const first: DrillTab = c.leads ? "contacts" : c.interest ? "interest" : c.calls ? "calls" : "visitors";
                return (
                  <tr key={c.channel} className="rp-row-click" onClick={() => open(name, first, f)}>
                    <td title={REPORT_CHANNEL_HELP[c.channel]}>
                      <button type="button" className="rp-name-btn" onClick={(e) => { e.stopPropagation(); open(name, first, f); }}>{name}</button>
                    </td>
                    <td className="num"><Cell n={c.visitors} title={name} tab="visitors" filter={f} /></td>
                    <td className="num"><Cell n={c.leads} title={name} tab="contacts" filter={f} /></td>
                    <td className="num"><Cell n={c.interest} title={name} tab="interest" filter={f} /></td>
                    <td className="num"><Cell n={c.calls} title={name} tab="calls" filter={f} /></td>
                    <td className="num">{totalContacts ? pctFmt((contacts / totalContacts) * 100) : "–"}</td>
                    <td className="num">{pctFmt(c.lead_rate)}</td>
                    <td className="num">{incoming ? <Cell n={c.qualified} title={name} tab="showings" filter={f}>{`${num(c.qualified)} (${pctFmt((c.qualified / incoming) * 100)})`}</Cell> : "–"}</td>
                    <td className="num"><Cell n={c.offers} title={name} tab="offers" filter={f} /></td>
                    <td className="num"><Cell n={c.deals} title={name} tab="deals" filter={f} /></td>
                    <td className="num">{eur(c.spend)}</td>
                    <td className="num">{eur(c.cpl)}</td>
                    <td className="num">{eur(c.cost_per_deal)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ) : (
          <Empty>Tältä ajanjaksolta ei ole vielä kävijöitä eikä yhteydenottoja. Kun sivusto lähettää tietoja, kanavat näkyvät tässä.</Empty>
        )}
        {d.channels.length > 0 && <p className="muted small rp-tip">Klikkaa kanavaa tai lukua, niin näet, keistä ja mistä luku koostuu.</p>}
        <button className="rp-link-btn" onClick={() => setHelp(!help)}>{help ? "Piilota" : "Miten kanava päätellään?"}</button>
        {help && (
          <div className="rp-card rp-help">
            <p>Kanava päätellään yhteydenoton mukana tulleista kampanjatunnisteista (utm-tunnisteet, gclid, fbclid). Jos niitä ei ole,
              käytetään henkilön ensimmäisen sivustokäynnin lähdettä ja viittaavaa sivua. Käsin lisätyssä liidissä käytetään valittua lähdettä.</p>
            <ul>{REPORT_CHANNELS.map((c) => <li key={c}><strong>{REPORT_CHANNEL_LABELS[c]}</strong>: {REPORT_CHANNEL_HELP[c]}</li>)}</ul>
            <p>Vinkki: lisää mainosten ja uutiskirjeiden linkkeihin utm-tunnisteet (esim. <code>utm_source=chatgpt&amp;utm_medium=cpc&amp;utm_campaign=kohde-kallio</code>),
              niin jokainen kampanja näkyy alla omana rivinään.</p>
          </div>
        )}
      </Section>

      <div className="rp-two">
        <Section title="Maksettu mainonta">
          <div className="rp-card">
            {paid.some((c) => c.spend) ? (
              <BarList format={(n) => eur(n)} rows={paid.filter((c) => c.spend).map((c) => ({
                key: c.channel, label: REPORT_CHANNEL_LABELS[c.channel], value: c.spend ?? 0,
                sub: c.cpl != null ? `· ${eur(c.cpl)} / yhteydenotto` : `· ${c.leads + c.calls} yhteydenottoa`,
                onClick: () => open(REPORT_CHANNEL_LABELS[c.channel], c.leads ? "contacts" : "visitors", { channel: c.channel }),
              }))} />
            ) : (
              <Empty>Kulut tulevat kohteiden markkinointikanavilta (Markkinointi → Kanavat). Kun kuluja kirjataan, tässä näkyy hinta per yhteydenotto.</Empty>
            )}
          </div>
        </Section>
        <Section title="Yhteydenottotapa">
          <div className="rp-card">
            <BarList rows={d.contact_types.map((t) => {
              const label = t.source === "puhelinklikkaus" ? "Puhelinklikkaus (ei vielä liidinä)" : sourceLabel(t.source);
              return {
                key: t.source, label, value: t.leads,
                onClick: () => open(label, t.source === "puhelinklikkaus" ? "calls" : "contacts", { source: t.source }),
              };
            })} empty="Ei yhteydenottoja tältä ajanjaksolta." />
          </div>
        </Section>
      </div>

      <Section title="Kiinnostuksen merkit">
        <div className="rp-card">
          <BarList rows={d.interest_types.map((t) => ({
            key: t.type, label: INTEREST_TYPE_LABELS[t.type], value: t.count,
            onClick: () => open(INTEREST_TYPE_LABELS[t.type], "interest", { interestType: t.type }),
          }))} empty="Ei kiinnostuksen merkkejä tältä ajanjaksolta." />
          <p className="muted small rp-tip">Asiakirjan lataus, laskurin käyttö, uutiskirjeen tilaus, hakuvahti ja suosikki eivät ole yhteydenottoja, joten niitä ei lasketa yllä oleviin yhteydenottoihin.
            Hakuvahdista syntyy silti liidi ja soitto seuraavana arkipäivänä.</p>
        </div>
      </Section>

      <Section title="Kampanjat">
        {d.campaigns.length ? (
          <Table>
            <thead>
              <tr><th>Kampanja</th><th>Kanava</th><th>Lähde / media</th><th>Sisältö</th><th className="num">Yhteydenotot</th><th className="num">Kiinnostus</th><th className="num">→ Näyttö</th><th className="num">Kaupat</th><th>Viimeisin</th></tr>
            </thead>
            <tbody>
              {d.campaigns.map((c) => {
                const name = `Kampanja ${c.campaign || [c.source, c.medium].filter(Boolean).join(" / ") || "(ei nimeä)"}`;
                const f = { campaign: c.key };
                const first: DrillTab = c.leads ? "contacts" : "interest";
                return (
                  <tr key={c.key} className="rp-row-click" onClick={() => open(name, first, f)}>
                    <td><button type="button" className="rp-name-btn" onClick={(e) => { e.stopPropagation(); open(name, first, f); }}>{c.campaign || "(ei nimeä)"}</button></td>
                    <td>{REPORT_CHANNEL_LABELS[c.channel]}</td>
                    <td className="muted">{[c.source, c.medium].filter(Boolean).join(" / ") || "–"}</td>
                    <td className="muted">{c.content || "–"}</td>
                    <td className="num"><Cell n={c.leads} title={name} tab="contacts" filter={f} /></td>
                    <td className="num"><Cell n={c.interest} title={name} tab="interest" filter={f} /></td>
                    <td className="num"><Cell n={c.qualified} title={name} tab="showings" filter={f} /></td>
                    <td className="num"><Cell n={c.deals} title={name} tab="deals" filter={f} /></td>
                    <td>{fmtDate(c.last_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ) : (
          <Empty>Kampanjat näkyvät, kun yhteydenottojen mukana tulee utm-tunnisteita (esim. Meta- ja Google-mainoksista tai uutiskirjeestä).</Empty>
        )}
      </Section>
      {drill && <SourceDrillModal drill={drill} from={period.from} to={period.to} onClose={() => setDrill(null)} />}
    </>
  );
}
