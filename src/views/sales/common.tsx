// Myynnin yhteiset osat: näyttö-, kävijä-, tarjous- ja kauppalomakkeet sekä merkit.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Modal, fmtDate, fmtEur } from "../../components/ui";
import { bumpLeads } from "../../leadsStore";
import { fmtPhone } from "../leads/common";
import {
  DEAL_STATUSES, DEAL_STATUS_HINTS, DEAL_STATUS_LABELS, INTERESTS, INTEREST_LABELS, OFFER_STATUSES, OFFER_STATUS_LABELS,
  DEAL_TAG_PRESETS, PROPERTY_TYPE_OPTIONS, SHOWING_KINDS, SHOWING_KIND_LABELS, SHOWING_STATUS_LABELS, dealCommission,
  type Attendee, type Deal, type DealBuyer, type DealStatus, type Interest, type Offer, type OfferStatus, type Showing, type ShowingKind,
} from "../../../shared/sales";
import "./sales.css";

export const todayIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export const fmtTime = (s: Pick<Showing, "start_time" | "end_time">) =>
  s.start_time ? `klo ${s.start_time.replace(":", ".")}${s.end_time ? `–${s.end_time.replace(":", ".")}` : ""}` : "";
export const fmtShowingDate = (iso: string) =>
  new Date(iso + "T12:00:00").toLocaleDateString("fi-FI", { weekday: "short", day: "numeric", month: "numeric" });
export const parseEur = (s: string) => {
  const t = s.replace(/[\s€]/g, "").replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
};
export const eurInput = (n: number | null | undefined) => (n == null ? "" : String(n));

export function useToastError() {
  const { toast } = useStore();
  return (e: unknown) => toast((e as Error).message);
}

export function InterestBadge({ interest }: { interest: Interest }) {
  return <span className={`sl-interest sl-interest-${interest}`}>{INTEREST_LABELS[interest]}</span>;
}
export function OfferBadge({ status }: { status: OfferStatus }) {
  return <span className={`sl-badge sl-offer-${status}`}>{OFFER_STATUS_LABELS[status]}</span>;
}
export function DealBadge({ status }: { status: DealStatus }) {
  return <span className={`sl-badge sl-deal-${status}`} title={DEAL_STATUS_HINTS[status]}>{DEAL_STATUS_LABELS[status]}</span>;
}
export function ShowingBadge({ s }: { s: Showing }) {
  const past = s.status === "suunniteltu" && s.date < todayIso();
  return <span className={`sl-badge sl-show-${past ? "odottaa" : s.status}`}>{past ? "Kirjaa kävijät" : SHOWING_STATUS_LABELS[s.status]}</span>;
}

export function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={`sl-field ${wide ? "sl-field-wide" : ""}`}><span>{label}</span>{children}</label>;
}

// ---------------------------------------------------------------------------
// Näyttö
// ---------------------------------------------------------------------------

