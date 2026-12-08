// Hakuvahti ja suosikit: henkilön kortti, kohteen sivu ja Myynti › Hakuvahdit.
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { EmptyState, fmtDate, fmtEur } from "../../components/ui";
import { bumpLeads, useApiData } from "../../leadsStore";
import {
  ALERT_FREQUENCY_LABELS, ALERT_STATUS_LABELS, criteriaSummary,
  type AlertsOverview, type ContactAlerts, type PropertyAlerts, type PropertyPerson, type SavedSearch,
} from "../../../shared/alerts";
import "./alerts.css";

function StatusBadge({ s }: { s: SavedSearch["status"] }) {
  return <span className={`al-badge al-${s}`}>{ALERT_STATUS_LABELS[s]}</span>;
}

function Criteria({ a }: { a: SavedSearch }) {
  const parts = criteriaSummary(a);
  return (
    <div className="al-crit">
      {parts.length ? parts.map((t) => <span key={t} className="chip">{t}</span>) : <span className="muted small">Kaikki uudet kohteet</span>}
    </div>
  );
}

/** Kävijän kertomat lisätiedot (Myytävät kohteet -sivun hakuvahti) ja yhteydenoton tila. */
function AlertDetails({ a }: { a: SavedSearch }) {
  const facts = [a.purpose, a.timeline ? `Aikataulu: ${a.timeline.toLowerCase()}` : null, a.financing].filter(Boolean) as string[];
  if (!facts.length && !a.extras.length && !a.notes) return null;
  return (
    <div className="al-details">
      {facts.length > 0 && <div className="small">{facts.join(" · ")}</div>}
      {a.extras.length > 0 && <div className="al-crit">{a.extras.map((x) => <span key={x} className="chip al-extra">{x}</span>)}</div>}
      {a.notes && <blockquote className="al-notes">{a.notes}</blockquote>}
    </div>
  );
}

function ModeLine({ a }: { a: SavedSearch }) {
  if (a.auto_email) return <span className="muted small">{ALERT_FREQUENCY_LABELS[a.frequency]}</span>;
  const waiting = a.status === "voimassa" && a.lead_stage === "uusi";
  return (
    <>
      <span className={`al-mode ${waiting ? "al-mode-wait" : ""}`}>{waiting ? "Odottaa yhteydenottoa" : "Henkilökohtainen yhteydenotto"}</span>
      {a.lead_id && <Link to={`/liidit/${a.lead_id}`} className="sl-ok-pill">Liidi</Link>}
    </>
  );
}

