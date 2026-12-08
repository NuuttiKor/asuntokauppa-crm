// Markkinointi → Mainonta ja haku: mainoskulut ja tulokset alustoittain ja kampanjoittain, liidin hinta,
// sivuston kävijät lähteittäin (GA4), Google-haun hakusanat (Search Console) ja uutiskirjeiden avaukset.
import "./mdata.css";
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { fmtRelative } from "../../components/ui";
import { fmtNum } from "../../components/marketingUi";
import { bumpLeads, useApiData } from "../../leadsStore";
import {
  AD_PLATFORMS, AD_PLATFORM_LABELS, AD_PLATFORM_SHORT, campaignStatusLabel, fmtEurShort, gaChannelLabel,
  type CampaignRow, type MarketingDataOverview, type PlatformSummary,
} from "../../../shared/marketingData";

const PERIODS = [7, 30, 90, 365] as const;
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toLocaleString("fi-FI", { maximumFractionDigits: 1 })} %` : "–");

export function Spark({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const max = Math.max(...points, 1);
  const w = 200, h = 36;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * w, h - 2 - (p / max) * (h - 6)]);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  return (
    <svg className="md-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <path className="md-spark-area" d={`${line}L${w},${h}L0,${h}Z`} />
      <path d={line} />
    </svg>
  );
}

function PlatformCard({ p, last }: { p: PlatformSummary; last: string | null }) {
  const has = p.spend > 0 || p.impressions > 0 || !!last;
  return (
    <section className="md-card">
      <div className="md-platform-head">
        <h3>{AD_PLATFORM_LABELS[p.platform]}</h3>
        {last ? <span className="md-muted">Päivitetty {fmtRelative(last)}</span> : <span className="pill pill-off">Ei kytketty</span>}
      </div>
      {has ? (
        <>
          <div className="md-mini">
            <div>Kulut<b>{fmtEurShort(p.spend)}</b></div>
            <div>Klikit<b>{fmtNum(p.clicks)}</b></div>
            <div>Klikki-%<b>{p.ctr == null ? "–" : `${p.ctr.toLocaleString("fi-FI")} %`}</b></div>
            <div>Näytöt<b>{fmtNum(p.impressions)}</b></div>
            <div>Liidit CRM:ssä<b>{p.crm_leads}</b></div>
            <div>€ / liidi<b>{p.cpl == null ? "–" : `${p.cpl} €`}</b></div>
          </div>
          <Spark points={p.series.map((s) => s.spend)} />
          {p.conversions > 0 && <span className="md-muted">Alusta ilmoittaa {fmtNum(p.conversions)} konversiota.</span>}
        </>
      ) : (
        <div className="md-muted">Ei lukuja tältä ajalta. <Link to="/asetukset">Kytke {AD_PLATFORM_SHORT[p.platform]} Integraatiot-sivulla</Link>.</div>
      )}
    </section>
  );
}

function CampaignTable({ rows, onChanged }: { rows: CampaignRow[]; onChanged: () => void }) {
  const { properties, toast } = useStore();
  const setProperty = async (r: CampaignRow, value: string) => {
    try {
      await api.patch(`/mdata/campaigns/${r.platform}/${encodeURIComponent(r.external_id)}`, value === "auto" ? { auto: true } : { property_id: value ? Number(value) : null });
      toast(value === "auto" ? "Kohde päätellään automaattisesti" : "Kampanjan kohde tallennettu");
      onChanged();
      bumpLeads();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  if (!rows.length) return <div className="md-empty">Ei kampanjoita tältä ajalta. Kun mainostili on kytketty, kampanjat ilmestyvät tähän itsestään.</div>;
  return (
    <div className="md-table-wrap">
      <table className="md-table">
        <thead>
          <tr>
            <th>Kampanja</th><th>Kohde</th><th className="r">Kulut</th><th className="r">Näytöt</th><th className="r">Klikit</th>
            <th className="r">Klikki-%</th><th className="r">Liidit CRM</th><th className="r">€ / liidi</th><th className="r">Viimeksi</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.platform + r.external_id}>
              <td>
                <span className="md-camp-name" title={r.name ?? r.external_id}>{r.name ?? r.external_id}</span>
                <span className="md-muted">{AD_PLATFORM_SHORT[r.platform]}{r.status ? ` · ${campaignStatusLabel(r.status)}` : ""}</span>
              </td>
              <td>
                <select value={r.property_id ?? ""} onChange={(e) => setProperty(r, e.target.value)} aria-label="Kampanjan kohde">
                  <option value="">Ei kohdetta (koko yritys)</option>
                  {r.property_locked ? <option value="auto">Päättele automaattisesti</option> : null}
                  {properties.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
                <div className="md-muted">{r.property_id ? (r.property_locked ? "Valittu käsin" : "Päätelty automaattisesti") : ""}</div>
              </td>
              <td className="r">{fmtEurShort(r.spend)}</td>
              <td className="r">{fmtNum(r.impressions)}</td>
              <td className="r">{fmtNum(r.clicks)}</td>
              <td className="r">{pct(r.clicks, r.impressions)}</td>
              <td className="r">{r.crm_leads || "–"}</td>
              <td className="r">{r.crm_leads && r.spend ? `${Math.round(r.spend / r.crm_leads)} €` : "–"}</td>
              <td className="r">{r.last_date ? new Date(r.last_date).toLocaleDateString("fi-FI") : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BarList({ rows }: { rows: { label: string; value: number; sub?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="md-list">
      {rows.map((r) => (
        <li key={r.label}>
          <span className="md-grow" title={r.label}>{r.label}</span>
          <span className="md-bar"><span style={{ width: `${(r.value / max) * 100}%` }} /></span>
          <span className="md-num">{r.sub ?? fmtNum(r.value)}</span>
        </li>
      ))}
    </ul>
  );
}

export function AdsTab() {
  const { toast } = useStore();
  const [days, setDays] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const { data: d, reload, error } = useApiData<MarketingDataOverview>(`/mdata/overview?days=${days}`);

  const syncNow = async () => {
    setBusy(true);
    try {
      await api.post("/mdata/sync", {});
      toast("Luvut haettu");
      await reload();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="md-page"><p className="integ-error">{error}</p></div>;
  if (!d) return <div className="md-page muted">Ladataan…</div>;
  const spend = d.platforms.reduce((s, p) => s + p.spend, 0);
  const clicks = d.platforms.reduce((s, p) => s + p.clicks, 0);
  const leads = d.platforms.reduce((s, p) => s + p.crm_leads, 0);
  const nothing = !Object.values(d.last_sync).some(Boolean);

  return (
    <div className="md-page">
      <div className="md-toolbar">
        <div className="tabs">
          {PERIODS.map((p) => (
            <button key={p} className={`tab ${days === p ? "tab-active" : ""}`} onClick={() => setDays(p)}>{p === 365 ? "12 kk" : `${p} pv`}</button>
          ))}
        </div>
        <span className="spacer" />
        <button className="btn btn-small" onClick={syncNow} disabled={busy}>{busy ? "Haetaan…" : "Päivitä nyt"}</button>
      </div>

      {nothing && (
        <div className="md-empty">
          Mainostilejä, Google Analyticsia tai Search Consolea ei ole vielä kytketty. Ohjeet löytyvät sivulta{" "}
          <Link to="/asetukset">Asetukset → Integraatiot</Link>. Sen jälkeen luvut päivittyvät tänne automaattisesti.
        </div>
      )}

      <div className="md-kpis">
        <div className="md-kpi"><span className="md-kpi-label">Mainoskulut</span><span className="md-kpi-val">{fmtEurShort(spend)}</span><span className="md-kpi-sub">{days} päivää</span></div>
        <div className="md-kpi"><span className="md-kpi-label">Mainosklikit</span><span className="md-kpi-val">{fmtNum(clicks)}</span></div>
        <div className="md-kpi"><span className="md-kpi-label">Liidit mainoksista</span><span className="md-kpi-val">{leads}</span><span className="md-kpi-sub">CRM:n yhteydenotot</span></div>
        <div className="md-kpi"><span className="md-kpi-label">Hinta per liidi</span><span className="md-kpi-val">{leads && spend ? `${Math.round(spend / leads)} €` : "–"}</span></div>
        <div className="md-kpi"><span className="md-kpi-label">Sivuston käynnit</span><span className="md-kpi-val">{d.web.has_data ? fmtNum(d.web.totals.sessions) : "–"}</span><span className="md-kpi-sub">Google Analytics</span></div>
        <div className="md-kpi"><span className="md-kpi-label">Google-haun klikit</span><span className="md-kpi-val">{d.search.has_data ? fmtNum(d.search.clicks) : "–"}</span><span className="md-kpi-sub">{d.search.has_data ? `${fmtNum(d.search.impressions)} näyttöä` : "Search Console"}</span></div>
      </div>

      <div className="md-platforms">
        {AD_PLATFORMS.map((p) => <PlatformCard key={p} p={d.platforms.find((x) => x.platform === p)!} last={d.last_sync[p] ?? null} />)}
      </div>

      <section>
        <div className="section-head"><h3 className="section-title">Kampanjat</h3>
          <span className="md-muted">Kohde päätellään laskeutumissivusta tai nimestä (esim. kohteen osoite tai K-12). Voit valita sen myös käsin.</span>
        </div>
        <CampaignTable rows={d.campaigns} onChanged={reload} />
      </section>

      <div className="md-two">
        <section className="md-card">
          <div className="section-head"><h3 className="section-title">Sivuston käynnit lähteittäin</h3>
            {d.last_sync.ga && <span className="md-muted">GA4 · {fmtRelative(d.last_sync.ga)}</span>}</div>
          {d.web.sources.length
            ? <BarList rows={d.web.sources.map((s) => ({ label: gaChannelLabel(s.source), value: s.sessions, sub: `${fmtNum(s.sessions)} käyntiä` }))} />
            : <div className="md-muted">Ei Google Analytics -dataa. Kytke se Integraatiot-sivulla.</div>}
        </section>
        <section className="md-card">
          <div className="section-head"><h3 className="section-title">Hakusanat, joilla sivusto löytyy Googlesta</h3>
            {d.last_sync.gsc && <span className="md-muted">28 pv · {fmtRelative(d.last_sync.gsc)}</span>}</div>
          {d.search.terms.length ? (
            <ul className="md-list">
              {d.search.terms.map((t) => (
                <li key={t.term}>
                  <span className="md-grow">{t.term}</span>
                  <span className="md-num">{fmtNum(t.clicks)} klikkiä · {fmtNum(t.impressions)} näyttöä{t.position ? ` · sija ${t.position.toLocaleString("fi-FI")}` : ""}</span>
                </li>
              ))}
            </ul>
          ) : <div className="md-muted">Ei Search Console -dataa. Kytke se Integraatiot-sivulla.</div>}
        </section>
      </div>

      <section className="md-card">
        <div className="section-head"><h3 className="section-title">Uutiskirjeet henkilöittäin</h3>
          <span className="md-muted">{d.email.people} henkilöä · {d.email.opens} avausta · {d.email.clicks} klikkiä</span></div>
        {d.email.campaigns.length ? (
          <ul className="md-list">
            {d.email.campaigns.map((c) => (
              <li key={c.ac_campaign_id ?? c.name ?? "x"}>
                <span className="md-grow">{c.name ?? `Kampanja ${c.ac_campaign_id ?? ""}`}</span>
                <span className="md-num">{c.opens} avausta · {c.clicks} klikkiä</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="md-muted">Avauksia ja klikkejä ei ole vielä tullut. Ne tulevat ActiveCampaignin webhookista (ohje Integraatiot-sivulla).</div>
        )}
      </section>
    </div>
  );
}
