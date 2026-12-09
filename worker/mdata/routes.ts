// Markkinointidatan reitit.
//   /api/ingest/mdata/*  skripteille (Google Ads -skripti, Google Analytics / Search Console -skripti). Ei Access-kirjautumista,
//                        suojattu skriptiavaimella (Asetukset → Integraatiot näyttää sen ylläpitäjälle) tai INGEST_TOKENilla.
//   /api/mdata/*         käyttöliittymälle (kirjautuminen tarkistettu pääsovelluksessa).

import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { User } from "../../shared/constants";
import { classifyChannel } from "../../shared/reports";
import {
  AD_PLATFORMS, AD_PLATFORM_SHORT, isAdPlatform,
  type AdPlatform, type CampaignRow, type MarketingDataOverview, type PlatformSummary, type PropertyMarketingData,
} from "../../shared/marketingData";
import { safeEqual } from "../integrations/util";
import { acConfig, type AcEnv } from "../integrations/activecampaign";
import { daysAgo, getState, loadPropertyKeys, pathIndex, remapCampaigns, rollupChannels, scriptKey, setState, storeAds, storeWeb, type AdsPayload, type WebPayload } from "./store";
import { canRunNow, chatgptConfigured, metaConfigured, runPlatformSync, type PlatformEnv } from "./platforms";
import { campaignIndex, findCampaign, originFor } from "./origin";

type Env = PlatformEnv & { INGEST_TOKEN?: string; WP_SITE_URL?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function handleError(err: Error, c: Context) {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
}

const MAX_BODY = 8 * 1024 * 1024;
async function readBody<T>(c: C): Promise<T> {
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > MAX_BODY) throw new HttpError(400, "Liian suuri lähetys");
  const text = await c.req.text();
  if (text.length > MAX_BODY) throw new HttpError(400, "Liian suuri lähetys");
  try { return JSON.parse(text) as T; } catch { throw new HttpError(400, "Virheellinen JSON"); }
}

// ---------------------------------------------------------------------------
// Skripteille
// ---------------------------------------------------------------------------

export const mdataIngest = new Hono<{ Bindings: Env; Variables: Vars }>();
mdataIngest.onError(handleError);

async function requireScriptKey(c: C, next: Next) {
  const given = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const key = (await getState(c.env.DB, "md.script_key"))?.value ?? "";
  const ok = !!given && ((key && safeEqual(given, key)) || (!!c.env.INGEST_TOKEN && safeEqual(given, c.env.INGEST_TOKEN)));
  if (!ok) throw new HttpError(401, "Virheellinen skriptiavain. Kopioi skripti uudelleen CRM:n Integraatiot-sivulta.");
  await next();
}
mdataIngest.use("*", requireScriptKey);

mdataIngest.get("/ping", (c) => c.json({ ok: true, crm: "asuntokauppa-crm" }));

// Skriptit hakevat kohdesivujen polut, jotta ne lähettävät vain kohdesivujen rivit (ei koko sivuston kaikkia sivuja).
mdataIngest.get("/config", async (c) => {
  const props = await loadPropertyKeys(c.env.DB);
  return c.json({ ok: true, paths: [...pathIndex(props).keys()], site: c.env.WP_SITE_URL ?? "https://asuntokauppa.com" });
});

mdataIngest.post("/ads", async (c) => {
  const body = await readBody<AdsPayload & { error?: string }>(c);
  if (!isAdPlatform(body.platform)) throw new HttpError(400, "Tuntematon mainosalusta");
  if (body.error) {
    await setState(c.env.DB, `md.${body.platform}.error`, String(body.error).slice(0, 500));
    return c.json({ ok: true, error_recorded: true });
  }
  const result = await storeAds(c.env.DB, body);
  await setState(c.env.DB, `md.${body.platform}.sync`, JSON.stringify(result));
  return c.json({ ok: true, ...result });
});

