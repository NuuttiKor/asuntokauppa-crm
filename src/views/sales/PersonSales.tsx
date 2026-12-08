// Henkilön ja liidin sivun myyntiosiot: hakutoiveet, sopivat kohteet sekä näytöt, tarjoukset ja kaupat.
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Icon } from "../../components/icons";
import { fmtDate, fmtEur } from "../../components/ui";
import { bumpLeads, useApiData } from "../../leadsStore";
import {
  FINANCING, FINANCING_LABELS, PROPERTY_TYPE_OPTIONS, TIMELINES, TIMELINE_LABELS,
  type BuyerProfile, type Deal, type MatchProperty, type MatchResult, type Offer, type Showing,
} from "../../../shared/sales";
import { DealModal, DealRow, Field, TagList, InterestBadge, OfferModal, OfferRow, fmtShowingDate, parseEur, useToastError } from "./common";

const fmtRange = (a: number | null, b: number | null, unit: string, f: (n: number) => string = String) =>
  a != null && b != null ? `${f(a)}–${f(b)} ${unit}` : a != null ? `vähintään ${f(a)} ${unit}` : b != null ? `enintään ${f(b)} ${unit}` : null;

export function profileSummary(p: BuyerProfile): string[] {
  return [
    p.areas.length ? p.areas.join(", ") : null,
    p.property_types.length ? p.property_types.join(", ") : null,
    fmtRange(p.rooms_min, p.rooms_max, "h"),
    fmtRange(p.size_min, p.size_max, "m²"),
    p.price_max != null || p.price_min != null ? fmtRange(p.price_min, p.price_max, "", (n) => fmtEur(n)) : null,
    p.timeline ? TIMELINE_LABELS[p.timeline] ?? p.timeline : null,
    p.financing && p.financing !== "ei_tiedossa" ? FINANCING_LABELS[p.financing] ?? p.financing : null,
  ].filter((x): x is string => !!x);
}

export function BuyerProfileBox({ contactId }: { contactId: number }) {
  const { userName } = useStore();
  const err = useToastError();
  const { data, setData, loading } = useApiData<BuyerProfile | null>(`/sales/profiles/${contactId}`);
  const [editing, setEditing] = useState(false);
  if (loading && data === null) return null;
  const save = async (body: Record<string, unknown>) => {
    try { setData(await api.patch<BuyerProfile>(`/sales/profiles/${contactId}`, body)); bumpLeads(); return true; }
    catch (e) { err(e); return false; }
  };
  return (
    <section className="sl-box">
      <div className="section-head">
        <h3 className="section-title">Hakutoiveet</h3>
        {data && !editing && <button className="btn btn-small" onClick={() => setEditing(true)}>Muokkaa</button>}
      </div>
      {editing || !data ? (
        editing ? <ProfileForm profile={data} onCancel={() => setEditing(false)} onSave={async (b) => { if (await save(b)) setEditing(false); }} />
          : <div className="sl-empty-cta"><span className="muted small">Mitä ostaja etsii? Kun alue, koko ja budjetti on kirjattu, CRM ehdottaa hänelle sopivia kohteita ja kertoo uusien kohteiden kohdalla, kenelle soittaa.</span>
              <button className="btn btn-small btn-primary" onClick={() => setEditing(true)}><Icon name="plus" size={12} />Kirjaa hakutoiveet</button></div>
      ) : (
        <>
          <div className={`sl-profile ${data.active ? "" : "sl-profile-off"}`}>
            {profileSummary(data).map((t) => <span key={t} className="chip">{t}</span>)}
            {!profileSummary(data).length && <span className="muted small">Ei rajauksia</span>}
          </div>
          {data.wishes && <p className="small sl-wishes">{data.wishes}</p>}
          <div className="muted small sl-profile-foot">
            <label className="check"><input type="checkbox" checked={!!data.active} onChange={(e) => save({ active: e.target.checked })} />Etsii aktiivisesti</label>
            <span>Päivitti {userName(data.updated_by)} {fmtDate(data.updated_at)}</span>
          </div>
        </>
      )}
    </section>
  );
}

