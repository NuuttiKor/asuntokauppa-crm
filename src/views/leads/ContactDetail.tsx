// Henkilön tiedot: yhteystiedot, liidit, markkinointilupa, muistiinpanot ja sivustokäynnit.
import { ContactRentals } from "../rentals";
import { useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { useRouter } from "../../router";
import { Timeline } from "../../components/Timeline";
import { Icon } from "../../components/icons";
import { Avatar, EmptyState, fmtDate } from "../../components/ui";
import { bumpLeads, useApiData, type ContactDetailData, type ContactItem, type TimelineEvent } from "../../leadsStore";
import { CONTACT_KINDS, CONTACT_KIND_LABELS, type ContactKind } from "../../../shared/leads";
import { ContactActions, LIcon, NewLeadModal, ScoreCard, VisitorTimeline, fmtPhone, sourceLabel } from "./common";
import { ContactAvatar } from "./ContactsView";
import { BuyerProfileBox, MatchingProperties, PersonSales } from "../sales";
import { ContactAlertsBox } from "../alerts";
import { ContactPortalBox } from "../portal";
import { OriginCard } from "../mdata/OriginCard";
import { PersonalLinkCard } from "./PersonalLink";
import { LeadCards } from "./LeadCards";

function InputProp({ label, value, type, onSave }: { label: string; value: string | null; type: string; onSave: (v: string | null) => Promise<boolean> }) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  return (
    <div className="prop">
      <span className="prop-label">{label}</span>
      <div className="prop-value prop-input">
        <input type={type} value={v} placeholder="–" onChange={(e) => setV(e.target.value)}
          onBlur={async () => { if (v.trim() !== (value ?? "") && !(await onSave(v.trim() || null))) setV(value ?? ""); }}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      </div>
    </div>
  );
}

