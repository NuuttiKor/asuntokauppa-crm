// Kohteen sivulla: mainonnan kulut ja tulokset, kävijät lähteittäin (GA4) ja hakusanat (Search Console).
import "./mdata.css";
import { fmtNum } from "../../components/marketingUi";
import { useApiData } from "../../leadsStore";
import { AD_PLATFORM_SHORT, fmtEurShort, gaChannelLabel, type PropertyMarketingData } from "../../../shared/marketingData";
import { BarList } from "./AdsTab";

export function PropertyAdsCard({ propertyId }: { propertyId: number }) {
  const { data: d } = useApiData<PropertyMarketingData>(`/mdata/property/${propertyId}?days=90`);
  if (!d) return null;
  const hasAds = d.campaigns.length > 0;
  if (!hasAds && !d.web.has_data && !d.search.has_data && !d.email.opens && !d.email.clicks) return null;
  const t = d.totals;

  return (
    <section className="md-card">
      <div className="section-head">
        <h3 className="section-title">Mainonta, kävijät ja haut</h3>
        <span className="md-muted">{d.days} päivää</span>
      </div>

      <div className="md-mini">
        <div>Mainoskulut<b>{hasAds ? fmtEurShort(t.spend) : "–"}</b></div>
        <div>Mainosklikit<b>{hasAds ? fmtNum(t.clicks) : "–"}</b></div>
        <div>€ / liidi<b>{t.cpl == null ? "–" : `${t.cpl} €`}</b></div>
        <div>Käynnit (GA)<b>{d.web.has_data ? fmtNum(d.web.sessions) : "–"}</b></div>
        <div>Google-haun klikit<b>{d.search.has_data ? fmtNum(d.search.clicks) : "–"}</b></div>
        <div>Uutiskirjeklikit<b>{fmtNum(d.email.clicks)}</b></div>
      </div>

      {hasAds && (
        <ul className="md-list">
          {d.campaigns.map((c) => (
            <li key={c.platform + c.external_id}>
              <span className="md-badge">{AD_PLATFORM_SHORT[c.platform]}</span>
              <span className="md-grow" title={c.name ?? c.external_id}>{c.name ?? c.external_id}</span>
              <span className="md-num">{fmtEurShort(c.spend)} · {fmtNum(c.clicks)} klikkiä · {c.crm_leads} liidiä</span>
            </li>
          ))}
        </ul>
      )}

      {d.web.sources.length > 0 && (
        <div>
          <h4 className="section-title">Mistä kohdesivulle tultiin</h4>
          <BarList rows={d.web.sources.map((s) => ({ label: gaChannelLabel(s.source), value: s.pageviews, sub: `${fmtNum(s.pageviews)} katselua` }))} />
        </div>
      )}

      {d.search.terms.length > 0 && (
        <div>
          <h4 className="section-title">Hakusanat Googlessa</h4>
          <ul className="md-list">
            {d.search.terms.map((s) => (
              <li key={s.term}>
                <span className="md-grow">{s.term}</span>
                <span className="md-num">{fmtNum(s.clicks)} klikkiä · {fmtNum(s.impressions)} näyttöä</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
