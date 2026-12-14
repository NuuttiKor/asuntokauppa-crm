// Liidinäkymien yhteiset palat: ikonit, merkit, pisteytyskortti, kävijähistoria ja uusi liidi -ikkuna.
import { useState, type FormEvent } from "react";
import "./leads.css";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { Modal, fmtRelative } from "../../components/ui";
import { bumpLeads, type LeadItem, type TimelineEvent } from "../../leadsStore";
import {
  FORM_LABELS, INTEREST_TYPE_LABELS, LEAD_INTENT_HELP, LEAD_INTENT_LABELS, LEAD_SOURCES, LEAD_SOURCE_LABELS, LEAD_STAGE_LABELS, formLabel, interestType,
  type LeadIntent, type LeadScore, type LeadSource, type LeadStage, type Warmth,
} from "../../../shared/leads";

// --- Ikonit ------------------------------------------------------------------

const paths = {
  leads: "M2.5 3.5h11l-4 5v4l-3 1.5V8.5z",
  phone: "M4.5 2.5h2l1 3-1.5 1a7 7 0 0 0 3.5 3.5l1-1.5 3 1v2a1 1 0 0 1-1 1A10.5 10.5 0 0 1 3.5 3.5a1 1 0 0 1 1-1z",
  people: "M6 7a2.25 2.25 0 1 0 0-4.5A2.25 2.25 0 0 0 6 7zM2 13.5c0-2.2 1.8-4 4-4s4 1.8 4 4M11 4a2 2 0 0 1 0 4M12.5 9.7c1.2.5 2 1.8 2 3.3",
  mail: "M2.5 4h11v8h-11zM2.5 4.5 8 9l5.5-4.5",
  flame: "M8 14c2.5 0 4.5-1.8 4.5-4.3 0-2.7-2.2-4-2.7-6.7C8.3 4 7.6 5.6 7.8 7 6.8 6.6 6.2 5.6 6.2 4.6 4.6 5.8 3.5 7.6 3.5 9.7 3.5 12.2 5.5 14 8 14z",
  globe: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM2 8h12M8 2c1.7 1.8 2.5 3.8 2.5 6S9.7 12.2 8 14C6.3 12.2 5.5 10.2 5.5 8S6.3 3.8 8 2z",
  click: "M6 2.5v2M2.5 6h2M3.5 3.5 5 5M7 7l6.5 2.5-2.8 1.2-1.2 2.8z",
  form: "M4 2.5h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM5.5 6h5M5.5 8.5h5M5.5 11h3",
  check: "M3.5 8.5 6.5 11.5 12.5 4.5",
  skip: "M4 4l8 8M12 4l-8 8",
  link: "M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1",
  chat: "M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z",
  download: "M8 2.5v7.5M4.8 7 8 10.2 11.2 7M3 13.5h10",
} as const;
export type LIconName = keyof typeof paths;

