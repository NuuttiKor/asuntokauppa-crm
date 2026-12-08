// Kohteen markkinointi: suunnitelma, kanavat, tarkistuslista, sähköpostilista ja tapahtumat.
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { Icon } from "./icons";
import { fmtDate, fmtEur } from "./ui";
import {
  EventModal, Progress, confirmDelete, fmtDay, fmtNum, todayIso,
} from "./marketingUi";
import {
  CHANNELS, CHANNEL_LABELS, CHANNEL_STATUSES, CHANNEL_STATUS_LABELS, CHECKLIST_PHASES, CHECKLIST_PHASE_LABELS,
  EMAIL_QUEUE_LABELS, EVENT_TYPE_LABELS, PAID_CHANNELS,
  type Channel, type ChannelRow, type ChecklistItem, type ChecklistPhase, type EmailQueueItem,
  type MarketingEvent, type MarketingPlan,
} from "../../shared/marketing";

type QueueRow = EmailQueueItem & { send_title: string | null; send_date: string | null; send_status: string | null };
interface Data {
  plan: MarketingPlan;
  channels: ChannelRow[];
  checklist: ChecklistItem[];
  email_queue: QueueRow[];
  events: MarketingEvent[];
}

/** Tekstikenttä, joka tallentaa, kun kentästä poistutaan. */
function BlurInput({
  value, onSave, type = "text", placeholder, mode, className,
}: { value: string | number | null; onSave: (v: string) => void; type?: string; placeholder?: string; mode?: "numeric" | "decimal"; className?: string }) {
  const [v, setV] = useState(value == null ? "" : String(value));
  useEffect(() => setV(value == null ? "" : String(value)), [value]);
  return (
    <input className={className} type={type} inputMode={mode} placeholder={placeholder ?? "–"} value={v}
      onChange={(e) => { setV(e.target.value); if (type === "date") onSave(e.target.value); }}
      onBlur={() => type !== "date" && v !== (value == null ? "" : String(value)) && onSave(v)}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
  );
}

function BlurTextarea({ value, onSave, placeholder }: { value: string | null; onSave: (v: string) => void; placeholder: string }) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  return (
    <textarea className="mk-textarea" rows={Math.max(2, v.split("\n").length)} placeholder={placeholder} value={v}
      onChange={(e) => setV(e.target.value)} onBlur={() => v !== (value ?? "") && onSave(v)} />
  );
}