mdataIngest.post("/web", async (c) => {
  const body = await readBody<WebPayload>(c);
  return c.json({ ok: true, ...(await storeWeb(c.env.DB, body)) });
});

// ---------------------------------------------------------------------------
// Käyttöliittymälle
// ---------------------------------------------------------------------------

export const mdata = new Hono<{ Bindings: Env; Variables: Vars }>();
mdata.onError(handleError);

const requireAdmin = (c: C) => {
  if (!c.get("user").is_admin) throw new HttpError(403, "Vain ylläpitäjä voi tehdä tämän");
};

async function states(db: D1Database) {
  const { results } = await db.prepare("SELECT key, value, updated_at FROM integration_state WHERE key LIKE 'md.%' AND key <> 'md.script_key'")
    .all<{ key: string; value: string | null; updated_at: string }>();
  return new Map(results.map((r) => [r.key, r]));
}

mdata.get("/status", async (c) => {
  const db = c.env.DB;
  const st = await states(db);
  const run = (name: string) => {
    const ok = st.get(`md.${name}.sync`);
    const err = st.get(`md.${name}.error`);
    let result: Record<string, unknown> | null = null;
    try { result = ok?.value ? JSON.parse(ok.value) : null; } catch { result = null; }
    return {
      last_sync: ok?.updated_at ?? null,
      result,
      last_error: err && (!ok || err.updated_at > ok.updated_at) ? { at: err.updated_at, message: err.value } : null,
    };
  };
  const [counts, ev7, scriptKeyRow] = await Promise.all([
    db.prepare("SELECT platform, COUNT(*) AS n, SUM(property_id IS NOT NULL) AS mapped FROM ad_campaigns GROUP BY platform").all<{ platform: string; n: number; mapped: number }>(),
    db.prepare("SELECT type, COUNT(*) AS n, MAX(created_at) AS last FROM email_events WHERE created_at >= ? GROUP BY type").bind(daysAgo(7)).all<{ type: string; n: number; last: string }>(),
    getState(db, "md.script_key"),
  ]);
  const cnt = Object.fromEntries(counts.results.map((r) => [r.platform, { campaigns: r.n, mapped: r.mapped }]));
  const evs = Object.fromEntries(ev7.results.map((r) => [r.type, r]));
  return c.json({
    meta: { configured: metaConfigured(c.env), token_set: !!c.env.META_ACCESS_TOKEN, account_set: !!c.env.META_AD_ACCOUNT_ID, ...run("meta"), ...cnt.meta },
    google_ads: { ...run("google_ads"), ...cnt.google_ads },
    chatgpt_ads: { configured: chatgptConfigured(c.env), ...run("chatgpt_ads"), ...cnt.chatgpt_ads },
    ga: run("ga"),
    gsc: run("gsc"),
    ac_stats: { configured: !!acConfig(c.env as unknown as AcEnv), ...run("ac_stats") },
    ac_events: { opens_7d: evs.open?.n ?? 0, clicks_7d: evs.click?.n ?? 0, last_at: st.get("md.ac_events.last")?.updated_at ?? null },
    script_key_set: !!scriptKeyRow?.value,
    cron_last: st.get("md.cron")?.updated_at ?? null,
  });
});

mdata.get("/script-key", async (c) => {
  requireAdmin(c);
  return c.json({ key: await scriptKey(c.env.DB) });
});

mdata.post("/script-key/rotate", async (c) => {
  requireAdmin(c);
  const key = await scriptKey(c.env.DB, true);
  await c.env.DB.prepare(
    "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'integration', 0, 'marketing', ?)",
  ).bind(c.get("user").id, JSON.stringify({ kuvaus: [null, "vaihtoi markkinointiskriptien avaimen"] })).run();
  return c.json({ key });
});

