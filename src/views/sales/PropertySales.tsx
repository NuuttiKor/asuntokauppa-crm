// Kohteen sivun myyntiosiot: näytöt kävijöineen, tarjoukset, kauppa ja hakutoiveisiin sopivat ostajat.
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Icon } from "../../components/icons";
import { fmtEur } from "../../components/ui";
import { bumpLeads, useApiData } from "../../leadsStore";
import { LIcon, fmtPhone } from "../leads/common";
import { LEAD_STAGE_LABELS, type LeadStage } from "../../../shared/leads";
import { OPEN_OFFER_STATUSES, type Attendee, type BuyerMatch, type Deal, type Offer, type Showing } from "../../../shared/sales";
import {
  AttendeeModal, DealModal, DealRow, InterestBadge, OfferModal, OfferRow, ShowingBadge, ShowingModal, fmtShowingDate, fmtTime, todayIso,
} from "./common";
import { OfferButton, PropertyPreviousBuyers } from "./Suggestions";
import type { Suggestion } from "../../../shared/suggestions";

export function ShowingCard({ s, onChange, showProperty }: { s: Showing; onChange: () => void; showProperty?: boolean }) {
  const { userName } = useStore();
  const [edit, setEdit] = useState(false);
  const [attendee, setAttendee] = useState<Attendee | "new" | null>(null);
  const counted = s.visitor_count ?? s.attendees.length;
  return (
    <div className={`sl-show ${s.status === "peruttu" ? "sl-show-cancelled" : ""}`}>
      <div className="sl-show-head">
        <div className="sl-show-date">
          <strong>{fmtShowingDate(s.date)}</strong>
          <span className="muted small">{fmtTime(s)}</span>
        </div>
        <div className="sl-show-title">
          {showProperty ? <Link to={`/kohteet/${s.property_id}`} className="sl-link">{s.property_title}</Link> : <span>{s.kind === "yksityisnaytto" ? "Yksityisnäyttö" : s.kind === "virtuaali" ? "Etänäyttö" : "Yleisesittely"}</span>}
          <span className="muted small">{s.host_id ? userName(s.host_id) : "Ei pitäjää"}{counted ? ` · ${counted} kävijää` : ""}</span>
        </div>
        <ShowingBadge s={s} />
        <button className="icon-btn" onClick={() => setEdit(true)} aria-label="Muokkaa näyttöä"><Icon name="calendar" size={14} /></button>
      </div>
      {s.notes && <div className="muted small sl-show-notes">{s.notes}</div>}
      {s.attendees.length > 0 && (
        <ul className="sl-attendees">
          {s.attendees.map((a) => (
            <li key={a.id}>
              <button className="sl-att" onClick={() => setAttendee(a)}>
                <span className="sl-att-name">{a.contact_name || a.name || "Kävijä"}</span>
                <InterestBadge interest={a.interest} />
                {a.marketing_ok ? <span className="sl-ok" title="Markkinointilupa">✉</span> : null}
                {a.feedback && <span className="sl-att-fb">{a.feedback}</span>}
              </button>
              {a.lead_id && <Link to={`/liidit/${a.lead_id}`} className="sl-link small">{a.lead_stage ? LEAD_STAGE_LABELS[a.lead_stage as LeadStage] : "Liidi"} →</Link>}
            </li>
          ))}
        </ul>
      )}
      {s.status !== "peruttu" && (
        <div className="sl-show-actions">
          <button className="btn btn-small" onClick={() => setAttendee("new")}><Icon name="plus" size={12} />Kävijä ja palaute</button>
          {s.status === "suunniteltu" && s.date <= todayIso() && (
            <button className="btn btn-small" onClick={async () => { await api.patch(`/sales/showings/${s.id}`, { status: "pidetty" }); onChange(); }}>Merkitse pidetyksi</button>
          )}
        </div>
      )}
      {edit && <ShowingModal showing={s} onClose={() => setEdit(false)} onSaved={onChange} />}
      {attendee && <AttendeeModal showing={s} attendee={attendee === "new" ? null : attendee} onClose={() => setAttendee(null)} onSaved={onChange} />}
    </div>
  );
}