function ChannelCard({ channel, row, onSave }: { channel: Channel; row: ChannelRow | undefined; onSave: (patch: Partial<ChannelRow>) => Promise<void> }) {
  const status = row?.status ?? "ei";
  const [open, setOpen] = useState(false);
  const paid = PAID_CHANNELS.includes(channel);
  const field = (k: keyof ChannelRow, label: string, opts: { type?: string; mode?: "numeric" | "decimal" } = {}) => (
    <label className="mk-field">
      <span>{label}</span>
      <BlurInput value={(row?.[k] as string | number | null) ?? null} type={opts.type} mode={opts.mode}
        onSave={(v) => onSave({ [k]: v === "" ? null : v } as Partial<ChannelRow>)} />
    </label>
  );
  const metrics = [
    paid && row?.spend_eur != null ? `${fmtNum(row.spend_eur)} €${row.budget_eur ? ` / ${fmtNum(row.budget_eur)} €` : ""}` : null,
    row?.clicks != null ? `${fmtNum(row.clicks)} klikkiä` : null,
    row?.leads != null ? `${fmtNum(row.leads)} yhteydenottoa` : null,
  ].filter(Boolean);
  const dates = [row?.start_date && fmtDate(row.start_date), row?.end_date && fmtDate(row.end_date)].filter(Boolean).join(" – ");
  return (
    <div className={`mk-channel ${status === "ei" ? "mk-channel-off" : ""}`}>
      <div className="mk-channel-head">
        <button type="button" className="mk-channel-name" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={`mk-caret ${open ? "mk-caret-open" : ""}`}>›</span>
          {CHANNEL_LABELS[channel]}
          {row?.data_source === "auto" && <span className="mk-auto" title={row.synced_at ? `Päivitetty automaattisesti ${fmtDate(row.synced_at)}` : "Automaattinen"}>auto</span>}
        </button>
        <label className={`mk-status-select mk-st-${status}`}>
          <select value={status} onChange={(e) => onSave({ status: e.target.value as ChannelRow["status"] })} aria-label={`${CHANNEL_LABELS[channel]} tila`}>
            {CHANNEL_STATUSES.map((s) => <option key={s} value={s}>{CHANNEL_STATUS_LABELS[s]}</option>)}
          </select>
        </label>
      </div>
      {!open && (dates || metrics.length > 0) && (
        <div className="mk-channel-sum muted small">{[dates, ...metrics].filter(Boolean).join(" · ")}</div>
      )}
      {open && (
        <div className="mk-channel-edit">
          {field("start_date", "Alkaa", { type: "date" })}
          {field("end_date", "Päättyy", { type: "date" })}
          {paid && field("budget_eur", "Budjetti €", { mode: "numeric" })}
          {paid && field("spend_eur", "Kulut €", { mode: "decimal" })}
          {paid && field("impressions", "Näytöt", { mode: "numeric" })}
          {field("clicks", "Klikit", { mode: "numeric" })}
          {field("leads", "Yhteydenotot", { mode: "numeric" })}
          <label className="mk-field mk-field-wide">
            <span>Linkki ilmoitukseen tai kampanjaan</span>
            <div className="mk-inline">
              <BlurInput value={row?.url ?? null} type="url" onSave={(v) => onSave({ url: v || null })} />
              {row?.url && <a className="icon-btn" href={row.url} target="_blank" rel="noreferrer" aria-label="Avaa"><Icon name="link" size={14} /></a>}
            </div>
          </label>
          <label className="mk-field mk-field-wide">
            <span>Muistiinpanot</span>
            <BlurInput value={row?.notes ?? null} onSave={(v) => onSave({ notes: v || null })} />
          </label>
          {row?.data_source === "auto" && (
            <div className="mk-field-wide muted small">Luvut päivittyvät automaattisesti{row.synced_at ? ` (viimeksi ${fmtDate(row.synced_at)})` : ""}. Käsin tehdyt muutokset korvautuvat seuraavassa päivityksessä.</div>
          )}
        </div>
      )}
    </div>
  );
}

