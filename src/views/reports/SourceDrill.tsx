// Lähteet-sivun erittely: kanavan, kampanjan, yhteydenottotavan tai kiinnostuksen merkin rivistä (tai yksittäisestä luvusta)
// aukeaa ikkuna, jossa näkyy, keistä ja mistä luku koostuu. Riveiltä pääsee liidin, henkilön, kohteen tai puhelun sivulle.
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { Link } from "../../router";
import { Modal } from "../../components/ui";
import { LEAD_INTENT_HELP, LEAD_STAGES, interestType, type InterestType } from "../../../shared/leads";
import { REPORT_CHANNEL_LABELS, type ReportChannel, type SourceDetails, type SourceDetailLead } from "../../../shared/reports";
import { StageBadge, leadKindText } from "../leads/common";
import { num } from "./common";

export type DrillTab = "visitors" | "contacts" | "interest" | "calls" | "showings" | "offers" | "deals";

export interface DrillFilter {
  channel?: ReportChannel;
  campaign?: string;            // CampaignStat.key
  source?: string;              // yhteydenottotapa (liidin lähde); "puhelinklikkaus" = puhelut ilman liidiä
  interestType?: InterestType;  // kiinnostuksen merkin ryhmä
}

export interface Drill {
  title: string;
  tab: DrillTab;
  filter: DrillFilter;
}

const TAB_LABELS: Record<DrillTab, string> = {
  visitors: "Kävijät",
  contacts: "Yhteydenotot",
  interest: "Kiinnostuksen merkit",
  calls: "Puhelut",
  showings: "Näyttöön edenneet",
  offers: "Tarjoukseen edenneet",
  deals: "Kaupat",
};
const TAB_HELP: Record<DrillTab, string> = {
  visitors: "Uudet kävijät sivustolla tällä ajanjaksolla, ensimmäisen käynnin lähteen mukaan. Nimi näkyy, jos kävijä on myöhemmin tunnistettu.",
  contacts: LEAD_INTENT_HELP.yhteydenotto,
  interest: LEAD_INTENT_HELP.kiinnostus,
  calls: "Puhelinnumeron klikkaukset sivustolla, joista ei ole (vielä) tehty liidiä.",
  showings: "Jakson aikana tulleet ostajat (yhteydenotot ja kiinnostuksen merkit), jotka ovat edenneet vähintään näyttöön.",
  offers: "Jakson aikana tulleet ostajat, jotka ovat edenneet vähintään tarjoukseen.",
  deals: "Jakson aikana tulleet ostajat, joiden liidi on päätynyt kauppaan.",
};

const IDX_NAYTTO = LEAD_STAGES.indexOf("naytto");
const IDX_TARJOUS = LEAD_STAGES.indexOf("tarjous");
const PAGE = 100;

const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("fi-FI", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
const pathOf = (url: string | null) => {
  if (!url) return null;
  try { const u = new URL(url); return decodeURIComponent(u.pathname) + (u.search ? "…" : ""); } catch { return url; }
};

/** Erittelyn data haetaan kerran ajanjaksoa kohden ja suodatetaan selaimessa. */
const cache = new Map<string, Promise<SourceDetails>>();
export function useSourceDetails(from: string, to: string, enabled: boolean) {
  const [data, setData] = useState<SourceDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const key = `${from}|${to}`;
    let p = cache.get(key);
    if (!p) {
      p = api.get<SourceDetails>(`/reports/sources/details?from=${from}&to=${to}`);
      cache.set(key, p);
      p.catch(() => cache.delete(key));
      setTimeout(() => cache.delete(key), 120000); // tuore data, kun ikkuna avataan myöhemmin uudelleen
    }
    let alive = true;
    setData(null);
    p.then((d) => alive && (setData(d), setError(null))).catch((e) => alive && setError((e as Error).message));
    return () => { alive = false; };
  }, [from, to, enabled]);
  return { data, error };
}

function filterRows(d: SourceDetails, f: DrillFilter) {
  const leadOk = (l: SourceDetailLead) =>
    (!f.channel || l.channel === f.channel) &&
    (!f.campaign || l.campaign === f.campaign) &&
    (!f.source || (l.source === f.source && l.intent === "yhteydenotto")) &&
    (!f.interestType || (l.intent === "kiinnostus" && interestType(l.form) === f.interestType));
  const leads = f.source === "puhelinklikkaus" ? [] : d.leads.filter(leadOk);
  const onlyLeads = !!(f.campaign || f.interestType || (f.source && f.source !== "puhelinklikkaus"));
  return {
    visitors: onlyLeads || f.source ? [] : d.visitors.filter((v) => !f.channel || v.channel === f.channel),
    calls: onlyLeads ? [] : d.calls.filter((c) => !f.channel || c.channel === f.channel),
    contacts: leads.filter((l) => l.intent === "yhteydenotto"),
    interest: leads.filter((l) => l.intent === "kiinnostus"),
    showings: leads.filter((l) => l.max_stage >= IDX_NAYTTO),
    offers: leads.filter((l) => l.max_stage >= IDX_TARJOUS),
    deals: leads.filter((l) => l.stage === "kauppa"),
  };
}

