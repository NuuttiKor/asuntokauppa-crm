// Raportit ja analytiikka: mistä liidit tulevat, kuinka paljon, miten putki etenee ja missä kunkin kohteen kanssa mennään.
// Oma moduuli, joka liitetään pääsovellukseen polkuun /api/reports. Lukee olemassa olevaa dataa:
// leads, calls, visitors, visitor_events, property_views, properties, marketing_channels, marketing_events, activity_log.
// Ainoa oma taulu on report_targets (kuukausitavoitteet), jonka muutokset kirjataan tekijän nimellä.
import { Hono } from "hono";
import { autoChannels, mergeChannels } from "./marketingAuto";
import type { ChannelRow } from "../shared/marketing";
import type { Context } from "hono";
import type { User, PropertyStatus } from "../shared/constants";
import { LEAD_INTENT_LABELS, LEAD_STAGES, LEAD_STAGE_LABELS, INTEREST_TYPE_LABELS, formLabel, interestType, type InterestType, type LeadIntent, type LeadStage } from "../shared/leads";
import {
  MARKETING_TO_REPORT, PAID_REPORT_CHANNELS, REPORT_CHANNELS, REPORT_CHANNEL_LABELS, TARGET_LABELS, TARGET_METRICS,
  classifyChannel,
  type CampaignStat, type ChannelStat, type FunnelStep, type Insight, type Kpi, type OwnerStat, type Period,
  type PropertyReport, type PropertyReportRow, type QualityIssue, type ReportChannel, type ReportsOverview,
  type SeriesPoint, type SourceDetailCall, type SourceDetailLead, type SourceDetailVisitor, type SourceDetails, type StatusSpan, type TargetMetric, type TargetProgress,
} from "../shared/reports";

type Env = { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const reports = new Hono<{ Bindings: Env; Variables: Vars }>();

reports.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: "Raportin laskeminen epäonnistui" }, 500);
});

// ---------------------------------------------------------------------------
// Aika: raportit lasketaan Suomen aikaa (Europe/Helsinki)
// ---------------------------------------------------------------------------

const TZ = "Europe/Helsinki";
const DAY = 86400000;
const fmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
});
const WD: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** UTC-aikaleima → Suomen päivämäärä, viikonpäivä (0 = ma) ja tunti. */
function local(iso: string | number | Date): { date: string; wd: number; hour: number; time: string } {
  const parts = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, wd: WD[parts.weekday] ?? 0, hour: Number(parts.hour) % 24, time: `${String(Number(parts.hour) % 24).padStart(2, "0")}:${parts.minute}` };
}

/** Suomen päivämäärän alku UTC-aikana ISO-muodossa. */
function utcStart(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const noon = Date.UTC(y, m - 1, d, 12);
  const offsetH = local(noon).hour - 12; // +2 tai +3
  return new Date(Date.UTC(y, m - 1, d) - offsetH * 3600000).toISOString();
}

const addDays = (date: string, n: number) => new Date(Date.parse(date + "T12:00:00Z") + n * DAY).toISOString().slice(0, 10);
const diffDays = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 10) + "T12:00:00Z") - Date.parse(a.slice(0, 10) + "T12:00:00Z")) / DAY);
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const todayLocal = () => local(Date.now()).date;
const hoursBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 3600000;

const MONTHS_FI = ["tammi", "helmi", "maalis", "huhti", "touko", "kesä", "heinä", "elo", "syys", "loka", "marras", "joulu"];
const MONTHS_FI_LONG = ["tammikuu", "helmikuu", "maaliskuu", "huhtikuu", "toukokuu", "kesäkuu", "heinäkuu", "elokuu", "syyskuu", "lokakuu", "marraskuu", "joulukuu"];
const WEEKDAYS_FI = ["maanantaisin", "tiistaisin", "keskiviikkoisin", "torstaisin", "perjantaisin", "lauantaisin", "sunnuntaisin"];