export function PropertySales({ propertyId }: { propertyId: number }) {
  const { properties } = useStore();
  const p = properties.find((x) => x.id === propertyId);
  const shows = useApiData<Showing[]>(`/sales/showings?property_id=${propertyId}`);
  const offers = useApiData<Offer[]>(`/sales/offers?property_id=${propertyId}`);
  const deals = useApiData<Deal[]>(`/sales/deals?property_id=${propertyId}`);
  const [newShow, setNewShow] = useState(false);
  const [offer, setOffer] = useState<Offer | "new" | null>(null);
  const [deal, setDeal] = useState<Deal | "new" | null>(null);
  const [allShows, setAllShows] = useState(false);
  const reload = () => { shows.reload(); offers.reload(); deals.reload(); };

  const list = shows.data ?? [];
  const upcoming = list.filter((s) => s.date >= todayIso() && s.status === "suunniteltu").reverse();
  const past = list.filter((s) => !upcoming.includes(s));
  const shownPast = allShows ? past : past.slice(0, 3);
  const visitors = list.reduce((n, s) => n + (s.visitor_count ?? s.attendees.length), 0);
  const hot = list.flatMap((s) => s.attendees).filter((a) => a.interest === "kuuma" || a.interest === "kiinnostunut").length;
  const openOffers = (offers.data ?? []).filter((o) => OPEN_OFFER_STATUSES.includes(o.status));
  const best = (offers.data ?? []).filter((o) => o.status !== "peruttu").reduce<number | null>((m, o) => Math.max(m ?? 0, o.amount), null);
  const activeDeal = (deals.data ?? []).find((d) => d.status !== "peruttu");

  const afterOffer = (r: { offer: Offer | null; deal?: Deal | null }) => {
    reload();
    if (r.deal) setDeal(r.deal);
  };

  return (
    <>
      <section className="sl-box">
        <div className="section-head">
          <h3 className="section-title">Näytöt</h3>
          <button className="btn btn-small" onClick={() => setNewShow(true)}><Icon name="plus" size={12} />Näyttö</button>
        </div>
        <div className="sl-stats">
          <div><span className="sl-stat-num">{list.filter((s) => s.status === "pidetty").length}</span><span className="muted small">näyttöä pidetty</span></div>
          <div><span className="sl-stat-num">{visitors}</span><span className="muted small">kävijää</span></div>
          <div><span className="sl-stat-num">{hot}</span><span className="muted small">kiinnostunutta</span></div>
          <div><span className="sl-stat-num">{upcoming.length}</span><span className="muted small">tulossa</span></div>
        </div>
        {upcoming.map((s) => <ShowingCard key={s.id} s={s} onChange={reload} />)}
        {shownPast.map((s) => <ShowingCard key={s.id} s={s} onChange={reload} />)}
        {past.length > 3 && <button className="btn btn-small" onClick={() => setAllShows(!allShows)}>{allShows ? "Näytä vähemmän" : `Näytä kaikki ${past.length} aiempaa`}</button>}
        {!list.length && <div className="muted small">Ei vielä näyttöjä. Lisää näyttöaika, niin se näkyy myös markkinoinnin kalenterissa.</div>}
      </section>

      <section className="sl-box">
        <div className="section-head">
          <h3 className="section-title">Tarjoukset{openOffers.length ? ` · ${openOffers.length} avoinna` : ""}</h3>
          <button className="btn btn-small" onClick={() => setOffer("new")}><Icon name="plus" size={12} />Tarjous</button>
        </div>
        {(offers.data ?? []).length ? (
          <div className="sl-rows">{offers.data!.map((o) => <OfferRow key={o.id} o={o} onOpen={() => setOffer(o)} />)}</div>
        ) : <div className="muted small">Ei tarjouksia.</div>}
        {best != null && p?.price ? <div className="muted small">Paras tarjous {fmtEur(best)} ({(Math.round((best / p.price) * 1000) / 10).toLocaleString("fi-FI")} % pyyntihinnasta {fmtEur(p.price)}).</div> : null}
      </section>

      <section className="sl-box">
        <div className="section-head">
          <h3 className="section-title">Kauppa</h3>
          {!activeDeal && <button className="btn btn-small" onClick={() => setDeal("new")}><Icon name="plus" size={12} />Kirjaa kauppa</button>}
        </div>
        {(deals.data ?? []).length ? (
          <div className="sl-rows">{deals.data!.map((d) => <DealRow key={d.id} d={d} showProperty={false} onOpen={() => setDeal(d)} />)}</div>
        ) : (
          <div className="muted small">Kauppaa ei ole kirjattu. Kun tarjous hyväksytään, kauppa kirjataan sovituksi automaattisesti. Toteutuneen kaupan hinta, kauppapäivä ja palkkio näkyvät johdon tuloksessa.</div>
        )}
      </section>

      <PropertyPreviousBuyers propertyId={propertyId} />
      <BuyerMatches propertyId={propertyId} />

      {newShow && <ShowingModal propertyId={propertyId} onClose={() => setNewShow(false)} onSaved={reload} />}
      {offer && <OfferModal offer={offer === "new" ? null : offer} propertyId={propertyId} onClose={() => setOffer(null)} onSaved={afterOffer} />}
      {deal && <DealModal deal={deal === "new" ? null : deal} defaults={{ property_id: propertyId, listing_price: p?.price ?? null }} onClose={() => setDeal(null)} onSaved={reload} />}
    </>
  );
}

