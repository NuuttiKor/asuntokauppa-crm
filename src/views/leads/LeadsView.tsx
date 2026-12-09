// Liidit: myyntiputki. Tietokoneella kanban-sarakkeet (vedä ja pudota), puhelimella vaihevälilehdet + lista.
import { useMemo, useState, type DragEvent } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { Avatar, EmptyState, fmtDate } from "../../components/ui";
import { Icon } from "../../components/icons";
import { bumpLeads, useApiData, useCallsCount, useMediaQuery, type LeadItem } from "../../leadsStore";
import { LEAD_INTENTS, LEAD_INTENT_LABELS, LEAD_SOURCES, LEAD_SOURCE_LABELS, LEAD_STAGES, LEAD_STAGE_LABELS, type LeadIntent, type LeadStage, type Warmth } from "../../../shared/leads";
import { SuspiciousLeadsBanner } from "./EmailQuality";
import { IntentBadge, LIcon, WARMTHS, WARMTH_LABELS, WarmthBadge, leadName, todayStr } from "./common";

type Scope = "kaikki" | "omat";

/** Vaiheen vaihto; menetetyksi siirrettäessä kysytään syy. Palauttaa päivitetyn liidin tai null. */
export async function changeStage(lead: LeadItem, stage: LeadStage, toast: (m: string) => void): Promise<LeadItem | null> {
  if (lead.stage === stage) return null;
  const patch: Record<string, unknown> = { stage };
  if (stage === "menetetty") {
    const reason = window.prompt("Miksi liidi menetettiin? (valinnainen)", lead.lost_reason ?? "");
    if (reason === null) return null;
    patch.lost_reason = reason.trim() || null;
  }
  try {
    const updated = await api.patch<LeadItem>(`/leads/${lead.id}`, patch);
    toast(`${leadName(updated)} → ${LEAD_STAGE_LABELS[stage]}`);
    return updated;
  } catch (e) {
    toast((e as Error).message);
    return null;
  }
}

function LeadCard({ lead, onStage, draggable }: { lead: LeadItem; onStage: (l: LeadItem, s: LeadStage) => void; draggable: boolean }) {
  const { users } = useStore();
  const { navigate } = useRouter();
  const owner = users.find((u) => u.id === lead.owner_id);
  const open = lead.stage !== "kauppa" && lead.stage !== "menetetty";
  const overdue = open && lead.next_action_date && lead.next_action_date < todayStr();
  const today = open && lead.next_action_date === todayStr();
  return (
    <div
      className={`lb-card ${open ? "" : "lb-card-closed"}`}
      draggable={draggable}
      onDragStart={(e) => { e.dataTransfer.setData("text/lead", String(lead.id)); e.dataTransfer.effectAllowed = "move"; e.currentTarget.classList.add("lb-dragging"); }}
      onDragEnd={(e) => e.currentTarget.classList.remove("lb-dragging")}
      onClick={(e) => { if (!(e.target as HTMLElement).closest("select,a")) navigate(`/liidit/${lead.id}`); }}
      role="link"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && navigate(`/liidit/${lead.id}`)}
    >
      <div className="lb-card-top">
        <span className="lb-card-name">{leadName(lead)}</span>
        <WarmthBadge score={lead.score} />
      </div>
      {lead.property_title
        ? <div className="lb-card-prop"><Icon name="building" size={12} />{lead.property_title}</div>
        : <div className="lb-card-prop muted">Ei kohdetta</div>}
      {lead.next_action && open && <div className="lb-card-next">{lead.next_action}</div>}
      <div className="lb-card-foot">
        <IntentBadge lead={lead} />
        {lead.next_action_date && open && (
          <span className={`chip lb-date ${overdue ? "chip-danger" : ""} ${today ? "lb-today" : ""}`}>
            <Icon name="calendar" size={11} />{today ? "Tänään" : fmtDate(lead.next_action_date)}
          </span>
        )}
        <span className="spacer" />
        <label className="lb-stage-select" title="Vaihda vaihetta">
          <span className={`stage-dot stage-${lead.stage}`} />
          <span className="lb-stage-label">{LEAD_STAGE_LABELS[lead.stage]}</span>
          <select value={lead.stage} onChange={(e) => onStage(lead, e.target.value as LeadStage)} aria-label="Vaihe">
            {LEAD_STAGES.map((s) => <option key={s} value={s}>{LEAD_STAGE_LABELS[s]}</option>)}
          </select>
        </label>
        <Avatar user={owner} size={20} />
      </div>
    </div>
  );
}