function isoWeek(date: string): number {
  const d = new Date(date + "T12:00:00Z");
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round((d.getTime() - firstThu.getTime()) / DAY / 7 - ((firstThu.getUTCDay() + 6) % 7 - 3) / 7);
}
const mondayOf = (date: string) => addDays(date, -((new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7));

function parsePeriod(c: C): Period {
  const today = todayLocal();
  let to = c.req.query("to");
  let from = c.req.query("from");
  if (!isDate(to) || to > today) to = today;
  if (!isDate(from) || from > to) from = addDays(to, -29);
  if (diffDays(from, to) > 1100) from = addDays(to, -1100);
  const days = diffDays(from, to) + 1;
  const prev_to = addDays(from, -1);
  const prev_from = addDays(prev_to, -(days - 1));
  return { from, to, days, prev_from, prev_to, bucket: days <= 45 ? "day" : days <= 200 ? "week" : "month" };
}

function bucketOf(date: string, b: Period["bucket"]) {
  return b === "day" ? date : b === "week" ? mondayOf(date) : date.slice(0, 7) + "-01";
}
function bucketLabel(start: string, b: Period["bucket"]) {
  const [y, m, d] = start.split("-").map(Number);
  if (b === "day") return `${d}.${m}.`;
  if (b === "week") return `vk ${isoWeek(start)}`;
  return `${MONTHS_FI[m - 1]}${y !== Number(todayLocal().slice(0, 4)) ? ` ${String(y).slice(2)}` : ""}`;
}
function buckets(p: Period): string[] {
  const out: string[] = [];
  let cur = bucketOf(p.from, p.bucket);
  while (cur <= p.to) {
    out.push(cur);
    cur = p.bucket === "day" ? addDays(cur, 1) : p.bucket === "week" ? addDays(cur, 7)
      : (() => { const [y, m] = cur.split("-").map(Number); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`; })();
  }
  return out;
}

const inRange = (date: string, from: string, to: string) => date >= from && date <= to;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round1 = (n: number | null) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

function parseJson<T>(s: unknown): T | null {
  if (typeof s !== "string" || !s) return null;
  try { return JSON.parse(s) as T; } catch { return null; }
}

// ---------------------------------------------------------------------------
// Datan haku
// ---------------------------------------------------------------------------

export type LeadRow = {
  id: number; contact_id: number | null; property_id: number | null; stage: LeadStage; source: string; utm: string | null;
  intent: LeadIntent; form: string | null;
  owner_id: number | null; lost_reason: string | null; next_action_date: string | null; created_by: number | null;
  created_at: string; updated_at: string; closed_at: string | null;
};
export type StageChange = { lead_id: number; user_id: number | null; at: string; from: LeadStage | null; to: LeadStage };

export const STAGE_IDX: Record<string, number> = Object.fromEntries(LEAD_STAGES.map((s, i) => [s, i]));
const OPEN = (s: string) => s !== "kauppa" && s !== "menetetty";
/** Ostajan oma yhteydenotto (ei kiinnostuksen merkki eikä myyjän tarjoama). */
const isContact = (l: { intent?: string | null }) => (l.intent ?? "yhteydenotto") === "yhteydenotto";
const isInterest = (l: { intent?: string | null }) => l.intent === "kiinnostus";
const IDX_NAYTTO = STAGE_IDX.naytto;
const IDX_TARJOUS = STAGE_IDX.tarjous;
const IDX_KAUPPA = STAGE_IDX.kauppa;

/** Suoritetaan json_each-haku id-listalle erissä, ettei yksittäinen kysely kasva liian suureksi. */
async function byIds<T>(db: D1Database, ids: (number | string)[], sql: string): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 2000) {
    const { results } = await db.prepare(sql).bind(JSON.stringify(ids.slice(i, i + 2000))).all<T>();
    out.push(...results);
  }
  return out;
}

async function stageChanges(db: D1Database, leadIds: number[]): Promise<Map<number, StageChange[]>> {
  const rows = leadIds.length ? await byIds<{ entity_id: number; user_id: number | null; created_at: string; f: string | null; t: string | null }>(db, leadIds,
    `SELECT entity_id, user_id, created_at, json_extract(changes, '$.stage[0]') AS f, json_extract(changes, '$.stage[1]') AS t
     FROM activity_log WHERE entity_type = 'lead' AND action = 'updated' AND json_extract(changes, '$.stage') IS NOT NULL
       AND entity_id IN (SELECT value FROM json_each(?)) ORDER BY created_at`) : [];
  const map = new Map<number, StageChange[]>();
  for (const r of rows) {
    if (!r.t || !(r.t in STAGE_IDX)) continue;
    const list = map.get(r.entity_id) ?? [];
    list.push({ lead_id: r.entity_id, user_id: r.user_id, at: r.created_at, from: (r.f as LeadStage) ?? null, to: r.t as LeadStage });
    map.set(r.entity_id, list);
  }
  return map;
}

/**
 * Liidin toteutunut vaihepolku aikajärjestyksessä: [vaihe, alkoi, päättyi | null].
 *
 * Kun liidi siirretään takaisin aiempaan vaiheeseen (esim. näytöstä takaisin "yhteydessä"), siirto tulkitaan
 * korjaukseksi: myöhemmät vaiheet pyyhitään polulta, eikä liidiä lasketa näyttöön/tarjoukseen edenneeksi.
 * Menetetyksi merkitseminen ei pyyhi saavutettuja vaiheita (näyttö oli oikeasti pidetty, vaikka kauppa jäi syntymättä).
 * Jos liidi myöhemmin taas etenee, vaihe lasketaan uudelleen siitä hetkestä alkaen.
 */
export function stageSpans(l: LeadRow, changes: StageChange[]): { stage: LeadStage; from: string; to: string | null }[] {
  const initial = (changes[0]?.from ?? l.stage) as LeadStage;
  const path: { stage: LeadStage; from: string; to: string | null }[] = [{ stage: initial, from: l.created_at, to: null }];
  for (const ch of changes) {
    if (ch.to !== "menetetty") {
      const idx = STAGE_IDX[ch.to];
      // Pyyhitään vaiheet, jotka ovat uutta vaihetta pidemmällä (peruttu eteneminen), sekä menetetty-merkintä
      // (liidi avattiin uudelleen). Ensimmäinen vaihe säilyy aina.
      while (path.length > 1) {
        const last = path[path.length - 1];
        if (last.stage === "menetetty" || STAGE_IDX[last.stage] > idx) path.pop();
        else break;
      }
      if (path.length === 1 && path[0].stage !== "menetetty" && STAGE_IDX[path[0].stage] > idx) path[0] = { stage: ch.to, from: path[0].from, to: null };
    }
    const last = path[path.length - 1];
    if (last.stage === ch.to) { last.to = null; continue; }
    last.to = ch.at;
    path.push({ stage: ch.to, from: ch.at, to: null });
  }
  return path;
}

/** Ensimmäinen hetki, jolloin liidi saavutti vähintään annetun vaiheen (menetetty ei lasketa etenemiseksi). */
export function reachedAt(l: LeadRow, changes: StageChange[], minIdx: number): string | null {
  for (const s of stageSpans(l, changes)) if (s.stage !== "menetetty" && STAGE_IDX[s.stage] >= minIdx) return s.from;
  return null;
}
export const maxReached = (l: LeadRow, changes: StageChange[]) =>
  Math.max(-1, ...stageSpans(l, changes).filter((s) => s.stage !== "menetetty").map((s) => STAGE_IDX[s.stage]));

/** Liitetään liideihin kanava. Jos liidillä ei ole kampanjatietoa, käytetään henkilön ensimmäisen sivustokäynnin lähdettä. */
export async function leadChannels(db: D1Database, leads: LeadRow[]): Promise<Map<number, { channel: ReportChannel; utm: Record<string, string> | null }>> {
  const out = new Map<number, { channel: ReportChannel; utm: Record<string, string> | null }>();
  const needVisitor = [...new Set(leads.filter((l) => !l.utm && l.contact_id).map((l) => l.contact_id!))];
  const visitorInfo = new Map<number, { utm: Record<string, string> | null; ref: string | null }>();
  if (needVisitor.length) {
    const rows = await byIds<{ contact_id: number; first_utm: string | null; ref: string | null }>(db, needVisitor,
      `SELECT v.contact_id, v.first_utm,
         (SELECT json_extract(e.data, '$.referrer') FROM visitor_events e WHERE e.visitor_id = v.id ORDER BY e.created_at LIMIT 1) AS ref
       FROM visitors v WHERE v.contact_id IN (SELECT value FROM json_each(?)) ORDER BY v.first_seen`);
    for (const r of rows) if (!visitorInfo.has(r.contact_id)) visitorInfo.set(r.contact_id, { utm: parseJson(r.first_utm), ref: r.ref });
  }
  for (const l of leads) {
    let utm = parseJson<Record<string, string>>(l.utm);
    let ref: string | null = null;
    if (!utm && l.contact_id && visitorInfo.has(l.contact_id)) {
      const v = visitorInfo.get(l.contact_id)!;
      utm = v.utm;
      ref = v.ref;
    }
    // Käsin lisätty liidi, jolle on valittu lähde, kertoo lähteen paremmin kuin henkilön vanha käynti.
    const manual = l.created_by != null && !l.utm && l.source !== "lomake" && l.source !== "puhelu";
    out.set(l.id, { channel: manual ? classifyChannel(null, null, l.source) : classifyChannel(utm, ref, l.source), utm });
  }
  return out;
}

/** Kampanjarivin tunniste (sama Lähteet-sivun kampanjataulukossa ja erittelyssä). */
function campaignKey(channel: ReportChannel, utm: Record<string, string> | null): string | null {
  if (!utm || !(utm.utm_campaign || utm.utm_source)) return null;
  return [channel, utm.utm_source ?? "", utm.utm_medium ?? "", utm.utm_campaign ?? "", utm.utm_content ?? ""].join("|");
}

/**
 * Markkinointikulut kanavittain ajanjaksolle. Mainostileiltä tuodut päiväluvut (ad_stats_daily, worker/mdata) ovat tarkkoja;
 * käsin syötetyt kampanjan kulut jaetaan tasaisesti sen alku- ja loppupäivän välille.
 */
async function spendByChannel(db: D1Database, from: string, to: string, propertyId?: number) {
  const [{ results }, { results: daily }] = await Promise.all([
    db.prepare(
      `SELECT property_id, channel, spend_eur, start_date, end_date, updated_at FROM marketing_channels
       WHERE spend_eur IS NOT NULL AND spend_eur > 0 AND NOT (data_source = 'auto' AND external_ref LIKE 'ads:%')
       ${propertyId ? "AND property_id = ?" : ""}`,
    ).bind(...(propertyId ? [propertyId] : [])).all<{ property_id: number; channel: string; spend_eur: number; start_date: string | null; end_date: string | null; updated_at: string }>(),
    db.prepare(
      `SELECT s.platform, SUM(s.spend_eur) AS spend FROM ad_stats_daily s
       ${propertyId ? "JOIN ad_campaigns c ON c.platform = s.platform AND c.external_id = s.campaign_id AND c.property_id = ?3" : ""}
       WHERE s.date BETWEEN ?1 AND ?2 GROUP BY s.platform`,
    ).bind(from, to, ...(propertyId ? [propertyId] : [])).all<{ platform: string; spend: number }>(),
  ]);
  const out = new Map<ReportChannel, number>();
  for (const d of daily) {
    const ch = MARKETING_TO_REPORT[d.platform] ?? "muu";
    if (d.spend > 0) out.set(ch, (out.get(ch) ?? 0) + d.spend);
  }
  const today = todayLocal();
  for (const r of results) {
    const start = isDate(r.start_date) ? r.start_date : r.updated_at.slice(0, 10);
    const end = isDate(r.end_date) && r.end_date < today ? r.end_date : today;
    const total = Math.max(1, diffDays(start, end) + 1);
    const overlap = diffDays(start > from ? start : from, end < to ? end : to) + 1;
    if (overlap <= 0) continue;
    const ch = MARKETING_TO_REPORT[r.channel] ?? "muu";
    out.set(ch, (out.get(ch) ?? 0) + (r.spend_eur * overlap) / total);
  }
  return out;
}

// ---------------------------------------------------------------------------
// GET /api/reports/overview?from=YYYY-MM-DD&to=YYYY-MM-DD
// ---------------------------------------------------------------------------

reports.get("/overview", async (c) => {
  const db = c.env.DB;
  const p = parsePeriod(c);
  const today = todayLocal();
  const monthStart = today.slice(0, 8) + "01";
  const fetchFrom = p.prev_from < monthStart ? p.prev_from : monthStart;
  const fetchStartUtc = utcStart(fetchFrom);
  const endUtc = utcStart(addDays(p.to, 1));
  const nowIso = new Date().toISOString();

  // Liidit: ajanjaksoilla luodut, avoimet ja ajanjaksoilla suljetut
  const { results: leads } = await db.prepare(
    `SELECT id, contact_id, property_id, stage, source, utm, intent, form, owner_id, lost_reason, next_action_date, created_by, created_at, updated_at, closed_at
     FROM leads WHERE created_at >= ?1 OR stage NOT IN ('kauppa','menetetty') OR closed_at >= ?1
     ORDER BY created_at LIMIT 20000`,
  ).bind(fetchStartUtc).all<LeadRow>();
  const leadIds = leads.map((l) => l.id);
  const [changes, channelsOf] = await Promise.all([stageChanges(db, leadIds), leadChannels(db, leads)]);
  const ch = (l: LeadRow) => changes.get(l.id) ?? [];
  const day = (iso: string) => local(iso).date;
  const inCur = (iso: string | null) => !!iso && iso < endUtc && inRange(day(iso), p.from, p.to);
  const inPrev = (iso: string | null) => !!iso && inRange(day(iso), p.prev_from, p.prev_to);

  // Puhelinklikkaukset ja niiden lähde (kävijän ensimmäinen käynti)
  const { results: calls } = await db.prepare(
    `SELECT ca.id, ca.created_at, ca.status, ca.handled_by, ca.handled_at, ca.lead_id, ca.property_id, v.first_utm,
       (SELECT json_extract(e.data, '$.referrer') FROM visitor_events e WHERE e.visitor_id = ca.visitor_id ORDER BY e.created_at LIMIT 1) AS ref
     FROM calls ca LEFT JOIN visitors v ON v.id = ca.visitor_id WHERE ca.created_at >= ? ORDER BY ca.created_at LIMIT 20000`,
  ).bind(fetchStartUtc).all<{ id: number; created_at: string; status: string; handled_by: number | null; handled_at: string | null; lead_id: number | null; property_id: number | null; first_utm: string | null; ref: string | null }>();
  const callChannel = (r: (typeof calls)[number]) => classifyChannel(parseJson(r.first_utm), r.ref, "puhelu");

  // Kävijät lähteittäin (ensimmäinen käynti)
  const { results: visitorGroups } = await db.prepare(
    `WITH v AS (
       SELECT first_seen, first_utm,
         (SELECT json_extract(e.data, '$.referrer') FROM visitor_events e WHERE e.visitor_id = visitors.id ORDER BY e.created_at LIMIT 1) AS ref
       FROM visitors WHERE first_seen >= ?1 AND first_seen < ?2
     ), h AS (
       SELECT first_seen, first_utm, CASE WHEN ref LIKE '%://%' THEN substr(ref, instr(ref, '://') + 3) ELSE ref END AS r FROM v
     )
     SELECT substr(first_seen, 1, 13) AS hour_utc, first_utm,
       CASE WHEN instr(r, '/') > 0 THEN substr(r, 1, instr(r, '/') - 1) ELSE r END AS host, COUNT(*) AS n
     FROM h GROUP BY 1, 2, 3`,
  ).bind(utcStart(p.prev_from), endUtc).all<{ hour_utc: string; first_utm: string | null; host: string | null; n: number }>();

  // Katselut päivittäin
  const { results: viewDays } = await db.prepare(
    "SELECT day, SUM(views) AS views FROM property_views WHERE day >= ? AND day <= ? GROUP BY day",
  ).bind(p.prev_from, p.to).all<{ day: string; views: number }>();

  // Myydyt kohteet (tila vaihtui myydyksi)
  const { results: soldRows } = await db.prepare(
    `SELECT a.entity_id AS property_id, MAX(a.created_at) AS at, COALESCE(p.sale_price, p.price) AS price FROM activity_log a JOIN properties p ON p.id = a.entity_id
     WHERE a.entity_type = 'property' AND a.action = 'updated' AND json_extract(a.changes, '$.status[1]') = 'myyty' AND a.created_at >= ?
     GROUP BY a.entity_id`,
  ).bind(fetchStartUtc).all<{ property_id: number; at: string; price: number | null }>();

  // Ensimmäinen ihmisen kirjaus sivustolta tulleeseen liidiin (vasteaika)
  const autoIds = leads.filter((l) => l.created_by == null && l.created_at >= fetchStartUtc).map((l) => l.id);
  const firstTouch = new Map<number, { at: string; user_id: number | null }>();
  if (autoIds.length) {
    const rows = await byIds<{ id: number; at: string; user_id: number | null }>(db, autoIds,
      `SELECT entity_id AS id, created_at AS at, user_id FROM (
         SELECT entity_id, created_at, user_id FROM activity_log WHERE entity_type = 'lead' AND user_id IS NOT NULL AND action <> 'created'
           AND entity_id IN (SELECT value FROM json_each(?1))
         UNION ALL
         SELECT entity_id, created_at, user_id FROM comments WHERE entity_type = 'lead' AND entity_id IN (SELECT value FROM json_each(?1))
       ) ORDER BY created_at`);
    for (const r of rows) if (!firstTouch.has(r.id)) firstTouch.set(r.id, { at: r.at, user_id: r.user_id });
  }

  // Käyttäjien kirjaukset jaksolla
  const { results: actionRows } = await db.prepare(
    "SELECT user_id, COUNT(*) AS n FROM activity_log WHERE user_id IS NOT NULL AND created_at >= ? AND created_at < ? GROUP BY user_id",
  ).bind(utcStart(p.from), endUtc).all<{ user_id: number; n: number }>();

  const [spendCur, spendPrev] = await Promise.all([spendByChannel(db, p.from, p.to), spendByChannel(db, p.prev_from, p.prev_to)]);
  const sum = (m: Map<ReportChannel, number>) => [...m.values()].reduce((a, b) => a + b, 0);

  // ---- Tunnusluvut ----
  // Yhteydenotoiksi lasketaan vain ostajan oma yhteydenotto; kiinnostuksen merkit (lataus, hakuvahti…) omana lukunaan
  // ja myyjän itse tarjoamat eivät kumpaankaan. Myyntiputki ja tiimi käyttävät kaikkia liidejä (allCur).
  const allCur = leads.filter((l) => inCur(l.created_at));
  const allPrev = leads.filter((l) => inPrev(l.created_at));
  const curLeads = allCur.filter(isContact);
  const prevLeads = allPrev.filter(isContact);
  const curInterest = allCur.filter(isInterest);
  const prevInterest = allPrev.filter(isInterest);
  const curIncoming = allCur.filter((l) => l.intent !== "tarjottu");
  const curCalls = calls.filter((r) => inCur(r.created_at));
  const prevCalls = calls.filter((r) => inPrev(r.created_at));
  const orphanCalls = (xs: typeof calls) => xs.filter((r) => !r.lead_id).length;
  const reachedIn = (minIdx: number, test: (iso: string | null) => boolean) =>
    leads.filter((l) => test(reachedAt(l, ch(l), minIdx))).length;
  const dealsIn = (test: (iso: string | null) => boolean) => leads.filter((l) => l.stage === "kauppa" && test(l.closed_at)).length;
  const visitorsIn = (from: string, to: string) => visitorGroups.reduce((a, g) => {
    const d = local(g.hour_utc + ":00:00Z").date;
    return inRange(d, from, to) ? a + g.n : a;
  }, 0);
  const viewsIn = (from: string, to: string) => viewDays.filter((v) => inRange(v.day, from, to)).reduce((a, v) => a + v.views, 0);
  const soldIn = (test: (iso: string | null) => boolean) => soldRows.filter((r) => test(r.at));
  const responseHours = (ls: LeadRow[]) => median(ls.filter((l) => l.created_by == null && firstTouch.has(l.id))
    .map((l) => Math.max(0, hoursBetween(l.created_at, firstTouch.get(l.id)!.at))));
  const cohortShowRate = (ls: LeadRow[]) => pct(ls.filter((l) => maxReached(l, ch(l)) >= IDX_NAYTTO).length, ls.length);
  const contactsCur = curLeads.length + orphanCalls(curCalls);
  const contactsPrev = prevLeads.length + orphanCalls(prevCalls);
  const spendC = sum(spendCur), spendP = sum(spendPrev);
  const paidContacts = (ls: LeadRow[], cs: typeof calls) =>
    ls.filter((l) => PAID_REPORT_CHANNELS.includes(channelsOf.get(l.id)!.channel)).length +
    cs.filter((r) => !r.lead_id && PAID_REPORT_CHANNELS.includes(callChannel(r))).length;
  const pcC = paidContacts(curLeads, curCalls), pcP = paidContacts(prevLeads, prevCalls);
  const openLeads = leads.filter((l) => OPEN(l.stage));
  const staleCut = new Date(Date.now() - 7 * DAY).toISOString();
  const k = (value: number | null, prev: number | null): Kpi => ({ value, prev });

  const kpis: ReportsOverview["kpis"] = {
    leads: k(curLeads.length, prevLeads.length),
    interest: k(curInterest.length, prevInterest.length),
    calls: k(curCalls.length, prevCalls.length),
    contacts_total: k(contactsCur, contactsPrev),
    visitors: k(visitorsIn(p.from, p.to), visitorsIn(p.prev_from, p.prev_to)),
    views: k(viewsIn(p.from, p.to), viewsIn(p.prev_from, p.prev_to)),
    showings: k(reachedIn(IDX_NAYTTO, inCur), reachedIn(IDX_NAYTTO, inPrev)),
    offers: k(reachedIn(IDX_TARJOUS, inCur), reachedIn(IDX_TARJOUS, inPrev)),
    deals: k(dealsIn(inCur), dealsIn(inPrev)),
    sold_count: k(soldIn(inCur).length, soldIn(inPrev).length),
    sold_value: k(soldIn(inCur).reduce((a, r) => a + (r.price ?? 0), 0), soldIn(inPrev).reduce((a, r) => a + (r.price ?? 0), 0)),
    spend: k(spendC ? Math.round(spendC) : null, spendP ? Math.round(spendP) : null),
    cpl: k(spendC && pcC ? Math.round(spendC / pcC) : null, spendP && pcP ? Math.round(spendP / pcP) : null),
    lead_to_showing: k(cohortShowRate(allCur.filter((l) => l.intent !== "tarjottu")), cohortShowRate(allPrev.filter((l) => l.intent !== "tarjottu"))),
    response_hours: k(round1(responseHours(allCur)), round1(responseHours(allPrev))),
    open_leads: k(openLeads.length, null),
    stale_leads: k(openLeads.filter((l) => l.updated_at < staleCut).length, null),
    new_calls: k(calls.filter((r) => r.status === "uusi").length, null),
  };

  // ---- Aikasarja ----
  const bs = buckets(p);
  const series = new Map<string, SeriesPoint>(bs.map((b) => [b, { start: b, label: bucketLabel(b, p.bucket), leads: 0, interest: 0, calls: 0, views: 0, showings: 0, deals: 0 }]));
  const bump = (iso: string | null, key: keyof Omit<SeriesPoint, "start" | "label">) => {
    if (!inCur(iso)) return;
    const s = series.get(bucketOf(day(iso!), p.bucket));
    if (s) s[key]++;
  };
  for (const l of leads) {
    if (isContact(l)) bump(l.created_at, "leads");
    else if (isInterest(l)) bump(l.created_at, "interest");
    bump(reachedAt(l, ch(l), IDX_NAYTTO), "showings");
    if (l.stage === "kauppa") bump(l.closed_at, "deals");
  }
  for (const r of curCalls) bump(r.created_at, "calls");
  for (const v of viewDays) {
    if (!inRange(v.day, p.from, p.to)) continue;
    const s = series.get(bucketOf(v.day, p.bucket));
    if (s) s.views += v.views;
  }

  // ---- Kanavat ----
  const chStats = new Map<ReportChannel, ChannelStat>();
  const stat = (c0: ReportChannel) => {
    let s = chStats.get(c0);
    if (!s) {
      s = { channel: c0, visitors: 0, leads: 0, interest: 0, calls: 0, qualified: 0, offers: 0, deals: 0, lost: 0, open: 0, spend: null, cpl: null, cost_per_deal: null, lead_rate: null };
      chStats.set(c0, s);
    }
    return s;
  };
  // Näyttö, tarjous ja kauppa lasketaan kaikista ostajista, jotka tulivat kanavasta (yhteydenotot + kiinnostuksen merkit).
  for (const l of curIncoming) {
    const s = stat(channelsOf.get(l.id)!.channel);
    const mx = maxReached(l, ch(l));
    if (isContact(l)) s.leads++; else s.interest++;
    if (mx >= IDX_NAYTTO) s.qualified++;
    if (mx >= IDX_TARJOUS) s.offers++;
    if (l.stage === "kauppa") s.deals++;
    if (l.stage === "menetetty") s.lost++;
    if (OPEN(l.stage)) s.open++;
  }
  for (const r of curCalls) if (!r.lead_id) stat(callChannel(r)).calls++;
  for (const g of visitorGroups) {
    if (!inRange(local(g.hour_utc + ":00:00Z").date, p.from, p.to)) continue;
    stat(classifyChannel(parseJson(g.first_utm), g.host ? `https://${g.host}/` : null, "lomake")).visitors += g.n;
  }
  for (const [c0, eur] of spendCur) stat(c0).spend = Math.round(eur);
  for (const s of chStats.values()) {
    const contacts = s.leads + s.calls;
    if (s.spend) {
      s.cpl = contacts ? Math.round(s.spend / contacts) : null;
      s.cost_per_deal = s.deals ? Math.round(s.spend / s.deals) : null;
    }
    s.lead_rate = s.visitors >= 10 ? pct(contacts, s.visitors) : null;
  }
  const channels = [...chStats.values()]
    .filter((s) => s.leads || s.interest || s.calls || s.visitors || s.spend)
    .sort((a, b) => b.leads + b.calls - (a.leads + a.calls) || b.visitors - a.visitors || REPORT_CHANNELS.indexOf(a.channel) - REPORT_CHANNELS.indexOf(b.channel));

  // ---- Yhteydenottotapa ----
  const typeCount = new Map<string, number>();
  for (const l of curLeads) typeCount.set(l.source, (typeCount.get(l.source) ?? 0) + 1);
  const oc = orphanCalls(curCalls);
  if (oc) typeCount.set("puhelinklikkaus", oc);
  const contact_types = [...typeCount].map(([source, n]) => ({ source, leads: n })).sort((a, b) => b.leads - a.leads);
  const intCount = new Map<InterestType, number>();
  for (const l of curInterest) { const t = interestType(l.form); intCount.set(t, (intCount.get(t) ?? 0) + 1); }
  const interest_types = [...intCount].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count);

  // ---- Kampanjat ----
  const camp = new Map<string, CampaignStat>();
  for (const l of curIncoming) {
    const { channel, utm } = channelsOf.get(l.id)!;
    const key = campaignKey(channel, utm);
    if (!key) continue;
    let s = camp.get(key);
    if (!s) {
      s = { key, channel, source: utm!.utm_source ?? "", medium: utm!.utm_medium ?? "", campaign: utm!.utm_campaign ?? "", content: utm!.utm_content ?? "", leads: 0, interest: 0, qualified: 0, deals: 0, last_at: l.created_at };
      camp.set(key, s);
    }
    if (isContact(l)) s.leads++; else s.interest++;
    if (maxReached(l, ch(l)) >= IDX_NAYTTO) s.qualified++;
    if (l.stage === "kauppa") s.deals++;
    if (l.created_at > s.last_at) s.last_at = l.created_at;
  }
  const campaigns = [...camp.values()].sort((a, b) => b.leads - a.leads || b.interest - a.interest).slice(0, 50);

  // ---- Putki (ajanjaksolla tulleet liidit) ----
  const funnelStages = LEAD_STAGES.filter((s) => s !== "menetetty");
  const durations = new Map<LeadStage, number[]>();
  for (const l of allCur) {
    for (const s of stageSpans(l, ch(l))) {
      if (!s.to || s.stage === "menetetty") continue;
      const list = durations.get(s.stage) ?? [];
      list.push(hoursBetween(s.from, s.to) / 24);
      durations.set(s.stage, list);
    }
  }
  const funnel: FunnelStep[] = funnelStages.map((stage, i) => {
    const reached = allCur.filter((l) => maxReached(l, ch(l)) >= i).length;
    const prevReached = i === 0 ? reached : allCur.filter((l) => maxReached(l, ch(l)) >= i - 1).length;
    const d = durations.get(stage) ?? [];
    return {
      stage, reached,
      pct_total: pct(reached, allCur.length),
      pct_prev: i === 0 ? null : pct(reached, prevReached),
      avg_days: d.length ? round1(d.reduce((a, b) => a + b, 0) / d.length) : null,
      now_in: openLeads.filter((l) => l.stage === stage).length,
    };
  });

  // ---- Menetyksen syyt ----
  const lostMap = new Map<string, number>();
  for (const l of leads) {
    if (l.stage !== "menetetty" || !inCur(l.closed_at)) continue;
    const r = (l.lost_reason ?? "").trim() || "Syy kirjaamatta";
    lostMap.set(r, (lostMap.get(r) ?? 0) + 1);
  }
  const lost_reasons = [...lostMap].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 12);

  // ---- Tiimi ----
  const { results: users } = await db.prepare("SELECT id FROM users WHERE active = 1").all<{ id: number }>();
  const own = new Map<number | null, OwnerStat>();
  const ownerStat = (id: number | null) => {
    let s = own.get(id);
    if (!s) {
      s = { user_id: id, leads: 0, open: 0, stale: 0, overdue: 0, showings: 0, deals: 0, calls_handled: 0, median_response_hours: null, actions: 0 };
      own.set(id, s);
    }
    return s;
  };
  for (const u of users) ownerStat(u.id);
  const respByOwner = new Map<number | null, number[]>();
  for (const l of allCur) {
    const s = ownerStat(l.owner_id);
    s.leads++;
    const t = firstTouch.get(l.id);
    if (l.created_by == null && t) {
      const key = t.user_id ?? l.owner_id;
      const list = respByOwner.get(key) ?? [];
      list.push(Math.max(0, hoursBetween(l.created_at, t.at)));
      respByOwner.set(key, list);
    }
  }
  for (const l of openLeads) {
    const s = ownerStat(l.owner_id);
    s.open++;
    if (l.updated_at < staleCut) s.stale++;
    if (l.next_action_date && l.next_action_date < today) s.overdue++;
  }
  for (const l of leads) {
    if (inCur(reachedAt(l, ch(l), IDX_NAYTTO))) ownerStat(l.owner_id).showings++;
    if (l.stage === "kauppa" && inCur(l.closed_at)) ownerStat(l.owner_id).deals++;
  }
  for (const r of curCalls) if (r.handled_by && r.status !== "uusi") ownerStat(r.handled_by).calls_handled++;
  for (const a of actionRows) ownerStat(a.user_id).actions = a.n;
  for (const [id, xs] of respByOwner) ownerStat(id).median_response_hours = round1(median(xs));
  const owners = [...own.values()]
    .filter((s) => s.user_id != null || s.leads || s.open)
    .sort((a, b) => (a.user_id == null ? 1 : 0) - (b.user_id == null ? 1 : 0) || b.leads + b.open - (a.leads + a.open));

  // ---- Viikonpäivä × tunti ----
  const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
  for (const x of [...curLeads.map((l) => l.created_at), ...curCalls.filter((r) => !r.lead_id).map((r) => r.created_at)]) {
    const t = local(x);
    heatmap[t.wd][t.hour]++;
  }

  // ---- Kohteet jaksolla ----
  const { results: propViews } = await db.prepare(
    `SELECT v.property_id, SUM(v.views) AS views, p.title FROM property_views v JOIN properties p ON p.id = v.property_id
     WHERE v.day >= ? AND v.day <= ? GROUP BY v.property_id`,
  ).bind(p.from, p.to).all<{ property_id: number; views: number; title: string }>();
  const { results: propTitles } = await db.prepare("SELECT id, title, status, site_ref FROM properties").all<{ id: number; title: string; status: PropertyStatus; site_ref: string | null }>();
  const titleOf = new Map(propTitles.map((r) => [r.id, r.title]));
  const tp = new Map<number, { property_id: number; title: string; leads: number; interest: number; calls: number; views: number }>();
  const tpGet = (id: number) => {
    let s = tp.get(id);
    if (!s) { s = { property_id: id, title: titleOf.get(id) ?? `Kohde ${id}`, leads: 0, interest: 0, calls: 0, views: 0 }; tp.set(id, s); }
    return s;
  };
  for (const l of curLeads) if (l.property_id) tpGet(l.property_id).leads++;
  for (const l of curInterest) if (l.property_id) tpGet(l.property_id).interest++;
  for (const r of curCalls) if (r.property_id && !r.lead_id) tpGet(r.property_id).calls++;
  for (const v of propViews) tpGet(v.property_id).views = v.views;
  const top_properties = [...tp.values()].sort((a, b) => b.leads + b.calls - (a.leads + a.calls) || b.views - a.views).slice(0, 10);

  // ---- Datan laatu ----
  const quality: QualityIssue[] = [];
  const q = (key: string, count: number, text: string, to?: string) => { if (count > 0) quality.push({ key, count, text, to }); };
  q("no_property", allCur.filter((l) => l.intent !== "kiinnostus").filter((l) => !l.property_id).length, "liidillä ei ole kohdetta, joten ne eivät näy kohteiden raporteissa", "/asiakkaat/putki");
  q("no_owner", openLeads.filter((l) => !l.owner_id).length, "avoimella liidillä ei ole vastuuhenkilöä", "/asiakkaat/putki");
  q("no_lost_reason", leads.filter((l) => l.stage === "menetetty" && inCur(l.closed_at) && !(l.lost_reason ?? "").trim()).length, "menetetyltä liidiltä puuttuu syy", "/asiakkaat/putki");
  q("calls_open", calls.filter((r) => r.status === "uusi" && r.created_at < new Date(Date.now() - DAY).toISOString()).length, "puhelinklikkausta odottaa käsittelyä yli vuorokauden", "/asiakkaat/puhelut");
  q("unknown_channel", curLeads.filter((l) => ["suora", "kasin"].includes(channelsOf.get(l.id)!.channel)).length, "liidin lähdekanava on tuntematon (ei kampanjatunnistetta)");
  q("no_site_ref", propTitles.filter((r) => r.status === "markkinoinnissa" && !r.site_ref).length, "markkinoitavalta kohteelta puuttuu sivustotunniste, joten katselut ja liidit eivät kohdistu siihen", "/raportit/kohteet");

  // ---- Kuukausitavoitteet ----
  const month = today.slice(0, 7);
  const { results: targetRows } = await db.prepare("SELECT metric, target FROM report_targets WHERE month = ?").bind(month).all<{ metric: TargetMetric; target: number }>();
  const inMonth = (iso: string | null) => !!iso && day(iso) >= monthStart;
  const [ty, tm] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  const elapsed = Number(today.slice(8, 10));
  const actual: Record<TargetMetric, number> = {
    leads: leads.filter((l) => isContact(l) && inMonth(l.created_at)).length + calls.filter((r) => !r.lead_id && inMonth(r.created_at)).length,
    showings: reachedIn(IDX_NAYTTO, inMonth),
    deals: dealsIn(inMonth),
    sold_value: soldIn(inMonth).reduce((a, r) => a + (r.price ?? 0), 0),
  };
  const targets: TargetProgress[] = TARGET_METRICS.map((metric) => {
    const t = targetRows.find((r) => r.metric === metric)?.target ?? null;
    return { month, metric, target: t, actual: actual[metric], expected_by_now: t != null ? Math.round((t * elapsed) / daysInMonth * 10) / 10 : null };
  });

  // ---- Havainnot ----
  const insights: Insight[] = [];
  const change = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 100) : null);
  const cc = change(contactsCur, contactsPrev);
  if (contactsCur || contactsPrev) {
    insights.push({
      level: cc != null && cc < -20 ? "warn" : cc != null && cc > 10 ? "good" : "info",
      text: cc == null
        ? `Yhteydenottoja tuli ${contactsCur} (edellisellä jaksolla ${contactsPrev}).`
        : `Yhteydenottoja tuli ${contactsCur}, ${cc >= 0 ? "+" : ""}${cc} % edelliseen jaksoon (${contactsPrev}).`,
    });
  }
  if (curInterest.length) {
    const top = interest_types[0];
    insights.push({ level: "info", text: `Lisäksi kiinnostuksen merkkejä tuli ${curInterest.length} (eniten: ${INTEREST_TYPE_LABELS[top.type].toLowerCase()} ${top.count}). Ne eivät ole yhteydenottoja, mutta niistä kannattaa soittaa.`, to: "/raportit/lahteet" });
  }
  const ranked = [...channels].filter((s) => s.leads + s.calls > 0);
  if (ranked.length) {
    const best = ranked[0];
    insights.push({ level: "info", text: `Eniten yhteydenottoja toi ${REPORT_CHANNEL_LABELS[best.channel]}: ${best.leads + best.calls} (${Math.round(pct(best.leads + best.calls, contactsCur) ?? 0)} % kaikista).`, to: "/raportit/lahteet" });
  }
  const conv = ranked.filter((s) => s.leads + s.interest >= 3).map((s) => ({ s, r: s.qualified / (s.leads + s.interest) })).sort((a, b) => b.r - a.r);
  if (conv.length >= 2 && conv[0].r > 0) {
    insights.push({ level: "good", text: `${REPORT_CHANNEL_LABELS[conv[0].s.channel]} tuo laadukkaimmat liidit: ${Math.round(conv[0].r * 100)} % etenee näyttöön.`, to: "/raportit/lahteet" });
  }
  const cheap = channels.filter((s) => s.cpl != null).sort((a, b) => a.cpl! - b.cpl!);
  if (cheap.length >= 2) {
    insights.push({ level: "info", text: `Edullisin maksettu kanava: ${REPORT_CHANNEL_LABELS[cheap[0].channel]} ${cheap[0].cpl} € / yhteydenotto (kallein ${REPORT_CHANNEL_LABELS[cheap[cheap.length - 1].channel]} ${cheap[cheap.length - 1].cpl} €).`, to: "/raportit/lahteet" });
  }
  let peak = { wd: 0, n: 0 };
  heatmap.forEach((row, wd) => { const n = row.reduce((a, b) => a + b, 0); if (n > peak.n) peak = { wd, n }; });
  const totalHeat = heatmap.flat().reduce((a, b) => a + b, 0);
  if (totalHeat >= 8) {
    const hours = Array(24).fill(0).map((_, h) => heatmap.reduce((a, row) => a + row[h], 0));
    const ph = hours.indexOf(Math.max(...hours));
    insights.push({ level: "info", text: `Yhteydenottoja tulee eniten ${WEEKDAYS_FI[peak.wd]} ja kello ${ph}–${ph + 1}. Varmista, että joku vastaa silloin puhelimeen.` });
  }
  if (kpis.stale_leads.value) insights.push({ level: "warn", text: `${kpis.stale_leads.value} avointa liidiä ei ole päivitetty viikkoon.`, to: "/asiakkaat/putki" });
  if (kpis.new_calls.value) insights.push({ level: "warn", text: `${kpis.new_calls.value} puhelinklikkausta odottaa käsittelyä.`, to: "/asiakkaat/puhelut" });
  if (kpis.response_hours.value != null && kpis.response_hours.value > 24) {
    insights.push({ level: "warn", text: `Sivustolta tulleisiin liideihin reagoitiin keskimäärin ${Math.round(kpis.response_hours.value)} tunnissa. Tavoite on alle 2 tuntia.` });
  } else if (kpis.response_hours.value != null && kpis.response_hours.value <= 2) {
    insights.push({ level: "good", text: `Liideihin reagoitiin nopeasti: keskimäärin ${kpis.response_hours.value} tunnissa.` });
  }
  const t0 = targets.find((t) => t.metric === "leads");
  if (t0?.target && t0.expected_by_now != null) {
    const behind = t0.actual < t0.expected_by_now * 0.85;
    insights.push({ level: behind ? "warn" : "good", text: `${MONTHS_FI_LONG[tm - 1][0].toUpperCase()}${MONTHS_FI_LONG[tm - 1].slice(1)}n yhteydenottotavoite: ${t0.actual} / ${t0.target}${behind ? ", jäljessä aikataulusta" : ", aikataulussa"}.` });
  }

  const body: ReportsOverview = {
    period: p, generated_at: nowIso, kpis, series: [...series.values()], channels, contact_types, interest_types, campaigns, funnel,
    lost_reasons, owners, heatmap, top_properties, quality, insights, targets,
  };
  return c.json(body);
});