function AlertActions({ a, onDone }: { a: SavedSearch; onDone: () => void }) {
  const { toast } = useStore();
  const [busy, setBusy] = useState(false);
  const set = async (status: string, msg: string) => {
    setBusy(true);
    try { await api.patch(`/alerts/${a.id}`, { status }); toast(msg); onDone(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  if (a.status === "peruttu") return null;
  return (
    <div className="sl-actions">
      {a.status === "voimassa" && <button className="btn btn-small" disabled={busy} onClick={() => set("tauolla", "Hakuvahti tauolla")}>Tauolle</button>}
      {a.status === "tauolla" && <button className="btn btn-small" disabled={busy} onClick={() => set("voimassa", "Hakuvahti käynnissä")}>Jatka</button>}
      <button className="btn btn-small" disabled={busy}
        onClick={() => window.confirm(a.auto_email ? "Perutaanko hakuvahti? Asiakas ei saa enää viestejä tästä hausta." : "Perutaanko hakuvahti? Henkilö ei enää näy tämän haun sopivissa ostajissa.") && set("peruttu", "Hakuvahti peruttu")}>Peru</button>
    </div>
  );
}

/** Henkilön kortti: hänen hakuvahtinsa ja suosikkinsa. */
export function ContactAlertsBox({ contactId }: { contactId: number }) {
  const { data, reload } = useApiData<ContactAlerts>(`/alerts/contact/${contactId}`);
  if (!data || (!data.alerts.length && !data.favorites.length)) return null;
  return (
    <section className="sl-box">
      <h3 className="section-title">Hakuvahdit ja suosikit sivustolla</h3>
      {data.alerts.map((a) => (
        <div key={a.id} className={`al-row ${a.status === "peruttu" ? "al-off" : ""}`}>
          <div className="al-row-top">
            <strong>Hakuvahti</strong>
            <StatusBadge s={a.status} />
            <ModeLine a={a} />
          </div>
          <Criteria a={a} />
          <AlertDetails a={a} />
          <div className="muted small al-meta">
            <span>Jätetty {fmtDate(a.created_at)}</span>
            {a.sent_count > 0 && <span>{a.sent_count} kohdetta lähetetty, {a.click_count} avattu</span>}
            {a.last_sent_at && <span>viimeksi {fmtDate(a.last_sent_at)}</span>}
            {a.newsletter ? <span>Antoi luvan uutiskirjeeseen</span> : null}
          </div>
          <AlertActions a={a} onDone={reload} />
        </div>
      ))}
      {data.favorites.length > 0 && (
        <div>
          <div className="sl-subhead"><span className="al-heart">♥</span> Suosikit ({data.favorites.length})</div>
          <ul className="al-favs">
            {data.favorites.map((f) => (
              <li key={f.property_id}>
                {f.image_url ? <img src={f.image_url} alt="" className="sl-thumb-sm" loading="lazy" /> : <span className="sl-thumb-sm sl-thumb-ph" />}
                <div>
                  <Link to={`/kohteet/${f.property_id}`} className="sl-link"><strong>{f.title}</strong></Link>
                  <div className="muted small">{f.price ? `${fmtEur(f.price)} · ` : ""}tallennettu {fmtDate(f.created_at)}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function PeopleList({ people, propertyId, reason, empty, onDone }: {
  people: PropertyPerson[]; propertyId: number; reason: "suosikki" | "klikki" | "hakuvahti"; empty: string; onDone: () => void;
}) {
  const { toast } = useStore();
  const noLead = people.filter((p) => !p.lead_id);
  const [busy, setBusy] = useState(false);
  if (!people.length) return <div className="muted small">{empty}</div>;
  const add = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ created: number }>(`/alerts/property/${propertyId}/leads`, { contact_ids: noLead.map((p) => p.contact_id), reason });
      toast(r.created ? `${r.created} liidiä lisätty` : "Kaikki olivat jo liidejä");
      bumpLeads(); onDone();
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <>
      <ul className="al-people">
        {people.slice(0, 20).map((p) => (
          <li key={p.contact_id}>
            <Link to={`/henkilot/${p.contact_id}`} className="sl-link"><strong>{p.name || p.email || "Nimetön"}</strong></Link>
            {p.phone && <a href={`tel:${p.phone}`} className="sl-link small">{p.phone}</a>}
            <span className="muted small">{fmtDate(p.at)}</span>
            {p.lead_id ? <Link to={`/liidit/${p.lead_id}`} className="sl-ok-pill">Liidi</Link> : <span className="sl-no-pill">Ei liidiä</span>}
          </li>
        ))}
      </ul>
      {people.length > 20 && <div className="muted small">+ {people.length - 20} muuta</div>}
      {noLead.length > 0 && (
        <div className="sl-actions">
          <button className="btn btn-small btn-primary" disabled={busy} onClick={add}>Lisää {noLead.length} liidiksi</button>
        </div>
      )}
    </>
  );
}

/** Kohteen sivu: suosikiksi tallentaneet, hakuvahtiviestit ja hakuvahdit, joihin kohde sopii. */
export function PropertyAlertsBox({ propertyId }: { propertyId: number }) {
  const { data, reload } = useApiData<PropertyAlerts>(`/alerts/property/${propertyId}`);
  if (!data) return null;
  const anon = Math.max(0, data.favorites_total - data.favoriters.length);
  return (
    <section className="sl-box">
      <div className="section-head">
        <h3 className="section-title">Suosikit ja hakuvahdit</h3>
      </div>
      <div className="al-kpis">
        <div><span className="sl-num">{data.favorites_total}</span><span className="muted small">suosikkina</span></div>
        <div><span className="sl-num">{data.matching}</span><span className="muted small">hakuvahtia sopii</span></div>
        <div><span className="sl-num">{data.sent}</span><span className="muted small">lähetetty hakuvahdilla</span></div>
        <div><span className="sl-num">{data.clicked.length}</span><span className="muted small">avasi viestistä</span></div>
      </div>
      <div>
        <div className="sl-subhead"><span className="al-heart">♥</span> Tallensivat suosikiksi{anon > 0 ? <span className="muted">(lisäksi {anon} tunnistamatonta kävijää)</span> : null}</div>
        <PeopleList people={data.favoriters} propertyId={propertyId} reason="suosikki" onDone={reload}
          empty={data.favorites_total ? "Kävijöitä ei ole vielä tunnistettu." : "Kukaan ei ole vielä tallentanut kohdetta suosikiksi."} />
      </div>
      {data.clicked.length > 0 && (
        <div>
          <div className="sl-subhead">Avasivat kohteen hakuvahtiviestistä</div>
          <PeopleList people={data.clicked} propertyId={propertyId} reason="klikki" onDone={reload} empty="" />
        </div>
      )}
      <div>
        <div className="sl-subhead">Hakuvahdit, joihin kohde sopii</div>
        <PeopleList people={data.matching_people} propertyId={propertyId} reason="hakuvahti" onDone={reload}
          empty="Yksikään voimassa oleva hakuvahti ei vastaa tätä kohdetta." />
        {data.matching > 0 && <p className="muted small al-hint">He ovat pyytäneet henkilökohtaista yhteydenottoa, kun heidän toiveitaan vastaava kohde tulee myyntiin. Soita ja tarjoa kohdetta.</p>}
      </div>
    </section>
  );
}

/** Myynti › Hakuvahdit */
export function AlertsTab() {
  const { data, reload } = useApiData<AlertsOverview>("/alerts/overview");
  const [show, setShow] = useState<"kaikki" | SavedSearch["status"]>("kaikki");
  if (!data) return <div className="sl-pad muted">Ladataan…</div>;
  const list = data.alerts.filter((a) => show === "kaikki" || a.status === show);
  return (
    <>
      <div className="sl-box al-overview">
        <div className="al-kpis">
          <div><span className="sl-num">{data.counts.voimassa}</span><span className="muted small">voimassa</span></div>
          <div className={data.awaiting_contact ? "al-kpi-warn" : ""}><span className="sl-num">{data.awaiting_contact}</span><span className="muted small">odottaa yhteydenottoa</span></div>
          {data.counts.vahvistamatta > 0 && <div><span className="sl-num">{data.counts.vahvistamatta}</span><span className="muted small">odottaa vahvistusta</span></div>}
          <div><span className="sl-num">{data.sent_30d}</span><span className="muted small">kohdetta lähetetty 30 pv</span></div>
          <div><span className="sl-num">{data.clicks_30d}</span><span className="muted small">avausta 30 pv</span></div>
          <div><span className="sl-num">{data.favorites_30d}</span><span className="muted small">uutta suosikkia 30 pv</span></div>
        </div>
        <p className="muted small al-hint">
          Kävijät jättävät hakuvahdin asuntokauppa.comin Myytävät kohteet -sivulla: toiveet, hintahaitarin ja omat huomionsa. Jokaisesta
          tulee liidi, ja toiveet kirjataan henkilön hakutoiveiksi. Kun sopiva kohde tulee myyntiin, henkilö näkyy kohteen sivulla ja
          ostajaehdotuksissa, ja hänelle tarjotaan kohdetta henkilökohtaisesti.
        </p>
      </div>
      {data.top_favorites.length > 0 && (
        <div className="sl-box">
          <h3 className="section-title">Suosituimmat kohteet suosikeissa</h3>
          <ul className="al-top">
            {data.top_favorites.map((t) => (
              <li key={t.property_id}><Link to={`/kohteet/${t.property_id}`} className="sl-link">{t.title}</Link><span className="al-heart">♥ {t.count}</span></li>
            ))}
          </ul>
        </div>
      )}
      <div className="sl-toolbar">
        <div className="sl-seg">
          {(["kaikki", "voimassa", "vahvistamatta", "tauolla", "peruttu"] as const).map((s) => (
            <button key={s} className={`sl-seg-btn ${show === s ? "sl-seg-on" : ""}`} onClick={() => setShow(s)}>
              {s === "kaikki" ? "Kaikki" : ALERT_STATUS_LABELS[s]}
            </button>
          ))}
        </div>
      </div>
      {!list.length ? (
        <EmptyState title="Ei hakuvahteja">Kun ensimmäinen kävijä tilaa hakuvahdin sivustolta, se näkyy tässä.</EmptyState>
      ) : (
        <div className="sl-group"><div className="sl-group-body">
          {list.map((a) => (
            <div key={a.id} className={`al-row sl-box ${a.status === "peruttu" ? "al-off" : ""}`}>
              <div className="al-row-top">
                <Link to={`/henkilot/${a.contact_id}`} className="sl-link"><strong>{a.name || a.email}</strong></Link>
                <StatusBadge s={a.status} />
                <ModeLine a={a} />
              </div>
              <Criteria a={a} />
              <AlertDetails a={a} />
              <div className="muted small al-meta">
                <span>Jätetty {fmtDate(a.created_at)}</span>
                {a.auto_email ? <span>{a.sent_count} lähetetty, {a.click_count} avattu</span> : null}
              </div>
              <AlertActions a={a} onDone={reload} />
            </div>
          ))}
        </div></div>
      )}
    </>
  );
}
