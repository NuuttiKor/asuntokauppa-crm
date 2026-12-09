// Ostajaehdotukset ja muistutukset:
// - "Tarjoa henkilökohtaisesti" -ikkuna (sähköposti, tekstiviesti, puhelu tai pelkkä liidi), kirjaus tekijän nimellä
// - Kohteen sivulla: aiemmat ostajat, jotka ostivat vastaavan asunnon
// - Etusivulla ja Myynti › Muistutukset: tarjottavat uudet kohteet ja liidit, joihin ei ole oltu yhteydessä
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Icon } from "../../components/icons";
import { Modal, fmtDate, fmtEur } from "../../components/ui";
import { bumpLeads, useApiData } from "../../leadsStore";
import { LIcon, fmtPhone } from "../leads/common";
import { LEAD_STAGE_LABELS, type LeadStage } from "../../../shared/leads";
import {
  SUGGESTION_KIND_LABELS, offerMessage,
  type Followup, type OfferChannel, type PropertySuggestionGroup, type RemindersData, type Suggestion, type SuggestionKind,
} from "../../../shared/suggestions";
import { Field, TagList, todayIso, useToastError } from "./common";
import "./suggestions.css";

const personName = (x: { name: string | null; email: string | null; phone: string | null }) => x.name || x.email || fmtPhone(x.phone) || "Nimetön";
const addDaysIso = (n: number) => { const d = new Date(todayIso() + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

// ---------------------------------------------------------------------------
// Tarjoa henkilökohtaisesti
// ---------------------------------------------------------------------------

export interface OfferTarget {
  property_id: number;
  contact_id: number;
  kind: SuggestionKind;
  name: string | null;
  email: string | null;
  phone: string | null;
  marketing_ok: number;
  reasons?: string[];
  purchase?: Suggestion["purchase"];
}

export function OfferModal({ target, onClose, onDone }: { target: OfferTarget; onClose: () => void; onDone: () => void }) {
  const { me, properties, toast } = useStore();
  const err = useToastError();
  const p = properties.find((x) => x.id === target.property_id);
  const title = p?.title ?? "kohde";
  const purchaseTitle = target.purchase?.summary.split(" · ")[0] ?? null;
  const firstName = target.name ? target.name.trim().split(/\s+/)[0] : null;
  const base = { firstName, senderName: me?.name ?? "", title, price: p?.price ?? p?.sale_price ?? null, url: p?.site_url ?? null, kind: target.kind, purchaseTitle };
  const email = offerMessage(base);
  const [tab, setTab] = useState<OfferChannel>(target.email ? "sahkoposti" : target.phone ? "tekstiviesti" : "puhelu");
  const [subject, setSubject] = useState(email.subject);
  const [mailBody, setMailBody] = useState(email.body);
  const [sms, setSms] = useState(offerMessage({ ...base, sms: true }).body);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const record = async (channel: OfferChannel) => {
    setBusy(true);
    try {
      await api.post("/sales/suggestions/offer", { property_id: target.property_id, contact_id: target.contact_id, kind: target.kind, channel, note: note || null });
      toast(channel === "liidi" ? "Lisätty liidiksi" : `Kirjattu: tarjosit kohteen henkilölle ${personName(target)}`);
      bumpLeads();
      onDone();
      onClose();
    } catch (e) { err(e); setBusy(false); }
  };
  // Viestisovellus avataan heti (selain sallii sen vain suoraan napin painalluksesta), kirjaus perään.
  const openAndRecord = (href: string, channel: OfferChannel) => { window.location.href = href; void record(channel); };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast("Viesti kopioitu"); } catch { window.prompt("Kopioi viesti:", text); }
  };
  const mailto = `mailto:${target.email ?? ""}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(mailBody)}`;
  const smsHref = `sms:${target.phone ?? ""}?&body=${encodeURIComponent(sms)}`;

  return (
    <Modal title={`Tarjoa: ${title}`} onClose={onClose}>
      <div className="sg-modal">
        <div className="sg-who">
          <div>
            <strong>{personName(target)}</strong>
            <span className={`sg-kind sg-kind-${target.kind}`}>{SUGGESTION_KIND_LABELS[target.kind]}</span>
          </div>
          {target.purchase && <div className="small">Osti {target.purchase.ago}: {target.purchase.summary}</div>}
          {target.reasons?.length ? <div className="muted small">{target.reasons.join(" · ")}</div> : null}
          {!target.marketing_ok && <p className="sl-note sl-note-warn small">Ei markkinointilupaa. Tarjoa henkilökohtaisesti, älä lisää sähköpostilistalle.</p>}
        </div>

        <div className="sl-seg sl-seg-wide" role="tablist">
          {(["sahkoposti", "tekstiviesti", "puhelu"] as const).map((k) => (
            <button key={k} type="button" className={`sl-seg-btn ${tab === k ? "sl-seg-on" : ""}`} onClick={() => setTab(k)}>
              {k === "sahkoposti" ? "Sähköposti" : k === "tekstiviesti" ? "Tekstiviesti" : "Puhelu"}
            </button>
          ))}
        </div>

        {tab === "sahkoposti" && (
          target.email ? (
            <>
              <Field label="Aihe"><input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
              <Field label={`Viesti osoitteeseen ${target.email}`}><textarea rows={9} value={mailBody} onChange={(e) => setMailBody(e.target.value)} /></Field>
              <div className="sl-actions">
                <button className="btn btn-primary" disabled={busy} onClick={() => openAndRecord(mailto, "sahkoposti")}><LIcon name="mail" size={14} />Avaa sähköpostissa ja kirjaa</button>
                <button className="btn" onClick={() => copy(`${subject}\n\n${mailBody}`)}>Kopioi</button>
                <button className="btn" disabled={busy} onClick={() => record("sahkoposti")}>Lähetin jo, kirjaa</button>
              </div>
            </>
          ) : <div className="muted small">Henkilöllä ei ole sähköpostiosoitetta.</div>
        )}
        {tab === "tekstiviesti" && (
          target.phone ? (
            <>
              <Field label={`Tekstiviesti numeroon ${fmtPhone(target.phone)}`}><textarea rows={5} value={sms} onChange={(e) => setSms(e.target.value)} /></Field>
              <div className="sl-actions">
                <button className="btn btn-primary" disabled={busy} onClick={() => openAndRecord(smsHref, "tekstiviesti")}><LIcon name="phone" size={14} />Avaa viestisovellus ja kirjaa</button>
                <button className="btn" onClick={() => copy(sms)}>Kopioi</button>
                <button className="btn" disabled={busy} onClick={() => record("tekstiviesti")}>Lähetin jo, kirjaa</button>
              </div>
            </>
          ) : <div className="muted small">Henkilöllä ei ole puhelinnumeroa.</div>
        )}
        {tab === "puhelu" && (
          <>
            {target.phone ? <a className="btn btn-primary sg-call" href={`tel:${target.phone}`}><LIcon name="phone" size={14} />Soita {fmtPhone(target.phone)}</a> : <div className="muted small">Henkilöllä ei ole puhelinnumeroa.</div>}
            <Field label="Muistiinpano puhelusta (vapaaehtoinen)"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Esim. kiinnostunut, tulee yleisesittelyyn" /></Field>
            <div className="sl-actions"><button className="btn" disabled={busy} onClick={() => record("puhelu")}>Kirjaa tarjotuksi puhelimessa</button></div>
          </>
        )}
        <div className="sg-foot">
          <span className="muted small">Kirjaus tallentuu nimelläsi. Henkilöstä tulee liidi kohteeseen, ja CRM muistuttaa kysymään kiinnostusta kahden päivän päästä.</span>
          <button className="btn btn-small" disabled={busy} onClick={() => record("liidi")}>Lisää vain liidiksi</button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Ehdotusrivi
// ---------------------------------------------------------------------------

export function SuggestionItem({ s, onChange, showProperty }: { s: Suggestion; onChange: () => void; showProperty?: boolean }) {
  const { userName, toast } = useStore();
  const err = useToastError();
  const [offer, setOffer] = useState(false);
  const dismiss = async () => {
    try { await api.post(`/sales/suggestions/${s.id}/dismiss`, {}); toast("Ehdotus ohitettu"); onChange(); } catch (e) { err(e); }
  };
  const restore = async () => {
    try { await api.post(`/sales/suggestions/${s.id}/restore`, {}); onChange(); } catch (e) { err(e); }
  };
  return (
    <li className={`sg-item ${s.status !== "uusi" ? "sg-done" : ""}`}>
      <div className="sg-body">
        <div className="sg-top">
          <Link to={`/henkilot/${s.contact_id}`} className="sl-link"><strong>{personName(s)}</strong></Link>
          <span className={`sg-kind sg-kind-${s.kind}`}>{SUGGESTION_KIND_LABELS[s.kind]}{s.also_profile ? " + hakutoive" : ""}</span>
          <span className={`sl-score ${s.score >= 85 ? "sl-score-hi" : ""}`}>{s.score} %</span>
          {!s.marketing_ok && <span className="sl-no-pill">Ei lupaa</span>}
        </div>
        {showProperty && <Link to={`/kohteet/${s.property_id}`} className="sl-link small">{s.property_title}</Link>}
        {s.purchase && (
          <div className="small sg-purchase">Osti {s.purchase.ago}: {s.purchase.summary} {s.purchase.tags.length ? <TagList tags={s.purchase.tags} /> : null}</div>
        )}
        <div className="muted small">{s.reasons.filter((r) => !s.purchase || !r.startsWith("Osti ")).join(" · ")}</div>
        {s.status === "tarjottu" && (
          <div className="small sg-status">
            Tarjottu {s.handled_at ? fmtDate(s.handled_at) : ""} {s.handled_by ? `(${userName(s.handled_by)})` : ""}
            {s.lead_id && <> · <Link to={`/liidit/${s.lead_id}`} className="sl-link">Liidi →</Link></>}
          </div>
        )}
        {s.status === "ohitettu" && <div className="small muted">Ohitettu {s.handled_by ? `(${userName(s.handled_by)})` : ""} · <button className="link-btn" onClick={restore}>Palauta</button></div>}
      </div>
      {s.status === "uusi" && (
        <div className="sg-btns">
          {s.phone && <a className="icon-btn" href={`tel:${s.phone}`} aria-label="Soita"><LIcon name="phone" size={14} /></a>}
          <button className="btn btn-small btn-primary" onClick={() => setOffer(true)}>Tarjoa</button>
          <button className="btn btn-small" onClick={dismiss} title="Ei tarjota tälle henkilölle">Ohita</button>
        </div>
      )}
      {offer && <OfferModal target={{ ...s }} onClose={() => setOffer(false)} onDone={onChange} />}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Kohteen sivu: aiemmat ostajat
// ---------------------------------------------------------------------------

export function PropertyPreviousBuyers({ propertyId }: { propertyId: number }) {
  const { data, reload } = useApiData<{ active: boolean; items: Suggestion[] }>(`/sales/suggestions/property/${propertyId}`);
  const [showDone, setShowDone] = useState(false);
  if (!data) return null;
  const prev = data.items.filter((s) => s.kind === "aiempi_ostaja");
  const open = prev.filter((s) => s.status === "uusi");
  const done = prev.filter((s) => s.status !== "uusi");
  return (
    <section className="sl-box" id="aiemmat-ostajat">
      <div className="section-head">
        <h3 className="section-title">Aiemmat ostajat{open.length ? ` · ${open.length} tarjottavaa` : ""}</h3>
      </div>
      {!data.active && !prev.length ? (
        <div className="muted small">Ehdotukset lasketaan tuleville ja markkinoinnissa oleville kohteille.</div>
      ) : prev.length ? (
        <>
          {open.length > 0 && <div className="muted small">Nämä henkilöt ovat ostaneet meiltä vastaavan asunnon. Tarjoa kohdetta heille henkilökohtaisesti ennen julkista markkinointia.</div>}
          <ul className="sg-list">{open.map((s) => <SuggestionItem key={s.id} s={s} onChange={reload} />)}</ul>
          {done.length > 0 && (
            <>
              <button className="btn btn-small" onClick={() => setShowDone(!showDone)}>{showDone ? "Piilota käsitellyt" : `Näytä käsitellyt (${done.length})`}</button>
              {showDone && <ul className="sg-list">{done.map((s) => <SuggestionItem key={s.id} s={s} onChange={reload} />)}</ul>}
            </>
          )}
        </>
      ) : (
        <div className="muted small">Kukaan aiemmista ostajista ei ole ostanut vastaavaa asuntoa (talotyyppi, alue, huoneet, koko ja hinta). Kun kauppoja kirjataan ostajineen, ehdotuksia alkaa tulla.</div>
      )}
    </section>
  );
}

/** Pieni "Tarjoa"-nappi hakutoiveisiin sopivien listaan (BuyerMatches). */
export function OfferButton({ target, offered, onDone }: { target: OfferTarget; offered?: Suggestion | null; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  if (offered?.status === "tarjottu") return <span className="sg-offered small" title={offered.handled_at ? `Tarjottu ${fmtDate(offered.handled_at)}` : undefined}>Tarjottu ✓</span>;
  return (
    <>
      <button className="btn btn-small btn-primary" onClick={() => setOpen(true)}>Tarjoa</button>
      {open && <OfferModal target={target} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Muistutukset
// ---------------------------------------------------------------------------

const REASON_TEXT = (f: Followup) =>
  f.reason === "myohassa" ? `Sovittu ${fmtDate(f.next_action_date)}, myöhässä`
    : f.reason === "tanaan" ? "Sovittu tälle päivälle"
      : f.days >= 30 ? `Ei yhteyttä yli kuukauteen` : `Ei yhteyttä ${f.days} päivään`;

function ContactedModal({ f, onClose, onDone }: { f: Followup; onClose: () => void; onDone: () => void }) {
  const { toast } = useStore();
  const err = useToastError();
  const [how, setHow] = useState("puhelu");
  const [note, setNote] = useState("");
  const [next, setNext] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/sales/followups/${f.lead_id}/contacted`, { how, note: note || null, next_date: next || null, next_action: nextAction || null });
      toast("Yhteydenotto kirjattu"); bumpLeads(); onDone(); onClose();
    } catch (e) { err(e); setBusy(false); }
  };
  const HOWS: [string, string][] = [["puhelu", "Soitin"], ["viesti", "Lähetin viestin"], ["tapaaminen", "Tapasin"], ["ei_vastannut", "Ei vastannut"]];
  return (
    <Modal title={`Kirjaa yhteydenotto: ${personName(f)}`} onClose={onClose}>
      <div className="sg-modal">
        <div className="sl-seg">
          {HOWS.map(([k, l]) => <button key={k} type="button" className={`sl-seg-btn ${how === k ? "sl-seg-on" : ""}`} onClick={() => setHow(k)}>{l}</button>)}
        </div>
        <Field label="Mitä sovittiin (vapaaehtoinen)"><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Esim. tulee näyttöön lauantaina" /></Field>
        <div className="sl-grid">
          <Field label="Seuraava toimenpide"><input value={nextAction} onChange={(e) => setNextAction(e.target.value)} placeholder={how === "ei_vastannut" ? "Soita uudelleen" : "Esim. soita näytön jälkeen"} /></Field>
          <Field label="Milloin">
            <input type="date" value={next} min={todayIso()} onChange={(e) => setNext(e.target.value)} />
          </Field>
        </div>
        <div className="sl-seg">
          {[[1, "Huomenna"], [3, "3 pv"], [7, "Viikon päästä"]].map(([n, l]) => (
            <button key={n} type="button" className={`sl-seg-btn ${next === addDaysIso(Number(n)) ? "sl-seg-on" : ""}`} onClick={() => setNext(addDaysIso(Number(n)))}>{l}</button>
          ))}
        </div>
        <div className="sl-actions"><button className="btn btn-primary" disabled={busy} onClick={save}>Tallenna</button></div>
        {how === "ei_vastannut" && !next && <div className="muted small">CRM muistuttaa soittamaan uudelleen huomenna.</div>}
      </div>
    </Modal>
  );
}

function FollowupItem({ f, onChange, showOwner }: { f: Followup; onChange: () => void; showOwner?: boolean }) {
  const { userName, toast } = useStore();
  const err = useToastError();
  const [open, setOpen] = useState(false);
  const snooze = async (days: number) => {
    try { await api.patch(`/leads/${f.lead_id}`, { next_action_date: addDaysIso(days) }); toast(`Muistutus siirretty: ${fmtDate(addDaysIso(days))}`); bumpLeads(); onChange(); }
    catch (e) { err(e); }
  };
  return (
    <li className="sg-item">
      <div className="sg-body">
        <div className="sg-top">
          <Link to={`/liidit/${f.lead_id}`} className="sl-link"><strong>{personName(f)}</strong></Link>
          <span className={`sg-due sg-due-${f.reason}`}>{REASON_TEXT(f)}</span>
        </div>
        <div className="muted small">
          {f.property_title ?? "Ei kohdetta"} · {LEAD_STAGE_LABELS[f.stage as LeadStage] ?? f.stage}
          {f.next_action ? ` · ${f.next_action}` : ""}
          {showOwner ? ` · ${f.owner_id ? userName(f.owner_id) : "Ei vastuuhenkilöä"}` : ""}
        </div>
      </div>
      <div className="sg-btns">
        {f.phone && <a className="icon-btn" href={`tel:${f.phone}`} aria-label="Soita"><LIcon name="phone" size={14} /></a>}
        {f.email && <a className="icon-btn" href={`mailto:${f.email}`} aria-label="Sähköposti"><LIcon name="mail" size={14} /></a>}
        <button className="btn btn-small btn-primary" onClick={() => setOpen(true)}>Kirjaa</button>
        <button className="btn btn-small" onClick={() => snooze(1)} title="Muistuta huomenna">Huomenna</button>
      </div>
      {open && <ContactedModal f={f} onClose={() => setOpen(false)} onDone={onChange} />}
    </li>
  );
}

function GroupCard({ g, onChange, defaultOpen, limit }: { g: PropertySuggestionGroup; onChange: () => void; defaultOpen?: boolean; limit?: number }) {
  const { userName } = useStore();
  const [open, setOpen] = useState(!!defaultOpen);
  const [all, setAll] = useState(false);
  const items = all || !limit ? g.items : g.items.slice(0, limit);
  const parts = [g.previous ? `${g.previous} aiempaa ostajaa` : null, g.profile ? `${g.profile} hakutoiveisiin sopivaa` : null].filter(Boolean).join(" · ");
  return (
    <div className="sg-group">
      <button className="sg-group-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {g.image_url ? <img src={g.image_url} alt="" className="sg-thumb" loading="lazy" /> : <span className="sg-thumb sg-thumb-empty"><Icon name="building" size={16} /></span>}
        <span className="sg-group-title">
          <strong>{g.title}</strong>
          <span className="muted small">{parts}{g.price ? ` · ${fmtEur(g.price)}` : ""}{g.status === "tuleva" ? " · Tulossa" : ""}{g.owner_id ? "" : " · Ei vastuuhenkilöä"}</span>
          {g.owner_id ? <span className="muted small">Vastuuhenkilö {userName(g.owner_id)}</span> : null}
        </span>
        <span className="sg-count">{g.new_count}</span>
      </button>
      {open && (
        <>
          <ul className="sg-list">{items.map((s) => <SuggestionItem key={s.id} s={s} onChange={onChange} />)}</ul>
          <div className="sl-actions sg-group-foot">
            {limit && g.items.length > limit && <button className="btn btn-small" onClick={() => setAll(!all)}>{all ? "Näytä vähemmän" : `Näytä kaikki ${g.items.length}`}</button>}
            <Link to={`/kohteet/${g.property_id}`} className="sl-link small">Avaa kohde →</Link>
          </div>
        </>
      )}
    </div>
  );
}

/** Etusivun muistutukset: omat tarjottavat kohteet ja liidit, joihin ei ole oltu yhteydessä. */
export function SalesReminders({ scope = "me" }: { scope?: "me" | "all" }) {
  const { data, reload } = useApiData<RemindersData>(`/sales/suggestions/reminders?scope=${scope}`);
  if (!data) return null;
  const { groups, followups, counts } = data;
  if (!counts.suggestions && !counts.followups) return null;
  return (
    <section className="sg-home">
      <div className="section-head">
        <h3 className="section-title">Muistutukset ({counts.suggestions + counts.followups})</h3>
        <Link to="/tanaan/muistutukset" className="prop-link">Kaikki muistutukset →</Link>
      </div>
      {groups.length > 0 && (
        <div className="sg-block">
          <div className="sl-subhead">Tarjoa uusia kohteita aiemmille ostajille ja hakijoille</div>
          {groups.slice(0, 3).map((g, i) => <GroupCard key={g.property_id} g={g} onChange={reload} defaultOpen={i === 0} limit={4} />)}
          {groups.length > 3 && <Link to="/tanaan/muistutukset" className="sl-link small">+ {groups.length - 3} muuta kohdetta</Link>}
        </div>
      )}
      {followups.length > 0 && (
        <div className="sg-block">
          <div className="sl-subhead">Ota yhteyttä ({counts.followups})</div>
          <ul className="sg-list sg-boxed">{followups.slice(0, 5).map((f) => <FollowupItem key={f.lead_id} f={f} onChange={reload} />)}</ul>
          {followups.length > 5 && <Link to="/tanaan/muistutukset" className="sl-link small">+ {followups.length - 5} muuta</Link>}
        </div>
      )}
    </section>
  );
}

/** Myynti › Muistutukset: kaikki tarjottavat ja yhteydenotot, omat tai koko tiimin. */
export function RemindersTab() {
  const { toast } = useStore();
  const err = useToastError();
  const [scope, setScope] = useState<"me" | "all">("me");
  const { data, reload } = useApiData<RemindersData>(`/sales/suggestions/reminders?scope=${scope}`);
  const [days, setDays] = useState<string | null>(null);
  const saveDays = async () => {
    try { await api.patch("/sales/reminder-settings", { followup_days: Number(days) }); toast("Muistutusraja tallennettu"); setDays(null); reload(); }
    catch (e) { err(e); }
  };
  return (
    <div className="sg-page">
      <div className="sl-toolbar sg-toolbar">
        <div className="tabs">
          <button className={`tab ${scope === "me" ? "tab-active" : ""}`} onClick={() => setScope("me")}>Omat</button>
          <button className={`tab ${scope === "all" ? "tab-active" : ""}`} onClick={() => setScope("all")}>Koko tiimi</button>
        </div>
        {data && (
          data.can_manage && days != null ? (
            <span className="sl-inline sg-days">
              <span className="small">Muistuta, kun liidiin ei ole oltu yhteydessä</span>
              <input type="number" min={1} max={30} value={days} onChange={(e) => setDays(e.target.value)} aria-label="Päiviä" />
              <span className="small">päivään</span>
              <button className="btn btn-small btn-primary" onClick={saveDays}>Tallenna</button>
            </span>
          ) : (
            <span className="muted small">Muistutus, kun liidiin ei ole oltu yhteydessä {data.followup_days} päivään.{data.can_manage && <> <button className="link-btn" onClick={() => setDays(String(data.followup_days))}>Muuta</button></>}</span>
          )
        )}
      </div>
      {!data ? <div className="sl-pad muted">Ladataan…</div> : (
        <div className="sg-cols">
          <section className="sl-box">
            <div className="section-head">
              <h3 className="section-title">Tarjoa henkilökohtaisesti ({data.counts.suggestions})</h3>
            </div>
            <div className="muted small">Tulevat ja markkinoinnissa olevat kohteet, jotka muistuttavat jonkun aiemmin meiltä ostamaa asuntoa tai sopivat ostajan hakutoiveisiin.{scope === "me" ? " Mukana omat kohteesi ja kohteet ilman vastuuhenkilöä." : ""}</div>
            {data.groups.map((g, i) => <GroupCard key={g.property_id} g={g} onChange={reload} defaultOpen={i < 2} limit={8} />)}
            {!data.groups.length && <div className="muted small">Ei tarjottavia juuri nyt. Kun uusi kohde tulee myyntiin, CRM etsii aiemmat ostajat, jotka ostivat vastaavan asunnon.</div>}
          </section>
          <section className="sl-box">
            <div className="section-head">
              <h3 className="section-title">Ota yhteyttä ({data.counts.followups})</h3>
            </div>
            <div className="muted small">Avoimet liidit, joihin ei ole oltu yhteydessä {data.followup_days} päivään tai joiden sovittu toimenpide on tänään tai myöhässä. Kirjaa yhteydenotto, niin muistutus kuittautuu.</div>
            <ul className="sg-list sg-boxed">{data.followups.map((f) => <FollowupItem key={f.lead_id} f={f} onChange={reload} showOwner={scope === "all"} />)}</ul>
            {!data.followups.length && <div className="muted small">Kaikkiin liideihin on oltu yhteydessä. Hyvää työtä!</div>}
          </section>
        </div>
      )}
    </div>
  );
}