function ProfileForm({ profile, onSave, onCancel }: { profile: BuyerProfile | null; onSave: (b: Record<string, unknown>) => void; onCancel: () => void }) {
  const [f, setF] = useState({
    areas: profile?.areas.join(", ") ?? "",
    property_types: profile?.property_types ?? [],
    rooms_min: profile?.rooms_min?.toString() ?? "",
    rooms_max: profile?.rooms_max?.toString() ?? "",
    size_min: profile?.size_min?.toString() ?? "",
    size_max: profile?.size_max?.toString() ?? "",
    price_min: profile?.price_min?.toString() ?? "",
    price_max: profile?.price_max?.toString() ?? "",
    timeline: profile?.timeline ?? "",
    financing: profile?.financing ?? "",
    wishes: profile?.wishes ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const toggleType = (t: string) => setF({ ...f, property_types: f.property_types.includes(t) ? f.property_types.filter((x) => x !== t) : [...f.property_types, t] });
  return (
    <form className="sl-profile-form" onSubmit={(e) => {
      e.preventDefault();
      onSave({ ...f, price_min: parseEur(f.price_min), price_max: parseEur(f.price_max), active: profile?.active ?? 1 });
    }}>
      <div className="sl-grid">
        <Field label="Alueet (pilkulla eroteltuna)" wide><input value={f.areas} onChange={set("areas")} placeholder="esim. Kallio, Vallila, 00500, Espoo" autoFocus /></Field>
        <div className="sl-field sl-field-wide"><span>Talotyyppi</span>
          <div className="sl-seg sl-seg-wrap">
            {PROPERTY_TYPE_OPTIONS.map((t) => (
              <button type="button" key={t} className={`sl-seg-btn ${f.property_types.includes(t) ? "sl-seg-on" : ""}`} onClick={() => toggleType(t)}>{t}</button>
            ))}
          </div>
        </div>
        <Field label="Huoneita vähintään"><input inputMode="numeric" value={f.rooms_min} onChange={set("rooms_min")} /></Field>
        <Field label="Huoneita enintään"><input inputMode="numeric" value={f.rooms_max} onChange={set("rooms_max")} /></Field>
        <Field label="Pinta-ala vähintään m²"><input inputMode="decimal" value={f.size_min} onChange={set("size_min")} /></Field>
        <Field label="Pinta-ala enintään m²"><input inputMode="decimal" value={f.size_max} onChange={set("size_max")} /></Field>
        <Field label="Hinta vähintään €"><input inputMode="numeric" value={f.price_min} onChange={set("price_min")} /></Field>
        <Field label="Budjetti enintään € (velaton)"><input inputMode="numeric" value={f.price_max} onChange={set("price_max")} placeholder="esim. 350 000" /></Field>
        <Field label="Aikataulu">
          <select value={f.timeline} onChange={set("timeline")}><option value="">–</option>{TIMELINES.map((t) => <option key={t} value={t}>{TIMELINE_LABELS[t]}</option>)}</select>
        </Field>
        <Field label="Rahoitus">
          <select value={f.financing} onChange={set("financing")}><option value="">–</option>{FINANCING.map((t) => <option key={t} value={t}>{FINANCING_LABELS[t]}</option>)}</select>
        </Field>
        <Field label="Muut toiveet" wide><textarea rows={2} value={f.wishes} onChange={set("wishes")} placeholder="Esim. parveke, sauna, hissi, lemmikit, koulu lähellä" /></Field>
      </div>
      <div className="sl-actions">
        <button type="button" className="btn btn-small" onClick={onCancel}>Peruuta</button>
        <button className="btn btn-small btn-primary">Tallenna hakutoiveet</button>
      </div>
    </form>
  );
}

type PropertyMatch = MatchResult & { property: MatchProperty & { status: string; image_url: string | null } };

export function MatchingProperties({ contactId }: { contactId: number }) {
  const { data } = useApiData<PropertyMatch[]>(`/sales/matches/contact/${contactId}`);
  if (!data || !data.length) return null;
  return (
    <section className="sl-box">
      <h3 className="section-title">Sopivat kohteet ({data.length})</h3>
      <ul className="sl-matches">
        {data.slice(0, 10).map((m) => (
          <li key={m.property.id}>
            {m.property.image_url ? <img src={m.property.image_url} alt="" className="sl-thumb-sm" loading="lazy" /> : <span className="sl-thumb-sm sl-thumb-ph"><Icon name="building" size={16} /></span>}
            <div className="sl-match-body">
              <div className="sl-match-top">
                <Link to={`/kohteet/${m.property.id}`} className="sl-link"><strong>{m.property.title}</strong></Link>
                <span className={`sl-score ${m.score >= 85 ? "sl-score-hi" : ""}`}>{m.score} %</span>
                {m.property.status === "tuleva" && <span className="sl-badge sl-show-suunniteltu">Tuleva</span>}
              </div>
              <div className="muted small">{m.reasons.join(" · ")}{m.misses.length ? <span className="sl-miss"> · {m.misses.join(" · ")}</span> : null}</div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Henkilön tai liidin näytöt, tarjoukset ja kaupat. */
export function PersonSales({ leadId, contactId, propertyId }: { leadId?: number | null; contactId?: number | null; propertyId?: number | null }) {
  const q = `lead_id=${leadId ?? 0}&contact_id=${contactId ?? 0}`;
  const shows = useApiData<Showing[]>(`/sales/showings?${q}`);
  const offers = useApiData<Offer[]>(`/sales/offers?${q}`);
  const deals = useApiData<Deal[]>(`/sales/deals?${q}`);
  const [offer, setOffer] = useState<Offer | "new" | null>(null);
  const [deal, setDeal] = useState<Deal | null>(null);
  const reload = () => { shows.reload(); offers.reload(); deals.reload(); };
  const mine = (s: Showing) => s.attendees.filter((a) => (leadId && a.lead_id === leadId) || (contactId && a.contact_id === contactId));
  const showList = (shows.data ?? []).filter((s) => mine(s).length);
  // Henkilön ostot: toteutuneet kaupat, joiden ostajissa hän on, käyttötarkoitukset ja kanssaostajat
  const bought = contactId ? (deals.data ?? []).filter((d) => d.status === "toteutunut" && d.buyers?.some((b) => b.id === contactId)) : [];
  const boughtTags = [...new Set(bought.flatMap((d) => d.tags ?? []))];
  const coBuyers = [...new Map(bought.flatMap((d) => d.buyers ?? []).filter((b) => b.id !== contactId).map((b) => [b.id, b])).values()];
  return (
    <section className="sl-box">
      <div className="section-head">
        <h3 className="section-title">Näytöt, tarjoukset ja kaupat</h3>
        {(propertyId || !leadId) && <button className="btn btn-small" onClick={() => setOffer("new")}><Icon name="plus" size={12} />Tarjous</button>}
      </div>
      {showList.length > 0 && (
        <ul className="sl-person-shows">
          {showList.map((s) => mine(s).map((a) => (
            <li key={a.id}>
              <span className="sl-person-date">{fmtShowingDate(s.date)}</span>
              {leadId ? <span>Näytöllä</span> : <Link to={`/kohteet/${s.property_id}`} className="sl-link">{s.property_title}</Link>}
              <InterestBadge interest={a.interest} />
              {a.feedback && <span className="muted small sl-att-fb">{a.feedback}</span>}
            </li>
          )))}
        </ul>
      )}
      {(offers.data ?? []).length > 0 && <div className="sl-rows">{offers.data!.map((o) => <OfferRow key={o.id} o={o} showProperty={!leadId} onOpen={() => setOffer(o)} />)}</div>}
      {bought.length > 0 && (
        <div className="sl-bought">
          <strong>Ostanut {bought.length === 1 ? "yhden asunnon" : `${bought.length} asuntoa`}</strong>
          <TagList tags={boughtTags} />
          {coBuyers.length > 0 && <span className="muted small">yhdessä: {coBuyers.map((b, i) => <span key={b.id}>{i > 0 && ", "}<Link to={`/henkilot/${b.id}`} className="sl-link">{b.name || b.email}</Link></span>)}</span>}
        </div>
      )}
      {(deals.data ?? []).length > 0 && <div className="sl-rows">{deals.data!.map((d) => <DealRow key={d.id} d={d} onOpen={() => setDeal(d)} />)}</div>}
      {!showList.length && !(offers.data ?? []).length && !(deals.data ?? []).length && (
        <div className="muted small">Ei vielä näyttökäyntejä tai tarjouksia. Kävijät kirjataan kohteen sivulla näytön kohdalla.</div>
      )}
      {offer && <OfferModal offer={offer === "new" ? null : offer} propertyId={offer === "new" ? propertyId : undefined} leadId={leadId} contactId={contactId}
        onClose={() => setOffer(null)} onSaved={(r) => { reload(); if (r.deal) setDeal(r.deal); }} />}
      {deal && <DealModal deal={deal.id ? deal : null} defaults={deal} onClose={() => setDeal(null)} onSaved={reload} />}
    </section>
  );
}