export function ShowingModal({ showing, propertyId, onClose, onSaved }: {
  showing?: Showing | null; propertyId?: number; onClose: () => void; onSaved: (s: Showing | null) => void;
}) {
  const { properties, users, me } = useStore();
  const err = useToastError();
  const [f, setF] = useState({
    property_id: String(showing?.property_id ?? propertyId ?? ""),
    date: showing?.date ?? todayIso(),
    start_time: showing?.start_time ?? "",
    end_time: showing?.end_time ?? "",
    kind: (showing?.kind ?? "yleisesittely") as ShowingKind,
    host_id: String(showing?.host_id ?? me?.id ?? ""),
    visitor_count: showing?.visitor_count == null ? "" : String(showing.visitor_count),
    notes: showing?.notes ?? "",
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.property_id) return err(new Error("Valitse kohde"));
    setSaving(true);
    const body = { ...f, property_id: Number(f.property_id), host_id: f.host_id ? Number(f.host_id) : null, visitor_count: f.visitor_count || null };
    try {
      const s = showing ? await api.patch<Showing>(`/sales/showings/${showing.id}`, body) : await api.post<Showing>("/sales/showings", body);
      onSaved(s);
      onClose();
    } catch (x) { err(x); setSaving(false); }
  };
  const remove = async () => {
    if (!showing || !confirm("Poistetaanko näyttö ja sen kävijätiedot?")) return;
    try { await api.del(`/sales/showings/${showing.id}`); onSaved(null); onClose(); } catch (x) { err(x); }
  };
  return (
    <Modal title={showing ? "Muokkaa näyttöä" : "Uusi näyttö"} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="sl-grid">
          {!propertyId && !showing && (
            <Field label="Kohde" wide>
              <select value={f.property_id} onChange={set("property_id")} required>
                <option value="">Valitse kohde…</option>
                {properties.filter((p) => !["arkisto", "myyty"].includes(p.status)).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </Field>
          )}
          <Field label="Tyyppi">
            <select value={f.kind} onChange={set("kind")}>{SHOWING_KINDS.map((k) => <option key={k} value={k}>{SHOWING_KIND_LABELS[k]}</option>)}</select>
          </Field>
          <Field label="Päivä"><input type="date" required value={f.date} onChange={set("date")} /></Field>
          <Field label="Alkaa"><input type="time" value={f.start_time} onChange={set("start_time")} /></Field>
          <Field label="Päättyy"><input type="time" value={f.end_time} onChange={set("end_time")} /></Field>
          <Field label="Näytön pitäjä">
            <select value={f.host_id} onChange={set("host_id")}>
              <option value="">–</option>
              {users.filter((u) => u.active || String(u.id) === f.host_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </Field>
          {showing && <Field label="Kävijöitä yhteensä"><input inputMode="numeric" value={f.visitor_count} onChange={set("visitor_count")} placeholder="esim. 8" /></Field>}
          <Field label="Muistiinpanot" wide><textarea rows={3} value={f.notes} onChange={set("notes")} placeholder="Esim. avaimet isännöitsijältä, kengänsuojat mukaan" /></Field>
        </div>
        <p className="muted small">Näyttö näkyy myös markkinoinnin kalenterissa.</p>
        <div className="modal-foot">
          {showing ? <button type="button" className="btn" onClick={remove}>Poista</button> : <span />}
          <button className="btn btn-primary" disabled={saving}>{showing ? "Tallenna" : "Lisää näyttö"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Kävijä ja palaute
// ---------------------------------------------------------------------------

type ContactHit = { id: number; name: string | null; email: string | null; phone: string | null; marketing_ok: number };

export function ContactPicker({ onPick, placeholder = "Hae nimellä, puhelimella tai sähköpostilla" }: { onPick: (c: ContactHit) => void; placeholder?: string }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<ContactHit[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    const t = setTimeout(() => api.get<ContactHit[]>(`/contacts?q=${encodeURIComponent(q.trim())}&limit=6`).then(setHits).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="sl-picker">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
      {hits.length > 0 && (
        <div className="sl-picker-list">
          {hits.map((h) => (
            <button type="button" key={h.id} onClick={() => { onPick(h); setQ(""); setHits([]); }}>
              <strong>{h.name || h.email || fmtPhone(h.phone)}</strong>
              <span className="muted small">{[fmtPhone(h.phone), h.email].filter(Boolean).join(" · ")}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AttendeeModal({ showing, attendee, onClose, onSaved }: {
  showing: Showing; attendee?: Attendee | null; onClose: () => void; onSaved: (s: Showing) => void;
}) {
  const err = useToastError();
  const [picked, setPicked] = useState<ContactHit | null>(null);
  const [f, setF] = useState({
    name: "", phone: "", email: "", marketing_ok: false,
    interest: (attendee?.interest ?? "ei_tiedossa") as Interest,
    feedback: attendee?.feedback ?? "",
    price_view: attendee?.price_view ?? "",
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const s = attendee
        ? await api.patch<Showing>(`/sales/attendees/${attendee.id}`, { interest: f.interest, feedback: f.feedback, price_view: f.price_view })
        : await api.post<Showing>(`/sales/showings/${showing.id}/attendees`, picked ? { contact_id: picked.id, ...f } : f);
      bumpLeads();
      onSaved(s);
      onClose();
    } catch (x) { err(x); setSaving(false); }
  };
  const remove = async () => {
    if (!attendee || !confirm("Poistetaanko kävijä näytöltä? Henkilö ja liidi jäävät CRM:ään.")) return;
    try { onSaved(await api.del<Showing>(`/sales/attendees/${attendee.id}`)); onClose(); } catch (x) { err(x); }
  };
  const who = attendee ? attendee.contact_name || attendee.name || "Kävijä" : null;
  return (
    <Modal title={attendee ? `Palaute: ${who}` : `Kävijä: ${fmtShowingDate(showing.date)} ${fmtTime(showing)}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {!attendee && (picked ? (
          <div className="sl-picked">
            <strong>{picked.name || picked.email || fmtPhone(picked.phone)}</strong>
            <span className="muted small">{[fmtPhone(picked.phone), picked.email].filter(Boolean).join(" · ")}</span>
            <button type="button" className="link-btn" onClick={() => setPicked(null)}>Vaihda</button>
          </div>
        ) : (
          <>
            <ContactPicker onPick={setPicked} placeholder="Onko jo CRM:ssä? Hae nimellä tai numerolla" />
            <div className="sl-grid">
              <Field label="Nimi"><input value={f.name} onChange={set("name")} autoFocus placeholder="Etu- ja sukunimi" /></Field>
              <Field label="Puhelin"><input type="tel" value={f.phone} onChange={set("phone")} placeholder="040 123 4567" /></Field>
              <Field label="Sähköposti" wide><input type="email" value={f.email} onChange={set("email")} /></Field>
            </div>
            <label className="check">
              <input type="checkbox" checked={f.marketing_ok} onChange={(e) => setF({ ...f, marketing_ok: e.target.checked })} />
              Saa lähettää kohdeuutisia sähköpostilla (markkinointilupa)
            </label>
          </>
        ))}
        <div className="sl-field"><span>Kiinnostus</span>
          <div className="sl-seg">
            {INTERESTS.map((i) => (
              <button type="button" key={i} className={`sl-seg-btn ${f.interest === i ? `sl-seg-on sl-interest-${i}` : ""}`} onClick={() => setF({ ...f, interest: i })}>
                {INTEREST_LABELS[i]}
              </button>
            ))}
          </div>
        </div>
        <div className="sl-grid">
          <Field label="Palaute" wide><textarea rows={3} value={f.feedback} onChange={set("feedback")} placeholder="Mitä piti, mikä mietitytti?" /></Field>
          <Field label="Hinta-arvio" wide><input value={f.price_view} onChange={set("price_view")} placeholder="Esim. pitää hintaa vähän korkeana" /></Field>
        </div>
        {!attendee && <p className="muted small">Kävijästä tulee henkilö ja liidi tähän kohteeseen, ja liidin vaihe siirtyy Näyttöön.</p>}
        <div className="modal-foot">
          {attendee ? <button type="button" className="btn" onClick={remove}>Poista kävijä</button> : <span />}
          <button className="btn btn-primary" disabled={saving}>{attendee ? "Tallenna" : "Lisää kävijä"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Tarjous
// ---------------------------------------------------------------------------

export function OfferModal({ offer, propertyId, leadId, contactId, onClose, onSaved }: {
  offer?: Offer | null; propertyId?: number | null; leadId?: number | null; contactId?: number | null;
  onClose: () => void; onSaved: (r: { offer: Offer | null; deal?: Deal | null }) => void;
}) {
  const { properties } = useStore();
  const err = useToastError();
  const [picked, setPicked] = useState<ContactHit | null>(null);
  const [f, setF] = useState({
    property_id: String(offer?.property_id ?? propertyId ?? ""),
    amount: eurInput(offer?.amount),
    offer_date: offer?.offer_date ?? todayIso(),
    valid_until: offer?.valid_until ?? "",
    conditions: offer?.conditions ?? "",
    notes: offer?.notes ?? "",
    status: (offer?.status ?? "jatetty") as OfferStatus,
    counter_amount: eurInput(offer?.counter_amount),
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const prop = properties.find((p) => p.id === Number(f.property_id));
  const amount = parseEur(f.amount);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.property_id) return err(new Error("Valitse kohde"));
    if (!amount || Number.isNaN(amount)) return err(new Error("Anna tarjouksen summa euroina"));
    setSaving(true);
    const body: Record<string, unknown> = { ...f, property_id: Number(f.property_id), amount, counter_amount: parseEur(f.counter_amount) };
    try {
      if (offer) {
        const r = await api.patch<{ offer: Offer; deal: Deal | null }>(`/sales/offers/${offer.id}`, body);
        onSaved(r);
      } else {
        if (leadId) body.lead_id = leadId;
        if (picked) body.contact_id = picked.id; else if (contactId) body.contact_id = contactId;
        onSaved({ offer: await api.post<Offer>("/sales/offers", body) });
      }
      bumpLeads();
      onClose();
    } catch (x) { err(x); setSaving(false); }
  };
  const remove = async () => {
    if (!offer || !confirm("Poistetaanko tarjous?")) return;
    try { await api.del(`/sales/offers/${offer.id}`); onSaved({ offer: null }); onClose(); } catch (x) { err(x); }
  };
  const needContact = !offer && !leadId && !contactId;
  return (
    <Modal title={offer ? "Tarjous" : "Kirjaa tarjous"} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {needContact && (picked ? (
          <div className="sl-picked"><span className="muted small">Tarjoaja</span><strong>{picked.name || picked.email || fmtPhone(picked.phone)}</strong>
            <button type="button" className="link-btn" onClick={() => setPicked(null)}>Vaihda</button></div>
        ) : <ContactPicker onPick={setPicked} placeholder="Tarjoaja: hae henkilö nimellä tai numerolla" />)}
        <div className="sl-grid">
          {!propertyId && !offer && (
            <Field label="Kohde" wide>
              <select value={f.property_id} onChange={set("property_id")} required>
                <option value="">Valitse kohde…</option>
                {properties.filter((p) => !["arkisto"].includes(p.status)).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </Field>
          )}
          <Field label="Tarjottu velaton hinta €"><input inputMode="numeric" required autoFocus={!offer} value={f.amount} onChange={set("amount")} placeholder="esim. 279 000" /></Field>
          <Field label="Tarjouspäivä"><input type="date" value={f.offer_date} onChange={set("offer_date")} /></Field>
          <Field label="Voimassa asti"><input type="date" value={f.valid_until} onChange={set("valid_until")} /></Field>
          {offer && (
            <Field label="Tila">
              <select value={f.status} onChange={set("status")}>{OFFER_STATUSES.map((s) => <option key={s} value={s}>{OFFER_STATUS_LABELS[s]}</option>)}</select>
            </Field>
          )}
          {offer && (f.status === "vastatarjous" || f.counter_amount) && (
            <Field label="Myyjän vastatarjous €"><input inputMode="numeric" value={f.counter_amount} onChange={set("counter_amount")} /></Field>
          )}
          <Field label="Ehdot" wide><textarea rows={2} value={f.conditions} onChange={set("conditions")} placeholder="Esim. rahoitusehto, oman asunnon myynti" /></Field>
          <Field label="Muistiinpanot" wide><textarea rows={2} value={f.notes} onChange={set("notes")} /></Field>
        </div>
        {prop?.price && amount && !Number.isNaN(amount) ? (
          <p className="muted small">Pyyntihinta {fmtEur(prop.price)}. Tarjous on {(Math.round((amount / prop.price) * 1000) / 10).toLocaleString("fi-FI")} % pyynnöstä.</p>
        ) : null}
        {offer && f.status === "hyvaksytty" && offer.status !== "hyvaksytty" && (
          <p className="sl-note">Hyväksytty tarjous kirjataan sovituksi kaupaksi. Voit täydentää kaupan tiedot sen jälkeen.</p>
        )}
        <div className="modal-foot">
          {offer ? <button type="button" className="btn" onClick={remove}>Poista</button> : <span />}
          <button className="btn btn-primary" disabled={saving}>{offer ? "Tallenna" : "Kirjaa tarjous"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Kauppa
// ---------------------------------------------------------------------------

type Prefill = {
  contract_id: number; contract_title: string; property_id: number | null; price: number | null; debt_free_price: number | null; closing_date: string | null;
  buyer_contact_id: number | null; lead_id: number | null; buyer_names: string[];
  buyers?: { contact_id: number | null; name: string | null; email: string | null; phone: string | null }[];
};

// ---------------------------------------------------------------------------
// Kaupan ostajat ja käyttötarkoitus
// ---------------------------------------------------------------------------

/** Kaupan ostaja lomakkeella: CRM-henkilö (id) tai uusi, joka tunnistetaan tallennettaessa sähköpostilla tai puhelimella. */
export type BuyerDraft = { id?: number; name: string; email: string; phone: string; marketing_ok: boolean };
const draftKey = (b: BuyerDraft) => b.id ? `id${b.id}` : `${b.email.trim().toLowerCase()}|${b.phone.replace(/\D/g, "")}|${b.name.trim().toLowerCase()}`;
const toDraft = (b: DealBuyer | ContactHit): BuyerDraft => ({ id: b.id, name: b.name ?? "", email: b.email ?? "", phone: b.phone ?? "", marketing_ok: !!b.marketing_ok });

export function BuyersEditor({ value, onChange }: { value: BuyerDraft[]; onChange: (v: BuyerDraft[]) => void }) {
  const [adding, setAdding] = useState(value.length === 0);
  const [n, setN] = useState({ name: "", phone: "", email: "", marketing_ok: false });
  const push = (b: BuyerDraft) => {
    if (!value.some((x) => draftKey(x) === draftKey(b) || (b.id && x.id === b.id))) onChange([...value, b]);
    setN({ name: "", phone: "", email: "", marketing_ok: false });
    setAdding(false);
  };
  const addNew = () => {
    if (!n.name.trim() && !n.email.trim() && !n.phone.trim()) return;
    push({ ...n });
  };
  return (
    <div className="sl-field sl-field-wide"><span>Ostajat</span>
      {value.length > 0 && (
        <ul className="sl-buyers">
          {value.map((b, i) => (
            <li key={draftKey(b) + i}>
              <div>
                <strong>{b.name || b.email || fmtPhone(b.phone) || "Nimetön"}</strong>
                <span className="muted small">{[fmtPhone(b.phone), b.email].filter(Boolean).join(" · ")}{b.id ? "" : " · uusi henkilö"}</span>
              </div>
              {b.marketing_ok && <span className="sl-ok-pill">Lupa</span>}
              <button type="button" className="link-btn" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Poista ostaja">Poista</button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <div className="sl-buyer-add">
          <ContactPicker onPick={(h) => push(toDraft(h))} placeholder="Hae ostaja CRM:stä nimellä, puhelimella tai sähköpostilla" />
          <p className="muted small">Tai kirjaa uusi ostaja. Jos sähköposti tai puhelin on jo CRM:ssä, kauppa liitetään siihen henkilöön.</p>
          <div className="sl-grid">
            <input value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} placeholder="Nimi" aria-label="Ostajan nimi" />
            <input type="tel" value={n.phone} onChange={(e) => setN({ ...n, phone: e.target.value })} placeholder="Puhelin" aria-label="Ostajan puhelin" />
            <input type="email" className="sl-field-wide" value={n.email} onChange={(e) => setN({ ...n, email: e.target.value })} placeholder="Sähköposti" aria-label="Ostajan sähköposti" />
          </div>
          <label className="check"><input type="checkbox" checked={n.marketing_ok} onChange={(e) => setN({ ...n, marketing_ok: e.target.checked })} />Ostaja on antanut markkinointiluvan</label>
          <div className="sl-buyer-add-actions">
            <button type="button" className="btn" disabled={!n.name.trim() && !n.email.trim() && !n.phone.trim()} onClick={addNew}>Lisää ostaja</button>
            {value.length > 0 && <button type="button" className="link-btn" onClick={() => setAdding(false)}>Peruuta</button>}
          </div>
        </div>
      ) : <button type="button" className="link-btn sl-buyer-more" onClick={() => setAdding(true)}>+ Lisää ostaja</button>}
    </div>
  );
}

export function TagPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [extra, setExtra] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  useEffect(() => { api.get<{ tag: string }[]>("/sales/deal-tags").then((r) => setKnown(r.map((x) => x.tag))).catch(() => {}); }, []);
  const has = (t: string) => value.some((v) => v.toLowerCase() === t.toLowerCase());
  const toggle = (t: string) => onChange(has(t) ? value.filter((v) => v.toLowerCase() !== t.toLowerCase()) : [...value, t]);
  const custom = [...new Set([...known, ...value])].filter((t) => !DEAL_TAG_PRESETS.some((p) => p.toLowerCase() === t.toLowerCase()));
  const add = () => { const t = extra.trim().slice(0, 40); if (t && !has(t)) onChange([...value, t]); setExtra(""); };
  return (
    <div className="sl-field sl-field-wide"><span>Käyttötarkoitus ja tägit</span>
      <div className="sl-seg sl-seg-wrap sl-seg-tags">
        {[...DEAL_TAG_PRESETS, ...custom].map((t) => (
          <button type="button" key={t} className={`sl-seg-btn ${has(t) ? "sl-seg-on" : ""}`} aria-pressed={has(t)} onClick={() => toggle(t)}>{t}</button>
        ))}
      </div>
      <div className="sl-tag-add">
        <input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="Oma tägi, esim. Ensiasunto"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} aria-label="Uusi tägi" />
        <button type="button" className="btn" disabled={!extra.trim()} onClick={add}>Lisää</button>
      </div>
      <p className="muted small">Tägit näkyvät ostajan sivulla ja menevät ActiveCampaigniin, kun kauppa on sovittu tai toteutunut.</p>
    </div>
  );
}

export function TagList({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return <>{tags.map((t) => <span key={t} className="sl-tag-pill">{t}</span>)}</>;
}
type ContractRow = { id: number; title: string; status: string; property_id: number | null };

export function DealModal({ deal, defaults, onClose, onSaved }: {
  deal?: Deal | null; defaults?: Partial<Deal>; onClose: () => void; onSaved: (d: Deal | null) => void;
}) {
  const { properties, users, me, upsertProperty, toast } = useStore();
  const err = useToastError();
  const init = { ...defaults, ...deal } as Partial<Deal>;
  const [f, setF] = useState({
    property_id: String(init.property_id ?? ""),
    status: (init.status ?? "toteutunut") as DealStatus,
    debt_free_price: eurInput(init.debt_free_price),
    price: eurInput(init.price),
    listing_price: eurInput(init.listing_price ?? properties.find((p) => p.id === init.property_id)?.price),
    listed_date: init.listed_date ?? "",
    // Tallennetulla kaupalla tyhjä päivä pysyy tyhjänä (vanha kauppa, päivä täydennetään myöhemmin).
    closing_date: init.closing_date ?? (!init.id && (init.status === "toteutunut" || !init.status) ? todayIso() : ""),
    expected_date: init.expected_date ?? "",
    probability: String(init.probability ?? 50),
    commission_mode: init.commission_eur != null ? "eur" : "pct",
    commission_eur: init.commission_eur == null ? "" : String(init.commission_eur),
    commission_pct: init.commission_pct == null ? "" : String(init.commission_pct).replace(".", ","),
    owner_id: String(init.owner_id ?? me?.id ?? ""),
    contract_id: init.contract_id ? String(init.contract_id) : "",
    lead_id: init.lead_id ?? null,
    buyer_contact_id: init.buyer_contact_id ?? null,
    notes: init.notes ?? "",
    title: init.title ?? "", address: init.address ?? "", city: init.city ?? "", district: init.district ?? "",
    property_type: init.property_type ?? "", room_count: init.room_count ?? "", size_m2: init.size_m2 == null ? "" : String(init.size_m2).replace(".", ","),
  });
  const [buyers, setBuyers] = useState<BuyerDraft[]>(() =>
    init.buyers?.length ? init.buyers.map(toDraft)
      : init.buyer_contact_id ? [{ id: init.buyer_contact_id, name: init.buyer_name ?? "", email: "", phone: "", marketing_ok: false }] : []);
  const [tags, setTags] = useState<string[]>(init.tags ?? []);
  const [defPct, setDefPct] = useState<number | null>(null);
  const [contracts, setContracts] = useState<ContractRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [buyerNames, setBuyerNames] = useState<string[]>([]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  useEffect(() => {
    api.get<{ default_commission_pct: number }>("/sales/settings").then((s) => setDefPct(s.default_commission_pct)).catch(() => {});
    api.get<ContractRow[]>("/contracts").then(setContracts).catch(() => {});
  }, []);

  const prefill = async (id: string) => {
    if (!id) return setF({ ...f, contract_id: "" });
    try {
      const p = await api.get<Prefill>(`/sales/contract-prefill/${id}`);
      setBuyerNames(p.buyer_names);
      if (p.buyers?.length) setBuyers((cur) => {
        const next = [...cur];
        for (const b of p.buyers!) {
          const d: BuyerDraft = { id: b.contact_id ?? undefined, name: b.name ?? "", email: b.email ?? "", phone: b.phone ?? "", marketing_ok: false };
          if (!next.some((x) => (d.id && x.id === d.id) || draftKey(x) === draftKey(d))) next.push(d);
        }
        return next;
      });
      setF((x) => ({
        ...x, contract_id: id,
        property_id: x.property_id || (p.property_id ? String(p.property_id) : ""),
        price: p.price != null ? String(p.price) : x.price,
        debt_free_price: p.debt_free_price != null ? String(p.debt_free_price) : x.debt_free_price,
        closing_date: p.closing_date ?? x.closing_date,
        buyer_contact_id: x.buyer_contact_id ?? p.buyer_contact_id,
        lead_id: x.lead_id ?? p.lead_id,
      }));
      toast("Tiedot haettu kauppakirjasta");
    } catch (x) { err(x); }
  };

  const base = parseEur(f.debt_free_price) ?? parseEur(f.price);
  const pct = f.commission_pct ? Number(f.commission_pct.replace(",", ".")) : defPct;
  const commission = f.commission_mode === "eur" ? parseEur(f.commission_eur) : base && pct ? Math.round(base * pct) / 100 : null;
  const open = f.status === "ennuste" || f.status === "sovittu";
  const propContracts = contracts.filter((k) => !f.property_id || k.property_id === Number(f.property_id));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const body: Record<string, unknown> = {
      property_id: f.property_id ? Number(f.property_id) : null, status: f.status,
      debt_free_price: parseEur(f.debt_free_price), price: parseEur(f.price), listing_price: parseEur(f.listing_price),
      listed_date: f.listed_date || null, closing_date: f.closing_date || null, expected_date: f.expected_date || null,
      probability: Number(f.probability) || 0, owner_id: f.owner_id ? Number(f.owner_id) : null,
      contract_id: f.contract_id ? Number(f.contract_id) : null, notes: f.notes,
      commission_eur: f.commission_mode === "eur" ? parseEur(f.commission_eur) : null,
      commission_pct: f.commission_mode === "pct" ? (f.commission_pct ? Number(f.commission_pct.replace(",", ".")) : defPct) : null,
    };
    if (!f.property_id) {
      if (!f.title.trim() && !f.address.trim()) { setSaving(false); return err(new Error("Anna kohteen nimi tai osoite")); }
      Object.assign(body, { title: f.title || f.address, address: f.address, city: f.city, district: f.district, property_type: f.property_type,
        room_count: f.room_count, size_m2: f.size_m2 ? Number(f.size_m2.replace(",", ".")) : null });
    }
    body.tags = tags;
    body.buyers = buyers.map((b) => b.id ? { contact_id: b.id } : { name: b.name, email: b.email, phone: b.phone, marketing_ok: b.marketing_ok });
    if (!deal) {
      body.lead_id = f.lead_id;
      if (defaults?.offer_id) body.offer_id = defaults.offer_id;
    }
    if (!f.listed_date && !deal) delete body.listed_date;
    if (!f.listing_price && !deal) delete body.listing_price;
    if (Object.values(body).some((v) => typeof v === "number" && Number.isNaN(v))) { setSaving(false); return err(new Error("Tarkista euromäärät")); }
    try {
      const d = deal ? await api.patch<Deal>(`/sales/deals/${deal.id}`, body) : await api.post<Deal>("/sales/deals", body);
      bumpLeads();
      // Toteutunut kauppa: tarjotaan kohteen merkitsemistä myydyksi (kohdesynkka päivittää sivuston)
      const p = properties.find((x) => x.id === d.property_id);
      if (p && d.status === "toteutunut" && p.status !== "myyty" && confirm(`Merkitäänkö kohde "${p.title}" myydyksi? Tila päivittyy myös verkkosivuille.`)) {
        upsertProperty(await api.patch(`/properties/${p.id}`, { status: "myyty" }));
      } else if (p && d.status === "sovittu" && p.status === "markkinoinnissa" && confirm(`Merkitäänkö kohde "${p.title}" varatuksi? Tila päivittyy myös verkkosivuille.`)) {
        upsertProperty(await api.patch(`/properties/${p.id}`, { status: "varattu" }));
      }
      onSaved(d);
      onClose();
    } catch (x) { err(x); setSaving(false); }
  };
  const remove = async () => {
    if (!deal || !confirm("Poistetaanko kauppa? Se poistuu myös tuloksesta ja ennusteesta.")) return;
    try { await api.del(`/sales/deals/${deal.id}`); onSaved(null); onClose(); } catch (x) { err(x); }
  };

  return (
    <Modal title={deal ? "Kaupan tiedot" : "Kirjaa kauppa"} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="sl-seg sl-seg-wide">
          {DEAL_STATUSES.map((s) => (
            <button type="button" key={s} className={`sl-seg-btn ${f.status === s ? `sl-seg-on sl-deal-${s}` : ""}`}
              onClick={() => setF({ ...f, status: s, closing_date: s === "toteutunut" && !f.closing_date ? todayIso() : f.closing_date, probability: s === "sovittu" && Number(f.probability) < 80 ? "90" : f.probability })}>
              {DEAL_STATUS_LABELS[s]}
            </button>
          ))}
        </div>
        <p className="muted small">{DEAL_STATUS_HINTS[f.status]}.</p>
        <div className="sl-grid">
          <Field label="Kohde" wide>
            <select value={f.property_id} onChange={set("property_id")}>
              <option value="">Ei kohdetta</option>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </Field>
          <Field label="Kauppakirja" wide>
            <select value={f.contract_id} onChange={(e) => prefill(e.target.value)}>
              <option value="">Ei kauppakirjaa</option>
              {propContracts.map((k) => <option key={k.id} value={k.id}>{k.title}{k.status === "allekirjoitettu" ? " (allekirjoitettu)" : ""}</option>)}
            </select>
          </Field>
          {buyerNames.length > 0 && <p className="muted small sl-field-wide">Ostajat kauppakirjassa: {buyerNames.join(", ")}</p>}
          {!f.property_id && <>
            <p className="muted small sl-field-wide">Kohde ei ole CRM:ssä (esim. vanha kauppa). Kirjaa sen tiedot, niin kauppa näkyy ostajien aikajanalla oikeilla rajauksilla.</p>
            <Field label="Kohteen nimi"><input value={f.title} onChange={set("title")} placeholder="esim. Kaksio, Kallio" /></Field>
            <Field label="Osoite"><input value={f.address} onChange={set("address")} /></Field>
            <Field label="Kaupunki"><input value={f.city} onChange={set("city")} /></Field>
            <Field label="Kaupunginosa"><input value={f.district} onChange={set("district")} /></Field>
            <Field label="Talotyyppi"><input value={f.property_type} onChange={set("property_type")} list="sl-types" placeholder="kerrostalo" /></Field>
            <Field label="Huoneita"><input inputMode="numeric" value={f.room_count} onChange={set("room_count")} /></Field>
            <Field label="Pinta-ala m²"><input inputMode="decimal" value={f.size_m2} onChange={set("size_m2")} /></Field>
            <datalist id="sl-types">{PROPERTY_TYPE_OPTIONS.map((t) => <option key={t} value={t} />)}</datalist>
          </>}
          <BuyersEditor value={buyers} onChange={setBuyers} />
          <TagPicker value={tags} onChange={setTags} />
          <Field label="Velaton hinta €"><input inputMode="numeric" value={f.debt_free_price} onChange={set("debt_free_price")} placeholder="esim. 245 000" /></Field>
          <Field label="Kauppahinta €"><input inputMode="numeric" value={f.price} onChange={set("price")} placeholder="velaton miinus yhtiölaina" /></Field>
          <Field label="Pyyntihinta €"><input inputMode="numeric" value={f.listing_price} onChange={set("listing_price")} /></Field>
          <Field label="Markkinoille"><input type="date" value={f.listed_date} onChange={set("listed_date")} title="Jätä tyhjäksi, niin päivä haetaan markkinoinnista" /></Field>
          {open
            ? <Field label="Arvioitu kauppapäivä"><input type="date" value={f.expected_date} onChange={set("expected_date")} /></Field>
            : <Field label={f.closing_date ? "Kauppapäivä" : "Kauppapäivä (puuttuu)"}><input type="date" value={f.closing_date} onChange={set("closing_date")} /></Field>}
          {open && (
            <Field label={`Todennäköisyys ${f.probability} %`}>
              <input type="range" min={0} max={100} step={5} value={f.probability} onChange={set("probability")} />
            </Field>
          )}
          <Field label="Palkkio">
            <div className="sl-inline">
              <select value={f.commission_mode} onChange={set("commission_mode")} aria-label="Palkkion tyyppi">
                <option value="pct">%</option><option value="eur">€</option>
              </select>
              {f.commission_mode === "pct"
                ? <input inputMode="decimal" value={f.commission_pct} onChange={set("commission_pct")} placeholder={defPct ? String(defPct).replace(".", ",") : "3"} />
                : <input inputMode="numeric" value={f.commission_eur} onChange={set("commission_eur")} placeholder="esim. 7 500" />}
            </div>
          </Field>
          <Field label="Myyjä (tiimistä)">
            <select value={f.owner_id} onChange={set("owner_id")}>
              <option value="">–</option>
              {users.filter((u) => u.active || String(u.id) === f.owner_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </Field>
          <Field label="Muistiinpanot" wide><textarea rows={2} value={f.notes} onChange={set("notes")} /></Field>
        </div>
        <p className="sl-note">Palkkio {commission != null && !Number.isNaN(commission) ? fmtEur(commission) : "–"} (alv 0 %)
          {f.listed_date && (f.closing_date || f.expected_date) ? ` · myyntiaika ${Math.max(0, Math.round((Date.parse(f.closing_date || f.expected_date) - Date.parse(f.listed_date)) / 86400000))} pv` : ""}</p>
        <div className="modal-foot">
          {deal ? <button type="button" className="btn" onClick={remove}>Poista</button> : <span />}
          <button className="btn btn-primary" disabled={saving}>{deal ? "Tallenna" : "Kirjaa kauppa"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Rivit
// ---------------------------------------------------------------------------

export function OfferRow({ o, onOpen, showProperty }: { o: Offer; onOpen: () => void; showProperty?: boolean }) {
  return (
    <button className="sl-row" onClick={onOpen}>
      <div className="sl-row-main">
        <strong className="sl-num">{fmtEur(o.counter_amount ?? o.amount)}</strong>
        {o.counter_amount != null && <span className="muted small">tarjous {fmtEur(o.amount)}</span>}
        <span className="sl-row-who">{showProperty ? o.property_title : o.contact_name || o.contact_email || fmtPhone(o.contact_phone) || "Tarjoaja ei tiedossa"}</span>
      </div>
      <div className="sl-row-meta">
        <OfferBadge status={o.status} />
        <span className="muted small">{fmtDate(o.offer_date)}{o.valid_until ? ` · voimassa ${fmtDate(o.valid_until)}` : ""}</span>
      </div>
      {o.conditions && <div className="muted small sl-row-note">{o.conditions}</div>}
    </button>
  );
}

export function DealRow({ d, onOpen, showProperty = true }: { d: Deal; onOpen: () => void; showProperty?: boolean }) {
  const { userName } = useStore();
  const c = dealCommission(d);
  return (
    <button className="sl-row" onClick={onOpen}>
      <div className="sl-row-main">
        <strong className="sl-num">{fmtEur(d.debt_free_price ?? d.price)}</strong>
        <span className="sl-row-who">{showProperty ? d.property_title ?? "Ei kohdetta" : (d.buyers?.length ? d.buyers.map((b) => b.name || b.email).join(", ") : d.buyer_name ?? "")}</span>
      </div>
      <div className="sl-row-meta">
        <DealBadge status={d.status} />
        <TagList tags={d.tags ?? []} />
        <span className="muted small">
          {d.status === "toteutunut" ? (d.closing_date ? fmtDate(d.closing_date) : "kauppapäivä puuttuu") : d.expected_date ? `arvio ${fmtDate(d.expected_date)} · ${d.probability} %` : `${d.probability} %`}
          {c != null ? ` · palkkio ${fmtEur(c)}` : ""}{d.days_on_market != null && d.status === "toteutunut" ? ` · ${d.days_on_market} pv` : ""}
          {d.owner_id ? ` · ${userName(d.owner_id)}` : ""}
        </span>
      </div>
    </button>
  );
}

export function PersonLink({ id, name }: { id: number | null; name: string | null | undefined }) {
  if (!id) return <span>{name || "–"}</span>;
  return <Link to={`/henkilot/${id}`} className="sl-link">{name || `H-${id}`}</Link>;
}
