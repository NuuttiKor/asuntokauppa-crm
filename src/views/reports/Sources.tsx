// Lähteet: kanavat, yhteydenottotavat ja kampanjat.
import { useState } from "react";
import { fmtDate } from "../../components/ui";
import { sourceLabel } from "../leads/common";
import {
  PAID_REPORT_CHANNELS, REPORT_CHANNELS, REPORT_CHANNEL_HELP, REPORT_CHANNEL_LABELS, type ReportsOverview,
} from "../../../shared/reports";
import { BarList, Empty, Loading, Section, Table, eur, num, pctFmt, useReport } from "./common";

export function SourcesTab() {
  const { data: d, error, period } = useReport<ReportsOverview>("/reports/overview");
  const [help, setHelp] = useState(false);
  if (!d) return <Loading error={error} />;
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
                <th className="num">Liidit</th>
                <th className="num" title="Puhelinklikkaukset, joista ei ole tehty liidiä">Puhelut</th>
                <th className="num">Osuus</th>
                <th className="num" title="Kävijöistä yhteydenoton jättäneet">Kävijä → yht.</th>
                <th className="num" title="Liideistä edennyt vähintään näyttöön">→ Näyttö</th>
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
                return (
                  <tr key={c.channel}>
                    <td title={REPORT_CHANNEL_HELP[c.channel]}><strong>{REPORT_CHANNEL_LABELS[c.channel]}</strong></td>
                    <td className="num">{num(c.visitors)}</td>
                    <td className="num">{num(c.leads)}</td>
                    <td className="num">{num(c.calls)}</td>
                    <td className="num">{totalContacts ? pctFmt((contacts / totalContacts) * 100) : "–"}</td>
                    <td className="num">{pctFmt(c.lead_rate)}</td>
                    <td className="num">{c.leads ? `${num(c.qualified)} (${pctFmt((c.qualified / c.leads) * 100)})` : "–"}</td>
                    <td className="num">{num(c.offers)}</td>
                    <td className="num">{num(c.deals)}</td>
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
              }))} />
            ) : (
              <Empty>Kulut tulevat kohteiden markkinointikanavilta (Markkinointi → Kanavat). Kun kuluja kirjataan, tässä näkyy hinta per yhteydenotto.</Empty>
            )}
          </div>
        </Section>
        <Section title="Yhteydenottotapa">
          <div className="rp-card">
            <BarList rows={d.contact_types.map((t) => ({
              key: t.source, label: t.source === "puhelinklikkaus" ? "Puhelinklikkaus (ei vielä liidinä)" : sourceLabel(t.source), value: t.leads,
            }))} empty="Ei yhteydenottoja tältä ajanjaksolta." />
          </div>
        </Section>
      </div>

      <Section title="Kampanjat">
        {d.campaigns.length ? (
          <Table>
            <thead>
              <tr><th>Kampanja</th><th>Kanava</th><th>Lähde / media</th><th>Sisältö</th><th className="num">Liidit</th><th className="num">→ Näyttö</th><th className="num">Kaupat</th><th>Viimeisin</th></tr>
            </thead>
            <tbody>
              {d.campaigns.map((c, i) => (
                <tr key={i}>
                  <td><strong>{c.campaign || "(ei nimeä)"}</strong></td>
                  <td>{REPORT_CHANNEL_LABELS[c.channel]}</td>
                  <td className="muted">{[c.source, c.medium].filter(Boolean).join(" / ") || "–"}</td>
                  <td className="muted">{c.content || "–"}</td>
                  <td className="num">{num(c.leads)}</td>
                  <td className="num">{num(c.qualified)}</td>
                  <td className="num">{num(c.deals)}</td>
                  <td>{fmtDate(c.last_at)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <Empty>Kampanjat näkyvät, kun yhteydenottojen mukana tulee utm-tunnisteita (esim. Meta- ja Google-mainoksista tai uutiskirjeestä).</Empty>
        )}
      </Section>
    </>
  );
}
