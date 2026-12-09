// Asiakkaan sivun kiinnostukset: jokainen liidi korttina, jossa vaihe ja seuraava askel muutetaan suoraan.
// Liidin oma sivu (viesti, alkuperä, menetyksen syy, historia) aukeaa Avaa-linkistä.
import { useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { fmtDate } from "../../components/ui";
import { bumpLeads, type LeadItem } from "../../leadsStore";
import { LEAD_STAGES, LEAD_STAGE_LABELS, type LeadStage } from "../../../shared/leads";
import { WarmthBadge, leadKindText } from "./common";

export function LeadCards({ leads, onChanged }: { leads: LeadItem[]; onChanged: (l: LeadItem) => void }) {
  const open = leads.filter((l) => l.stage !== "kauppa" && l.stage !== "menetetty");
  const closed = leads.filter((l) => !open.includes(l));
  const [showClosed, setShowClosed] = useState(false);
  return (
    <div className="lc-list">
      {open.map((l) => <LeadCard key={l.id} lead={l} onChanged={onChanged} />)}
      {!open.length && <div className="muted small">Ei avoimia kiinnostuksia.</div>}
      {closed.length > 0 && (
        <button className="link-btn small lc-more" onClick={() => setShowClosed(!showClosed)}>
          {showClosed ? "Piilota päättyneet" : `Näytä päättyneet (${closed.length})`}
        </button>
      )}
      {showClosed && closed.map((l) => <LeadCard key={l.id} lead={l} onChanged={onChanged} />)}
    </div>
  );
}

function LeadCard({ lead, onChanged }: { lead: LeadItem; onChanged: (l: LeadItem) => void }) {
  const { toast, userName } = useStore();
  const [next, setNext] = useState(lead.next_action ?? "");
  const [date, setDate] = useState(lead.next_action_date ?? "");
  useEffect(() => { setNext(lead.next_action ?? ""); setDate(lead.next_action_date ?? ""); }, [lead.next_action, lead.next_action_date]);
  const save = async (patch: Partial<LeadItem>) => {
    try {
      const l = await api.patch<LeadItem>(`/leads/${lead.id}`, patch);
      onChanged({ ...lead, ...l });
      bumpLeads();
    } catch (e) { toast((e as Error).message); }
  };
  const today = new Date().toISOString().slice(0, 10);
  const late = lead.next_action_date && lead.next_action_date < today && lead.stage !== "kauppa" && lead.stage !== "menetetty";
  return (
    <article className={`lc-card ${late ? "lc-late" : ""}`}>
      <div className="lc-top">
        <span className={`stage-dot stage-${lead.stage}`} />
        {lead.property_id
          ? <Link to={`/kohteet/${lead.property_id}/ostajat`} className="lc-title">{lead.property_title ?? lead.title}</Link>
          : <span className="lc-title">{lead.title ?? "Ei kohdetta"}</span>}
        <WarmthBadge score={lead.score} />
        <span className="spacer" />
        <Link to={`/liidit/${lead.id}`} className="prop-link small">Avaa →</Link>
      </div>
      <div className="muted small">{leadKindText(lead)} · {fmtDate(lead.created_at)}{lead.owner_id ? ` · ${userName(lead.owner_id)}` : ""}</div>
      {lead.message && <div className="lc-msg small">”{lead.message.length > 160 ? lead.message.slice(0, 160) + "…" : lead.message}”</div>}
      <div className="lc-fields">
        <label className="small">Vaihe
          <select value={lead.stage} onChange={(e) => save({ stage: e.target.value as LeadStage })}>
            {LEAD_STAGES.map((s) => <option key={s} value={s}>{LEAD_STAGE_LABELS[s]}</option>)}
          </select>
        </label>
        <label className="small lc-next">Seuraava askel
          <input value={next} placeholder="Esim. soita näytön jälkeen" onChange={(e) => setNext(e.target.value)}
            onBlur={() => next.trim() !== (lead.next_action ?? "") && save({ next_action: next.trim() || null })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        </label>
        <label className="small">Milloin
          <input type="date" value={date} onChange={(e) => { setDate(e.target.value); save({ next_action_date: e.target.value || null }); }} />
        </label>
      </div>
    </article>
  );
}
