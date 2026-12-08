// Mainosalustojen ja ActiveCampaignin automaattinen haku (Workerin ajastus 3 tunnin välein ja "Päivitä nyt" -painike).
//
// Asetukset Workerin ajonaikaisina muuttujina (Worker → Settings → Variables and Secrets):
//   META_ACCESS_TOKEN   (Secret)  Meta Business -järjestelmäkäyttäjän pääsytunnus, oikeus ads_read
//   META_AD_ACCOUNT_ID  (Text)    mainostilin tunnus, esim. act_1234567890 tai pelkkä numero
//   META_API_VERSION    (Text, valinnainen) oletus v26.0
//   CHATGPT_ADS_API_KEY (Secret)  ChatGPT Ads Managerin Advertiser API -avain (Settings → API keys)
//   AC_API_URL, AC_API_KEY        ActiveCampaign (sama kuin henkilöiden synkassa)
//
// Virheviesteihin ei koskaan laiteta avaimia.

import { acConfig, type AcEnv } from "../integrations/activecampaign";
import { daysAgo, getState, nowIso, recordRun, storeAds, type AdsPayload } from "./store";

export interface PlatformEnv {
  DB: D1Database;
  META_ACCESS_TOKEN?: string;
  META_AD_ACCOUNT_ID?: string;
  META_API_VERSION?: string;
  CHATGPT_ADS_API_KEY?: string;
  AC_API_URL?: string;
  AC_API_KEY?: string;
  AC_LIST_ID?: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Haetaan 90 päivää ensimmäisellä kerralla, sen jälkeen 10 päivää (alustat korjaavat lukuja jälkikäteen). */
async function lookback(db: D1Database, platform: string) {
  const row = await db.prepare("SELECT 1 AS x FROM ad_stats_daily WHERE platform = ? LIMIT 1").bind(platform).first();
  return row ? 10 : 90;
}

function redact(msg: string, ...secrets: (string | undefined)[]) {
  let m = msg;
  for (const s of secrets) if (s && s.length > 6) m = m.split(s).join("***");
  return m;
}

// ---------------------------------------------------------------------------
// Meta Marketing API (Insights)
// ---------------------------------------------------------------------------

export const metaConfigured = (env: PlatformEnv) => !!str(env.META_ACCESS_TOKEN) && !!str(env.META_AD_ACCOUNT_ID);

interface MetaAction { action_type: string; value: string }
interface MetaRow {
  campaign_id: string; campaign_name?: string; ad_id?: string; ad_name?: string; date_start: string;
  spend?: string; impressions?: string; clicks?: string; actions?: MetaAction[];
}

/** Liidit Metan toiminnoista: ensisijaisesti "lead" (sisältää lomakkeet ja pikselin), muuten osat yhteen. */
export function metaLeads(actions: MetaAction[] | undefined): number {
  if (!actions?.length) return 0;
  const get = (t: string) => Number(actions.find((a) => a.action_type === t)?.value ?? 0) || 0;
  const lead = get("lead");
  if (lead) return lead;
  return get("onsite_conversion.lead_grouped") + get("offsite_conversion.fb_pixel_lead");
}

async function metaGet<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 200);
    try {
      const j = JSON.parse(text) as { error?: { message?: string; code?: number } };
      if (j.error?.message) detail = `${j.error.message}${j.error.code ? ` (koodi ${j.error.code})` : ""}`;
    } catch { /* ei JSONia */ }
    if (res.status === 401 || /OAuth|access token/i.test(detail)) detail = `Pääsytunnus ei kelpaa tai se on vanhentunut: ${detail}`;
    throw new Error(redact(`Meta HTTP ${res.status}: ${detail}`, token));
  }
  return JSON.parse(text) as T;
}