mdata.post("/sync", async (c) => {
  if (!(await canRunNow(c.env.DB))) throw new HttpError(429, "Päivitys ajettiin juuri. Odota hetki ja yritä uudelleen.");
  await setState(c.env.DB, "md.manual_run", String(c.get("user").id));
  const r = await runPlatformSync(c.env);
  await remapCampaigns(c.env.DB);
  await rollupChannels(c.env.DB);
  return c.json({ ok: true, meta: !!r.meta, chatgpt: !!r.chatgpt, ac: !!r.ac });
});

// --- Liidit kampanjoittain ja kanavittain ---------------------------------------

const PLATFORM_CHANNEL: Record<AdPlatform, string> = { meta: "meta", google_ads: "google_ads", chatgpt_ads: "chatgpt_ads" };

async function leadAttribution(db: D1Database, from: string, to: string, propertyId?: number) {
  const { results } = await db.prepare(
    `SELECT l.id, l.utm, l.source, l.property_id,
       (SELECT v.first_utm FROM visitors v WHERE v.contact_id = l.contact_id AND v.first_utm IS NOT NULL ORDER BY v.first_seen LIMIT 1) AS vutm
     FROM leads l WHERE l.intent = 'yhteydenotto' AND l.created_at >= ? AND l.created_at < ? ${propertyId ? "AND l.property_id = ?" : ""}`,
  ).bind(from, to, ...(propertyId ? [propertyId] : [])).all<{ id: number; utm: string | null; source: string; property_id: number | null; vutm: string | null }>();
  const idx = await campaignIndex(db);
  const byCampaign = new Map<string, number>();
  const byPlatform = new Map<string, number>();
  for (const l of results) {
    let utm: Record<string, string> | null = null;
    try { utm = JSON.parse(l.utm ?? l.vutm ?? "null"); } catch { utm = null; }
    const camp = findCampaign(utm, idx);
    if (camp) {
      const k = `${camp.platform}|${camp.external_id}`;
      byCampaign.set(k, (byCampaign.get(k) ?? 0) + 1);
      byPlatform.set(camp.platform, (byPlatform.get(camp.platform) ?? 0) + 1);
      continue;
    }
    const ch = classifyChannel(utm, null, l.source);
    byPlatform.set(ch, (byPlatform.get(ch) ?? 0) + 1);
  }
  return { byCampaign, byPlatform };
}

