// Henkilön ja liidin alkuperä: ensimmäinen ja viimeisin lähde (kanava, kampanja, mainos), käynnit,
// katsotut kohteet ja uutiskirjeiden avaukset. Lukee WordPressin kävijäseurannan tapahtumia (vain
// tilastosuostumuksen antaneilta) ja ActiveCampaignin webhookin tapahtumia.

import { REPORT_CHANNEL_LABELS, classifyChannel } from "../../shared/reports";
import { isAdPlatform, type AdPlatform, type Origin, type Touch, type ViewedProperty } from "../../shared/marketingData";

type Utm = Record<string, string>;
const parse = <T>(s: unknown): T | null => {
  if (typeof s !== "string" || !s) return null;
  try { return JSON.parse(s) as T; } catch { return null; }
};

interface CampaignIndex {
  byKey: Map<string, { platform: AdPlatform; name: string | null; external_id: string }>;
  ads: Map<string, string>;
}

export async function campaignIndex(db: D1Database): Promise<CampaignIndex> {
  const [{ results: cs }, { results: as }] = await Promise.all([
    db.prepare("SELECT platform, external_id, name FROM ad_campaigns").all<{ platform: string; external_id: string; name: string | null }>(),
    db.prepare("SELECT platform, external_id, name FROM ad_ads WHERE name IS NOT NULL").all<{ platform: string; external_id: string; name: string }>(),
  ]);
  const byKey = new Map<string, { platform: AdPlatform; name: string | null; external_id: string }>();
  for (const c of cs) {
    if (!isAdPlatform(c.platform)) continue;
    const v = { platform: c.platform, name: c.name, external_id: c.external_id };
    byKey.set(c.external_id.toLowerCase(), v);
    if (c.name && !byKey.has(c.name.toLowerCase())) byKey.set(c.name.toLowerCase(), v);
  }
  const ads = new Map<string, string>();
  for (const a of as) ads.set(a.external_id.toLowerCase(), a.name);
  return { byKey, ads };
}

/** Kampanjatunniste (utm_id tai utm_campaign) → kampanja, jos se on tuotu mainostililtä. */
export function findCampaign(utm: Utm | null, idx: CampaignIndex) {
  if (!utm) return null;
  for (const k of ["utm_id", "utm_campaign"]) {
    const v = utm[k]?.trim().toLowerCase();
    if (v && idx.byKey.has(v)) return idx.byKey.get(v)!;
  }
  return null;
}

export function makeTouch(at: string, utm: Utm | null, referrer: string | null, landing: string | null, idx: CampaignIndex, leadSource?: string | null): Touch {
  const channel = classifyChannel(utm, referrer, leadSource ?? null);
  const camp = findCampaign(utm, idx);
  const content = utm?.utm_content ?? null;
  let refHost: string | null = null;
  if (referrer) {
    try { refHost = new URL(referrer).hostname.replace(/^www\./, ""); } catch { refHost = referrer.slice(0, 100); }
  }
  return {
    at,
    channel,
    channel_label: REPORT_CHANNEL_LABELS[channel],
    source: utm?.utm_source ?? refHost,
    medium: utm?.utm_medium ?? null,
    campaign: camp?.name ?? utm?.utm_campaign ?? null,
    campaign_platform: camp?.platform ?? null,
    ad: content ? idx.ads.get(content.toLowerCase()) ?? content : null,
    referrer: refHost,
    landing_url: landing,
    click_id: utm?.gclid ? "gclid" : utm?.fbclid ? "fbclid" : null,
  };
}

interface Ev { type: string; property_id: number | null; url: string | null; session_id: string | null; data: string | null; created_at: string }

