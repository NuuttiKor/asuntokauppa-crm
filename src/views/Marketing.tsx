// Markkinointi: tilannekuva, kanavat, sähköpostilista, kalenteri sekä mainonta ja haku (src/views/mdata).
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { Link, useRouter } from "../router";
import { Icon } from "../components/icons";
import { AdsTab } from "./mdata/AdsTab";
import { Avatar, EmptyState, fmtDate, fmtEur } from "../components/ui";
import {
  ChannelChip, EventModal, Progress, addDaysIso, confirmDelete, daysBetween, fmtDay, fmtNum, todayIso,
  useMarketingOverview,
} from "../components/marketingUi";
import { PROPERTY_STATUS_LABELS, type Property, type PropertyStatus } from "../../shared/constants";
import {
  CHANNELS, CHANNEL_LABELS, CHANNEL_SHORT, CHANNEL_STATUSES, CHANNEL_STATUS_LABELS, EMAIL_QUEUE_LABELS,
  EMAIL_SEND_LABELS, EMAIL_SEND_STATUSES, EVENT_TYPES, EVENT_TYPE_LABELS, PAID_CHANNELS, channelStatusLabel,
  type CalendarItem, type ChannelRow, type ChannelStatus, type EmailQueueItem, type EmailSend, type EmailSendStatus,
  type EventType, type MarketingAlert, type MarketingEvent, type MarketingOverview, type PropertyMarketingSummary,
} from "../../shared/marketing";

const TABS = [
  { key: "", label: "Tilannekuva" },
  { key: "sahkoposti", label: "Sähköpostilista" },
  { key: "kalenteri", label: "Kalenteri" },
  { key: "mainonta", label: "Mainonta ja haku" },
] as const;