export function LeadsView({ onNew }: { onNew: () => void }) {
  const { me, toast } = useStore();
  const mobile = useMediaQuery("(max-width: 860px)");
  const { data, setData, loading, error } = useApiData<LeadItem[]>("/leads");
  const [scope, setScope] = useState<Scope>(() => (localStorage.getItem("liidit-scope") as Scope) || "kaikki");
  const [source, setSource] = useState("");
  const [intent, setIntent] = useState<LeadIntent | "">("");
  const [warmth, setWarmth] = useState<Warmth | "">("");
  const [q, setQ] = useState("");
  const [mStage, setMStage] = useState<LeadStage>("uusi");
  const [over, setOver] = useState<LeadStage | null>(null);
  const calls = useCallsCount();

  const leads = useMemo(() => {
    let l = data ?? [];
    if (scope === "omat") l = l.filter((x) => x.owner_id === me?.id);
    if (source) l = l.filter((x) => x.source === source);
    if (intent) l = l.filter((x) => (x.intent ?? "yhteydenotto") === intent);
    if (warmth) l = l.filter((x) => x.score.warmth === warmth);
    if (q.trim()) {
      const s = q.trim().toLowerCase();
      l = l.filter((x) => [x.contact_name, x.contact_email, x.contact_phone, x.title, x.property_title].some((v) => v?.toLowerCase().includes(s)));
    }
    return l;
  }, [data, scope, source, intent, warmth, q, me]);

  const byStage = useMemo(() => {
    const m = Object.fromEntries(LEAD_STAGES.map((s) => [s, [] as LeadItem[]])) as Record<LeadStage, LeadItem[]>;
    for (const l of leads) m[l.stage].push(l);
    // Avoimet: kuumimmat ylimpänä; suljetut: uusimmat ylimpänä
    for (const s of LEAD_STAGES) {
      if (s === "kauppa" || s === "menetetty") m[s].sort((a, b) => (b.closed_at ?? b.updated_at).localeCompare(a.closed_at ?? a.updated_at));
      else m[s].sort((a, b) => b.score.score - a.score.score || b.updated_at.localeCompare(a.updated_at));
    }
    return m;
  }, [leads]);

  const onStage = async (lead: LeadItem, stage: LeadStage) => {
    if (lead.stage === stage) return;
    const prev = data;
    setData((d) => d?.map((x) => (x.id === lead.id ? { ...x, stage } : x)) ?? d);
    const updated = await changeStage(lead, stage, toast);
    if (updated) { setData((d) => d?.map((x) => (x.id === lead.id ? updated : x)) ?? d); bumpLeads(); }
    else setData(prev);
  };

  const onDrop = (e: DragEvent, stage: LeadStage) => {
    e.preventDefault();
    setOver(null);
    const id = Number(e.dataTransfer.getData("text/lead"));
    const lead = data?.find((x) => x.id === id);
    if (lead) onStage(lead, stage);
  };

  const setScopeSaved = (s: Scope) => { setScope(s); localStorage.setItem("liidit-scope", s); };
  const openCount = leads.filter((l) => l.stage !== "kauppa" && l.stage !== "menetetty").length;

  return (
    <>
      <header className="page-head">
        <h1>Liidit</h1>
        <div className="tabs">
          {(["kaikki", "omat"] as Scope[]).map((s) => (
            <button key={s} className={`tab ${scope === s ? "tab-active" : ""}`} onClick={() => setScopeSaved(s)}>
              {s === "kaikki" ? "Kaikki" : "Omat"}
            </button>
          ))}
        </div>
        <div className="lb-filters">
          <select className="chip-select" value={intent} onChange={(e) => setIntent(e.target.value as LeadIntent | "")} aria-label="Tyyppi">
            <option value="">Kaikki tyypit</option>
            {LEAD_INTENTS.map((i) => <option key={i} value={i}>{LEAD_INTENT_LABELS[i]}</option>)}
          </select>
          <select className="chip-select" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Lähde">
            <option value="">Kaikki lähteet</option>
            {LEAD_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABELS[s]}</option>)}
          </select>
          <select className="chip-select" value={warmth} onChange={(e) => setWarmth(e.target.value as Warmth | "")} aria-label="Lämpö">
            <option value="">Kaikki lämpötilat</option>
            {WARMTHS.map((w) => <option key={w} value={w}>{WARMTH_LABELS[w]}</option>)}
          </select>
        </div>
        <span className="muted small hide-mobile">{openCount} avointa</span>
        <input className="search hide-mobile" placeholder="Suodata…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary hide-mobile" onClick={onNew}><Icon name="plus" size={14} />Uusi liidi</button>
      </header>
      {calls > 0 && (
        <Link to="/asiakkaat/puhelut" className="lb-calls-banner">
          <LIcon name="phone" size={14} />
          <span><strong>{calls} {calls === 1 ? "uusi puhelinklikkaus" : "uutta puhelinklikkausta"}</strong> odottaa kirjausta</span>
          <span className="spacer" /><span className="lb-calls-go">Puhelut →</span>
        </Link>
      )}
      <SuspiciousLeadsBanner />

      {loading && !data ? <div className="lb-loading muted">Ladataan liidejä…</div>
        : error ? <EmptyState title="Liidejä ei voitu ladata">{error}</EmptyState>
        : !data?.length ? (
          <EmptyState title="Ei vielä liidejä">
            Liidit tulevat automaattisesti sivuston yhteydenottolomakkeista ja kirjatuista puheluista.
            <div style={{ marginTop: 12 }}><button className="btn btn-primary" onClick={onNew}><Icon name="plus" size={14} />Lisää liidi</button></div>
          </EmptyState>
        ) : mobile ? (
          <div className="lb-mobile">
            <div className="lb-mtabs" role="tablist">
              {LEAD_STAGES.map((s) => (
                <button key={s} role="tab" aria-selected={mStage === s} className={`lb-mtab ${mStage === s ? "lb-mtab-active" : ""}`} onClick={() => setMStage(s)}>
                  <span className={`stage-dot stage-${s}`} />{LEAD_STAGE_LABELS[s]}<span className="lb-count">{byStage[s].length}</span>
                </button>
              ))}
            </div>
            <div className="lb-mlist">
              {byStage[mStage].map((l) => <LeadCard key={l.id} lead={l} onStage={onStage} draggable={false} />)}
              {!byStage[mStage].length && <div className="lb-col-empty">Ei liidejä tässä vaiheessa</div>}
            </div>
          </div>
        ) : (
          <div className="lb-board">
            {LEAD_STAGES.map((s) => (
              <section key={s} className={`lb-col ${over === s ? "lb-col-over" : ""} ${s === "kauppa" || s === "menetetty" ? "lb-col-closed" : ""}`}
                onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== s) setOver(s); }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
                onDrop={(e) => onDrop(e, s)}>
                <header className="lb-col-head">
                  <span className={`stage-dot stage-${s}`} />
                  <span>{LEAD_STAGE_LABELS[s]}</span>
                  <span className="lb-count">{byStage[s].length}</span>
                  {s === "uusi" && (
                    <button className="icon-btn group-add" onClick={onNew} aria-label="Uusi liidi"><Icon name="plus" size={14} /></button>
                  )}
                </header>
                <div className="lb-col-body">
                  {byStage[s].map((l) => <LeadCard key={l.id} lead={l} onStage={onStage} draggable />)}
                  {!byStage[s].length && <div className="lb-col-empty">{s === "uusi" ? "Ei uusia liidejä" : "Vedä liidi tähän"}</div>}
                </div>
              </section>
            ))}
          </div>
        )}
    </>
  );
}