export async function originFor(db: D1Database, contactId: number | null, lead?: { utm: unknown; created_at: string; source: string } | null): Promise<Origin> {
  const idx = await campaignIndex(db);
  const empty: Origin = {
    first: null, last: null, lead: null,
    visits: { sessions: 0, pageviews: 0, property_views: 0, days: 0, first_seen: null, last_seen: null },
    properties: [], email: { opens: 0, clicks: 0, last_at: null, campaigns: [], links: [] },
  };
  const out = empty;
  if (lead) {
    const utm = typeof lead.utm === "string" ? parse<Utm>(lead.utm) : (lead.utm as Utm | null);
    if (utm && Object.keys(utm).length) out.lead = makeTouch(lead.created_at, utm, null, null, idx, lead.source);
  }
  if (!contactId) return out;

  const contact = await db.prepare("SELECT email FROM contacts WHERE id = ?").bind(contactId).first<{ email: string | null }>();
  const { results: events } = await db.prepare(
    `SELECT e.type, e.property_id, e.url, e.session_id, e.data, e.created_at
     FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
     WHERE v.contact_id = ? ORDER BY e.created_at LIMIT 5000`,
  ).bind(contactId).all<Ev>();

  if (events.length) {
    // Käynnit: istunnon tunniste, tai päivä, jos tunniste puuttuu
    const sessions = new Map<string, Ev[]>();
    for (const e of events) {
      const k = e.session_id ?? `d${e.created_at.slice(0, 10)}`;
      sessions.set(k, [...(sessions.get(k) ?? []), e]);
    }
    const touchOf = (list: Ev[]) => {
      const withData = list.find((e) => {
        const d = parse<{ utm?: Utm; referrer?: string }>(e.data);
        return d?.utm || d?.referrer;
      }) ?? list[0];
      const d = parse<{ utm?: Utm; referrer?: string }>(withData.data);
      const firstUrl = list.find((e) => e.url)?.url ?? null;
      return makeTouch(list[0].created_at, d?.utm ?? null, d?.referrer ?? null, firstUrl, idx);
    };
    const ordered = [...sessions.values()];
    out.first = touchOf(ordered[0]);
    out.last = ordered.length > 1 ? touchOf(ordered[ordered.length - 1]) : null;
    out.visits = {
      sessions: sessions.size,
      pageviews: events.filter((e) => e.type === "pageview").length,
      property_views: events.filter((e) => e.type === "property_view").length,
      days: new Set(events.map((e) => e.created_at.slice(0, 10))).size,
      first_seen: events[0].created_at,
      last_seen: events[events.length - 1].created_at,
    };
  }

  // Sähköpostit
  const { results: mails } = await db.prepare(
    `SELECT type, campaign_name, ac_campaign_id, url, property_id, created_at FROM email_events
     WHERE contact_id = ?1 OR (?2 IS NOT NULL AND email = ?2) ORDER BY created_at DESC LIMIT 500`,
  ).bind(contactId, contact?.email ?? null).all<{ type: string; campaign_name: string | null; ac_campaign_id: string | null; url: string | null; property_id: number | null; created_at: string }>();

  // Katsotut kohteet (sivustolla ja uutiskirjeen linkeistä)
  const props = new Map<number, Omit<ViewedProperty, "title" | "status"> & { s: Set<string> }>();
  const touchProp = (pid: number, at: string) => {
    const p = props.get(pid) ?? { property_id: pid, views: 0, sessions: 0, first_at: at, last_at: at, email_clicks: 0, s: new Set<string>() };
    if (at < p.first_at) p.first_at = at;
    if (at > p.last_at) p.last_at = at;
    props.set(pid, p);
    return p;
  };
  for (const e of events) {
    if (e.type !== "property_view" || e.property_id == null) continue;
    const p = touchProp(e.property_id, e.created_at);
    p.views++;
    p.s.add(e.session_id ?? e.created_at.slice(0, 10));
  }
  for (const m of mails) if (m.type === "click" && m.property_id != null) touchProp(m.property_id, m.created_at).email_clicks++;
  if (props.size) {
    const ids = [...props.keys()];
    const { results: titles } = await db.prepare("SELECT id, title, status FROM properties WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(ids)).all<{ id: number; title: string; status: string }>();
    const t = new Map(titles.map((r) => [r.id, r]));
    out.properties = [...props.values()]
      .filter((p) => t.has(p.property_id))
      .map(({ s, ...p }) => ({ ...p, sessions: s.size, title: t.get(p.property_id)!.title, status: t.get(p.property_id)!.status }))
      .sort((a, b) => b.views - a.views || b.email_clicks - a.email_clicks || b.last_at.localeCompare(a.last_at));
  }

  if (mails.length) {
    const byCamp = new Map<string, { name: string; opens: number; clicks: number; last_at: string }>();
    for (const m of mails) {
      const name = m.campaign_name ?? (m.ac_campaign_id ? `Kampanja ${m.ac_campaign_id}` : "Uutiskirje");
      const c = byCamp.get(name) ?? { name, opens: 0, clicks: 0, last_at: m.created_at };
      if (m.type === "open") c.opens++; else c.clicks++;
      if (m.created_at > c.last_at) c.last_at = m.created_at;
      byCamp.set(name, c);
    }
    const titleOf = new Map(out.properties.map((p) => [p.property_id, p.title]));
    out.email = {
      opens: mails.filter((m) => m.type === "open").length,
      clicks: mails.filter((m) => m.type === "click").length,
      last_at: mails[0].created_at,
      campaigns: [...byCamp.values()].sort((a, b) => b.last_at.localeCompare(a.last_at)).slice(0, 10),
      links: mails.filter((m) => m.type === "click" && m.url).slice(0, 15).map((m) => ({
        url: m.url!, property_id: m.property_id, property_title: m.property_id ? titleOf.get(m.property_id) ?? null : null,
        at: m.created_at, campaign: m.campaign_name,
      })),
    };
  }
  return out;
}