export async function syncMeta(env: PlatformEnv) {
  if (!metaConfigured(env)) return null;
  const token = str(env.META_ACCESS_TOKEN);
  const account = "act_" + str(env.META_AD_ACCOUNT_ID).replace(/^act_/i, "").replace(/\D/g, "");
  const ver = /^v\d+\.\d+$/.test(str(env.META_API_VERSION)) ? str(env.META_API_VERSION) : "v26.0";
  const base = `https://graph.facebook.com/${ver}/${account}`;
  const days = await lookback(env.DB, "meta");
  const range = JSON.stringify({ since: daysAgo(days), until: daysAgo(0) });

  const payload: Required<Pick<AdsPayload, "campaigns" | "ads" | "stats">> & { platform: "meta" } = { platform: "meta", campaigns: [], ads: [], stats: [] };

  // Kampanjoiden nimet ja tilat
  let next: string | null = `${base}/campaigns?fields=id,name,effective_status&limit=200`;
  for (let i = 0; next && i < 10; i++) {
    const page: { data: { id: string; name: string; effective_status?: string }[]; paging?: { next?: string } } = await metaGet(next, token);
    for (const c of page.data) payload.campaigns.push({ id: c.id, name: c.name, status: c.effective_status?.toLowerCase() });
    next = page.paging?.next ?? null;
  }

  // Päiväluvut mainostasolla (mainoksen nimi utm_content-tunnisteen selitykseksi)
  const fields = "campaign_id,campaign_name,ad_id,ad_name,spend,impressions,clicks,actions";
  next = `${base}/insights?level=ad&time_increment=1&fields=${fields}&time_range=${encodeURIComponent(range)}&limit=500`;
  const ads = new Map<string, { id: string; campaign_id: string; name?: string }>();
  for (let i = 0; next && i < 40; i++) {
    const page: { data: MetaRow[]; paging?: { next?: string } } = await metaGet(next, token);
    for (const r of page.data) {
      payload.stats.push({ campaign_id: r.campaign_id, date: r.date_start, spend: r.spend, impressions: r.impressions, clicks: r.clicks, conversions: metaLeads(r.actions) });
      if (r.ad_id) ads.set(r.ad_id, { id: r.ad_id, campaign_id: r.campaign_id, name: r.ad_name });
      if (r.campaign_name && !payload.campaigns.some((c) => c.id === r.campaign_id)) payload.campaigns.push({ id: r.campaign_id, name: r.campaign_name });
    }
    next = page.paging?.next ?? null;
  }
  payload.ads = [...ads.values()];
  return { ...(await storeAds(env.DB, payload)), lookback_days: days };
}

// ---------------------------------------------------------------------------
// ChatGPT Ads (OpenAI Advertiser API, Insights)
// ---------------------------------------------------------------------------

export const chatgptConfigured = (env: PlatformEnv) => !!str(env.CHATGPT_ADS_API_KEY);

const pick = (row: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) {
    if (row[k] != null) return row[k];
    const [a, b] = k.split(".");
    const nested = b ? (row[a] as Record<string, unknown> | undefined)?.[b] : undefined;
    if (nested != null) return nested;
  }
  return undefined;
};