export function BuyerMatches({ propertyId }: { propertyId: number }) {
  const { toast } = useStore();
  const { data, reload } = useApiData<{ total_profiles: number; matches: BuyerMatch[] }>(`/sales/matches/property/${propertyId}`);
  const offered = useApiData<{ items: Suggestion[] }>(`/sales/suggestions/property/${propertyId}`);
  const offeredBy = new Map((offered.data?.items ?? []).map((s) => [s.contact_id, s]));
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [all, setAll] = useState(false);
  if (!data) return null;
  const m = data.matches;
  const ok = m.filter((x) => x.marketing_ok && x.email);
  const shown = all ? m : m.slice(0, 8);
  const toggle = (id: number) => { const s = new Set(sel); if (s.has(id)) s.delete(id); else s.add(id); setSel(s); };
  const copy = async () => {
    const text = ok.map((x) => x.email).join(", ");
    try { await navigator.clipboard.writeText(text); toast(`${ok.length} sähköpostiosoitetta kopioitu`); }
    catch { window.prompt("Kopioi osoitteet:", text); }
  };
  const addLeads = async () => {
    try {
      const r = await api.post<{ created: number }>(`/sales/matches/property/${propertyId}/leads`, { contact_ids: [...sel] });
      toast(r.created ? `${r.created} liidiä lisätty` : "Valituilla on jo liidi tähän kohteeseen");
      setSel(new Set()); bumpLeads(); reload();
    } catch (e) { toast((e as Error).message); }
  };
  const toList = async () => {
    try { await api.post("/marketing/email/queue", { property_id: propertyId, note: `${ok.length} hakutoiveisiin sopivaa ostajaa, joilla markkinointilupa` }); toast("Kohde ehdotettu sähköpostilistalle"); }
    catch (e) { toast((e as Error).message); }
  };
  return (
    <section className="sl-box">
      <div className="section-head">
        <h3 className="section-title">Sopivat ostajat</h3>
        <span className="muted small">{data.total_profiles} ostajalla hakutoiveet</span>
      </div>
      {m.length ? (
        <>
          <div className="sl-match-sum">
            <strong>{m.length}</strong> ostajan toiveisiin sopii, joista <strong>{ok.length}</strong> on antanut markkinointiluvan.
          </div>
          <div className="sl-actions">
            {ok.length > 0 && <button className="btn btn-small" onClick={copy}><LIcon name="mail" size={12} />Kopioi luvan antaneiden osoitteet</button>}
            {ok.length > 0 && <button className="btn btn-small" onClick={toList}><Icon name="megaphone" size={12} />Ehdota sähköpostilistalle</button>}
            {sel.size > 0 && <button className="btn btn-small btn-primary" onClick={addLeads}>Lisää {sel.size} liidiksi</button>}
          </div>
          <ul className="sl-matches">
            {shown.map((x) => (
              <li key={x.contact_id}>
                <label className="sl-match-check"><input type="checkbox" checked={sel.has(x.contact_id)} onChange={() => toggle(x.contact_id)} disabled={!!x.lead_id} aria-label="Valitse" /></label>
                <div className="sl-match-body">
                  <div className="sl-match-top">
                    <Link to={`/henkilot/${x.contact_id}`} className="sl-link"><strong>{x.name || x.email || fmtPhone(x.phone)}</strong></Link>
                    <span className={`sl-score ${x.score >= 85 ? "sl-score-hi" : ""}`}>{x.score} %</span>
                    {x.marketing_ok ? <span className="sl-ok-pill">Markkinointilupa</span> : <span className="sl-no-pill">Ei lupaa</span>}
                    {x.lead_id && <Link to={`/liidit/${x.lead_id}`} className="sl-link small">Liidi: {x.lead_stage ? LEAD_STAGE_LABELS[x.lead_stage as LeadStage] : ""}</Link>}
                  </div>
                  <div className="muted small">{x.reasons.join(" · ")}{x.misses.length ? <span className="sl-miss"> · {x.misses.join(" · ")}</span> : null}</div>
                </div>
                {x.phone && <a className="icon-btn" href={`tel:${x.phone}`} aria-label="Soita"><LIcon name="phone" size={14} /></a>}
                <OfferButton
                  target={{ property_id: propertyId, contact_id: x.contact_id, kind: "hakutoive", name: x.name, email: x.email, phone: x.phone, marketing_ok: x.marketing_ok, reasons: x.reasons }}
                  offered={offeredBy.get(x.contact_id)}
                  onDone={() => { reload(); offered.reload(); }}
                />
              </li>
            ))}
          </ul>
          {m.length > 8 && <button className="btn btn-small" onClick={() => setAll(!all)}>{all ? "Näytä vähemmän" : `Näytä kaikki ${m.length}`}</button>}
        </>
      ) : (
        <div className="muted small">
          {data.total_profiles ? "Kenenkään kirjatut hakutoiveet eivät vielä sovi tähän kohteeseen." : "Hakutoiveita ei ole vielä kirjattu. Lisää ne henkilön tai liidin sivulla, niin CRM ehdottaa sopivia ostajia uusille kohteille."}
        </div>
      )}
    </section>
  );
}