export function PropertyMarketing({ propertyId }: { propertyId: number }) {
  const { toast, userName, properties, upsertProperty } = useStore();
  const [d, setD] = useState<Data | null>(null);
  const [newItem, setNewItem] = useState<{ label: string; phase: ChecklistPhase }>({ label: "", phase: "valmistelu" });
  const [eventModal, setEventModal] = useState<MarketingEvent | "new" | null>(null);
  const [showDone, setShowDone] = useState(false);

  const load = useCallback(async () => {
    try { setD(await api.get<Data>(`/marketing/property/${propertyId}`)); } catch (e) { toast((e as Error).message); }
  }, [propertyId, toast]);
  useEffect(() => { load(); }, [load]);

  // Päivittää kohteen "päivitetty"-ajan ja aikajanan näkymässä
  const refreshProperty = async () => {
    try { upsertProperty(await api.get(`/properties/${propertyId}`)); } catch { /* ei kriittinen */ }
  };
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast(ok);
      await load();
      refreshProperty();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (!d) return <section className="mk-section"><h3 className="section-title">Markkinointi</h3><div className="muted small">Ladataan…</div></section>;

  const p = properties.find((x) => x.id === propertyId);
  const chBy = new Map(d.channels.map((c) => [c.channel, c]));
  const spend = d.channels.reduce((s, c) => s + (c.spend_eur ?? 0), 0);
  const leads = d.channels.reduce((s, c) => s + (c.leads ?? 0), 0);
  const budget = d.plan.budget_eur ?? (d.channels.reduce((s, c) => s + (c.budget_eur ?? 0), 0) || null);
  const done = d.checklist.filter((c) => c.done).length;
  const activeQueue = d.email_queue.find((q) => q.status === "ehdolla" || q.status === "valittu");
  const lastSent = d.email_queue.find((q) => q.status === "lahetetty");
  const savePlan = (patch: Partial<MarketingPlan>) => run(() => api.patch(`/marketing/property/${propertyId}/plan`, patch));
  const t = todayIso();
  const upcoming = d.events.filter((e) => e.date >= t).reverse();
  const past = d.events.filter((e) => e.date < t);

  return (
    <section className="mk-section" id="markkinointi">
      <div className="section-head">
        <h3 className="section-title">Markkinointi</h3>
        <span className="muted small">{p?.status === "tuleva" ? "Tuleva kohde" : ""}</span>
      </div>

      <div className="mk-kpis">
        <label className="mk-kpi">
          <span className="muted small">Julkaisupäivä</span>
          <BlurInput className="mk-kpi-input" type="date" value={d.plan.publish_date} onSave={(v) => savePlan({ publish_date: v || null })} />
        </label>
        <label className="mk-kpi">
          <span className="muted small">Budjetti €</span>
          <BlurInput className="mk-kpi-input" mode="numeric" value={d.plan.budget_eur} placeholder={budget ? String(budget) : "–"} onSave={(v) => savePlan({ budget_eur: v === "" ? null : Number(v.replace(/\s/g, "")) })} />
        </label>
        <div className="mk-kpi">
          <span className="muted small">Kulut</span>
          <span className={`mk-kpi-val ${budget && spend > budget ? "mk-danger" : ""}`}>{fmtEur(spend)}</span>
        </div>
        <div className="mk-kpi">
          <span className="muted small">Yhteydenotot</span>
          <span className="mk-kpi-val">{fmtNum(leads)}</span>
        </div>
        <div className="mk-kpi">
          <span className="muted small">Tarkistuslista</span>
          <Progress done={done} total={d.checklist.length} />
        </div>
      </div>

      <h4 className="mk-sub">Kanavat</h4>
      <div className="mk-channels">
        {CHANNELS.map((ch) => (
          <ChannelCard key={ch} channel={ch} row={chBy.get(ch)}
            onSave={(patch) => run(() => api.patch(`/marketing/property/${propertyId}/channels/${ch}`, patch))} />
        ))}
      </div>

      <h4 className="mk-sub">Sähköpostilista</h4>
      <div className="mk-email-box">
        {activeQueue ? (
          <>
            <span className="mk-pill mk-st-valmis">{EMAIL_QUEUE_LABELS[activeQueue.status]}</span>
            <span className="small">
              {activeQueue.send_title
                ? <>Lähetyksessä <strong>{activeQueue.send_title}</strong>{activeQueue.send_date ? ` (${fmtDate(activeQueue.send_date)})` : ""}</>
                : "Odottaa valintaa seuraavaan lähetykseen"}
            </span>
            <span className="spacer" />
            <button className="btn btn-small" onClick={() => confirmDelete("kohteen sähköpostilistan jonosta") && run(() => api.del(`/marketing/email/queue/${activeQueue.id}`), "Poistettu jonosta")}>Poista jonosta</button>
          </>
        ) : (
          <>
            <span className="small muted">{lastSent ? `Lähetetty listalle viimeksi ${fmtDate(lastSent.send_date ?? lastSent.created_at)}.` : "Kohdetta ei ole vielä tarjottu sähköpostilistalle."}</span>
            <span className="spacer" />
            <button className="btn btn-small btn-primary" onClick={() => run(() => api.post("/marketing/email/queue", { property_id: propertyId }), "Kohde lisätty sähköpostilistan ehdokkaaksi")}>
              <Icon name="plus" size={12} />Ehdota listalle
            </button>
          </>
        )}
      </div>

      <div className="section-head mk-sub-head">
        <h4 className="mk-sub">Tarkistuslista</h4>
        <button className="btn btn-small" onClick={() => setShowDone(!showDone)}>{showDone ? "Piilota tehdyt" : `Näytä tehdyt (${done})`}</button>
      </div>
      <div className="mk-checklist">
        {CHECKLIST_PHASES.map((phase) => {
          const items = d.checklist.filter((c) => c.phase === phase);
          if (!items.length) return null;
          const visible = showDone ? items : items.filter((c) => !c.done);
          return (
            <div key={phase} className="mk-phase">
              <div className="mk-phase-head">
                <span>{CHECKLIST_PHASE_LABELS[phase]}</span>
                <Progress done={items.filter((c) => c.done).length} total={items.length} />
              </div>
              {visible.map((c) => (
                <div key={c.id} className={`mk-check ${c.done ? "mk-check-done" : ""}`}>
                  <label>
                    <input type="checkbox" checked={!!c.done} onChange={(e) => run(() => api.patch(`/marketing/checklist/${c.id}`, { done: e.target.checked }))} />
                    <span>{c.label}</span>
                  </label>
                  {c.done && c.done_by ? <span className="muted small">{userName(c.done_by)} {c.done_at ? fmtDate(c.done_at) : ""}</span> : null}
                  <button className="icon-btn mk-check-del" aria-label="Poista kohta" onClick={() => confirmDelete(`kohdan "${c.label}"`) && run(() => api.del(`/marketing/checklist/${c.id}`))}>
                    <Icon name="close" size={12} />
                  </button>
                </div>
              ))}
              {!visible.length && <div className="muted small mk-check-empty">Kaikki tehty ✓</div>}
            </div>
          );
        })}
        <form className="mk-check-add" onSubmit={(e) => {
          e.preventDefault();
          if (!newItem.label.trim()) return;
          run(() => api.post(`/marketing/property/${propertyId}/checklist`, newItem)).then(() => setNewItem({ ...newItem, label: "" }));
        }}>
          <input placeholder="Lisää oma kohta…" value={newItem.label} onChange={(e) => setNewItem({ ...newItem, label: e.target.value })} />
          <select value={newItem.phase} onChange={(e) => setNewItem({ ...newItem, phase: e.target.value as ChecklistPhase })}>
            {CHECKLIST_PHASES.map((ph) => <option key={ph} value={ph}>{CHECKLIST_PHASE_LABELS[ph]}</option>)}
          </select>
          <button className="btn" disabled={!newItem.label.trim()}>Lisää</button>
        </form>
      </div>

      <div className="section-head mk-sub-head">
        <h4 className="mk-sub">Esittelyt ja tapahtumat</h4>
        <button className="btn btn-small" onClick={() => setEventModal("new")}><Icon name="plus" size={12} />Lisää</button>
      </div>
      <div className="mini-list">
        {upcoming.map((e) => (
          <button key={e.id} className="mini-row mk-event-row" onClick={() => setEventModal(e)}>
            <span><span className={`mk-type mk-type-${e.type}`}>{EVENT_TYPE_LABELS[e.type]}</span> {e.title}</span>
            <span className="muted">{fmtDay(e.date)}{e.time ? ` klo ${e.time}` : ""}</span>
          </button>
        ))}
        {!upcoming.length && <div className="mini-row muted small">Ei tulevia tapahtumia. Lisää esimerkiksi esittely tai some-julkaisu.</div>}
        {past.length > 0 && <div className="mini-row muted small">Menneitä tapahtumia {past.length}, viimeisin {fmtDate(past[0].date)} ({past[0].title})</div>}
      </div>

      <h4 className="mk-sub">Markkinointisuunnitelma</h4>
      <div className="mk-plan">
        <label className="mk-field mk-field-wide"><span>Myyntiotsikko</span>
          <BlurInput value={d.plan.headline} placeholder="esim. Valoisa päätykaksio puistonäkymällä" onSave={(v) => savePlan({ headline: v })} />
        </label>
        <label className="mk-field mk-field-wide"><span>Valttikortit</span>
          <BlurTextarea value={d.plan.selling_points} placeholder="Kohteen parhaat puolet mainoksiin ja sähköpostiin" onSave={(v) => savePlan({ selling_points: v })} />
        </label>
        <label className="mk-field mk-field-wide"><span>Kohderyhmä</span>
          <BlurInput value={d.plan.target_group} placeholder="esim. ensiasunnon ostajat, sijoittajat" onSave={(v) => savePlan({ target_group: v })} />
        </label>
        <label className="mk-field mk-field-wide"><span>Muistiinpanot</span>
          <BlurTextarea value={d.plan.notes} placeholder="Sovitut asiat myyjän kanssa, ideat, aikataulu…" onSave={(v) => savePlan({ notes: v })} />
        </label>
        {d.plan.updated_by && <div className="muted small">Päivittänyt {userName(d.plan.updated_by)} {d.plan.updated_at ? fmtDate(d.plan.updated_at) : ""}</div>}
      </div>

      {eventModal && (
        <EventModal event={eventModal === "new" ? null : eventModal}
          defaults={{ property_id: propertyId, type: "esittely" }}
          onClose={() => setEventModal(null)} onSaved={() => { load(); refreshProperty(); }} />
      )}
    </section>
  );
}