const toExclusive = (to: string) => new Date(Date.parse(to + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10);

function period(c: C, defDays = 30) {
  const q = c.req.query();
  const today = daysAgo(0);
  const days = Math.min(730, Math.max(1, Number(q.days) || defDays));
  const from = /^\d{4}-\d{2}-\d{2}$/.test(q.from ?? "") ? q.from! : daysAgo(days - 1);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(q.to ?? "") ? q.to! : today;
  return { from, to, days };
}

async function campaignRows(db: D1Database, from: string, to: string, propertyId?: number): Promise<CampaignRow[]> {
  const { results } = await db.prepare(
    `SELECT c.platform, c.external_id, c.name, c.status, c.property_id, p.title AS property_title, c.property_locked, c.landing_url,
       MIN(s.date) AS first_date, MAX(s.date) AS last_date,
       COALESCE(SUM(CASE WHEN s.date BETWEEN ?1 AND ?2 THEN s.spend_eur END), 0) AS spend_period,
       COALESCE(SUM(CASE WHEN s.date BETWEEN ?1 AND ?2 THEN s.spend_eur END), 0) AS spend,
       COALESCE(SUM(CASE WHEN s.date BETWEEN ?1 AND ?2 THEN s.impressions END), 0) AS impressions,
       COALESCE(SUM(CASE WHEN s.date BETWEEN ?1 AND ?2 THEN s.clicks END), 0) AS clicks,
       COALESCE(SUM(CASE WHEN s.date BETWEEN ?1 AND ?2 THEN s.conversions END), 0) AS conversions
     FROM ad_campaigns c
     LEFT JOIN ad_stats_daily s ON s.platform = c.platform AND s.campaign_id = c.external_id
     LEFT JOIN properties p ON p.id = c.property_id
     ${propertyId ? "WHERE c.property_id = ?3" : ""}
     GROUP BY c.platform, c.external_id
     HAVING spend_period > 0 OR impressions > 0 OR MAX(s.date) >= ?1 OR MAX(s.date) IS NULL
     ORDER BY spend_period DESC, last_date DESC`,
  ).bind(from, to, ...(propertyId ? [propertyId] : [])).all<Omit<CampaignRow, "crm_leads">>();
  const { byCampaign } = await leadAttribution(db, from, toExclusive(to), undefined);
  return results.filter((r) => isAdPlatform(r.platform)).map((r) => ({ ...r, crm_leads: byCampaign.get(`${r.platform}|${r.external_id}`) ?? 0 }));
}

mdata.get("/overview", async (c) => {
  const db = c.env.DB;
  const { from, to } = period(c);
  const toEx = toExclusive(to);
  const [campaigns, series, web, searchTotals, terms, mail, mailCamps, st, leads] = await Promise.all([
    campaignRows(db, from, to),
    db.prepare("SELECT platform, date, ROUND(SUM(spend_eur),2) AS spend, SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(conversions) AS conversions FROM ad_stats_daily WHERE date BETWEEN ? AND ? GROUP BY platform, date ORDER BY date")
      .bind(from, to).all<{ platform: string; date: string; spend: number; clicks: number; impressions: number; conversions: number }>(),
    db.prepare("SELECT source, SUM(users) AS users, SUM(sessions) AS sessions, SUM(pageviews) AS pageviews FROM web_stats_daily WHERE property_id = 0 AND date BETWEEN ? AND ? GROUP BY source ORDER BY sessions DESC")
      .bind(from, to).all<{ source: string; users: number; sessions: number; pageviews: number }>(),
    db.prepare("SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, COUNT(*) AS n FROM search_daily WHERE property_id = 0 AND date BETWEEN ? AND ?")
      .bind(from, to).first<{ clicks: number | null; impressions: number | null; n: number }>(),
    db.prepare("SELECT term, clicks, impressions, position, cost_eur FROM search_terms WHERE source = 'gsc' AND scope = 'site' ORDER BY clicks DESC, impressions DESC LIMIT 25").all(),
    db.prepare("SELECT SUM(type='open') AS opens, SUM(type='click') AS clicks, COUNT(DISTINCT email) AS people FROM email_events WHERE created_at >= ? AND created_at < ?")
      .bind(from, toEx).first<{ opens: number | null; clicks: number | null; people: number }>(),
    db.prepare("SELECT ac_campaign_id, MAX(campaign_name) AS name, SUM(type='open') AS opens, SUM(type='click') AS clicks FROM email_events WHERE created_at >= ? AND created_at < ? GROUP BY ac_campaign_id ORDER BY MAX(created_at) DESC LIMIT 10")
      .bind(from, toEx).all<{ ac_campaign_id: string | null; name: string | null; opens: number; clicks: number }>(),
    states(db),
    leadAttribution(db, from, toEx),
  ]);

  const platforms: PlatformSummary[] = AD_PLATFORMS.map((p) => {
    const rows = series.results.filter((r) => r.platform === p);
    const t = rows.reduce((a, r) => ({ spend: a.spend + r.spend, impressions: a.impressions + r.impressions, clicks: a.clicks + r.clicks, conversions: a.conversions + r.conversions }),
      { spend: 0, impressions: 0, clicks: 0, conversions: 0 });
    const crm = leads.byPlatform.get(PLATFORM_CHANNEL[p]) ?? 0;
    return {
      platform: p, ...t, spend: Math.round(t.spend * 100) / 100, crm_leads: crm,
      cpl: crm && t.spend ? Math.round(t.spend / crm) : null,
      ctr: t.impressions ? Math.round((t.clicks / t.impressions) * 1000) / 10 : null,
      series: rows.map((r) => ({ date: r.date, spend: r.spend, clicks: r.clicks })),
    };
  });
  const webTotals = web.results.reduce((a, r) => ({ users: a.users + r.users, sessions: a.sessions + r.sessions, pageviews: a.pageviews + r.pageviews }), { users: 0, sessions: 0, pageviews: 0 });
  const last = (k: string) => st.get(`md.${k}.sync`)?.updated_at ?? null;
  const out: MarketingDataOverview = {
    from, to, platforms, campaigns,
    web: { totals: webTotals, sources: web.results, has_data: !!last("ga") },
    search: { clicks: searchTotals?.clicks ?? 0, impressions: searchTotals?.impressions ?? 0, terms: terms.results as never, has_data: !!last("gsc") },
    email: { opens: mail?.opens ?? 0, clicks: mail?.clicks ?? 0, people: mail?.people ?? 0, campaigns: mailCamps.results },
    last_sync: Object.fromEntries(["meta", "google_ads", "chatgpt_ads", "ga", "gsc", "ac_stats"].map((k) => [k, last(k)])),
  };
  return c.json(out);
});

// Kampanjan kohde käsin. property_id: null = irrota; { auto: true } = palauta automaattiseen päättelyyn.
mdata.patch("/campaigns/:platform/:id", async (c) => {
  const db = c.env.DB;
  const platform = c.req.param("platform");
  const id = c.req.param("id");
  if (!isAdPlatform(platform)) throw new HttpError(400, "Tuntematon mainosalusta");
  const body = await c.req.json<{ property_id?: number | null; auto?: boolean }>();
  const before = await db.prepare("SELECT name, property_id FROM ad_campaigns WHERE platform = ? AND external_id = ?").bind(platform, id)
    .first<{ name: string | null; property_id: number | null }>();
  if (!before) throw new HttpError(404, "Kampanjaa ei löytynyt");
  const name = before.name ?? id;
  const kampanja = AD_PLATFORM_SHORT[platform].includes(" ") ? `${AD_PLATFORM_SHORT[platform]} -kampanjan` : `${AD_PLATFORM_SHORT[platform]}-kampanjan`;
  const me = c.get("user").id;
  if (body.auto) {
    await db.prepare("UPDATE ad_campaigns SET property_locked = 0, updated_by = ? WHERE platform = ? AND external_id = ?").bind(me, platform, id).run();
    await remapCampaigns(db, platform);
  } else {
    const pid = body.property_id == null ? null : Number(body.property_id);
    if (pid !== null) {
      const ok = await db.prepare("SELECT id FROM properties WHERE id = ?").bind(pid).first();
      if (!ok) throw new HttpError(400, "Kohdetta ei löytynyt");
    }
    await db.prepare("UPDATE ad_campaigns SET property_id = ?, property_locked = 1, updated_by = ? WHERE platform = ? AND external_id = ?")
      .bind(pid, me, platform, id).run();
  }
  const after = await db.prepare("SELECT property_id FROM ad_campaigns WHERE platform = ? AND external_id = ?").bind(platform, id).first<{ property_id: number | null }>();
  const logs: D1PreparedStatement[] = [];
  const log = (pid: number, text: string) => logs.push(db.prepare(
    "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'property', ?, 'marketing', ?)",
  ).bind(me, pid, JSON.stringify({ kuvaus: [null, text] })));
  if (before.property_id !== after?.property_id) {
    if (after?.property_id) log(after.property_id, `liitti ${kampanja} ${name} tähän kohteeseen`);
    if (before.property_id) log(before.property_id, `irrotti ${kampanja} ${name} kohteesta`);
  }
  if (logs.length) await db.batch(logs);
  await rollupChannels(db);
  return c.json({ ok: true, property_id: after?.property_id ?? null });
});

mdata.get("/property/:id", async (c) => {
  const db = c.env.DB;
  const pid = Number(c.req.param("id"));
  const { from, to, days } = period(c, 90);
  const scope = `p:${pid}`;
  const [campaigns, web, search, terms, mail, leads] = await Promise.all([
    campaignRows(db, from, to, pid),
    db.prepare("SELECT source, SUM(users) AS users, SUM(sessions) AS sessions, SUM(pageviews) AS pageviews FROM web_stats_daily WHERE property_id = ? AND date BETWEEN ? AND ? GROUP BY source ORDER BY pageviews DESC")
      .bind(pid, from, to).all<{ source: string; users: number; sessions: number; pageviews: number }>(),
    db.prepare("SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS position FROM search_daily WHERE property_id = ? AND date BETWEEN ? AND ?")
      .bind(pid, from, to).first<{ clicks: number | null; impressions: number | null; position: number | null }>(),
    db.prepare("SELECT term, clicks, impressions, position, cost_eur FROM search_terms WHERE source = 'gsc' AND scope = ? ORDER BY clicks DESC, impressions DESC LIMIT 15").bind(scope).all(),
    db.prepare("SELECT SUM(type='open') AS opens, SUM(type='click') AS clicks, COUNT(DISTINCT email) AS people FROM email_events WHERE property_id = ? AND created_at >= ?")
      .bind(pid, from).first<{ opens: number | null; clicks: number | null; people: number }>(),
    leadAttribution(db, from, toExclusive(to), pid),
  ]);
  const totals = campaigns.reduce((a, r) => ({ spend: a.spend + r.spend, impressions: a.impressions + r.impressions, clicks: a.clicks + r.clicks, conversions: a.conversions + r.conversions }),
    { spend: 0, impressions: 0, clicks: 0, conversions: 0 });
  const paidLeads = AD_PLATFORMS.reduce((s, p) => s + (leads.byPlatform.get(PLATFORM_CHANNEL[p]) ?? 0), 0);
  const [gaSync, gscSync] = await Promise.all([getState(db, "md.ga.sync"), getState(db, "md.gsc.sync")]);
  const w = web.results.reduce((a, r) => ({ users: a.users + r.users, sessions: a.sessions + r.sessions, pageviews: a.pageviews + r.pageviews }), { users: 0, sessions: 0, pageviews: 0 });
  const out: PropertyMarketingData = {
    days,
    campaigns,
    totals: { ...totals, spend: Math.round(totals.spend * 100) / 100, crm_leads: paidLeads, cpl: paidLeads && totals.spend ? Math.round(totals.spend / paidLeads) : null },
    web: { ...w, sources: web.results, has_data: !!gaSync },
    search: { clicks: search?.clicks ?? 0, impressions: search?.impressions ?? 0, position: search?.position ? Math.round(search.position * 10) / 10 : null, terms: terms.results as never, has_data: !!gscSync },
    email: { opens: mail?.opens ?? 0, clicks: mail?.clicks ?? 0, people: mail?.people ?? 0 },
  };
  return c.json(out);
});

mdata.get("/origin", async (c) => {
  const db = c.env.DB;
  const leadId = Number(c.req.query("lead") ?? 0);
  let contactId = Number(c.req.query("contact") ?? 0) || null;
  let lead: { utm: unknown; created_at: string; source: string; contact_id: number | null } | null = null;
  if (leadId) {
    lead = await db.prepare("SELECT utm, created_at, source, contact_id FROM leads WHERE id = ?").bind(leadId)
      .first<{ utm: unknown; created_at: string; source: string; contact_id: number | null }>();
    if (!lead) throw new HttpError(404, "Liidiä ei löytynyt");
    contactId = lead.contact_id;
  }
  if (!leadId && !contactId) throw new HttpError(400, "Anna liidi tai henkilö");
  return c.json(await originFor(db, contactId, lead));
});