export async function syncChatgpt(env: PlatformEnv) {
  if (!chatgptConfigured(env)) return null;
  const key = str(env.CHATGPT_ADS_API_KEY);
  const days = await lookback(env.DB, "chatgpt_ads");
  const startDay = daysAgo(days);
  const start = Math.floor(Date.parse(startDay + "T00:00:00Z") / 1000);
  const end = Math.floor(Date.parse(daysAgo(-1) + "T00:00:00Z") / 1000);
  const qs = new URLSearchParams();
  qs.set("time_granularity", "daily");
  qs.set("aggregation_level", "campaign");
  for (const f of ["metadata.readable_time", "campaign.id", "campaign.name", "campaign.clicks", "campaign.impressions", "campaign.spend"]) qs.append("fields[]", f);
  qs.append("time_ranges[]", JSON.stringify({ type: "unix_range", start, end }));
  qs.set("limit", "1000");

  const payload: AdsPayload & { campaigns: NonNullable<AdsPayload["campaigns"]>; stats: NonNullable<AdsPayload["stats"]> } = { platform: "chatgpt_ads", campaigns: [], stats: [] };
  const names = new Map<string, string>();
  let after: string | null = null;
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams(qs);
    if (after) q.set("after", after);
    const res = await fetch(`https://api.ads.openai.com/v1/ad_account/insights?${q}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try { const j = JSON.parse(text) as { error?: { message?: string } }; if (j.error?.message) detail = j.error.message; } catch { /* ei JSONia */ }
      if (res.status === 401) detail = `API-avain ei kelpaa: ${detail}`;
      throw new Error(redact(`ChatGPT Ads HTTP ${res.status}: ${detail}`, key));
    }
    const page = JSON.parse(text) as { data?: Record<string, unknown>[]; has_more?: boolean; last_id?: string };
    for (const r of page.data ?? []) {
      const cid = String(pick(r, "campaign_id", "campaign.id") ?? "");
      if (!cid) continue;
      const readable = String(pick(r, "readable_time", "metadata.readable_time") ?? "");
      const st = Number(pick(r, "start_time") ?? 0);
      const date = /^\d{4}-\d{2}-\d{2}/.test(readable) ? readable.slice(0, 10) : st ? new Date(st * 1000).toISOString().slice(0, 10) : null;
      const name = pick(r, "campaign_name", "campaign.name");
      if (name) names.set(cid, String(name));
      if (date) payload.stats.push({ campaign_id: cid, date, spend: pick(r, "spend", "campaign.spend"), impressions: pick(r, "impressions", "campaign.impressions"), clicks: pick(r, "clicks", "campaign.clicks") });
    }
    if (!page.has_more || !page.last_id || page.last_id === after) break;
    after = page.last_id;
  }
  for (const [id, name] of names) payload.campaigns.push({ id, name });
  return { ...(await storeAds(env.DB, payload)), lookback_days: days };
}

// ---------------------------------------------------------------------------
// ActiveCampaign: lähetysten luvut CRM:n sähköpostilähetyksiin (email_sends.ac_campaign_id)
// ---------------------------------------------------------------------------

export async function syncAcCampaigns(env: PlatformEnv) {
  const cfg = acConfig(env as unknown as AcEnv);
  if (!cfg) return null;
  const db = env.DB;
  const { results } = await db.prepare(
    `SELECT id, title, status, ac_campaign_id FROM email_sends
     WHERE ac_campaign_id IS NOT NULL AND (sent_at IS NULL OR sent_at >= ?) ORDER BY id DESC LIMIT 40`,
  ).bind(daysAgo(60)).all<{ id: number; title: string; status: string; ac_campaign_id: string }>();
  let updated = 0;
  const stmts: D1PreparedStatement[] = [];
  for (const s of results) {
    const id = encodeURIComponent(s.ac_campaign_id.trim());
    const res = await fetch(`${cfg.base}/api/3/campaigns/${id}`, {
      headers: { "Api-Token": cfg.key, Accept: "application/json" }, signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) continue; // väärä tunniste: ohitetaan, näkyy lähetyksen tiedoissa
    if (!res.ok) throw new Error(redact(`ActiveCampaign HTTP ${res.status} kampanjalle ${s.ac_campaign_id}`, cfg.key));
    const j = (await res.json()) as { campaign?: Record<string, string | null> };
    const c = j.campaign;
    if (!c) continue;
    const n = (k: string) => (c[k] != null && c[k] !== "" ? Number(c[k]) : null);
    const recipients = n("send_amt");
    const opens = n("uniqueopens") ?? n("opens");
    const clicks = n("uniquelinkclicks") ?? n("linkclicks");
    const sent = (recipients ?? 0) > 0 || c.status === "5";
    const sentAt = c.ldate || c.sdate || null;
    stmts.push(db.prepare(
      `UPDATE email_sends SET recipients = ?, opens = ?, clicks = ?, data_source = 'auto', synced_at = ?,
         status = CASE WHEN ? = 1 THEN 'lahetetty' ELSE status END,
         sent_at = CASE WHEN ? = 1 AND sent_at IS NULL THEN ? ELSE sent_at END
       WHERE id = ?`,
    ).bind(recipients, opens, clicks, nowIso(), sent ? 1 : 0, sent ? 1 : 0, sentAt ? new Date(sentAt).toISOString() : nowIso(), s.id));
    if (sent && s.status !== "lahetetty") {
      stmts.push(db.prepare("UPDATE email_queue SET status = 'lahetetty' WHERE send_id = ? AND status = 'valittu'").bind(s.id));
      stmts.push(db.prepare(
        "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'email_send', ?, 'marketing', ?)",
      ).bind(s.id, JSON.stringify({ kuvaus: [null, `merkitsi lähetyksen tilaksi Lähetetty ActiveCampaignin mukaan (${s.title})`] })));
    }
    updated++;
  }
  if (stmts.length) await db.batch(stmts);
  return { sends: updated };
}

// ---------------------------------------------------------------------------
// Ajastettu ajo
// ---------------------------------------------------------------------------

export async function runPlatformSync(env: PlatformEnv) {
  const db = env.DB;
  const [meta, chatgpt, ac] = [
    await recordRun(db, "meta", () => syncMeta(env)),
    await recordRun(db, "chatgpt_ads", () => syncChatgpt(env)),
    await recordRun(db, "ac_stats", () => syncAcCampaigns(env)),
  ];
  return { meta, chatgpt, ac };
}

/** Estää liian tiheät käsin käynnistetyt ajot (1 min). */
export async function canRunNow(db: D1Database) {
  const row = await getState(db, "md.manual_run");
  return !row || Date.now() - Date.parse(row.updated_at) > 60_000;
}