// ---------------------------------------------------------------------------
// GET /api/reports/sources/details?from&to — Lähteet-sivun erittely: mistä kanavan, kampanjan ja
// yhteydenottotavan luvut koostuvat (kävijät, yhteydenotot, kiinnostuksen merkit, puhelut, näytöt, tarjoukset, kaupat).
// Suodatus tehdään selaimessa, joten kaikki rivit tulevat yhdellä haulla. Laskusäännöt ovat samat kuin /overview:ssa.
// ---------------------------------------------------------------------------

const DETAIL_VISITOR_LIMIT = 1500;

reports.get("/sources/details", async (c) => {
  const db = c.env.DB;
  const p = parsePeriod(c);
  const startUtc = utcStart(p.from);
  const endUtc = utcStart(addDays(p.to, 1));

  const { results: leadRows } = await db.prepare(
    `SELECT l.id, l.contact_id, l.property_id, l.stage, l.source, l.utm, l.intent, l.form, l.owner_id, l.lost_reason, l.next_action_date,
       l.created_by, l.created_at, l.updated_at, l.closed_at, l.title, COALESCE(ct.name, ct.email, ct.phone) AS contact_name, pr.title AS property_title
     FROM leads l LEFT JOIN contacts ct ON ct.id = l.contact_id LEFT JOIN properties pr ON pr.id = l.property_id
     WHERE l.created_at >= ? AND l.created_at < ? AND l.intent <> 'tarjottu' ORDER BY l.created_at DESC LIMIT 5000`,
  ).bind(startUtc, endUtc).all<LeadRow & { title: string | null; contact_name: string | null; property_title: string | null }>();
  const [changes, channelsOf] = await Promise.all([stageChanges(db, leadRows.map((l) => l.id)), leadChannels(db, leadRows)]);
  const leads: SourceDetailLead[] = leadRows.map((l) => {
    const { channel, utm } = channelsOf.get(l.id)!;
    return {
      id: l.id, contact_id: l.contact_id, name: l.contact_name, title: l.title, property_id: l.property_id, property_title: l.property_title,
      intent: l.intent, form: l.form, source: l.source, stage: l.stage, max_stage: Math.max(0, maxReached(l, changes.get(l.id) ?? [])),
      channel, campaign: campaignKey(channel, utm), created_at: l.created_at,
    };
  });

  const { results: callRows } = await db.prepare(
    `SELECT ca.id, ca.created_at, ca.status, ca.property_id, ca.phone_clicked, pr.title AS property_title, v.first_utm, v.contact_id,
       (SELECT COALESCE(ct.name, ct.email, ct.phone) FROM contacts ct WHERE ct.id = v.contact_id) AS contact_name,
       (SELECT json_extract(e.data, '$.referrer') FROM visitor_events e WHERE e.visitor_id = ca.visitor_id ORDER BY e.created_at LIMIT 1) AS ref
     FROM calls ca LEFT JOIN visitors v ON v.id = ca.visitor_id LEFT JOIN properties pr ON pr.id = ca.property_id
     WHERE ca.lead_id IS NULL AND ca.created_at >= ? AND ca.created_at < ? ORDER BY ca.created_at DESC LIMIT 2000`,
  ).bind(startUtc, endUtc).all<{ id: number; created_at: string; status: string; property_id: number | null; phone_clicked: string | null; property_title: string | null; first_utm: string | null; contact_id: number | null; contact_name: string | null; ref: string | null }>();
  const calls: SourceDetailCall[] = callRows.map((r) => ({
    id: r.id, created_at: r.created_at, status: r.status, property_id: r.property_id, property_title: r.property_title,
    contact_id: r.contact_id, name: r.contact_name, channel: classifyChannel(parseJson(r.first_utm), r.ref, "puhelu"),
  }));

  // Kävijät: sama luokittelu kuin yleiskuvassa (ensimmäisen käynnin utm + viittaavan sivun osoite)
  const total = await db.prepare("SELECT COUNT(*) AS n FROM visitors WHERE first_seen >= ? AND first_seen < ?").bind(startUtc, endUtc).first<{ n: number }>();
  const { results: visRows } = await db.prepare(
    `SELECT v.id, v.first_seen, v.last_seen, v.sessions, v.pageviews, v.first_utm, v.contact_id,
       (SELECT COALESCE(ct.name, ct.email, ct.phone) FROM contacts ct WHERE ct.id = v.contact_id) AS contact_name,
       (SELECT json_extract(e.data, '$.referrer') FROM visitor_events e WHERE e.visitor_id = v.id ORDER BY e.created_at LIMIT 1) AS ref,
       (SELECT e.url FROM visitor_events e WHERE e.visitor_id = v.id ORDER BY e.created_at LIMIT 1) AS landing,
       (SELECT COUNT(DISTINCT e.property_id) FROM visitor_events e WHERE e.visitor_id = v.id AND e.type = 'property_view') AS properties
     FROM visitors v WHERE v.first_seen >= ? AND v.first_seen < ? ORDER BY v.first_seen DESC LIMIT ${DETAIL_VISITOR_LIMIT}`,
  ).bind(startUtc, endUtc).all<{ id: string; first_seen: string; last_seen: string; sessions: number; pageviews: number; first_utm: string | null; contact_id: number | null; contact_name: string | null; ref: string | null; landing: string | null; properties: number }>();
  const hostOnly = (ref: string | null) => {
    if (!ref) return null;
    const r = ref.includes("://") ? ref.slice(ref.indexOf("://") + 3) : ref;
    return `https://${r.split("/")[0]}/`;
  };
  const visitors: SourceDetailVisitor[] = visRows.map((v) => {
    const utm = parseJson<Record<string, string>>(v.first_utm);
    return {
      id: v.id, first_seen: v.first_seen, last_seen: v.last_seen, sessions: v.sessions, pageviews: v.pageviews, properties: v.properties,
      contact_id: v.contact_id, name: v.contact_name, landing: v.landing, referrer: hostOnly(v.ref)?.slice(8, -1) ?? null,
      channel: classifyChannel(utm, hostOnly(v.ref), "lomake"), campaign: utm?.utm_campaign ?? null,
    };
  });

  const body: SourceDetails = { period: p, leads, calls, visitors, visitors_total: total?.n ?? visitors.length, visitors_truncated: (total?.n ?? 0) > visitors.length };
  return c.json(body);
});

