// Oma salkku: henkilön sivun laatikko (kutsu, tila, asiakkaan antamat tiedot) ja Asiakkaat › Oma salkku.
// Palvelin: worker/portal.ts. Asiakkaan oma sivu on asuntokauppa.comissa (WP-lisäosa).
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { EmptyState, fmtDate, fmtEur } from "../../components/ui";
import { useApiData } from "../../leadsStore";
import {
  HOLDING_PLAN_LABELS, PORTAL_STATUS_LABELS,
  type PortalContactInfo, type PortalHolding, type PortalOverviewRow, type PortalStatus,
} from "../../../shared/portal";
import "./portal.css";

const pct = (n: number | null) => (n == null ? "–" : `${n.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} %`);
const eurKk = (n: number | null) => (n == null ? "–" : `${Math.round(n).toLocaleString("fi-FI")} €/kk`);

function StatusPill({ s }: { s: PortalStatus | null }) {
  if (!s) return <span className="po-pill po-none">Ei kutsuttu</span>;
  return <span className={`po-pill po-${s}`}>{PORTAL_STATUS_LABELS[s]}</span>;
}

function inviteMailto(email: string | null, url: string | null, name: string | null) {
  const hello = name ? `Hei ${name.split(/\s+/)[0]},` : "Hei,";
  const text = `${hello}\n\navasimme sinulle Oma salkku -näkymän asuntokauppa.comiin. Siellä näet meiltä ostamasi asunnot ja niiden tuoton, voit kertoa sijoitussuunnitelmasi ja näet sinulle sopivat kohteet ennen muita.\n\nKirjaudu osoitteessa ${url ?? "asuntokauppa.com/oma-salkku"} sähköpostiosoitteellasi ${email ?? ""}. Saat kirjautumislinkin sähköpostiisi, salasanaa ei tarvita.\n\nTerveisin`;
  return `mailto:${encodeURIComponent(email ?? "")}?subject=${encodeURIComponent("Oma salkkusi asuntokauppa.comissa")}&body=${encodeURIComponent(text)}`;
}

function HoldingRow({ h }: { h: PortalHolding }) {
  const told = h.updated_at != null;
  return (
    <li className="po-holding">
      <div>
        {h.property_id ? <Link to={`/kohteet/${h.property_id}`} className="sl-link"><strong>{h.title}</strong></Link> : <strong>{h.title}</strong>}
        <div className="muted small">{[h.city, h.closing_date ? `ostettu ${fmtDate(h.closing_date)}` : null, h.debt_free_price ?? h.price ? fmtEur(h.debt_free_price ?? h.price) : null].filter(Boolean).join(" · ")}</div>
      </div>
      {told ? (
        <div className="po-told small">
          <span>{h.rented === 0 ? "Tyhjillään" : `Vuokra ${eurKk(h.rent_eur)}`}</span>
          {h.charge_eur != null && <span>Vastike {eurKk(h.charge_eur)}</span>}
          {h.gross_yield_pct != null && <span>Brutto {pct(h.gross_yield_pct)}</span>}
          {h.plan && <span className={h.plan === "myyn" ? "po-flag" : ""}>{HOLDING_PLAN_LABELS[h.plan]}</span>}
          <span className="muted">päivitetty {fmtDate(h.updated_at)}</span>
        </div>
      ) : <div className="muted small">Asiakas ei ole vielä kertonut vuokraa</div>}
    </li>
  );
}