export function MarketingView({ tab }: { tab: string }) {
  const { navigate } = useRouter();
  const current = TABS.find((t) => t.key === tab) ?? TABS[0];
  const board = tab === "kanavat" ? "kanavat" : "kohteet";
  return (
    <>
      <header className="page-head">
        <h1>Markkinointi</h1>
        <div className="tabs tabs-scroll">
          {TABS.map((t) => (
            <button key={t.key} className={`tab ${current.key === t.key ? "tab-active" : ""}`}
              onClick={() => navigate(t.key ? `/markkinointi/${t.key}` : "/markkinointi")}>{t.label}</button>
          ))}
        </div>
      </header>
      {current.key === "" && (
        <>
          <div className="rp-subtabs" role="tablist">
            <button role="tab" aria-selected={board === "kohteet"} className={`rp-subtab ${board === "kohteet" ? "on" : ""}`} onClick={() => navigate("/markkinointi")}>Kohteittain</button>
            <button role="tab" aria-selected={board === "kanavat"} className={`rp-subtab ${board === "kanavat" ? "on" : ""}`} onClick={() => navigate("/markkinointi/kanavat")}>Kanavataulukko</button>
          </div>
          {board === "kohteet" ? <BoardTab /> : <ChannelsTab />}
        </>
      )}
      {current.key === "sahkoposti" && <EmailTab />}
      {current.key === "kalenteri" && <CalendarTab />}
      {current.key === "mainonta" && <AdsTab />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Huomiot (käytetään myös etusivulla)
// ---------------------------------------------------------------------------

export function AlertList({ alerts, limit }: { alerts: MarketingAlert[]; limit?: number }) {
  const [all, setAll] = useState(false);
  if (!alerts.length) return <div className="mk-alert mk-alert-ok">Ei huomioitavaa. Kaikki näyttää hyvältä ✓</div>;
  const shown = limit && !all ? alerts.slice(0, limit) : alerts;
  return (
    <div className="mk-alerts">
      {shown.map((a, i) => {
        const body = <><span className={`mk-alert-dot mk-alert-${a.level}`} />{a.text}</>;
        return a.property_id
          ? <Link key={i} to={`/kohteet/${a.property_id}`} className="mk-alert">{body}</Link>
          : <Link key={i} to="/markkinointi/sahkoposti" className="mk-alert">{body}</Link>;
      })}
      {limit && alerts.length > limit && (
        <button className="mk-alert mk-alert-more" onClick={() => setAll(!all)}>{all ? "Näytä vähemmän" : `Näytä kaikki ${alerts.length}`}</button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tilannekuva: kohteet sarakkeittain tilan mukaan
// ---------------------------------------------------------------------------

const BOARD_COLUMNS: PropertyStatus[] = ["tuleva", "markkinoinnissa", "varattu", "myyty"];

function BoardCard({ p, s }: { p: Property; s: PropertyMarketingSummary | undefined }) {
  const { users } = useStore();
  const t = todayIso();
  const chs = s ? (Object.entries(s.channels) as [keyof typeof CHANNEL_LABELS, ChannelStatus][]) : [];
  let timing: string | null = null;
  if (p.status === "tuleva" && s?.publish_date) {
    const d = daysBetween(t, s.publish_date);
    timing = d > 0 ? `Julkaisu ${fmtDate(s.publish_date)} (${d} pv)` : d === 0 ? "Julkaisu tänään" : `Julkaisu myöhässä ${-d} pv`;
  } else if (p.status === "tuleva") timing = "Julkaisupäivä puuttuu";
  else if (p.status === "markkinoinnissa" && s?.marketing_since) timing = `Markkinoinnissa ${daysBetween(s.marketing_since, t)} pv`;
  else if (p.status === "myyty" && s?.sold_at) timing = `Myyty ${fmtDate(s.sold_at)}`;
  const trend = s && s.views_prev_7d > 0 ? Math.round(((s.views_7d - s.views_prev_7d) / s.views_prev_7d) * 100) : null;
  return (
    <Link to={`/kohteet/${p.id}`} className="mk-card">
      <div className="mk-card-top">
        <span className="mk-card-title">{p.title}</span>
        <Avatar user={users.find((u) => u.id === p.owner_id)} size={20} />
      </div>
      <div className="muted small">{[p.city, fmtEur(p.price)].filter(Boolean).join(" · ")}</div>
      {timing && <div className={`small ${timing.includes("myöhässä") || timing.includes("puuttuu") ? "mk-warn-text" : ""}`}>{timing}</div>}
      {chs.length > 0 && <div className="mk-chips">{chs.map(([ch, st]) => <ChannelChip key={ch} channel={ch} status={st} />)}</div>}
      <div className="mk-card-foot">
        {s && s.checklist_total > 0 && <Progress done={s.checklist_done} total={s.checklist_total} label="Tarkistuslista" />}
        <span className="stat small" title="Katselut 7 pv"><Icon name="eye" size={13} />{fmtNum(s?.views_7d ?? p.views_7d)}
          {trend !== null && <span className={trend >= 0 ? "mk-up" : "mk-down"}>{trend >= 0 ? "↑" : "↓"}{Math.abs(trend)}%</span>}
        </span>
        {s?.email_status && (s.email_status === "ehdolla" || s.email_status === "valittu") && <span className="mk-mini-tag" title={EMAIL_QUEUE_LABELS[s.email_status]}>✉ {s.email_status === "valittu" ? "valittu" : "ehdolla"}</span>}
      </div>
      {s?.next_event && <div className="small muted">📅 {fmtDay(s.next_event.date)} {EVENT_TYPE_LABELS[s.next_event.type]}</div>}
    </Link>
  );
}

function BoardTab() {
  const { properties, me } = useStore();
  const { data, error } = useMarketingOverview();
  const [mine, setMine] = useState(false);
  const [col, setCol] = useState<PropertyStatus>("markkinoinnissa");
  if (error) return <EmptyState title="Tietoja ei saatu">{error}</EmptyState>;
  if (!data) return <div className="page-pad muted">Ladataan…</div>;
  const sBy = new Map(data.summaries.map((s) => [s.property_id, s]));
  const list = properties.filter((p) => sBy.has(p.id) && (!mine || p.owner_id === me?.id));
  const byCol = (st: PropertyStatus) => {
    const l = list.filter((p) => p.status === st);
    if (st === "tuleva") return l.sort((a, b) => (sBy.get(a.id)?.publish_date ?? "9999").localeCompare(sBy.get(b.id)?.publish_date ?? "9999"));
    return l.sort((a, b) => (b.views_7d ?? 0) - (a.views_7d ?? 0));
  };
  return (
    <div className="mk-page">
      <MarketingKpis data={data} />
      <section>
        <h3 className="section-title">Huomiot</h3>
        <AlertList alerts={data.alerts} limit={6} />
      </section>
      <div className="mk-board-head">
        <h3 className="section-title">Kohteet tilan mukaan</h3>
        <label className="mk-toggle"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Vain omat</label>
      </div>
      <div className="tabs mk-board-tabs">
        {BOARD_COLUMNS.map((st) => (
          <button key={st} className={`tab ${col === st ? "tab-active" : ""}`} onClick={() => setCol(st)}>
            {PROPERTY_STATUS_LABELS[st]} <span className="muted">{byCol(st).length}</span>
          </button>
        ))}
      </div>
      <div className="mk-board">
        {BOARD_COLUMNS.map((st) => {
          const items = byCol(st);
          return (
            <div key={st} className={`mk-col ${col === st ? "mk-col-active" : ""}`}>
              <div className="mk-col-head">
                <span className={`dot dot-${st}`} />{PROPERTY_STATUS_LABELS[st]}{st === "myyty" ? " (90 pv)" : ""}
                <span className="muted">{items.length}</span>
                <span className="spacer" />
                <span className="muted small">{fmtEur(items.reduce((a, p) => a + (p.price ?? 0), 0))}</span>
              </div>
              {items.map((p) => <BoardCard key={p.id} p={p} s={sBy.get(p.id)} />)}
              {!items.length && <div className="muted small mk-col-empty">Ei kohteita</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MarketingKpis({ data }: { data: MarketingOverview }) {
  const t = data.totals;
  const running = data.summaries.reduce((a, s) => a + Object.values(s.channels).filter((x) => x === "kaynnissa").length, 0);
  const viewTrend = t.views_prev_7d ? Math.round(((t.views_7d - t.views_prev_7d) / t.views_prev_7d) * 100) : null;
  return (
    <section className="mk-kpi-row">
      <div className="stat-card"><span className="big">{running}</span><span className="muted small">kanavaa käynnissä</span></div>
      <div className="stat-card">
        <span className="big">{fmtNum(t.views_7d)}{viewTrend !== null && <span className={`mk-trend ${viewTrend >= 0 ? "mk-up" : "mk-down"}`}>{viewTrend >= 0 ? "↑" : "↓"}{Math.abs(viewTrend)}%</span>}</span>
        <span className="muted small">kohdesivujen katselua 7 pv</span>
      </div>
      <div className="stat-card"><span className="big">{fmtNum(t.leads)}</span><span className="muted small">yhteydenottoa kanavista</span></div>
      <div className="stat-card">
        <span className={`big ${t.budget_eur && t.spend_eur > t.budget_eur ? "mk-danger" : ""}`}>{fmtEur(t.spend_eur)}</span>
        <span className="muted small">kulut{t.budget_eur ? ` / budjetti ${fmtEur(t.budget_eur)}` : ""}</span>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Kanavat: kohteet × kanavat -taulukko
// ---------------------------------------------------------------------------

function ChannelsTab() {
  const { properties, toast } = useStore();
  const [rows, setRows] = useState<ChannelRow[] | null>(null);
  const [statuses, setStatuses] = useState<PropertyStatus[]>(["tuleva", "markkinoinnissa", "varattu"]);
  const load = useCallback(async () => {
    // Haetaan kaikkien näkyvien kohteiden kanavat koosteen kautta (yksi kysely kohdetta kohden olisi raskas)
    const all = await api.get<ChannelRow[]>("/marketing/channels").catch(() => null);
    if (all) setRows(all);
  }, []);
  useEffect(() => { load(); }, [load]);
  const visible = properties.filter((p) => statuses.includes(p.status)).sort((a, b) =>
    BOARD_COLUMNS.indexOf(a.status) - BOARD_COLUMNS.indexOf(b.status) || a.title.localeCompare(b.title, "fi"));
  if (!rows) return <div className="page-pad muted">Ladataan…</div>;
  const get = (pid: number, ch: string) => rows.find((r) => r.property_id === pid && r.channel === ch);
  const save = async (pid: number, ch: string, status: ChannelStatus) => {
    try {
      const r = await api.patch<ChannelRow>(`/marketing/property/${pid}/channels/${ch}`, { status });
      setRows((l) => [...(l ?? []).filter((x) => !(x.property_id === pid && x.channel === ch)), r]);
    } catch (e) { toast((e as Error).message); }
  };
  const toggle = (s: PropertyStatus) => setStatuses((l) => (l.includes(s) ? l.filter((x) => x !== s) : [...l, s]));
  return (
    <div className="mk-page">
      <div className="mk-board-head">
        <div className="tabs tabs-scroll">
          {BOARD_COLUMNS.map((s) => (
            <button key={s} className={`tab ${statuses.includes(s) ? "tab-active" : ""}`} onClick={() => toggle(s)}>{PROPERTY_STATUS_LABELS[s]}</button>
          ))}
        </div>
      </div>
      <p className="muted small mk-help">Verkkosivu, sähköpostilista ja mainostileihin kytketyt kampanjat päivittyvät automaattisesti. Muiden kanavien tilan voi vaihtaa suoraan taulukosta.</p>
      {visible.length === 0 ? <EmptyState title="Ei kohteita valituilla tiloilla" /> : (
        <div className="mk-matrix-wrap">
          <table className="mk-matrix">
            <thead>
              <tr>
                <th>Kohde</th>
                {CHANNELS.map((ch) => <th key={ch} title={CHANNEL_LABELS[ch]}>{CHANNEL_SHORT[ch]}</th>)}
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.id}>
                  <th><Link to={`/kohteet/${p.id}`} className="mk-matrix-prop"><span className={`dot dot-${p.status}`} />{p.title}</Link></th>
                  {CHANNELS.map((ch) => {
                    const r = get(p.id, ch);
                    const st = r?.status ?? "ei";
                    if (r?.auto_locked) return (
                      <td key={ch}>
                        <span className={`mk-cell mk-cell-auto mk-st-${st}`} title={`${CHANNEL_LABELS[ch]}: päivittyy automaattisesti`}>
                          {st === "ei" && ch !== "website" ? "–" : channelStatusLabel(ch, st, true)}
                        </span>
                      </td>
                    );
                    return (
                      <td key={ch}>
                        <label className={`mk-cell mk-st-${st}`}>
                          <span>{st === "ei" ? "–" : CHANNEL_STATUS_LABELS[st]}</span>
                          <select value={st} onChange={(e) => save(p.id, ch, e.target.value as ChannelStatus)} aria-label={`${p.title}: ${CHANNEL_LABELS[ch]}`}>
                            {CHANNEL_STATUSES.map((s) => <option key={s} value={s}>{CHANNEL_STATUS_LABELS[s]}</option>)}
                          </select>
                        </label>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>Käynnissä</th>
                {CHANNELS.map((ch) => {
                  const ids = new Set(visible.map((p) => p.id));
                  const r = rows.filter((x) => x.channel === ch && ids.has(x.property_id));
                  const spend = r.reduce((a, x) => a + (x.spend_eur ?? 0), 0);
                  return (
                    <td key={ch} className="small">
                      {r.filter((x) => x.status === "kaynnissa").length}
                      {PAID_CHANNELS.includes(ch) && spend > 0 && <div className="muted">{fmtEur(spend)}</div>}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sähköpostilista: ehdokkaat, lähetykset ja historia
// ---------------------------------------------------------------------------

type EmailData = { sends: EmailSend[]; queue: EmailQueueItem[] };

function propertyText(p: Property, headline?: string | null) {
  return [
    headline || p.title,
    [p.address, p.city].filter(Boolean).join(", "),
    [p.rooms, p.size_m2 != null ? `${p.size_m2.toLocaleString("fi-FI")} m²` : null, p.price != null ? `${fmtEur(p.price)} (velaton)` : null].filter(Boolean).join(" · "),
    p.site_url ?? "",
  ].filter(Boolean).join("\n");
}

function SendCard({ s, items, onChange }: { s: EmailSend; items: EmailQueueItem[]; onChange: () => void }) {
  const { properties, toast, userName } = useStore();
  const [open, setOpen] = useState(s.status !== "lahetetty");
  const patch = async (b: Partial<EmailSend>) => {
    try { await api.patch(`/marketing/email/sends/${s.id}`, b); onChange(); } catch (e) { toast((e as Error).message); }
  };
  const field = (k: keyof EmailSend, label: string, type = "text", mode?: "numeric") => (
    <label className="mk-field">
      <span>{label}</span>
      <input type={type} inputMode={mode} defaultValue={(s[k] as string | number | null) ?? ""} key={`${s.id}-${k}-${s[k]}`}
        onBlur={(e) => e.target.value !== String(s[k] ?? "") && patch({ [k]: e.target.value || null } as Partial<EmailSend>)}
        onChange={(e) => type === "date" && patch({ [k]: e.target.value || null } as Partial<EmailSend>)} />
    </label>
  );
  const copy = async () => {
    const txt = items.map((q) => properties.find((p) => p.id === q.property_id)).filter(Boolean).map((p) => propertyText(p!)).join("\n\n");
    try { await navigator.clipboard.writeText(txt); toast("Kohteiden tiedot kopioitu leikepöydälle"); } catch { toast("Kopiointi ei onnistunut"); }
  };
  const openRate = s.recipients && s.opens != null ? Math.round((s.opens / s.recipients) * 100) : null;
  const clickRate = s.recipients && s.clicks != null ? Math.round((s.clicks / s.recipients) * 100) : null;
  return (
    <div className={`mk-send ${s.status === "lahetetty" ? "mk-send-sent" : ""}`}>
      <div className="mk-send-head">
        <button className="mk-channel-name" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={`mk-caret ${open ? "mk-caret-open" : ""}`}>›</span>{s.title}
        </button>
        <span className="muted small">{s.planned_date ? fmtDate(s.planned_date) : "ei päivää"}</span>
        <label className={`mk-status-select mk-send-${s.status}`}>
          <select value={s.status} onChange={(e) => patch({ status: e.target.value as EmailSendStatus })}>
            {EMAIL_SEND_STATUSES.map((st) => <option key={st} value={st}>{EMAIL_SEND_LABELS[st]}</option>)}
          </select>
        </label>
      </div>
      <div className="small muted">
        {items.length} kohdetta
        {s.status === "lahetetty" && s.recipients ? ` · ${fmtNum(s.recipients)} vastaanottajaa` : ""}
        {openRate !== null ? ` · avattu ${openRate} %` : ""}{clickRate !== null ? ` · klikattu ${clickRate} %` : ""}
        {s.data_source === "auto" ? " · päivittyy ActiveCampaignista" : ""}
      </div>
      {open && (
        <>
          <div className="mk-send-items">
            {items.map((q, i) => {
              const p = properties.find((x) => x.id === q.property_id);
              return (
                <div key={q.id} className="mk-send-item">
                  <span className="muted small">{i + 1}.</span>
                  <Link to={`/kohteet/${q.property_id}`} className="feed-link">{p?.title ?? `K-${q.property_id}`}</Link>
                  <span className="muted small">{p ? fmtEur(p.price) : ""}</span>
                  <span className="spacer" />
                  {s.status !== "lahetetty" && (
                    <button className="btn btn-small" onClick={async () => { await api.patch(`/marketing/email/queue/${q.id}`, { send_id: null }).catch((e) => toast(e.message)); onChange(); }}>Poista</button>
                  )}
                </div>
              );
            })}
            {!items.length && <div className="muted small">Valitse kohteita ehdokkaista.</div>}
          </div>
          <div className="mk-send-edit">
            {field("title", "Nimi")}
            {field("planned_date", "Lähetyspäivä", "date")}
            {field("subject", "Otsikkorivi")}
            {field("ac_campaign_id", "ActiveCampaign-kampanjan tunniste")}
            {s.status === "lahetetty" && field("recipients", "Vastaanottajia", "text", "numeric")}
            {s.status === "lahetetty" && field("opens", "Avauksia", "text", "numeric")}
            {s.status === "lahetetty" && field("clicks", "Klikkauksia", "text", "numeric")}
          </div>
          <div className="mk-send-actions">
            <button className="btn btn-small" onClick={copy} disabled={!items.length}>Kopioi kohteiden tiedot</button>
            <span className="spacer" />
            <span className="muted small">Luonut {userName(s.created_by)}</span>
            {s.status !== "lahetetty" && (
              <button className="btn btn-small" onClick={async () => {
                if (!confirmDelete(`lähetyksen "${s.title}"`)) return;
                await api.del(`/marketing/email/sends/${s.id}`).catch((e) => toast(e.message));
                onChange();
              }}>Poista lähetys</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function EmailTab() {
  const { properties, toast, userName } = useStore();
  const [d, setD] = useState<EmailData | null>(null);
  const [add, setAdd] = useState("");
  const load = useCallback(async () => {
    try { setD(await api.get<EmailData>("/marketing/email")); } catch (e) { toast((e as Error).message); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);
  if (!d) return <div className="page-pad muted">Ladataan…</div>;

  const open = d.sends.filter((s) => s.status !== "lahetetty");
  const sent = d.sends.filter((s) => s.status === "lahetetty");
  const candidates = d.queue.filter((q) => q.status === "ehdolla");
  const inQueue = new Set(d.queue.filter((q) => q.status === "ehdolla" || q.status === "valittu").map((q) => q.property_id));
  const everListed = new Set(d.queue.map((q) => q.property_id));
  const suggestions = properties.filter((p) => (p.status === "markkinoinnissa" || p.status === "tuleva") && !everListed.has(p.id));
  const addable = properties.filter((p) => !inQueue.has(p.id) && p.status !== "arkisto" && p.status !== "myyty");

  const propose = async (pid: number) => {
    try { await api.post("/marketing/email/queue", { property_id: pid }); toast("Lisätty ehdokkaaksi"); load(); } catch (e) { toast((e as Error).message); }
  };
  const newSend = async () => {
    const date = addDaysIso(todayIso(), 7);
    try {
      await api.post("/marketing/email/sends", { title: `Uutiskirje ${fmtDate(date)}`, planned_date: date });
      load();
    } catch (e) { toast((e as Error).message); }
  };
  const assign = async (q: EmailQueueItem, value: string) => {
    try {
      if (value === "hylatty") await api.patch(`/marketing/email/queue/${q.id}`, { status: "hylatty" });
      else if (value === "poista") { if (!confirmDelete("ehdokkaan")) return; await api.del(`/marketing/email/queue/${q.id}`); }
      else await api.patch(`/marketing/email/queue/${q.id}`, { send_id: Number(value) });
      load();
    } catch (e) { toast((e as Error).message); }
  };

  return (
    <div className="mk-page mk-email">
      <section className="mk-email-col">
        <div className="section-head">
          <h3 className="section-title">Ehdokkaat listalle ({candidates.length})</h3>
        </div>
        <div className="mini-list">
          {candidates.map((q) => {
            const p = properties.find((x) => x.id === q.property_id);
            return (
              <div key={q.id} className="mini-row mk-cand">
                <div className="mk-cand-main">
                  <Link to={`/kohteet/${q.property_id}`} className="feed-link">{p?.title ?? `K-${q.property_id}`}</Link>
                  <div className="muted small">
                    {p ? `${PROPERTY_STATUS_LABELS[p.status]} · ${fmtEur(p.price)}` : ""} · ehdotti {userName(q.added_by)}
                  </div>
                </div>
                <select className="mk-cand-select" value="" onChange={(e) => assign(q, e.target.value)} aria-label="Valitse lähetys">
                  <option value="" disabled>Lisää lähetykseen…</option>
                  {open.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                  <option value="hylatty">Ei tällä kertaa</option>
                  <option value="poista">Poista ehdokkaista</option>
                </select>
              </div>
            );
          })}
          {!candidates.length && <div className="mini-row muted small">Ei ehdokkaita. Ehdota kohdetta alta tai kohteen sivulta.</div>}
        </div>
        <form className="mk-check-add" onSubmit={(e) => { e.preventDefault(); if (add) { propose(Number(add)); setAdd(""); } }}>
          <select value={add} onChange={(e) => setAdd(e.target.value)}>
            <option value="">Valitse kohde…</option>
            {addable.map((p) => <option key={p.id} value={p.id}>{p.title} ({PROPERTY_STATUS_LABELS[p.status]})</option>)}
          </select>
          <button className="btn" disabled={!add}>Ehdota</button>
        </form>
        {suggestions.length > 0 && (
          <>
            <h3 className="section-title mk-gap">Eivät ole olleet listalla</h3>
            <div className="mini-list">
              {suggestions.slice(0, 8).map((p) => (
                <div key={p.id} className="mini-row">
                  <Link to={`/kohteet/${p.id}`}>{p.title} <span className="muted small">{PROPERTY_STATUS_LABELS[p.status]}</span></Link>
                  <button className="btn btn-small" onClick={() => propose(p.id)}>Ehdota</button>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
      <section className="mk-email-col">
        <div className="section-head">
          <h3 className="section-title">Tulevat lähetykset</h3>
          <button className="btn btn-small btn-primary" onClick={newSend}><Icon name="plus" size={12} />Uusi lähetys</button>
        </div>
        {open.map((s) => <SendCard key={s.id} s={s} items={d.queue.filter((q) => q.send_id === s.id && q.status === "valittu")} onChange={load} />)}
        {!open.length && <div className="mini-list"><div className="mini-row muted small">Ei suunniteltuja lähetyksiä.</div></div>}
        {sent.length > 0 && <h3 className="section-title mk-gap">Lähetetyt</h3>}
        {sent.map((s) => <SendCard key={s.id} s={s} items={d.queue.filter((q) => q.send_id === s.id)} onChange={load} />)}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Kalenteri: tulevat julkaisut, mainosten alut ja loput, lähetykset, esittelyt
// ---------------------------------------------------------------------------

function mondayOf(iso: string) {
  const d = new Date(iso + "T12:00:00");
  const wd = (d.getDay() + 6) % 7;
  return addDaysIso(iso, -wd);
}
function weekNumber(iso: string) {
  const d = new Date(iso + "T12:00:00");
  const target = new Date(d.valueOf());
  target.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 3);
  const firstThursday = new Date(target.getFullYear(), 0, 4);
  return 1 + Math.round(((target.getTime() - firstThursday.getTime()) / 86400000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7);
}

export function CalendarList({ items, onOpen, onToggle, compact }: {
  items: CalendarItem[];
  onOpen?: (it: CalendarItem) => void;
  onToggle?: (it: CalendarItem) => void;
  compact?: boolean;
}) {
  const { users, properties } = useStore();
  const t = todayIso();
  const days = [...new Set(items.map((i) => i.date))];
  return (
    <div className="mk-cal">
      {days.map((day) => (
        <div key={day} className={`mk-cal-day ${day === t ? "mk-cal-today" : ""} ${day < t ? "mk-cal-past" : ""}`}>
          <div className="mk-cal-date">{day === t ? "Tänään" : fmtDay(day)}</div>
          <div className="mk-cal-items">
            {items.filter((i) => i.date === day).map((it) => {
              const p = properties.find((x) => x.id === it.property_id);
              const inner = (
                <>
                  <span className={`mk-type mk-type-${it.type}`}>{EVENT_TYPE_LABELS[it.type]}</span>
                  <span className={`mk-cal-title ${it.done ? "mk-done" : ""}`}>
                    {it.time && <strong>{it.time} </strong>}{it.title}
                    {!compact && it.event_id && p && !it.title.includes(p.title) && <span className="muted"> · {p.title}</span>}
                  </span>
                  <Avatar user={users.find((u) => u.id === it.owner_id)} size={18} />
                </>
              );
              return (
                <div key={it.key} className="mk-cal-item">
                  {it.event_id && onToggle ? (
                    <input type="checkbox" checked={it.done} onChange={() => onToggle(it)} aria-label="Tehty" />
                  ) : <span className="mk-cal-auto" title="Muodostuu automaattisesti kohteen tiedoista">•</span>}
                  {it.event_id && onOpen ? (
                    <button className="mk-cal-link" onClick={() => onOpen(it)}>{inner}</button>
                  ) : (
                    <Link to={it.send_id ? "/markkinointi/sahkoposti" : it.property_id ? `/kohteet/${it.property_id}` : "/markkinointi/kalenteri"} className="mk-cal-link">{inner}</Link>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
      {!days.length && <div className="muted small mk-cal-empty">Ei tapahtumia tällä aikavälillä.</div>}
    </div>
  );
}

function CalendarTab() {
  const { toast } = useStore();
  const [start, setStart] = useState(() => mondayOf(todayIso()));
  const [items, setItems] = useState<CalendarItem[] | null>(null);
  const [types, setTypes] = useState<EventType[]>([...EVENT_TYPES]);
  const [modal, setModal] = useState<MarketingEvent | "new" | null>(null);
  const weeks = 4;
  const end = addDaysIso(start, weeks * 7 - 1);
  const load = useCallback(async () => {
    try { setItems(await api.get<CalendarItem[]>(`/marketing/calendar?from=${start}&to=${end}`)); } catch (e) { toast((e as Error).message); }
  }, [start, end, toast]);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => (items ?? []).filter((i) => types.includes(i.type)), [items, types]);
  const openItem = async (it: CalendarItem) => {
    if (!it.event_id) return;
    try {
      const ev = await api.get<MarketingEvent>(`/marketing/events/${it.event_id}`);
      setModal(ev);
    } catch (e) { toast((e as Error).message); }
  };
  const toggle = async (it: CalendarItem) => {
    if (!it.event_id) return;
    try { await api.patch(`/marketing/events/${it.event_id}`, { done: !it.done }); load(); } catch (e) { toast((e as Error).message); }
  };
  const flip = (t: EventType) => setTypes((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]));

  return (
    <div className="mk-page">
      <div className="mk-board-head">
        <div className="mk-cal-nav">
          <button className="icon-btn" aria-label="Edelliset viikot" onClick={() => setStart(addDaysIso(start, -7 * weeks))}><Icon name="back" /></button>
          <button className="btn btn-small" onClick={() => setStart(mondayOf(todayIso()))}>Tämä viikko</button>
          <button className="icon-btn mk-flip" aria-label="Seuraavat viikot" onClick={() => setStart(addDaysIso(start, 7 * weeks))}><Icon name="back" /></button>
          <span className="small">vk {weekNumber(start)}–{weekNumber(end)} · {fmtDate(start)}–{fmtDate(end)}</span>
        </div>
        <button className="btn btn-primary btn-small" onClick={() => setModal("new")}><Icon name="plus" size={12} />Uusi tapahtuma</button>
      </div>
      <div className="tabs tabs-scroll">
        {EVENT_TYPES.map((t) => (
          <button key={t} className={`tab ${types.includes(t) ? "tab-active" : ""}`} onClick={() => flip(t)}>{EVENT_TYPE_LABELS[t]}</button>
        ))}
      </div>
      {!items ? <div className="muted">Ladataan…</div> : (
        Array.from({ length: weeks }, (_, w) => {
          const ws = addDaysIso(start, w * 7);
          const we = addDaysIso(ws, 6);
          const wi = filtered.filter((i) => i.date >= ws && i.date <= we);
          return (
            <section key={ws}>
              <h3 className="section-title">Viikko {weekNumber(ws)} <span className="muted">{fmtDate(ws)}–{fmtDate(we)}</span></h3>
              <CalendarList items={wi} onOpen={openItem} onToggle={toggle} />
            </section>
          );
        })
      )}
      <p className="muted small mk-help">Julkaisupäivät, kanavien alku- ja loppupäivät sekä sähköpostilähetykset tulevat kalenteriin automaattisesti kohteiden tiedoista (• merkki).</p>
      {modal && <EventModal event={modal === "new" ? null : modal} onClose={() => setModal(null)} onSaved={load} />}
    </div>
  );
}