// ---------------------------------------------------------------------------
// Kohteet: GET /api/reports/properties ja /api/reports/properties/:id
// ---------------------------------------------------------------------------

type PropRow = {
  id: number; title: string; city: string | null; status: PropertyStatus; price: number | null; owner_id: number | null;
  created_at: string; site_ref: string | null; address: string | null; size_m2: number | null; rooms: string | null;
};

async function propertyRows(db: D1Database, p: Period, onlyId?: number) {
  // Ei myynnissä olevat omat kohteet (vuokrakohteet, autopaikat ym.) eivät kuulu myynnin raportteihin.
  const where = onlyId ? "WHERE id = ?" : "WHERE holding_use IS NULL";
  const binds = onlyId ? [onlyId] : [];
  const { results: props } = await db.prepare(
    `SELECT id, title, city, status, price, owner_id, created_at, site_ref, address, size_m2, rooms FROM properties ${where}`,
  ).bind(...binds).all<PropRow>();
  if (!props.length) return { props, rows: [] as PropertyReportRow[], leads: [] as LeadRow[], changes: new Map<number, StageChange[]>(), channelsOf: new Map(), history: new Map<number, { at: string; from: string | null; to: PropertyStatus; user_id: number | null }[]>() };
  const ids = props.map((r) => r.id);
  const today = todayLocal();
  const from8w = addDays(mondayOf(today), -7 * 7);
  const pFilter = onlyId ? "AND property_id = ?" : "";

  const [{ results: views }, { results: leads }, { results: calls }, { results: spend }, histRows] = await Promise.all([
    db.prepare(`SELECT property_id, day, views FROM property_views WHERE day >= ? ${pFilter}`)
      .bind([p.from, from8w, addDays(today, -13)].sort()[0], ...binds)
      .all<{ property_id: number; day: string; views: number }>(),
    db.prepare(
      `SELECT id, contact_id, property_id, stage, source, utm, intent, form, owner_id, lost_reason, next_action_date, created_by, created_at, updated_at, closed_at
       FROM leads WHERE property_id IS NOT NULL ${pFilter} LIMIT 20000`,
    ).bind(...binds).all<LeadRow>(),
    db.prepare(`SELECT property_id, created_at, lead_id FROM calls WHERE property_id IS NOT NULL AND created_at >= ? ${pFilter}`)
      .bind(utcStart(p.from), ...binds).all<{ property_id: number; created_at: string; lead_id: number | null }>(),
    db.prepare(`SELECT property_id, SUM(spend_eur) AS spend FROM marketing_channels WHERE spend_eur IS NOT NULL ${pFilter} GROUP BY property_id`)
      .bind(...binds).all<{ property_id: number; spend: number }>(),
    byIds<{ entity_id: number; created_at: string; f: string | null; t: string; user_id: number | null }>(db, ids,
      `SELECT entity_id, created_at, user_id, json_extract(changes, '$.status[0]') AS f, json_extract(changes, '$.status[1]') AS t
       FROM activity_log WHERE entity_type = 'property' AND action = 'updated' AND json_extract(changes, '$.status') IS NOT NULL
         AND entity_id IN (SELECT value FROM json_each(?)) ORDER BY created_at`),
  ]);
  const totals = await db.prepare(`SELECT property_id, SUM(views) AS v FROM property_views ${onlyId ? "WHERE property_id = ?" : ""} GROUP BY property_id`)
    .bind(...binds).all<{ property_id: number; v: number }>();
  const totalViews = new Map(totals.results.map((r) => [r.property_id, r.v]));
  const changes = await stageChanges(db, leads.map((l) => l.id));
  const channelsOf = await leadChannels(db, leads);
  const history = new Map<number, { at: string; from: string | null; to: PropertyStatus; user_id: number | null }[]>();
  for (const h of histRows) {
    const list = history.get(h.entity_id) ?? [];
    list.push({ at: h.created_at, from: h.f, to: h.t as PropertyStatus, user_id: h.user_id });
    history.set(h.entity_id, list);
  }
  const spendOf = new Map(spend.map((r) => [r.property_id, r.spend]));
  const day = (iso: string) => local(iso).date;
  const d7 = addDays(today, -6), d14 = addDays(today, -13);
  const weekStarts = Array.from({ length: 8 }, (_, i) => addDays(from8w, i * 7));

  const rows: PropertyReportRow[] = props.map((pr) => {
    const v = views.filter((x) => x.property_id === pr.id);
    const ls = leads.filter((l) => l.property_id === pr.id);
    const cs = calls.filter((x) => x.property_id === pr.id);
    const hist = history.get(pr.id) ?? [];
    const lastChange = [...hist].reverse().find((h) => h.to === pr.status);
    const status_since = lastChange?.at ?? pr.created_at;
    const firstMarket = hist.find((h) => h.to === "markkinoinnissa")?.at ?? (pr.status === "tuleva" ? null : pr.created_at);
    const soldAt = [...hist].reverse().find((h) => h.to === "myyty")?.at;
    const endForDom = pr.status === "myyty" || pr.status === "arkisto" ? soldAt ?? status_since : new Date().toISOString();
    const reachedCount = (idx: number) => ls.filter((l) => maxReached(l, changes.get(l.id) ?? []) >= idx).length;
    const chCount = new Map<ReportChannel, number>();
    for (const l of ls) { const c0 = channelsOf.get(l.id)!.channel; chCount.set(c0, (chCount.get(c0) ?? 0) + 1); }
    const top = [...chCount].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const views_7d = v.filter((x) => x.day >= d7).reduce((a, x) => a + x.views, 0);
    const views_prev_7d = v.filter((x) => x.day >= d14 && x.day < d7).reduce((a, x) => a + x.views, 0);
    const leads14 = ls.filter((l) => isContact(l) && day(l.created_at) >= d14).length + cs.filter((x) => !x.lead_id && day(x.created_at) >= d14).length;
    const openLs = ls.filter((l) => OPEN(l.stage));
    const hot = openLs.filter((l) => STAGE_IDX[l.stage] >= IDX_NAYTTO).length;
    const days_in_status = Math.max(0, diffDays(day(status_since), today));
    const flags: PropertyReportRow["flags"] = [];
    if (pr.status === "markkinoinnissa") {
      if (!pr.site_ref) flags.push({ level: "info", text: "Sivustotunniste puuttuu: katselut ja liidit eivät kohdistu kohteeseen" });
      if (views_7d >= 30 && leads14 === 0) flags.push({ level: "warn", text: "Paljon katseluja, ei yhteydenottoja 14 päivään. Tarkista hinta ja ilmoitus" });
      else if (leads14 === 0 && days_in_status >= 14) flags.push({ level: "warn", text: "Ei yhteydenottoja 14 päivään" });
      if (views_prev_7d >= 10 && views_7d < views_prev_7d * 0.6) flags.push({ level: "warn", text: `Katselut laskivat ${Math.round((1 - views_7d / views_prev_7d) * 100)} % viikossa` });
      if (days_in_status > 60) flags.push({ level: "warn", text: `Markkinoinnissa jo ${days_in_status} päivää` });
    }
    if (pr.status === "varattu" && days_in_status > 30) flags.push({ level: "warn", text: `Varattuna jo ${days_in_status} päivää` });
    if (pr.status === "tuleva" && days_in_status > 45) flags.push({ level: "info", text: `Tulevana jo ${days_in_status} päivää` });
    if (hot) flags.push({ level: "good", text: `${hot} ostajaa näyttö- tai tarjousvaiheessa` });
    if (views_prev_7d >= 10 && views_7d > views_prev_7d * 1.5) flags.push({ level: "good", text: `Katselut kasvoivat ${Math.round((views_7d / views_prev_7d - 1) * 100)} % viikossa` });
    const lastLead = ls.filter(isContact).reduce<string | null>((a, l) => (!a || l.created_at > a ? l.created_at : a), null);
    return {
      id: pr.id, title: pr.title, city: pr.city, status: pr.status, price: pr.price, owner_id: pr.owner_id, created_at: pr.created_at,
      status_since, days_in_status,
      days_on_market: firstMarket ? Math.max(0, diffDays(day(firstMarket), day(endForDom))) : null,
      views_total: totalViews.get(pr.id) ?? 0,
      views_period: v.filter((x) => inRange(x.day, p.from, p.to)).reduce((a, x) => a + x.views, 0),
      views_7d, views_prev_7d,
      leads_total: ls.filter(isContact).length,
      leads_period: ls.filter((l) => isContact(l) && inRange(day(l.created_at), p.from, p.to)).length,
      interest_total: ls.filter(isInterest).length,
      interest_period: ls.filter((l) => isInterest(l) && inRange(day(l.created_at), p.from, p.to)).length,
      calls_period: cs.filter((x) => !x.lead_id && inRange(day(x.created_at), p.from, p.to)).length,
      open_leads: openLs.length,
      showings: reachedCount(IDX_NAYTTO),
      offers: reachedCount(IDX_TARJOUS),
      deals: reachedCount(IDX_KAUPPA),
      hot_leads: hot,
      spend: spendOf.get(pr.id) ?? null,
      last_lead_at: lastLead,
      top_channel: top,
      spark: weekStarts.map((w) => v.filter((x) => x.day >= w && x.day < addDays(w, 7)).reduce((a, x) => a + x.views, 0)),
      flags,
    };
  });
  return { props, rows, leads, changes, channelsOf, history };
}

