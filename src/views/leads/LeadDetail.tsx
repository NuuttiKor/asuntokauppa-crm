// Liidin tiedot: sama asettelu kuin tehtävällä (otsikko, sivupaneeli, pääosa).
import { useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { Timeline } from "../../components/Timeline";
import { Icon } from "../../components/icons";
import { Avatar, EmptyState, fmtDate } from "../../components/ui";
import { bumpLeads, useApiData, type LeadItem, type TimelineEvent } from "../../leadsStore";
import { LEAD_INTENTS, LEAD_INTENT_HELP, LEAD_INTENT_LABELS, LEAD_SOURCES, formLabel, LEAD_SOURCE_LABELS, LEAD_STAGES, LEAD_STAGE_LABELS, type LeadIntent, type LeadStage } from "../../../shared/leads";
import { ContactActions, LIcon, ScoreCard, VisitorTimeline, fmtPhone, leadName } from "./common";
import { changeStage } from "./LeadsView";
import { PersonSales } from "../sales";
import { OriginCard } from "../mdata/OriginCard";
import { EmailWarning } from "./EmailQuality";

function TextProp({ label, value, onSave, type = "text", placeholder = "–" }: {
  label: string; value: string | null; onSave: (v: string | null) => void; type?: string; placeholder?: string;
}) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  return (
    <div className="prop">
      <span className="prop-label">{label}</span>
      <div className="prop-value prop-input">
        <input type={type} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
          onBlur={() => v.trim() !== (value ?? "") && onSave(v.trim() || null)}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      </div>
    </div>
  );
}