export function ContactDetail({ id }: { id: number }) {
  const { users, toast, userName } = useStore();
  const { navigate } = useRouter();
  const { data: c, setData, loading, error, reload } = useApiData<ContactDetailData>(`/contacts/${id}`);
  const { data: events } = useApiData<TimelineEvent[]>(`/contacts/${id}/timeline`);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [newLead, setNewLead] = useState(false);
  const [tab, setTab] = useState<"" | "kaupat" | "kaynnit" | "historia">("");
  // Kirjaa-ikkunan tallennus päivittää kiinnostukset.
  useEffect(() => {
    window.addEventListener("kirjaus:tallennettu", reload);
    return () => window.removeEventListener("kirjaus:tallennettu", reload);
  }, [reload]);
  useEffect(() => { setName(c?.name ?? ""); setNotes(c?.notes ?? ""); }, [c?.id, c?.name, c?.notes]);

  if (loading && !c) return <div className="lb-loading muted">Ladataan…</div>;
  if (error || !c) return <EmptyState title="Henkilöä ei löytynyt">{error}</EmptyState>;

  const save = async (patch: Partial<ContactItem>) => {
    try {
      const updated = await api.patch<ContactItem>(`/contacts/${c.id}`, patch);
      setData({ ...c, ...updated });
      bumpLeads();
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    }
  };
  const owner = users.find((u) => u.id === c.owner_id);
  const v = c.visitors;
  const sessions = v.reduce((s, x) => s + x.sessions, 0);
  const firstUtm = v.map((x) => x.first_utm).find(Boolean);

  return (
    <div className="detail">
      <header className="detail-head">
        <button className="icon-btn" onClick={() => (history.length > 1 ? history.back() : navigate("/asiakkaat"))} aria-label="Takaisin">
          <Icon name="back" />
        </button>
        <span className="muted">Asiakkaat › H-{c.id}</span>
        <span className="spacer" />
        <button className="btn btn-small hide-mobile" onClick={() => setNewLead(true)}><Icon name="plus" size={12} />Uusi kiinnostus</button>
        <button className="btn btn-primary" onClick={() => window.dispatchEvent(new Event("kirjaa:avaa"))}><Icon name="plus" size={14} />Kirjaa</button>
      </header>
      <div className="detail-body">
        <div className="detail-titlebox">
          <div className="cd-title">
            <ContactAvatar c={c} size={40} />
            <input className="detail-title" value={name} placeholder="Nimi" onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() !== (c.name ?? "") && save({ name: name.trim() || null })}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
          </div>
          <ContactActions phone={c.phone} email={c.email} />
          <textarea className="detail-desc" placeholder="Muistiinpanot henkilöstä…" value={notes}
            rows={Math.max(3, notes.split("\n").length + 1)} onChange={(e) => setNotes(e.target.value)}
            onBlur={() => notes !== (c.notes ?? "") && save({ notes: notes || null })} />
        </div>
        <main className="detail-main">
          <nav className="tabs tabs-scroll pd-tabs" aria-label="Asiakkaan tiedot">
            {([["", "Yleiskuva"], ["kaupat", "Kaupat ja tarjoukset"], ["kaynnit", "Käynnit ja alkuperä"], ["historia", "Historia"]] as const).map(([k, l]) => (
              <button key={k} className={`tab ${tab === k ? "tab-active" : ""}`} onClick={() => setTab(k)}>{l}</button>
            ))}
          </nav>
          {tab === "" && <>
            <section>
              <div className="section-head">
                <h3 className="section-title">Kiinnostukset ({c.leads.length})</h3>
                <button className="btn btn-small" onClick={() => setNewLead(true)}><Icon name="plus" size={12} />Lisää</button>
              </div>
              <LeadCards leads={c.leads} onChanged={(l) => setData({ ...c, leads: c.leads.map((x) => (x.id === l.id ? { ...x, ...l } : x)) })} />
            </section>
            <ContactPortalBox contactId={c.id} name={c.name} email={c.email} />
            <BuyerProfileBox contactId={c.id} />
            <MatchingProperties contactId={c.id} />
            <ContactAlertsBox contactId={c.id} />
            <ContactRentals contactId={c.id} />
          </>}
          {tab === "kaupat" && <PersonSales contactId={c.id} />}
          {tab === "kaynnit" && <>
            <ScoreCard score={c.score} title="Kiinnostus sivustolla" />
            <PersonalLinkCard contact={c} />
            <OriginCard contactId={c.id} />
            <VisitorTimeline events={events} />
          </>}
          {tab === "historia" && <Timeline entityType="contact" entityId={c.id} refreshKey={c.updated_at} />}
        </main>
        <aside className="detail-side">
          <div className="prop">
            <span className="prop-label">Tyyppi</span>
            <label className="prop-value">
              <LIcon name="people" size={14} />
              <select value={c.kind} onChange={(e) => save({ kind: e.target.value as ContactKind })} aria-label="Tyyppi">
                {CONTACT_KINDS.map((k) => <option key={k} value={k}>{CONTACT_KIND_LABELS[k]}</option>)}
              </select>
            </label>
          </div>
          <div className="prop">
            <span className="prop-label">Vastuuhenkilö</span>
            <label className="prop-value">
              <Avatar user={owner} size={18} />
              <select value={c.owner_id ?? ""} onChange={(e) => save({ owner_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Ei vastuuhenkilöä</option>
                {users.filter((u) => u.active || u.id === c.owner_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          </div>
          <InputProp label="Puhelin" type="tel" value={fmtPhone(c.phone) || null} onSave={(p) => save({ phone: p })} />
          <InputProp label="Sähköposti" type="email" value={c.email} onSave={(e) => save({ email: e })} />
          <div className="prop">
            <span className="prop-label">Markkinointilupa</span>
            <label className="cd-toggle">
              <input type="checkbox" checked={!!c.marketing_ok} onChange={(e) => save({ marketing_ok: e.target.checked ? 1 : 0 })} />
              <span className="cd-switch" aria-hidden />
              <span>{c.marketing_ok ? "Saa lähettää markkinointia" : "Ei markkinointia"}</span>
            </label>
          </div>
          <AcInfo tags={c.ac_tags} lists={c.ac_lists} />
          {v.length > 0 && (
            <div className="prop">
              <span className="prop-label">Sivustolla</span>
              <div className="muted small cd-visits">
                {sessions} käyntiä · ensimmäinen {fmtDate(v[v.length - 1].first_seen)}
                {firstUtm && <><br />Tuli: {Object.values(firstUtm).slice(0, 2).join(" / ")}</>}
              </div>
            </div>
          )}
          <div className="prop prop-meta muted">
            Lähde: {sourceLabel(c.source)}<br />
            {c.created_by ? `Lisännyt ${userName(c.created_by)}` : "Tuli sivustolta"} {fmtDate(c.created_at)}
          </div>
        </aside>
      </div>
      {newLead && <NewLeadModal onClose={() => setNewLead(false)} defaults={{ contact: { id: c.id, name: c.name } }} />}
    </div>
  );
}

// ActiveCampaignista tuodut listat ja tunnisteet (migraatio 0800_ac_tuonti.sql)
function AcInfo({ tags, lists }: { tags?: string | null; lists?: string | null }) {
  const parse = <T,>(s?: string | null): T[] => { try { return s ? (JSON.parse(s) as T[]) : []; } catch { return []; } };
  const t = parse<string>(tags);
  const l = parse<{ id: string; name: string; status: number }>(lists);
  if (!t.length && !l.length) return null;
  const STATUS: Record<number, string> = { 0: "vahvistamatta", 1: "tilaaja", 2: "peruttu", 3: "palautui" };
  return (
    <div className="prop">
      <span className="prop-label">ActiveCampaign</span>
      <div className="small" style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {l.map((x) => <span key={x.id} className="chip" title={STATUS[x.status] ?? ""}>{x.name}{x.status === 1 ? "" : ` (${STATUS[x.status] ?? "ei aktiivinen"})`}</span>)}
        {t.map((x) => <span key={x} className="chip muted">#{x}</span>)}
      </div>
    </div>
  );
}