reports.get("/properties", async (c) => {
  const p = parsePeriod(c);
  const { rows } = await propertyRows(c.env.DB, p);
  return c.json({ period: p, rows });
});

reports.get("/properties/:id", async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) throw new HttpError(400, "Virheellinen kohde");
  const p = parsePeriod(c);
  const { props, rows, leads, changes, channelsOf, history } = await propertyRows(db, p, id);
  if (!rows.length) throw new HttpError(404, "Kohdetta ei löytynyt");
  const pr = props[0];
  const row = rows[0];
  const today = todayLocal();
  const day = (iso: string) => local(iso).date;

  // Tilahistoria jaksoina
  const hist = history.get(id) ?? [];
  const spans: StatusSpan[] = [];
  const firstStatus = (hist[0]?.from as PropertyStatus | null) ?? pr.status;
  spans.push({ status: firstStatus, from: pr.created_at, to: null, days: 0, by: null });
  for (const h of hist) {
    spans[spans.length - 1].to = h.at;
    spans.push({ status: h.to, from: h.at, to: null, days: 0, by: h.user_id });
  }
  for (const s of spans) s.days = Math.max(0, diffDays(day(s.from), s.to ? day(s.to) : today));

  // Viikoittainen kehitys: kohteen luonnista (enintään 26 viikkoa)
  const startW = mondayOf(day(pr.created_at) > addDays(today, -7 * 25) ? day(pr.created_at) : addDays(today, -7 * 25));
  const weeksN = Math.max(1, Math.floor(diffDays(startW, today) / 7) + 1);
  const { results: viewRows } = await db.prepare("SELECT day, views FROM property_views WHERE property_id = ? AND day >= ?")
    .bind(id, startW).all<{ day: string; views: number }>();
  const { results: callRows } = await db.prepare(
    `SELECT ca.created_at, ca.lead_id, v.first_utm,
       (SELECT json_extract(e.data, '$.referrer') FROM visitor_events e WHERE e.visitor_id = ca.visitor_id ORDER BY e.created_at LIMIT 1) AS ref
     FROM calls ca LEFT JOIN visitors v ON v.id = ca.visitor_id WHERE ca.property_id = ?`,
  ).bind(id).all<{ created_at: string; lead_id: number | null; first_utm: string | null; ref: string | null }>();
  const weekly = Array.from({ length: weeksN }, (_, i) => {
    const s = addDays(startW, i * 7), e = addDays(s, 7);
    const inW = (iso: string | null) => !!iso && day(iso) >= s && day(iso) < e;
    return {
      start: s, label: `vk ${isoWeek(s)}`,
      views: viewRows.filter((v) => v.day >= s && v.day < e).reduce((a, v) => a + v.views, 0),
      leads: leads.filter((l) => isContact(l) && inW(l.created_at)).length,
      interest: leads.filter((l) => isInterest(l) && inW(l.created_at)).length,
      calls: callRows.filter((r) => !r.lead_id && inW(r.created_at)).length,
      showings: leads.filter((l) => inW(reachedAt(l, changes.get(l.id) ?? [], IDX_NAYTTO))).length,
    };
  });

  // Kävijät, jotka katsoivat kohdetta, lähteittäin
  const { results: vis } = await db.prepare(
    `WITH x AS (
       SELECT DISTINCT e.visitor_id FROM visitor_events e WHERE e.property_id = ? AND e.type = 'property_view'
     )
     SELECT v.first_utm, (SELECT json_extract(e.data, '$.referrer') FROM visitor_events e WHERE e.visitor_id = v.id ORDER BY e.created_at LIMIT 1) AS ref
     FROM visitors v JOIN x ON x.visitor_id = v.id LIMIT 20000`,
  ).bind(id).all<{ first_utm: string | null; ref: string | null }>();
  const chMap = new Map<ReportChannel, { channel: ReportChannel; leads: number; interest: number; calls: number; visitors: number }>();
  const chGet = (c0: ReportChannel) => { let s = chMap.get(c0); if (!s) { s = { channel: c0, leads: 0, interest: 0, calls: 0, visitors: 0 }; chMap.set(c0, s); } return s; };
  for (const l of leads) {
    if (isContact(l)) chGet(channelsOf.get(l.id)!.channel).leads++;
    else if (isInterest(l)) chGet(channelsOf.get(l.id)!.channel).interest++;
  }
  for (const r of callRows) if (!r.lead_id) chGet(classifyChannel(parseJson(r.first_utm), r.ref, "puhelu")).calls++;
  for (const v of vis) chGet(classifyChannel(parseJson(v.first_utm), v.ref, "lomake")).visitors++;

  const [{ results: storedChannels }, autoCh] = await Promise.all([
    db.prepare("SELECT * FROM marketing_channels WHERE property_id = ?").bind(id).all<ChannelRow>(),
    autoChannels(db, [id]),
  ]);
  const marketing: PropertyReport["marketing"] = mergeChannels(id, storedChannels, autoCh.auto.get(id))
    .filter((r) => r.status !== "ei")
    .sort((a, b) => a.channel.localeCompare(b.channel))
    .map((r) => ({ channel: r.channel, status: r.status, spend: r.spend_eur, impressions: r.impressions, clicks: r.clicks, leads: r.leads }) as PropertyReport["marketing"][number]);
  const { results: events } = await db.prepare(
    "SELECT date, type, title FROM marketing_events WHERE property_id = ? ORDER BY date DESC LIMIT 30",
  ).bind(id).all<PropertyReport["events"][number]>();
  const leadNames = leads.length ? await byIds<{ id: number; name: string | null }>(db, leads.map((l) => l.id),
    "SELECT l.id, COALESCE(c.name, c.email, c.phone) AS name FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id WHERE l.id IN (SELECT value FROM json_each(?))") : [];
  const nameOf = new Map(leadNames.map((r) => [r.id, r.name]));
  const offerLeads = leads.filter((l) => maxReached(l, changes.get(l.id) ?? []) >= IDX_TARJOUS);

  const body: PropertyReport = {
    property: { ...row, address: pr.address, size_m2: pr.size_m2, rooms: pr.rooms, site_ref: pr.site_ref },
    period: p,
    history: spans,
    weekly,
    funnel: LEAD_STAGES.filter((s) => s !== "menetetty").map((stage, i) => ({ stage, reached: leads.filter((l) => maxReached(l, changes.get(l.id) ?? []) >= i).length })),
    channels: [...chMap.values()].sort((a, b) => b.leads + b.calls - (a.leads + a.calls) || b.visitors - a.visitors),
    marketing,
    leads: [...leads].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((l) => ({
      id: l.id, name: nameOf.get(l.id) ?? null, stage: l.stage, channel: channelsOf.get(l.id)!.channel, source: l.source, intent: l.intent, form: l.form, created_at: l.created_at, owner_id: l.owner_id,
    })),
    events,
    offers_summary: {
      count: offerLeads.length,
      latest_at: offerLeads.map((l) => reachedAt(l, changes.get(l.id) ?? [], IDX_TARJOUS)).filter(Boolean).sort().pop() ?? null,
    },
  };
  return c.json(body);
});

