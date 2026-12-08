// Liidin ja henkilön alkuperä: mistä hän tuli (ensimmäinen ja viimeisin lähde, kampanja, mainos),
// montako kertaa hän on käynyt, mitä kohteita hän on katsonut ja mitä uutiskirjeitä avannut.
import "./mdata.css";
import { Link } from "../../router";
import { fmtDate, fmtRelative } from "../../components/ui";
import { useApiData } from "../../leadsStore";
import { AD_PLATFORM_SHORT, type Origin, type Touch } from "../../../shared/marketingData";

const kertaa = (n: number) => (n === 1 ? "kerran" : `${n} kertaa`);

function TouchBox({ label, t }: { label: string; t: Touch }) {
  const landing = t.landing_url?.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
  return (
    <div className="md-touch">
      <span className="md-touch-label">{label}</span>
      <span className="md-touch-channel">{t.channel_label}</span>
      {t.campaign && (
        <span className="md-touch-line">
          Kampanja: <b>{t.campaign}</b>{t.campaign_platform ? ` (${AD_PLATFORM_SHORT[t.campaign_platform]})` : ""}
        </span>
      )}
      {t.ad && <span className="md-touch-line">Mainos: <b>{t.ad}</b></span>}
      {(t.source || t.medium) && !t.campaign && (
        <span className="md-touch-line">Lähde: <b>{[t.source, t.medium].filter(Boolean).join(" / ")}</b></span>
      )}
      {t.referrer && t.source !== t.referrer && <span className="md-touch-line">Tuli sivulta {t.referrer}</span>}
      {t.click_id && <span className="md-touch-line">{t.click_id === "gclid" ? "Google-mainoksen klikkaus" : "Meta-mainoksen klikkaus"}</span>}
      {landing && landing !== "/" && <span className="md-touch-line">Saapui sivulle {landing}</span>}
      <span className="md-touch-line md-muted">{fmtDate(t.at)} · {fmtRelative(t.at)}</span>
    </div>
  );
}

export function OriginCard({ leadId, contactId }: { leadId?: number; contactId?: number }) {
  const path = leadId ? `/mdata/origin?lead=${leadId}` : contactId ? `/mdata/origin?contact=${contactId}` : null;
  const { data: o } = useApiData<Origin>(path);
  if (!o) return null;
  const v = o.visits;
  const nothing = !o.first && !o.lead && !o.email.opens && !o.email.clicks;

  return (
    <section className="md-card">
      <div className="section-head">
        <h3 className="section-title">Alkuperä ja kiinnostus</h3>
        {v.sessions > 0 && <span className="md-muted">Sivustolla {fmtRelative(v.last_seen!)}</span>}
      </div>

      {nothing ? (
        <div className="md-muted">
          Lähdetietoa ei ole. Se tallentuu, kun henkilö tulee sivustolle mainoksesta tai linkistä ja on hyväksynyt tilastoevästeet,
          tai kun hän avaa uutiskirjeen.
        </div>
      ) : (
        <div className="md-touches">
          {o.first && <TouchBox label="Ensimmäinen käynti" t={o.first} />}
          {o.last && <TouchBox label="Viimeisin käynti" t={o.last} />}
          {o.lead && <TouchBox label="Yhteydenoton lähde" t={o.lead} />}
        </div>
      )}

      {v.sessions > 0 && (
        <div className="md-stats">
          <span><b>{v.sessions}</b> käyntiä</span>
          <span><b>{v.days}</b> eri päivänä</span>
          <span><b>{v.property_views}</b> kohdekatselua</span>
          <span><b>{v.pageviews}</b> sivulatausta</span>
          {v.first_seen && <span>ensimmäinen {fmtDate(v.first_seen)}</span>}
        </div>
      )}

      {o.properties.length > 0 && (
        <div>
          <h4 className="section-title">Katsotut kohteet</h4>
          <ul className="md-list">
            {o.properties.map((p, i) => (
              <li key={p.property_id}>
                <Link to={`/kohteet/${p.property_id}`} className="md-grow">{p.title}</Link>
                {i === 0 && (p.views >= 3 || p.sessions >= 2) && <span className="md-badge md-badge-hot">Kiinnostunein</span>}
                <span className="md-num">
                  {p.views > 0 && `${p.views === 1 ? "1 katselu" : `${p.views} katselua`}${p.sessions > 1 ? `, ${p.sessions} käynnillä` : ""}`}
                  {p.email_clicks > 0 && `${p.views ? " · " : ""}${p.email_clicks === 1 ? "1 klikki" : `${p.email_clicks} klikkiä`} uutiskirjeestä`}
                </span>
                <span className="md-num" title={new Date(p.last_at).toLocaleString("fi-FI")}>{fmtRelative(p.last_at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(o.email.opens > 0 || o.email.clicks > 0) && (
        <div>
          <h4 className="section-title">Uutiskirjeet</h4>
          <div className="md-stats" style={{ marginBottom: 8 }}>
            <span>Avannut <b>{kertaa(o.email.opens)}</b></span>
            <span>Klikannut linkkiä <b>{kertaa(o.email.clicks)}</b></span>
            {o.email.last_at && <span>viimeksi {fmtRelative(o.email.last_at)}</span>}
          </div>
          <ul className="md-list">
            {o.email.campaigns.slice(0, 5).map((c) => (
              <li key={c.name}>
                <span className="md-grow">{c.name}</span>
                <span className="md-num">{c.opens} avausta · {c.clicks} klikkiä</span>
                <span className="md-num">{fmtRelative(c.last_at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