export function LeadDetail({ id }: { id: number }) {
  const { users, properties, toast, userName } = useStore();
  const { navigate } = useRouter();
  const { data: lead, setData, loading, error } = useApiData<LeadItem>(`/leads/${id}`);
  const { data: events } = useApiData<TimelineEvent[]>(`/leads/${id}/timeline`);
  const [title, setTitle] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => { setTitle(lead?.title ?? ""); setMsg(lead?.message ?? ""); }, [lead?.id, lead?.title, lead?.message]);

  if (loading && !lead) return <div className="lb-loading muted">Ladataan…</div>;
  if (error || !lead) return <EmptyState title="Liidiä ei löytynyt">{error}</EmptyState>;

  const save = async (patch: Partial<LeadItem>) => {
    const prev = lead;
    setData({ ...lead, ...patch });
    try {
      setData(await api.patch<LeadItem>(`/leads/${lead.id}`, patch));
      bumpLeads();
    } catch (e) {
      setData(prev);
      toast((e as Error).message);
    }
  };
  const setStage = async (stage: LeadStage) => {
    const updated = await changeStage(lead, stage, toast);
    if (updated) { setData(updated); bumpLeads(); }
  };

  const owner = users.find((u) => u.id === lead.owner_id);
  const utm = lead.utm && Object.entries(lead.utm);

  return (
    <div className="detail">
      <header className="detail-head">
        <button className="icon-btn" onClick={() => (history.length > 1 ? history.back() : navigate("/asiakkaat/putki"))} aria-label="Takaisin">
          <Icon name="back" />
        </button>
        <span className="muted">Asiakkaat › {lead.contact_id ? <Link to={`/henkilot/${lead.contact_id}`} className="feed-link">{leadName(lead)}</Link> : leadName(lead)} › kiinnostus L-{lead.id}</span>
        <span className="spacer" />
        {lead.contact_id && <Link to={`/henkilot/${lead.contact_id}`} className="btn btn-small"><LIcon name="people" size={12} />Asiakkaan sivu</Link>}
        <button className="btn btn-primary" onClick={() => window.dispatchEvent(new Event("kirjaa:avaa"))}><Icon name="plus" size={14} />Kirjaa</button>
      </header>
      <div className="detail-body">
        <div className="detail-titlebox">
          <div className="ld-person">
            <span className="ld-name">{leadName(lead)}</span>
            <span className={`stage-badge stage-${lead.stage}`}>{LEAD_STAGE_LABELS[lead.stage]}</span>
          </div>
          <input className="ld-title" value={title} placeholder="Otsikko" onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() !== (lead.title ?? "") && save({ title: title.trim() || null })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
          <ContactActions phone={lead.contact_phone} email={lead.contact_email} />
        </div>
        <main className="detail-main">
          <EmailWarning leadId={lead.id} email={lead.contact_email ?? null} stage={lead.stage} />
          <section>
            <h3 className="section-title">Viesti</h3>
            <textarea className="detail-desc ld-message" placeholder="Ei viestiä. Kirjoita muistiinpano…" value={msg}
              rows={Math.max(2, msg.split("\n").length + Math.floor(msg.length / 70) + 1)} onChange={(e) => setMsg(e.target.value)}
              onBlur={() => msg !== (lead.message ?? "") && save({ message: msg || null })} />
          </section>
          <ScoreCard score={lead.score} />
          <PersonSales leadId={lead.id} contactId={lead.contact_id} propertyId={lead.property_id} />
          <OriginCard leadId={lead.id} />
          <VisitorTimeline events={events} />
          <Timeline entityType="lead" entityId={lead.id} refreshKey={lead.updated_at} />
        </main>
        <aside className="detail-side">
          <div className="prop">
            <span className="prop-label">Vaihe</span>
            <label className="prop-value">
              <span className={`stage-dot stage-${lead.stage}`} />
              <select value={lead.stage} onChange={(e) => setStage(e.target.value as LeadStage)}>
                {LEAD_STAGES.map((s) => <option key={s} value={s}>{LEAD_STAGE_LABELS[s]}</option>)}
              </select>
            </label>
          </div>
          {lead.stage === "menetetty" && (
            <TextProp label="Menetyksen syy" value={lead.lost_reason} onSave={(v) => save({ lost_reason: v })} placeholder="Miksi kauppa ei syntynyt?" />
          )}
          <div className="prop">
            <span className="prop-label">Vastuuhenkilö</span>
            <label className="prop-value">
              <Avatar user={owner} size={18} />
              <select value={lead.owner_id ?? ""} onChange={(e) => save({ owner_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Ei vastuuhenkilöä</option>
                {users.filter((u) => u.active || u.id === lead.owner_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          </div>
          <div className="prop">
            <span className="prop-label">Kohde</span>
            <label className="prop-value">
              <Icon name="building" size={14} />
              <select value={lead.property_id ?? ""} onChange={(e) => save({ property_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Ei kohdetta</option>
                {properties.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </label>
            {lead.property_id && <Link to={`/kohteet/${lead.property_id}`} className="prop-link">Avaa kohde →</Link>}
          </div>
          <div className="prop">
            <span className="prop-label">Lähde</span>
            <label className="prop-value">
              <LIcon name="leads" size={14} />
              <select value={lead.source} onChange={(e) => save({ source: e.target.value })}>
                {!LEAD_SOURCES.includes(lead.source as never) && <option value={lead.source}>{lead.source}</option>}
                {LEAD_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABELS[s]}</option>)}
              </select>
            </label>
          </div>
          <div className="prop">
            <span className="prop-label" title={LEAD_INTENT_HELP[(lead.intent ?? "yhteydenotto") as LeadIntent]}>Tyyppi</span>
            <label className="prop-value">
              <LIcon name="leads" size={14} />
              <select value={lead.intent ?? "yhteydenotto"} onChange={(e) => save({ intent: e.target.value as LeadIntent })}>
                {LEAD_INTENTS.map((i) => <option key={i} value={i}>{LEAD_INTENT_LABELS[i]}</option>)}
              </select>
            </label>
          </div>
          {lead.form && (
            <div className="prop">
              <span className="prop-label">Sivuston lomake</span>
              <span className="prop-value">{formLabel(lead.form)}</span>
            </div>
          )}
          <TextProp label="Seuraava toimenpide" value={lead.next_action} onSave={(v) => save({ next_action: v })} placeholder="Esim. soita näytön jälkeen" />
          <div className="prop">
            <span className="prop-label">Toimenpiteen päivä</span>
            <label className="prop-value">
              <Icon name="calendar" size={14} />
              <input type="date" value={lead.next_action_date ?? ""} onChange={(e) => save({ next_action_date: e.target.value || null })} />
            </label>
          </div>
          <div className="prop">
            <span className="prop-label">Yhteystiedot</span>
            <div className="ld-contact-lines">
              {lead.contact_phone && <a href={`tel:${lead.contact_phone}`}>{fmtPhone(lead.contact_phone)}</a>}
              {lead.contact_email && <a href={`mailto:${lead.contact_email}`}>{lead.contact_email}</a>}
              {!lead.contact_phone && !lead.contact_email && <span className="muted">–</span>}
            </div>
          </div>
          {utm && utm.length > 0 && (
            <div className="prop">
              <span className="prop-label">Kampanja</span>
              <div className="ld-utm">{utm.map(([k, v]) => <span key={k} className="chip" title={k}>{v}</span>)}</div>
            </div>
          )}
          <div className="prop prop-meta muted">
            {lead.created_by ? `Luonut ${userName(lead.created_by)}` : "Tuli sivustolta"} {fmtDate(lead.created_at)}
            {lead.closed_at && <><br />Suljettu {fmtDate(lead.closed_at)}</>}
          </div>
        </aside>
      </div>
    </div>
  );
}