// ---------------------------------------------------------------------------
// CSV-vienti: GET /api/reports/leads.csv?from&to (avautuu Excelissä ja Google Sheetsissä)
// ---------------------------------------------------------------------------

reports.get("/leads.csv", async (c) => {
  const db = c.env.DB;
  const p = parsePeriod(c);
  const { results: leads } = await db.prepare(
    `SELECT l.id, l.contact_id, l.property_id, l.stage, l.source, l.utm, l.intent, l.form, l.owner_id, l.lost_reason, l.next_action_date, l.created_by,
       l.created_at, l.updated_at, l.closed_at, l.title, p.title AS property_title, u.name AS owner_name
     FROM leads l LEFT JOIN properties p ON p.id = l.property_id LEFT JOIN users u ON u.id = l.owner_id
     WHERE l.created_at >= ? AND l.created_at < ? ORDER BY l.created_at`,
  ).bind(utcStart(p.from), utcStart(addDays(p.to, 1))).all<LeadRow & { title: string | null; property_title: string | null; owner_name: string | null }>();
  const channelsOf = await leadChannels(db, leads);
  const changes = await stageChanges(db, leads.map((l) => l.id));
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["ID", "Luotu", "Liidi", "Kohde", "Vaihe", "Pisimmälle edennyt vaihe", "Kanava", "Tyyppi", "Lomake", "Yhteydenottotapa", "utm_source", "utm_medium", "utm_campaign", "utm_content", "Vastuuhenkilö", "Menetyksen syy", "Suljettu"];
  const lines = [head.join(";")];
  for (const l of leads) {
    const { channel, utm } = channelsOf.get(l.id)!;
    const mx = maxReached(l, changes.get(l.id) ?? []);
    const lt = local(l.created_at);
    lines.push([
      l.id, `${lt.date} ${lt.time}`, l.title, l.property_title, LEAD_STAGE_LABELS[l.stage], mx >= 0 ? LEAD_STAGE_LABELS[LEAD_STAGES[mx]] : "", REPORT_CHANNEL_LABELS[channel], LEAD_INTENT_LABELS[l.intent] ?? l.intent, formLabel(l.form), l.source,
      utm?.utm_source, utm?.utm_medium, utm?.utm_campaign, utm?.utm_content, l.owner_name, l.lost_reason, l.closed_at ? local(l.closed_at).date : "",
    ].map(esc).join(";"));
  }
  return new Response("﻿" + lines.join("\r\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="liidit-${p.from}-${p.to}.csv"`,
    },
  });
});

