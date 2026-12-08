// Markkinointidatan tallennus: kampanjat, päiväluvut, verkkoanalytiikka ja hakusanat.
// Kaikki tallennus on toistettavaa (sama data voidaan lähettää uudelleen ja se korvaa vanhan).
// Kohteen kanavakohtaiset kokonaisluvut kootaan marketing_channels-tauluun, jota markkinointi- ja raporttinäkymät lukevat.

import {
  AD_PLATFORMS, AD_PLATFORM_SHORT, isAdPlatform, matchCampaignProperty, normPath,
  type AdPlatform, type PropertyKey,
} from "../../shared/marketingData";

export const nowIso = () => new Date().toISOString();
export const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
export const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/** Hyväksyy YYYY-MM-DD tai YYYYMMDD (GA4). */
export function toDate(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return isDate(s.slice(0, 10)) ? s.slice(0, 10) : null;
}
export const num = (v: unknown) => {
  const n = Number(typeof v === "string" ? v.replace(",", ".") : v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
export const clip = (v: unknown, max: number) => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

// ---------------------------------------------------------------------------
// Tila (integration_state): viimeisin onnistuminen ja virhe palveluittain
// ---------------------------------------------------------------------------

export async function setState(db: D1Database, key: string, value: string) {
  try {
    await db.prepare(
      `INSERT INTO integration_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(key, value, nowIso()).run();
  } catch (e) {
    console.error("integration_state-kirjoitus epäonnistui", e);
  }
}

export async function getState(db: D1Database, key: string) {
  return db.prepare("SELECT value, updated_at FROM integration_state WHERE key = ?").bind(key).first<{ value: string | null; updated_at: string }>();
}

/** Ajaa synkan ja kirjaa tuloksen tai virheen. Ei koskaan heitä virhettä. */
export async function recordRun(db: D1Database, name: string, fn: () => Promise<Record<string, unknown> | null>) {
  try {
    const result = await fn();
    if (result) await setState(db, `md.${name}.sync`, JSON.stringify(result));
    return result;
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    console.error(`Markkinointidata (${name}):`, msg);
    await setState(db, `md.${name}.error`, msg);
    return null;
  }
}

/** Skriptien (Google Ads, Google Analytics / Search Console) oma avain. Luodaan ensimmäisellä kerralla. */
export async function scriptKey(db: D1Database, rotate = false): Promise<string> {
  if (!rotate) {
    const row = await getState(db, "md.script_key");
    if (row?.value) return row.value;
  }
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = "aks_" + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await setState(db, "md.script_key", key);
  return key;
}

// ---------------------------------------------------------------------------
// Massatallennus yhdellä kyselyllä (json_each), jotta tuhannet rivit eivät kuluta kyselyrajaa
// ---------------------------------------------------------------------------

export async function bulkUpsert(
  db: D1Database, table: string, cols: string[], keyCols: string[], rows: Record<string, unknown>[], chunk = 300,
) {
  if (!rows.length) return 0;
  const sets = cols.filter((c) => !keyCols.includes(c)).map((c) => `${c} = excluded.${c}`).join(", ");
  const sql = `INSERT INTO ${table} (${cols.join(", ")})
    SELECT ${cols.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?) WHERE true
    ON CONFLICT(${keyCols.join(", ")}) DO ${sets ? `UPDATE SET ${sets}` : "NOTHING"}`;
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk).map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null])));
    stmts.push(db.prepare(sql).bind(JSON.stringify(part)));
  }
  for (let i = 0; i < stmts.length; i += 40) await db.batch(stmts.slice(i, i + 40));
  return rows.length;
}

// ---------------------------------------------------------------------------
// Kohteet
// ---------------------------------------------------------------------------

export async function loadPropertyKeys(db: D1Database): Promise<PropertyKey[]> {
  const { results } = await db.prepare("SELECT id, title, address, site_url FROM properties").all<PropertyKey>();
  return results;
}

/** Kohdesivun polku → kohteen id. */
export function pathIndex(props: PropertyKey[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of props) {
    const path = normPath(p.site_url);
    if (path && path !== "/") m.set(path, p.id);
  }
  return m;
}

// ---------------------------------------------------------------------------
// Mainosalustat
// ---------------------------------------------------------------------------

export interface AdsPayload {
  platform: AdPlatform;
  campaigns?: { id: unknown; name?: unknown; status?: unknown; landing_url?: unknown }[];
  ads?: { id: unknown; campaign_id?: unknown; name?: unknown }[];
  stats?: { campaign_id: unknown; date: unknown; spend?: unknown; impressions?: unknown; clicks?: unknown; conversions?: unknown }[];
  terms?: { campaign_id?: unknown; term: unknown; clicks?: unknown; impressions?: unknown; cost?: unknown }[];
}

const MAX_ROWS = 50_000;

/** Tallentaa alustan kampanjat ja päiväluvut, päättelee kohteet ja päivittää kohteiden kanavaluvut. */
export async function storeAds(db: D1Database, p: AdsPayload) {
  if (!isAdPlatform(p.platform)) throw new Error("Tuntematon mainosalusta");
  const platform = p.platform;
  const t = nowIso();

  const campaigns = (p.campaigns ?? []).slice(0, 5000).map((c) => ({
    platform, external_id: clip(c.id, 80), name: clip(c.name, 300), status: clip(c.status, 40),
    landing_url: clip(c.landing_url, 1000), updated_at: t,
  })).filter((c) => c.external_id);

  // Päiväluvut summataan kampanja + päivä -tasolle (Meta lähettää mainostasolla).
  const statMap = new Map<string, { platform: string; campaign_id: string; date: string; spend_eur: number; impressions: number; clicks: number; conversions: number }>();
  for (const s of (p.stats ?? []).slice(0, MAX_ROWS)) {
    const cid = clip(s.campaign_id, 80);
    const date = toDate(s.date);
    if (!cid || !date) continue;
    const k = `${cid}|${date}`;
    const cur = statMap.get(k) ?? { platform, campaign_id: cid, date, spend_eur: 0, impressions: 0, clicks: 0, conversions: 0 };
    cur.spend_eur += num(s.spend);
    cur.impressions += Math.round(num(s.impressions));
    cur.clicks += Math.round(num(s.clicks));
    cur.conversions += num(s.conversions);
    statMap.set(k, cur);
  }
  const stats = [...statMap.values()].map((s) => ({ ...s, spend_eur: Math.round(s.spend_eur * 100) / 100 }));

  // Kampanjat, joista tuli vain lukuja, lisätään tunnisteella.
  const known = new Set(campaigns.map((c) => c.external_id));
  for (const s of stats) {
    if (!known.has(s.campaign_id)) {
      known.add(s.campaign_id);
      campaigns.push({ platform, external_id: s.campaign_id, name: null, status: null, landing_url: null, updated_at: t });
    }
  }

  // Nimeä, tilaa tai osoitetta ei pyyhitä, jos lähde ei kertonut sitä.
  if (campaigns.length) {
    const sql = `INSERT INTO ad_campaigns (platform, external_id, name, status, landing_url, updated_at)
      SELECT json_extract(value,'$.platform'), json_extract(value,'$.external_id'), json_extract(value,'$.name'),
             json_extract(value,'$.status'), json_extract(value,'$.landing_url'), json_extract(value,'$.updated_at')
      FROM json_each(?) WHERE true
      ON CONFLICT(platform, external_id) DO UPDATE SET
        name = COALESCE(excluded.name, name), status = COALESCE(excluded.status, status),
        landing_url = COALESCE(excluded.landing_url, landing_url), updated_at = excluded.updated_at`;
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < campaigns.length; i += 300) stmts.push(db.prepare(sql).bind(JSON.stringify(campaigns.slice(i, i + 300))));
    await db.batch(stmts);
  }
  await bulkUpsert(db, "ad_stats_daily", ["platform", "campaign_id", "date", "spend_eur", "impressions", "clicks", "conversions"],
    ["platform", "campaign_id", "date"], stats);

  const ads = (p.ads ?? []).slice(0, 10_000).map((a) => ({ platform, external_id: clip(a.id, 80), campaign_id: clip(a.campaign_id, 80), name: clip(a.name, 300) }))
    .filter((a) => a.external_id);
  await bulkUpsert(db, "ad_ads", ["platform", "external_id", "campaign_id", "name"], ["platform", "external_id"], ads);

  if (p.terms) {
    const termMap = new Map<string, { source: string; scope: string; term: string; clicks: number; impressions: number; cost_eur: number }>();
    for (const r of p.terms.slice(0, MAX_ROWS)) {
      const term = clip(r.term, 200)?.toLowerCase();
      if (!term) continue;
      const scope = r.campaign_id ? `c:${clip(r.campaign_id, 80)}` : "site";
      const k = `${scope}|${term}`;
      const cur = termMap.get(k) ?? { source: platform, scope, term, clicks: 0, impressions: 0, cost_eur: 0 };
      cur.clicks += Math.round(num(r.clicks));
      cur.impressions += Math.round(num(r.impressions));
      cur.cost_eur += num(r.cost);
      termMap.set(k, cur);
    }
    // Vain 40 parasta hakusanaa kampanjaa kohden
    const byScope = new Map<string, typeof termMap extends Map<string, infer V> ? V[] : never>();
    for (const v of termMap.values()) byScope.set(v.scope, [...(byScope.get(v.scope) ?? []), v]);
    const keep = [...byScope.values()].flatMap((list) =>
      list.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 40)
        .map((v) => ({ ...v, cost_eur: Math.round(v.cost_eur * 100) / 100, period_from: daysAgo(30), period_to: daysAgo(1) })));
    await db.prepare("DELETE FROM search_terms WHERE source = ?").bind(platform).run();
    await bulkUpsert(db, "search_terms", ["source", "scope", "term", "clicks", "impressions", "cost_eur", "period_from", "period_to"],
      ["source", "scope", "term"], keep);
  }

  const mapped = await remapCampaigns(db, platform);
  await rollupChannels(db);
  return { campaigns: campaigns.length, days: stats.length, mapped };
}

/** Päättelee kampanjoiden kohteet uudelleen (paitsi käsin valitut). */
export async function remapCampaigns(db: D1Database, platform?: AdPlatform) {
  const props = await loadPropertyKeys(db);
  const { results } = await db.prepare(
    `SELECT platform, external_id, name, landing_url, property_id FROM ad_campaigns WHERE property_locked = 0 ${platform ? "AND platform = ?" : ""}`,
  ).bind(...(platform ? [platform] : [])).all<{ platform: string; external_id: string; name: string | null; landing_url: string | null; property_id: number | null }>();
  const changes: D1PreparedStatement[] = [];
  let mapped = 0;
  for (const r of results) {
    const pid = matchCampaignProperty(r.name, r.landing_url, props);
    if (pid) mapped++;
    if (pid !== r.property_id) {
      changes.push(db.prepare("UPDATE ad_campaigns SET property_id = ? WHERE platform = ? AND external_id = ?").bind(pid, r.platform, r.external_id));
    }
  }
  for (let i = 0; i < changes.length; i += 50) await db.batch(changes.slice(i, i + 50));
  return mapped;
}

const REF_PREFIX = "ads:";

/**
 * Kokoaa kohteeseen kytkettyjen kampanjoiden luvut marketing_channels-tauluun (yksi rivi kohde × kanava).
 * Rivit merkitään automaattisiksi; aiemmin automaattisesti kootut rivit, joilla ei enää ole kampanjoita, nollataan.
 */
export async function rollupChannels(db: D1Database) {
  const activeSince = daysAgo(3);
  const { results } = await db.prepare(
    `SELECT c.platform, c.property_id,
            ROUND(SUM(s.spend_eur), 2) AS spend, SUM(s.impressions) AS impressions, SUM(s.clicks) AS clicks,
            ROUND(SUM(s.conversions)) AS conversions, MIN(s.date) AS first_date, MAX(s.date) AS last_date,
            MAX(CASE WHEN s.date >= ? AND s.spend_eur > 0 THEN 1 ELSE 0 END) AS active,
            GROUP_CONCAT(DISTINCT c.external_id) AS refs
     FROM ad_campaigns c JOIN ad_stats_daily s ON s.platform = c.platform AND s.campaign_id = c.external_id
     WHERE c.property_id IS NOT NULL
     GROUP BY c.platform, c.property_id`,
  ).bind(activeSince).all<{ platform: AdPlatform; property_id: number; spend: number; impressions: number; clicks: number; conversions: number;
    first_date: string; last_date: string; active: number; refs: string }>();

  const { results: existing } = await db.prepare(
    `SELECT property_id, channel, status, data_source, external_ref FROM marketing_channels WHERE channel IN (${AD_PLATFORMS.map(() => "?").join(",")})`,
  ).bind(...AD_PLATFORMS).all<{ property_id: number; channel: string; status: string; data_source: string; external_ref: string | null }>();
  const ex = new Map(existing.map((r) => [`${r.property_id}|${r.channel}`, r]));
  const t = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const seen = new Set<string>();
  const logs: { pid: number; text: string }[] = [];

  for (const r of results) {
    const key = `${r.property_id}|${r.platform}`;
    seen.add(key);
    const before = ex.get(key);
    let status = before?.status ?? "suunnitteilla";
    if (r.active) status = "kaynnissa";
    else if (status === "kaynnissa" || status === "suunnitteilla" || status === "valmis") status = "paattynyt";
    const ref = (REF_PREFIX + r.refs).slice(0, 500);
    stmts.push(db.prepare(
      `INSERT INTO marketing_channels (property_id, channel, status, start_date, end_date, spend_eur, impressions, clicks, leads,
         data_source, external_ref, synced_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'auto', ?10, ?11, ?11)
       ON CONFLICT(property_id, channel) DO UPDATE SET status = ?3, start_date = COALESCE(start_date, ?4),
         end_date = CASE WHEN ?12 = 1 THEN end_date ELSE ?5 END,
         spend_eur = ?6, impressions = ?7, clicks = ?8, leads = ?9, data_source = 'auto', external_ref = ?10, synced_at = ?11, updated_at = ?11`,
    ).bind(r.property_id, r.platform, status, r.first_date, r.active ? null : r.last_date, r.spend, r.impressions, r.clicks,
      r.conversions || null, ref, t, r.active));
    if (!before || before.data_source !== "auto" || before.status !== status) {
      logs.push({ pid: r.property_id, text: `päivitti kanavan ${AD_PLATFORM_SHORT[r.platform]} automaattisesti mainostilin luvuilla (${status === "kaynnissa" ? "käynnissä" : "päättynyt"})` });
    }
  }
  // Kampanja siirrettiin toiselle kohteelle: vanhan kohteen automaattiset luvut tyhjennetään.
  for (const r of existing) {
    const key = `${r.property_id}|${r.channel}`;
    if (seen.has(key) || r.data_source !== "auto" || !r.external_ref?.startsWith(REF_PREFIX)) continue;
    stmts.push(db.prepare(
      `UPDATE marketing_channels SET spend_eur = NULL, impressions = NULL, clicks = NULL, leads = NULL,
         data_source = 'manual', external_ref = NULL, synced_at = ?, updated_at = ? WHERE property_id = ? AND channel = ?`,
    ).bind(t, t, r.property_id, r.channel));
  }
  for (const l of logs) {
    stmts.push(db.prepare(
      "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'property', ?, 'marketing', ?)",
    ).bind(l.pid, JSON.stringify({ kuvaus: [null, l.text] })));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return results.length;
}

// ---------------------------------------------------------------------------
// Google Analytics 4 ja Search Console (Apps Script -skriptistä)
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;
export interface WebPayload {
  ga?: { site?: Row[]; pages?: Row[] };
  gsc?: { from?: unknown; to?: unknown; site_daily?: Row[]; pages_daily?: Row[]; site_queries?: Row[]; page_queries?: Row[] };
  errors?: { ga?: unknown; gsc?: unknown };
}

export async function storeWeb(db: D1Database, p: WebPayload) {
  const byPath = pathIndex(await loadPropertyKeys(db));
  const pid = (page: unknown) => byPath.get(normPath(String(page ?? "")) ?? "") ?? null;
  const out: Record<string, unknown> = {};

  if (p.ga) {
    const agg = new Map<string, { property_id: number; date: string; source: string; users: number; sessions: number; pageviews: number }>();
    const add = (propertyId: number, r: Row) => {
      const date = toDate(r.date);
      const source = clip(r.source, 60) ?? "(other)";
      if (!date) return;
      const k = `${propertyId}|${date}|${source}`;
      const cur = agg.get(k) ?? { property_id: propertyId, date, source, users: 0, sessions: 0, pageviews: 0 };
      cur.users += Math.round(num(r.users));
      cur.sessions += Math.round(num(r.sessions));
      cur.pageviews += Math.round(num(r.pageviews));
      agg.set(k, cur);
    };
    for (const r of (p.ga.site ?? []).slice(0, MAX_ROWS)) add(0, r);
    let matched = 0;
    for (const r of (p.ga.pages ?? []).slice(0, MAX_ROWS)) {
      const id = pid(r.path);
      if (id) { add(id, r); matched++; }
    }
    await bulkUpsert(db, "web_stats_daily", ["property_id", "date", "source", "users", "sessions", "pageviews"], ["property_id", "date", "source"], [...agg.values()]);
    out.ga = { rows: agg.size, matched_pages: matched };
    await setState(db, "md.ga.sync", JSON.stringify(out.ga));
  }

  if (p.gsc) {
    const g = p.gsc;
    const daily = new Map<string, { property_id: number; date: string; clicks: number; impressions: number; posw: number }>();
    const addDaily = (propertyId: number, r: Row) => {
      const date = toDate(r.date);
      if (!date) return;
      const k = `${propertyId}|${date}`;
      const cur = daily.get(k) ?? { property_id: propertyId, date, clicks: 0, impressions: 0, posw: 0 };
      const imp = Math.round(num(r.impressions));
      cur.clicks += Math.round(num(r.clicks));
      cur.impressions += imp;
      cur.posw += num(r.position) * imp;
      daily.set(k, cur);
    };
    for (const r of (g.site_daily ?? []).slice(0, MAX_ROWS)) addDaily(0, r);
    for (const r of (g.pages_daily ?? []).slice(0, MAX_ROWS)) { const id = pid(r.page); if (id) addDaily(id, r); }
    await bulkUpsert(db, "search_daily", ["property_id", "date", "clicks", "impressions", "position"], ["property_id", "date"],
      [...daily.values()].map((d) => ({ ...d, position: d.impressions ? Math.round((d.posw / d.impressions) * 10) / 10 : null })));

    const from = toDate(g.from), to = toDate(g.to);
    const terms = new Map<string, { scope: string; term: string; clicks: number; impressions: number; posw: number }>();
    const addTerm = (scope: string, r: Row) => {
      const term = clip(r.query, 200)?.toLowerCase();
      if (!term) return;
      const k = `${scope}|${term}`;
      const cur = terms.get(k) ?? { scope, term, clicks: 0, impressions: 0, posw: 0 };
      const imp = Math.round(num(r.impressions));
      cur.clicks += Math.round(num(r.clicks));
      cur.impressions += imp;
      cur.posw += num(r.position) * imp;
      terms.set(k, cur);
    };
    for (const r of (g.site_queries ?? []).slice(0, MAX_ROWS)) addTerm("site", r);
    for (const r of (g.page_queries ?? []).slice(0, MAX_ROWS)) { const id = pid(r.page); if (id) addTerm(`p:${id}`, r); }
    const byScope = new Map<string, { scope: string; term: string; clicks: number; impressions: number; posw: number }[]>();
    for (const v of terms.values()) byScope.set(v.scope, [...(byScope.get(v.scope) ?? []), v]);
    const keep = [...byScope.entries()].flatMap(([scope, list]) =>
      list.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, scope === "site" ? 100 : 30)
        .map((v) => ({ source: "gsc", scope, term: v.term, clicks: v.clicks, impressions: v.impressions,
          position: v.impressions ? Math.round((v.posw / v.impressions) * 10) / 10 : null, period_from: from, period_to: to })));
    if (g.site_queries || g.page_queries) {
      await db.prepare("DELETE FROM search_terms WHERE source = 'gsc'").run();
      await bulkUpsert(db, "search_terms", ["source", "scope", "term", "clicks", "impressions", "position", "period_from", "period_to"],
        ["source", "scope", "term"], keep);
    }
    out.gsc = { days: daily.size, terms: keep.length };
    await setState(db, "md.gsc.sync", JSON.stringify(out.gsc));
  }

  if (p.errors?.ga) await setState(db, "md.ga.error", String(p.errors.ga).slice(0, 500));
  if (p.errors?.gsc) await setState(db, "md.gsc.error", String(p.errors.gsc).slice(0, 500));
  return out;
}