export function LIcon({ name, size = 16 }: { name: LIconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}

// --- Merkit ja muotoilu --------------------------------------------------------

export const WARMTH_LABELS: Record<Warmth, string> = { kuuma: "Kuuma", lampea: "Lämmin", viilea: "Viileä", kylma: "Kylmä" };
export const WARMTHS: Warmth[] = ["kuuma", "lampea", "viilea", "kylma"];

export function WarmthBadge({ score, showScore }: { score: LeadScore | null | undefined; showScore?: boolean }) {
  if (!score) return null;
  return (
    <span className={`warmth warmth-${score.warmth}`} title={`${score.score}/100 · ${score.reasons.slice(0, 3).join(" · ")}`}>
      {score.warmth === "kuuma" ? <LIcon name="flame" size={11} /> : <span className="warmth-dot" />}
      {WARMTH_LABELS[score.warmth]}{showScore && <span className="warmth-num">{score.score}</span>}
    </span>
  );
}

export function StageBadge({ stage }: { stage: LeadStage }) {
  return <span className={`stage-badge stage-${stage}`}>{LEAD_STAGE_LABELS[stage]}</span>;
}

/** Liidin tyyppi tekstinä, esim. "Kohdesivun tietopyyntö", "Latasi asiakirjapohjat", "Puhelu" tai "Itse tarjottu". */
export function leadKindText(l: { intent?: string | null; form?: string | null; source: string }) {
  if (l.form && FORM_LABELS[l.form]) return FORM_LABELS[l.form];
  if (l.intent === "kiinnostus") return INTEREST_TYPE_LABELS[interestType(l.form)];
  if (l.intent === "tarjottu") return LEAD_INTENT_LABELS.tarjottu;
  return formLabel(l.form) ?? sourceLabel(l.source);
}

/** Pieni merkki: yhteydenotto (vihreä), kiinnostuksen merkki (keltainen) tai itse tarjottu (sininen). */
export function IntentBadge({ lead }: { lead: { intent?: string | null; form?: string | null; source: string } }) {
  const intent = (lead.intent ?? "yhteydenotto") as LeadIntent;
  return <span className={`intent-badge intent-${intent}`} title={`${LEAD_INTENT_LABELS[intent] ?? intent}: ${LEAD_INTENT_HELP[intent] ?? ""}`}>{leadKindText(lead)}</span>;
}

export const sourceLabel = (s: string | null | undefined) =>
  s ? (LEAD_SOURCE_LABELS[s as LeadSource] ?? s) : "–";

/** +358401234567 → +358 40 123 4567 */
export function fmtPhone(p: string | null | undefined) {
  if (!p) return "";
  const m = /^\+358(\d{2})(\d{3})(\d+)$/.exec(p);
  return m ? `+358 ${m[1]} ${m[2]} ${m[3]}` : p;
}

export const leadName = (l: LeadItem) => l.contact_name || l.contact_email || fmtPhone(l.contact_phone) || l.title || `L-${l.id}`;

export const todayStr = () => new Date().toISOString().slice(0, 10);

export function ContactActions({ phone, email }: { phone: string | null | undefined; email: string | null | undefined }) {
  if (!phone && !email) return <span className="muted small">Ei yhteystietoja</span>;
  return (
    <div className="contact-actions">
      {phone && <a className="btn btn-primary" href={`tel:${phone}`}><LIcon name="phone" size={14} />Soita {fmtPhone(phone)}</a>}
      {email && <a className="btn" href={`mailto:${email}`}><LIcon name="mail" size={14} />{email}</a>}
    </div>
  );
}

// --- Pisteytys -----------------------------------------------------------------

export function ScoreCard({ score, title = "Lämpö" }: { score: LeadScore; title?: string }) {
  return (
    <section className={`score-card score-${score.warmth}`}>
      <div className="score-head">
        <div className="score-ring" style={{ ["--p" as string]: `${score.score}` }}>
          <span>{score.score}</span>
        </div>
        <div>
          <div className="section-title" style={{ margin: 0 }}>{title}</div>
          <WarmthBadge score={score} />
        </div>
      </div>
      <ul className="score-reasons">
        {score.reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
    </section>
  );
}

// --- Kävijähistoria --------------------------------------------------------------

const EVENT_LABELS: Record<string, { label: string; icon: LIconName }> = {
  pageview: { label: "Sivulataus", icon: "globe" },
  property_view: { label: "Katsoi kohdetta", icon: "globe" },
  phone_click: { label: "Klikkasi puhelinnumeroa", icon: "phone" },
  email_click: { label: "Klikkasi sähköpostia", icon: "mail" },
  form_submit: { label: "Lähetti yhteydenottolomakkeen", icon: "form" },
  interest_form: { label: "Kiinnostuksen merkki", icon: "download" },
};

/** Tapahtuman teksti: kiinnostuksen merkki (esim. asiakirjan lataus) kertoo, mitä henkilö teki. */
function eventLabel(e: TimelineEvent): { label: string; icon: LIconName } {
  const form = typeof e.data?.form === "string" ? e.data.form : null;
  if (e.type === "interest_form") {
    return { label: formLabel(form) ?? "Kiinnostuksen merkki", icon: form?.startsWith("lataus_") ? "download" : "form" };
  }
  return EVENT_LABELS[e.type] ?? { label: e.type, icon: "globe" };
}

/** Tapahtumat ryhmiteltynä käynneiksi (istunto + päivä). */
export function VisitorTimeline({ events }: { events: TimelineEvent[] | null }) {
  const [all, setAll] = useState(false);
  if (!events) return null;
  if (!events.length) {
    return (
      <section>
        <h3 className="section-title">Sivustokäynnit</h3>
        <div className="muted small vt-empty">Ei tunnistettuja käyntejä sivustolla. Käynnit liitetään henkilöön, kun hän täyttää sivuston lomakkeen tai avaa uutiskirjeen tai henkilökohtaisen linkin.</div>
      </section>
    );
  }
  const visits: { key: string; at: string; items: TimelineEvent[] }[] = [];
  for (const e of events) {
    const key = `${e.session_id ?? ""}|${e.created_at.slice(0, 10)}`;
    const last = visits[visits.length - 1];
    if (last && last.key === key) last.items.push(e);
    else visits.push({ key, at: e.created_at, items: [e] });
  }
  const shown = all ? visits : visits.slice(0, 6);
  return (
    <section>
      <h3 className="section-title">Sivustokäynnit ({visits.length})</h3>
      <ol className="vt">
        {shown.map((v) => (
          <li key={v.key + v.at} className="vt-visit">
            <div className="vt-when">
              <strong>{new Date(v.at).toLocaleDateString("fi-FI", { weekday: "short", day: "numeric", month: "numeric" })}</strong>
              <span className="muted"> klo {new Date(v.at).toLocaleTimeString("fi-FI", { hour: "2-digit", minute: "2-digit" })}</span>
              <span className="muted"> · {fmtRelative(v.at)}</span>
            </div>
            <ul>
              {v.items.slice().reverse().map((e) => {
                const meta = eventLabel(e);
                const strong = e.type === "phone_click" || e.type === "form_submit" || e.type === "email_click";
                return (
                  <li key={e.id} className={`vt-ev ${strong ? "vt-strong" : e.type === "interest_form" ? "vt-interest" : ""}`}>
                    <LIcon name={meta.icon} size={13} />
                    <span>{meta.label}</span>
                    {e.property_id && e.property_title
                      ? <Link to={`/kohteet/${e.property_id}`} className="vt-prop">{e.property_title}</Link>
                      : e.type === "pageview" && e.url ? <span className="muted vt-url">{e.url.replace(/^https?:\/\/[^/]+/, "") || "/"}</span> : null}
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ol>
      {visits.length > 6 && (
        <button className="btn btn-small" onClick={() => setAll(!all)}>{all ? "Näytä vähemmän" : `Näytä kaikki ${visits.length} käyntiä`}</button>
      )}
    </section>
  );
}

// --- Liidirivi pienissä listoissa -------------------------------------------------

export function LeadMiniRow({ lead, showProperty = true, showContact = true }: { lead: LeadItem; showProperty?: boolean; showContact?: boolean }) {
  const { users } = useStore();
  const owner = users.find((u) => u.id === lead.owner_id);
  return (
    <Link to={`/liidit/${lead.id}`} className="lead-mini">
      <span className={`stage-dot stage-${lead.stage}`} title={LEAD_STAGE_LABELS[lead.stage]} />
      <span className="lead-mini-main">
        <span className="lead-mini-title">{showContact ? leadName(lead) : lead.title ?? leadName(lead)}</span>
        <span className="muted small">
          {LEAD_STAGE_LABELS[lead.stage]}
          {showProperty && lead.property_title ? ` · ${lead.property_title}` : ""}
          {` · ${leadKindText(lead)}`}
        </span>
      </span>
      <WarmthBadge score={lead.score} showScore />
      {owner && <span className="hide-mobile small muted">{owner.name.split(" ")[0]}</span>}
    </Link>
  );
}

// --- Uusi liidi --------------------------------------------------------------------

export type NewLeadDefaults = { property_id?: number | null; contact?: { id: number; name: string | null } | null; source?: string };

export function NewLeadModal({ onClose, defaults = {} }: { onClose: () => void; defaults?: NewLeadDefaults }) {
  const { properties, users, me, toast } = useStore();
  const { navigate } = useRouter();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [property, setProperty] = useState<number | "">(defaults.property_id ?? "");
  const [source, setSource] = useState(defaults.source ?? "manuaalinen");
  const [owner, setOwner] = useState<number | "">(me?.id ?? "");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const contact = defaults.contact ?? null;
  const valid = contact || name.trim() || phone.trim() || email.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    try {
      const lead = await api.post<LeadItem & { contact_created?: boolean }>("/leads", {
        ...(contact ? { contact_id: contact.id } : { name, phone, email }),
        property_id: property === "" ? null : property,
        owner_id: owner === "" ? null : owner,
        source, message,
      });
      bumpLeads();
      toast(lead.contact_created === false && !contact ? "Liidi luotu olemassa olevalle henkilölle" : "Liidi luotu");
      onClose();
      if (contact) navigate(`/liidit/${lead.id}`);
    } catch (err) {
      toast((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <Modal title="Uusi liidi" onClose={onClose}>
      <form className="form" onSubmit={submit}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.requestSubmit(); }}>
        {contact ? (
          <div className="nl-contact">Henkilö: <strong>{contact.name ?? `#${contact.id}`}</strong></div>
        ) : (
          <>
            <input className="input-title" autoFocus placeholder="Nimi" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            <div className="grid-2">
              <label>Puhelin<input type="tel" inputMode="tel" placeholder="040 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" /></label>
              <label>Sähköposti<input type="email" inputMode="email" placeholder="nimi@esimerkki.fi" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></label>
            </div>
          </>
        )}
        <div className="grid-2">
          <label>Kohde
            <select value={property} onChange={(e) => setProperty(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Ei kohdetta</option>
              {properties.filter((p) => p.status !== "arkisto" || p.id === property).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
          <label>Lähde
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              {LEAD_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABELS[s]}</option>)}
            </select>
          </label>
          <label>Vastuuhenkilö
            <select value={owner} onChange={(e) => setOwner(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Ei vastuuhenkilöä</option>
              {users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </label>
        </div>
        <textarea className="input-desc nl-message" placeholder="Viesti tai muistiinpano (valinnainen)" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} />
        <div className="modal-foot">
          <span className="muted hide-mobile small">Olemassa oleva henkilö tunnistetaan sähköpostista tai puhelinnumerosta.</span>
          <button className="btn btn-primary" disabled={!valid || saving}>Luo liidi</button>
        </div>
      </form>
    </Modal>
  );
}