export function SourceDrillModal({ drill, from, to, onClose }: { drill: Drill; from: string; to: string; onClose: () => void }) {
  const { data, error } = useSourceDetails(from, to, true);
  const [tab, setTab] = useState<DrillTab>(drill.tab);
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => { setTab(drill.tab); setLimit(PAGE); }, [drill]);
  const rows = useMemo(() => (data ? filterRows(data, drill.filter) : null), [data, drill.filter]);

  const tabs = (Object.keys(TAB_LABELS) as DrillTab[]).filter((t) => {
    if (!rows) return t === drill.tab;
    if (t === drill.tab) return true;
    if (t === "visitors" && (drill.filter.campaign || drill.filter.source || drill.filter.interestType)) return false;
    if (t === "calls" && (drill.filter.campaign || drill.filter.interestType || (drill.filter.source && drill.filter.source !== "puhelinklikkaus"))) return false;
    if (drill.filter.source === "puhelinklikkaus") return t === "calls";
    if (drill.filter.source && t === "interest") return false;
    if (drill.filter.interestType && t === "contacts") return false;
    return rows[t].length > 0 || t === "contacts" || t === "interest";
  });

  return (
    <Modal title={`${drill.title} · ${fmtRange(from, to)}`} onClose={onClose}>
      <div className="sd-body">
        <div className="sd-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={`sd-tab ${tab === t ? "sd-tab-on" : ""}`}
              onClick={() => { setTab(t); setLimit(PAGE); }}>
              {TAB_LABELS[t]} <span className="sd-count">{rows ? num(rows[t].length) : "…"}</span>
            </button>
          ))}
        </div>
        <p className="muted small sd-help">{TAB_HELP[tab]}</p>
        {!rows ? (
          <div className="rp-loading">{error ? `Erittelyä ei voitu ladata: ${error}` : "Haetaan…"}</div>
        ) : (
          <>
            <List tab={tab} rows={rows} limit={limit} />
            {rows[tab].length > limit && (
              <button type="button" className="btn btn-small sd-more" onClick={() => setLimit(limit + PAGE)}>
                Näytä lisää ({num(rows[tab].length - limit)})
              </button>
            )}
            {tab === "visitors" && data?.visitors_truncated && (
              <p className="muted small sd-help">Näytetään {num(data.visitors.length)} uusinta kävijää {num(data.visitors_total)}:stä. Lyhennä ajanjaksoa nähdäksesi kaikki.</p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function fmtRange(from: string, to: string) {
  const f = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return `${dd}.${m}.${y}`; };
  return `${f(from)}–${f(to)}`;
}

function List({ tab, rows, limit }: { tab: DrillTab; rows: ReturnType<typeof filterRows>; limit: number }) {
  if (tab === "visitors") {
    const list = rows.visitors.slice(0, limit);
    if (!list.length) return <div className="rp-empty">Ei kävijöitä.</div>;
    return (
      <ul className="sd-list">
        {list.map((v) => {
          const inner = (
            <>
              <span className="sd-main">
                <strong>{v.name ?? "Tunnistamaton kävijä"}</strong>
                <span className="muted small">{fmtDateTime(v.first_seen)}</span>
              </span>
              <span className="sd-meta muted small">
                {[
                  REPORT_CHANNEL_LABELS[v.channel],
                  v.referrer ? `tuli sivulta ${v.referrer}` : null,
                  v.campaign ? `kampanja ${v.campaign}` : null,
                ].filter(Boolean).join(" · ")}
              </span>
              <span className="sd-meta muted small">
                {[
                  pathOf(v.landing) ? `Ensimmäinen sivu ${pathOf(v.landing)}` : null,
                  `${num(v.pageviews)} ${v.pageviews === 1 ? "sivu" : "sivua"}`,
                  `${num(v.sessions)} ${v.sessions === 1 ? "käynti" : "käyntiä"}`,
                  v.properties ? `katsoi ${num(v.properties)} kohdetta` : null,
                ].filter(Boolean).join(" · ")}
              </span>
            </>
          );
          return <li key={v.id}>{v.contact_id ? <Link to={`/henkilot/${v.contact_id}`} className="sd-row">{inner}</Link> : <div className="sd-row">{inner}</div>}</li>;
        })}
      </ul>
    );
  }
  if (tab === "calls") {
    const list = rows.calls.slice(0, limit);
    if (!list.length) return <div className="rp-empty">Ei puhelinklikkauksia ilman liidiä.</div>;
    return (
      <ul className="sd-list">
        {list.map((c) => (
          <li key={c.id}>
            <Link to={c.contact_id ? `/henkilot/${c.contact_id}` : "/asiakkaat/puhelut"} className="sd-row">
              <span className="sd-main">
                <strong>{c.name ?? "Puhelinklikkaus"}</strong>
                <span className="muted small">{fmtDateTime(c.created_at)}</span>
              </span>
              <span className="sd-meta muted small">
                {[REPORT_CHANNEL_LABELS[c.channel], c.property_title, c.status === "uusi" ? "odottaa käsittelyä" : c.status === "ohitettu" ? "ohitettu" : "käsitelty"].filter(Boolean).join(" · ")}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    );
  }
  const list = rows[tab].slice(0, limit);
  if (!list.length) return <div className="rp-empty">{tab === "interest" ? "Ei kiinnostuksen merkkejä." : tab === "contacts" ? "Ei yhteydenottoja." : "Ei liidejä."}</div>;
  return (
    <ul className="sd-list">
      {list.map((l) => (
        <li key={l.id}>
          <Link to={`/liidit/${l.id}`} className="sd-row">
            <span className="sd-main">
              <strong>{l.name ?? l.title ?? `Liidi ${l.id}`}</strong>
              <span className="muted small">{fmtDateTime(l.created_at)}</span>
            </span>
            <span className="sd-meta">
              <span className={`intent-badge intent-${l.intent}`}>{leadKindText(l)}</span>
              <StageBadge stage={l.stage} />
              <span className="muted small">{REPORT_CHANNEL_LABELS[l.channel]}</span>
            </span>
            {l.property_title && <span className="sd-meta muted small">Kohde: {l.property_title}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