/** Henkilön sivu › Yleiskuva: Oma salkku -pääsy ja asiakkaan itse antamat tiedot. */
export function ContactPortalBox({ contactId, name, email }: { contactId: number; name: string | null; email: string | null }) {
  const { toast, userName } = useStore();
  const { data, reload } = useApiData<PortalContactInfo>(`/portal/contact/${contactId}`);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  // Laatikko näytetään ostaneille ja niille, joilla pääsy jo on
  if (!data.deals && !data.status) return null;
  const run = async (path: string, msg: string) => {
    setBusy(true);
    try { await api.post(path, {}); toast(msg); reload(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const open = data.status && data.status !== "suljettu";
  return (
    <section className="sl-box po-box">
      <div className="section-head">
        <h3 className="section-title">Oma salkku</h3>
        <StatusPill s={data.status} />
      </div>
      {!data.status && (
        <p className="muted small po-lead">
          Asiakas näkisi asuntokauppa.comissa ostamansa asunnot, voisi kertoa vuokrat ja sijoitussuunnitelmansa ja näkisi hänelle sopivat kohteet.
          {data.has_email ? " Kirjautumislinkki lähetetään hänen sähköpostiinsa." : " Lisää ensin sähköpostiosoite."}
        </p>
      )}
      {data.status && (
        <div className="muted small po-meta">
          <span>Kutsuttu {fmtDate(data.invited_at)}{data.invited_by ? `, ${userName(data.invited_by)}` : ""}</span>
          {data.last_login_at && <span>Kirjautunut {data.login_count} kertaa, viimeksi {fmtDate(data.last_login_at)}</span>}
          {data.last_seen_at && data.last_seen_at !== data.last_login_at && <span>Käynyt viimeksi {fmtDate(data.last_seen_at)}</span>}
        </div>
      )}
      {data.holdings.length > 0 && (
        <>
          <div className="po-sum small">
            <span><strong>{data.summary.count}</strong> {data.summary.count === 1 ? "asunto" : "asuntoa"}</span>
            <span><strong>{fmtEur(data.summary.total_debt_free)}</strong> velattomina</span>
            {data.summary.rent_known > 0 && <span><strong>{eurKk(data.summary.rent_total)}</strong> vuokria ({data.summary.rent_known}/{data.summary.count})</span>}
            {data.summary.gross_yield_pct != null && <span>bruttotuotto <strong>{pct(data.summary.gross_yield_pct)}</strong></span>}
          </div>
          <ul className="po-holdings">{data.holdings.map((h) => <HoldingRow key={h.deal_id} h={h} />)}</ul>
        </>
      )}
      <div className="sl-actions">
        {!open && (
          <button className="btn btn-small btn-primary" disabled={busy || !data.has_email}
            onClick={() => run(`/portal/contact/${contactId}/invite`, data.status === "suljettu" ? "Pääsy avattu uudelleen" : "Kutsuttu Omaan salkkuun")}>
            {data.status === "suljettu" ? "Avaa pääsy uudelleen" : "Kutsu Omaan salkkuun"}
          </button>
        )}
        {open && <a className="btn btn-small" href={inviteMailto(email, data.portal_url, name)}>Lähetä kutsuviesti</a>}
        {open && (
          <button className="btn btn-small" disabled={busy}
            onClick={() => window.confirm("Suljetaanko asiakkaan pääsy Omaan salkkuun? Hän kirjautuu heti ulos.") && run(`/portal/contact/${contactId}/close`, "Pääsy suljettu")}>
            Sulje pääsy
          </button>
        )}
      </div>
    </section>
  );
}

/** Asiakkaat › Oma salkku: ketkä käyttävät, ketkä kannattaisi kutsua. */
export function PortalTab() {
  const { toast } = useStore();
  const { data, reload } = useApiData<{ rows: PortalOverviewRow[]; candidates: { contact_id: number; name: string | null; email: string; deals: number; last_purchase: string | null }[]; portal_url: string | null }>("/portal/overview");
  const [busy, setBusy] = useState<number | null>(null);
  if (!data) return <div className="muted">Ladataan…</div>;
  const invite = async (id: number) => {
    setBusy(id);
    try { await api.post(`/portal/contact/${id}/invite`, {}); toast("Kutsuttu Omaan salkkuun"); reload(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(null); }
  };
  const active = data.rows.filter((r) => r.status !== "suljettu");
  return (
    <div className="po-page">
      <section className="sl-box">
        <h3 className="section-title">Oma salkku asuntokauppa.comissa</h3>
        <p className="muted small po-lead">
          Kutsutut sijoittajat kirjautuvat sivustolla sähköpostilinkillä ({data.portal_url}). He näkevät omat asuntonsa, voivat kertoa vuokrat ja
          sijoitussuunnitelmansa ja näkevät heille sopivat kohteet. Kun asiakas kysyy kohteesta, siitä tulee sinulle liidi soitettavaksi.
          Hankintahinnat, muistiinpanot ja muut sisäiset tiedot eivät näy asiakkaalle.
        </p>
        {!active.length ? <div className="muted small">Ketään ei ole vielä kutsuttu.</div> : (
          <div className="po-table-wrap">
            <table className="po-table">
              <thead><tr><th>Asiakas</th><th>Tila</th><th>Asuntoja</th><th>Vuokratiedot</th><th>Kysyi 30 pv</th><th>Viimeksi</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.contact_id} className={r.status === "suljettu" ? "po-off" : ""}>
                    <td><Link to={`/henkilot/${r.contact_id}`} className="sl-link"><strong>{r.name || r.email}</strong></Link></td>
                    <td><StatusPill s={r.status} /></td>
                    <td>{r.deals}</td>
                    <td>{r.filled}/{r.deals}</td>
                    <td>{r.asks_30d || "–"}</td>
                    <td className="muted">{r.last_seen_at ? fmtDate(r.last_seen_at) : r.last_login_at ? fmtDate(r.last_login_at) : `kutsuttu ${fmtDate(r.invited_at)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="sl-box">
        <h3 className="section-title">Kutsuttavia ostajia ({data.candidates.length})</h3>
        <p className="muted small po-lead">Ostaneet, joilla on sähköpostiosoite ja joita ei ole vielä kutsuttu. Eniten ostaneet ensin.</p>
        {!data.candidates.length ? <EmptyState title="Ei kutsuttavia">Kaikki ostaneet on jo kutsuttu tai heiltä puuttuu sähköposti.</EmptyState> : (
          <ul className="po-cands">
            {data.candidates.map((x) => (
              <li key={x.contact_id}>
                <div>
                  <Link to={`/henkilot/${x.contact_id}`} className="sl-link"><strong>{x.name || x.email}</strong></Link>
                  <div className="muted small">{x.deals} {x.deals === 1 ? "asunto" : "asuntoa"}{x.last_purchase ? ` · viimeisin ${fmtDate(x.last_purchase)}` : ""}</div>
                </div>
                <button className="btn btn-small" disabled={busy === x.contact_id} onClick={() => invite(x.contact_id)}>Kutsu</button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