// ---------------------------------------------------------------------------
// Kuukausitavoitteet: GET /api/reports/targets?month=YYYY-MM, POST /api/reports/targets
// Asettaa johto tai ylläpitäjä. Muutokset tapahtumalokiin tekijän nimellä.
// ---------------------------------------------------------------------------

reports.get("/targets", async (c) => {
  const month = /^\d{4}-\d{2}$/.test(c.req.query("month") ?? "") ? c.req.query("month")! : todayLocal().slice(0, 7);
  const { results } = await c.env.DB.prepare("SELECT * FROM report_targets WHERE month = ?").bind(month).all();
  return c.json(results);
});

reports.post("/targets", async (c) => {
  const user = c.get("user");
  if (!user.is_admin && user.role !== "johto") throw new HttpError(403, "Tavoitteet asettaa johto tai ylläpitäjä");
  const b = await c.req.json<{ month?: string; metric?: string; target?: number | null }>();
  if (!b.month || !/^\d{4}-\d{2}$/.test(b.month)) throw new HttpError(400, "Virheellinen kuukausi");
  if (!TARGET_METRICS.includes(b.metric as TargetMetric)) throw new HttpError(400, "Tuntematon mittari");
  const metric = b.metric as TargetMetric;
  const db = c.env.DB;
  const before = await db.prepare("SELECT target FROM report_targets WHERE month = ? AND metric = ?").bind(b.month, metric).first<{ target: number }>();
  const [y, m] = b.month.split("-").map(Number);
  const label = `${TARGET_LABELS[metric].toLowerCase()} ${MONTHS_FI_LONG[m - 1]} ${y}`;
  if (b.target == null || (typeof b.target === "string" && b.target === "")) {
    await db.prepare("DELETE FROM report_targets WHERE month = ? AND metric = ?").bind(b.month, metric).run();
    if (before) await logTarget(c, y * 100 + m, `poisti tavoitteen: ${label}`, before.target, null);
    return c.json({ ok: true });
  }
  const target = Number(b.target);
  if (!Number.isFinite(target) || target < 0 || target > 1e10) throw new HttpError(400, "Virheellinen tavoite");
  await db.prepare(
    `INSERT INTO report_targets (month, metric, target, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(month, metric) DO UPDATE SET target = excluded.target, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ).bind(b.month, metric, target, user.id, new Date().toISOString()).run();
  if (before?.target !== target) await logTarget(c, y * 100 + m, `asetti tavoitteen: ${label} = ${target.toLocaleString("fi-FI")}`, before?.target ?? null, target);
  return c.json({ ok: true });
});

async function logTarget(c: C, entityId: number, kuvaus: string, from: number | null, to: number | null) {
  await c.env.DB.prepare(
    "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'report_target', ?, 'marketing', ?)",
  ).bind(c.get("user").id, entityId, JSON.stringify({ kuvaus: [null, kuvaus], target: [from, to] })).run();
}
