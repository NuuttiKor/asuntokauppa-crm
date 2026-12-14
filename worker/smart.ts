// Fiksut ehdotukset myyjälle. Liitetään polkuun /api/smart (worker/index.ts).
//
// - GET  /best-calls?scope=me|all&limit=8   Päivän parhaat soitot: kaikki signaalit yhdeksi listaksi
// - GET  /contact/:id                       Asiakkaan salkku, ostorytmi ja "heräsi taas" -tieto
// - GET  /investors                         Toistuvat ostajat ja sijoittajat, ostovalmiit ensin
// - GET  /property/:id/health               Kohteen terveystarkastus: miksi ei myy ja mitä tehdä
// - POST /log                               Kirjaa soiton tulos (soittolistan rivit kirjataan soittolistan kautta)
// - POST /snooze                            Piilota henkilö parhaista soitoista määräpäivään asti
//
// Kaikki lasketaan pyynnön yhteydessä olemassa olevasta datasta. Cron-ajastusta ei käytetä (se kaatoi
// tuotantojulkaisun). Logiikka on puhtaina funktioina tiedostossa shared/smart.ts.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import { cleanTags } from "../shared/sales";
import { agoText, purchaseSummary } from "../shared/suggestions";
import { CALL_LIST_REASON_LABELS, type CallListReason } from "../shared/callLists";
import {
  BEST_CALL_KINDS, benchmarkFrom, buildPortfolio, detectAwakening, awakeningText, diagnoseHealth, isPriceComplaint, HEALTH_FALLBACK,
  type ActivityPoint, type Awakening, type BestCallContact, type BestCallKind, type CallSignal, type HealthBenchmark, type HealthMetrics,
  type Portfolio, type PortfolioPurchase, rankBestCalls,
} from "../shared/smart";
import { computeLeadScore, type ScoreEvent } from "./scoring";
import { ensureFresh } from "./suggestions";
import { ensureCallLists } from "./callLists";
import { compute, loadSettings } from "./profit";
import { onLeadCreated, onLeadStageChanged, type HookEnv } from "./integrations/hooks";

type Env = { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

export const smart = new Hono<{ Bindings: Env; Variables: Vars }>();

class SmartError extends Error {
  constructor(public status: 400 | 404, message: string) { super(message); }
}
const fail = (status: 400 | 404, message: string): never => { throw new SmartError(status, message); };
smart.onError((err, c) => {
  if (err instanceof SmartError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

const DAY = 86_400_000;
const nowIso = () => new Date().toISOString();
const todayFi = (d = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Helsinki" }).format(d);
const daysAgoIso = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const addDays = (ymd: string, n: number) => new Date(Date.parse(ymd + "T12:00:00Z") + n * DAY).toISOString().slice(0, 10);
const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const clip = (v: unknown, n: number) => (v == null || v === "" ? null : String(v).trim().slice(0, n) || null);
const parseJson = <T>(s: string | null | undefined, fallback: T): T => { try { return s ? JSON.parse(s) as T : fallback; } catch { return fallback; } };
const idParam = (c: C) => {
  const n = Number(c.req.param("id"));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};
const fiDate = (ymd: string) => { const [, m, d] = ymd.slice(0, 10).split("-").map(Number); return `${d}.${m}.`; };
const eur = (n: number) => `${Math.round(n).toLocaleString("fi-FI").replace(/ | /g, " ")} €`;
const ids = (xs: number[]) => JSON.stringify([...new Set(xs)]);
const hookEnv = (c: C) => c.env as unknown as HookEnv;
function background(c: C, task: () => Promise<void>) {
  const p = task().catch((e) => console.error("Taustatehtävä epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* ei suoritusympäristöä */ }
}
const logStmt = (db: D1Database, userId: number, entityType: string, entityId: number, kuvaus: string) =>
  db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(userId, entityType, entityId, JSON.stringify({ kuvaus: [null, kuvaus] }));

// ---------------------------------------------------------------------------
// Yhteiset haut
// ---------------------------------------------------------------------------

/** Tiimin viimeisin yhteydenotto henkilöön: kirjaukset, kommentit, soitot, tarjoukset, näytöt. */
async function lastTouches(db: D1Database, contactIds: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!contactIds.length) return out;
  // D1 sallii enintään 5 osaa yhdessä UNION-kyselyssä, joten haku on kahdessa osassa.
  const parts = [
    `SELECT l.contact_id AS cid, a.created_at AS t FROM activity_log a JOIN leads l ON l.id = a.entity_id
       WHERE a.entity_type = 'lead' AND a.user_id IS NOT NULL AND l.contact_id IN (SELECT cid FROM ids)
     UNION ALL SELECT a.entity_id, a.created_at FROM activity_log a
       WHERE a.entity_type = 'contact' AND a.action = 'marketing' AND a.user_id IS NOT NULL AND a.entity_id IN (SELECT cid FROM ids)
     UNION ALL SELECT l.contact_id, cm.created_at FROM comments cm JOIN leads l ON l.id = cm.entity_id
       WHERE cm.entity_type = 'lead' AND l.contact_id IN (SELECT cid FROM ids)
     UNION ALL SELECT cm.entity_id, cm.created_at FROM comments cm WHERE cm.entity_type = 'contact' AND cm.entity_id IN (SELECT cid FROM ids)`,
    `SELECT contact_id AS cid, handled_at AS t FROM call_list_items WHERE handled_at IS NOT NULL AND contact_id IN (SELECT cid FROM ids)
     UNION ALL SELECT contact_id, handled_at FROM buyer_suggestions WHERE handled_at IS NOT NULL AND contact_id IN (SELECT cid FROM ids)
     UNION ALL SELECT contact_id, created_at FROM showing_attendees WHERE contact_id IN (SELECT cid FROM ids)
     UNION ALL SELECT contact_id, created_at FROM offers WHERE contact_id IN (SELECT cid FROM ids)`,
  ];
  for (let i = 0; i < contactIds.length; i += 400) {
    const chunk = ids(contactIds.slice(i, i + 400));
    const res = await Promise.all(parts.map((q) => db.prepare(
      `WITH ids(cid) AS (SELECT value FROM json_each(?1)) SELECT cid, MAX(t) AS t FROM (${q}) GROUP BY cid`,
    ).bind(chunk).all<{ cid: number; t: string }>()));
    for (const r of res.flatMap((x) => x.results)) if (r.t && (!out.has(r.cid) || r.t > out.get(r.cid)!)) out.set(r.cid, r.t);
  }
  return out;
}

/** Viimeisin suhde meihin (kauppa, liidi tai tiimin yhteydenotto): "heräsi taas" -tauon alku. */
async function lastRelations(db: D1Database, contactIds: number[], touches: Map<number, string>): Promise<Map<number, string>> {
  const out = new Map(touches);
  if (!contactIds.length) return out;
  const { results } = await db.prepare(
    `WITH ids(cid) AS (SELECT value FROM json_each(?1))
     SELECT cid, MAX(t) AS t FROM (
       SELECT contact_id AS cid, created_at AS t FROM leads WHERE contact_id IN (SELECT cid FROM ids)
       UNION ALL SELECT db.contact_id, COALESCE(d.closing_date, d.expected_date, d.created_at) FROM deal_buyers db JOIN deals d ON d.id = db.deal_id
         WHERE d.status IN ('sovittu','toteutunut') AND db.contact_id IN (SELECT cid FROM ids)
     ) GROUP BY cid`,
  ).bind(ids(contactIds)).all<{ cid: number; t: string }>();
  for (const r of results) if (r.t && (!out.has(r.cid) || r.t > out.get(r.cid)!)) out.set(r.cid, r.t);
  return out;
}

/** Henkilöiden sivustokäynnit ja uutiskirjetapahtumat `days` päivän ajalta. */
async function activityFor(db: D1Database, contactIds: number[], days: number): Promise<Map<number, ScoreEvent[]>> {
  const map = new Map<number, ScoreEvent[]>();
  if (!contactIds.length) return map;
  const since = daysAgoIso(days);
  const push = (cid: number, e: ScoreEvent) => { const l = map.get(cid) ?? []; l.push(e); map.set(cid, l); };
  for (let i = 0; i < contactIds.length; i += 300) {
    const chunk = ids(contactIds.slice(i, i + 300));
    const [site, mail] = await Promise.all([
      db.prepare(
        `SELECT v.contact_id AS cid, e.type, e.property_id, e.session_id, e.created_at,
                CASE WHEN e.type = 'interest_form' THEN json_extract(e.data, '$.form') END AS form
         FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
         WHERE v.contact_id IN (SELECT value FROM json_each(?)) AND e.created_at >= ? AND e.type <> 'identify'`,
      ).bind(chunk, since).all<ScoreEvent & { cid: number }>(),
      db.prepare(
        `SELECT contact_id AS cid, CASE type WHEN 'open' THEN 'newsletter_open' ELSE 'newsletter_click' END AS type,
                property_id, NULL AS session_id, created_at
         FROM email_events WHERE contact_id IN (SELECT value FROM json_each(?)) AND created_at >= ?`,
      ).bind(chunk, since).all<ScoreEvent & { cid: number }>(),
    ]);
    for (const r of site.results) push(r.cid, r);
    for (const r of mail.results) push(r.cid, r);
  }
  return map;
}

const toPoints = (evs: ScoreEvent[]): ActivityPoint[] => evs
  .filter((e) => e.type !== "newsletter_open")
  .map((e) => ({ t: e.created_at, kind: e.type === "newsletter_click" ? "mail_click" : "site", property_id: e.property_id }));

/** Henkilöt, joilla on omaa aktiivisuutta viimeisen `days` päivän aikana. */
async function activeContacts(db: D1Database, days: number): Promise<number[]> {
  const since = daysAgoIso(days);
  const { results } = await db.prepare(
    `SELECT contact_id AS id FROM visitors WHERE contact_id IS NOT NULL AND last_seen >= ?1
     UNION SELECT contact_id FROM email_events WHERE contact_id IS NOT NULL AND type = 'click' AND created_at >= ?1`,
  ).bind(since).all<{ id: number }>();
  return results.map((r) => r.id);
}

interface PurchaseRow {
  contact_id: number; deal_id: number; property_id: number | null; status: string; date: string | null;
  title: string | null; address: string | null; room_count: string | null; rooms: string | null; size_m2: number | null;
  price: number | null; city: string | null; district: string | null; tags: string | null;
}

/** Ostot (sovitut ja toteutuneet kaupat) henkilöittäin. */
async function loadPurchases(db: D1Database, contactId?: number): Promise<Map<number, PortfolioPurchase[]>> {
  const { results } = await db.prepare(
    `SELECT db.contact_id, d.id AS deal_id, d.property_id, d.status,
            CASE WHEN d.closing_date IS NULL AND d.source = 'tuonti' THEN NULL ELSE COALESCE(d.closing_date, d.expected_date, substr(d.created_at, 1, 10)) END AS date,
            COALESCE(d.title, p.title) AS title, COALESCE(d.address, p.address) AS address, COALESCE(d.room_count, p.room_count) AS room_count,
            p.rooms AS rooms, COALESCE(d.size_m2, p.size_m2) AS size_m2, COALESCE(d.debt_free_price, d.price, p.price) AS price,
            COALESCE(d.city, p.city) AS city, COALESCE(d.district, p.district) AS district, d.tags
     FROM deals d JOIN deal_buyers db ON db.deal_id = d.id LEFT JOIN properties p ON p.id = d.property_id
     WHERE d.status IN ('sovittu','toteutunut') ${contactId ? "AND db.contact_id = ?" : ""}`,
  ).bind(...(contactId ? [contactId] : [])).all<PurchaseRow>();
  const map = new Map<number, PortfolioPurchase[]>();
  for (const r of results) {
    const list = map.get(r.contact_id) ?? [];
    list.push({
      deal_id: r.deal_id, property_id: r.property_id, date: r.date, status: r.status,
      summary: purchaseSummary({ title: r.title, address: r.address, room_count: r.room_count, rooms: r.rooms, size_m2: r.size_m2, price: null }),
      area: r.district ? `${r.district}${r.city ? `, ${r.city}` : ""}` : r.city, price: r.price,
      tags: cleanTags(parseJson<unknown>(r.tags, [])),
    });
    map.set(r.contact_id, list);
  }
  return map;
}

interface MatchRow { id: number; contact_id: number; property_id: number; kind: string; score: number; title: string; price: number | null; owner_id: number | null }

/** Avoimet ostajaehdotukset (aiemmat ostajat ja hakutoiveet) myynnissä ja tulossa oleville kohteille. */
async function openSuggestions(db: D1Database, contactId?: number): Promise<MatchRow[]> {
  await ensureFresh(db);
  const { results } = await db.prepare(
    `SELECT s.id, s.contact_id, s.property_id, s.kind, s.score, p.title, COALESCE(p.price, p.sale_price) AS price, p.owner_id
     FROM buyer_suggestions s JOIN properties p ON p.id = s.property_id
     WHERE s.status = 'uusi' AND p.status IN ('tuleva','markkinoinnissa') ${contactId ? "AND s.contact_id = ?" : ""}
     ORDER BY s.score DESC`,
  ).bind(...(contactId ? [contactId] : [])).all<MatchRow>();
  return results;
}

const offerText = (m: MatchRow) => `Tarjoa: ${m.title}${m.price ? ` (${eur(m.price)})` : ""}${m.kind === "aiempi_ostaja" ? `, ${m.score} % samankaltainen kuin aiempi osto` : `, sopii hakutoiveisiin ${m.score} %`}`;

// ---------------------------------------------------------------------------
// Heräsi taas
// ---------------------------------------------------------------------------

interface AwakeItem { contact_id: number; awakening: Awakening; text: string; viewed: { id: number; title: string; status: string }[] }

async function findAwakened(db: D1Database, onlyContact?: number): Promise<{ items: AwakeItem[]; touches: Map<number, string> }> {
  const recentIds = onlyContact ? [onlyContact] : await activeContacts(db, 3);
  if (!recentIds.length) return { items: [], touches: new Map() };
  const [events, touches] = await Promise.all([activityFor(db, recentIds, 180), lastTouches(db, recentIds)]);
  const relations = await lastRelations(db, recentIds, touches);
  const now = new Date();
  const found: { cid: number; a: Awakening }[] = [];
  for (const cid of recentIds) {
    const a = detectAwakening(toPoints(events.get(cid) ?? []), relations.get(cid) ?? null, now);
    if (!a) continue;
    const touched = touches.get(cid);
    if (touched && touched >= a.returned_at) continue; // tiimi on jo ollut yhteydessä paluun jälkeen
    found.push({ cid, a });
  }
  const propIds = [...new Set(found.flatMap((f) => f.a.property_ids))];
  const props = propIds.length
    ? new Map((await db.prepare("SELECT id, title, status FROM properties WHERE id IN (SELECT value FROM json_each(?))").bind(ids(propIds)).all<{ id: number; title: string; status: string }>()).results.map((p) => [p.id, p]))
    : new Map<number, { id: number; title: string; status: string }>();
  const today = nowIso();
  return {
    touches,
    items: found.map(({ cid, a }) => ({
      contact_id: cid, awakening: a, text: awakeningText(a, today),
      viewed: a.property_ids.map((id) => props.get(id)).filter((p): p is { id: number; title: string; status: string } => !!p),
    })),
  };
}

/** Lyhyt kuvaus suhteesta: "Osti meiltä 2 asuntoa", "Ollut kiinnostunut: X (hinta)". */
async function relationText(db: D1Database, contactIds: number[], purchases: Map<number, PortfolioPurchase[]>): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!contactIds.length) return out;
  const { results } = await db.prepare(
    `SELECT l.contact_id AS cid, l.stage, l.lost_reason, p.title, l.updated_at FROM leads l LEFT JOIN properties p ON p.id = l.property_id
     WHERE l.contact_id IN (SELECT value FROM json_each(?)) ORDER BY l.updated_at DESC`,
  ).bind(ids(contactIds)).all<{ cid: number; stage: string; lost_reason: string | null; title: string | null; updated_at: string }>();
  const t = todayFi();
  for (const cid of contactIds) {
    const buys = purchases.get(cid) ?? [];
    if (buys.length) {
      const last = buys.map((b) => b.date).filter(Boolean).sort().pop();
      out.set(cid, `Osti meiltä ${buys.length > 1 ? `${buys.length} asuntoa` : "asunnon"}${last ? `, viimeksi ${agoText(last, t)}` : ""}`);
      continue;
    }
    const lead = results.find((r) => r.cid === cid);
    if (lead) out.set(cid, lead.stage === "menetetty"
      ? `Ollut kiinnostunut${lead.title ? `: ${lead.title}` : ""}${lead.lost_reason ? ` (${lead.lost_reason})` : ""}`
      : `Kiinnostunut${lead.title ? `: ${lead.title}` : ""}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Päivän parhaat soitot
// ---------------------------------------------------------------------------

async function bestCalls(db: D1Database, me: User, scope: "me" | "all", limit: number) {
  const t = todayFi();
  await ensureCallLists(db).catch((e) => console.error("Soittolistojen tarkistus epäonnistui", e));
  const [awake, purchases, suggestions, callItems, offers, warmIds, snoozed] = await Promise.all([
    findAwakened(db),
    loadPurchases(db),
    openSuggestions(db),
    db.prepare(
      `SELECT ci.id, ci.contact_id, ci.score, ci.signals, cl.reason, cl.property_id, p.title, p.owner_id
       FROM call_list_items ci JOIN call_lists cl ON cl.id = ci.list_id JOIN properties p ON p.id = cl.property_id
       WHERE cl.status = 'auki' AND (ci.status = 'soitettava' OR (ci.status = 'soita_myohemmin' AND (ci.retry_date IS NULL OR ci.retry_date <= ?)))`,
    ).bind(t).all<{ id: number; contact_id: number; score: number; signals: string; reason: CallListReason; property_id: number; title: string; owner_id: number | null }>(),
    db.prepare(
      `SELECT o.id, o.contact_id, o.property_id, o.amount, o.counter_amount, o.status, o.valid_until, o.updated_at, p.title, p.owner_id
       FROM offers o JOIN properties p ON p.id = o.property_id
       WHERE o.contact_id IS NOT NULL AND o.status IN ('jatetty','vastatarjous')`,
    ).all<{ id: number; contact_id: number; property_id: number; amount: number; counter_amount: number | null; status: string; valid_until: string | null; updated_at: string; title: string; owner_id: number | null }>(),
    activeContacts(db, 7),
    db.prepare("SELECT contact_id FROM smart_snooze WHERE until > ?").bind(t).all<{ contact_id: number }>(),
  ]);

  const cands: { contactId: number; signals: CallSignal[]; owner: number | null }[] = [];
  const push = (contactId: number, owner: number | null, s: CallSignal) => cands.push({ contactId, owner, signals: [s] });

  // 1. Heräsi taas
  const awakeIds = awake.items.map((a) => a.contact_id);
  const rel = await relationText(db, awakeIds, purchases);
  for (const a of awake.items) {
    const active = a.viewed.find((p) => p.status === "markkinoinnissa" || p.status === "tuleva");
    const relTxt = rel.get(a.contact_id);
    push(a.contact_id, null, {
      kind: "heranyt", weight: Math.min(88, 70 + Math.min(10, a.awakening.views * 2) + (a.awakening.quiet_days > 60 ? 6 : 0)),
      why: `${a.text}${relTxt ? `. ${relTxt}` : ""}`,
      offer: active ? `Kysy kohteesta ${active.title}` : a.viewed[0] ? `Katsoi: ${a.viewed.slice(0, 2).map((p) => p.title).join(", ")}` : null,
      property_id: active?.id ?? null, property_title: active?.title ?? null,
    });
  }

  // 2. Ostovalmiit sijoittajat
  const matchByContact = new Map<number, MatchRow>();
  for (const m of suggestions) if (!matchByContact.has(m.contact_id) || (m.kind === "aiempi_ostaja" && matchByContact.get(m.contact_id)!.kind !== "aiempi_ostaja")) matchByContact.set(m.contact_id, m);
  for (const [cid, list] of purchases) {
    const pf = buildPortfolio(cid, list, t);
    if (pf.rhythm.level !== "nyt") continue;
    const m = matchByContact.get(cid);
    push(cid, m?.owner_id ?? null, {
      kind: "ostovalmis", weight: 60 + (m ? 10 : 0) + Math.min(8, (pf.count - 1) * 4),
      why: pf.rhythm.text,
      offer: m ? offerText(m) : "Kysy, mitä hän etsii seuraavaksi, ja kirjaa hakutoiveet",
      property_id: m?.property_id ?? null, property_title: m?.title ?? null, suggestion_id: m?.id ?? null,
    });
  }

  // 3. Ostajaehdotukset (aiemmat ostajat, hakutoiveet): enintään 2 kohdetta henkilöä kohden
  const perContact = new Map<number, number>();
  for (const m of suggestions) {
    const n = perContact.get(m.contact_id) ?? 0;
    if (n >= 2) continue;
    perContact.set(m.contact_id, n + 1);
    const past = m.kind === "aiempi_ostaja";
    const buy = past ? (purchases.get(m.contact_id) ?? []).filter((b) => b.date).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))[0] : null;
    push(m.contact_id, m.owner_id, {
      kind: past ? "aiempi_ostaja" : "hakutoive", weight: Math.round((past ? 42 : 32) + m.score * 0.3),
      why: past ? `Osti${buy?.date ? ` ${agoText(buy.date, t)}` : " aiemmin"} vastaavan${buy ? `: ${buy.summary}` : ""}` : `Kohde sopii hakutoiveisiin ${m.score} %`,
      offer: offerText(m), property_id: m.property_id, property_title: m.title, suggestion_id: m.id,
    });
  }

  // 4. Soittolistat (hinnanlasku, uusi kohde)
  for (const ci of callItems.results) {
    const sig = parseJson<{ text: string }[]>(ci.signals, []);
    push(ci.contact_id, ci.owner_id, {
      kind: "soittolista", weight: Math.round(40 + ci.score * 0.4),
      why: `${CALL_LIST_REASON_LABELS[ci.reason]}: ${sig[0]?.text ?? ci.title}`,
      offer: `${CALL_LIST_REASON_LABELS[ci.reason]}: ${ci.title}`, property_id: ci.property_id, property_title: ci.title, call_item_id: ci.id,
    });
  }

  // 5. Avoimet tarjoukset: umpeutuva tarjous tai vastaamaton vastatarjous
  for (const o of offers.results) {
    const expiring = o.valid_until && o.valid_until >= t && o.valid_until <= addDays(t, 2);
    const waitingDays = Math.floor((Date.now() - Date.parse(o.updated_at)) / DAY);
    if (expiring) {
      push(o.contact_id, o.owner_id, { kind: "tarjous", weight: 90, why: `Tarjous ${eur(o.amount)} on voimassa ${o.valid_until === t ? "vain tänään" : `${fiDate(o.valid_until!)} asti`}`,
        offer: `Sovi jatko: ${o.title}`, property_id: o.property_id, property_title: o.title });
    } else if (o.status === "vastatarjous" && waitingDays >= 2) {
      push(o.contact_id, o.owner_id, { kind: "tarjous", weight: 75, why: `Vastatarjous${o.counter_amount ? ` ${eur(o.counter_amount)}` : ""} odottanut vastausta ${waitingDays} pv`,
        offer: `Kysy päätöstä: ${o.title}`, property_id: o.property_id, property_title: o.title });
    }
  }

  // 6. Kuumat henkilöt, joilla ei ole avointa liidiä
  if (warmIds.length) {
    const ev = await activityFor(db, warmIds, 30);
    const { results: withLead } = await db.prepare(
      "SELECT DISTINCT contact_id FROM leads WHERE contact_id IN (SELECT value FROM json_each(?)) AND stage NOT IN ('kauppa','menetetty')",
    ).bind(ids(warmIds)).all<{ contact_id: number }>();
    const hasLead = new Set(withLead.map((r) => r.contact_id));
    const now = new Date();
    for (const cid of warmIds) {
      if (hasLead.has(cid)) continue;
      const s = computeLeadScore(ev.get(cid) ?? [], { now });
      if (s.warmth !== "kuuma") continue;
      push(cid, null, { kind: "lampea", weight: Math.round(48 + (s.score - 70) * 0.5),
        why: `Kuuma kävijä (${s.score}/100): ${s.reasons.find((r) => !r.startsWith("Viimeksi")) ?? s.reasons[0] ?? ""}`, offer: "Kysy, mikä kohde kiinnostaa, ja tarjoa näyttöä" });
    }
  }

  const allIds = [...new Set(cands.map((c) => c.contactId))];
  if (!allIds.length) return { items: [], total: 0 };
  const [contactsRes, touches, scheduled] = await Promise.all([
    db.prepare("SELECT id, name, email, phone, owner_id, marketing_ok FROM contacts WHERE id IN (SELECT value FROM json_each(?))").bind(ids(allIds)).all<BestCallContact>(),
    lastTouches(db, allIds),
    db.prepare(
      `SELECT DISTINCT l.contact_id FROM leads l WHERE l.contact_id IN (SELECT value FROM json_each(?))
         AND l.stage NOT IN ('kauppa','menetetty') AND l.next_action_date IS NOT NULL`,
    ).bind(ids(allIds)).all<{ contact_id: number }>(),
  ]);
  const contacts = new Map(contactsRes.results.map((c) => [c.id, c]));
  const snooze = new Set(snoozed.results.map((r) => r.contact_id));
  const hasSchedule = new Set(scheduled.results.map((r) => r.contact_id));
  const recentTouch = daysAgoIso(2);
  const filtered = cands.filter((c) => {
    const ct = contacts.get(c.contactId);
    if (!ct || (!ct.phone && !ct.email)) return false;
    const urgent = c.signals.some((s) => s.kind === "tarjous");
    if (urgent) return true;
    if (snooze.has(c.contactId)) return false;
    if ((touches.get(c.contactId) ?? "") >= recentTouch) return false;
    // Sovittu yhteydenotto näkyy jo omassa listassaan (Sovitut yhteydenotot); herännyt näytetään silti
    if (hasSchedule.has(c.contactId) && !c.signals.some((s) => s.kind === "heranyt")) return false;
    if (scope === "me") {
      const owner = c.owner ?? ct.owner_id;
      if (owner != null && owner !== me.id) return false;
    }
    return true;
  });
  const ranked = rankBestCalls(filtered.map((c) => ({ contact: contacts.get(c.contactId)!, signals: c.signals })), 500);
  return { items: ranked.slice(0, limit), total: ranked.length, counts: countKinds(ranked) };
}

const countKinds = (xs: { kind: BestCallKind }[]) => Object.fromEntries(BEST_CALL_KINDS.map((k) => [k, xs.filter((x) => x.kind === k).length])) as Record<BestCallKind, number>;

smart.get("/best-calls", async (c) => {
  const scope = c.req.query("scope") === "all" ? "all" : "me";
  const limit = Math.min(100, Math.max(1, Number(c.req.query("limit")) || 8));
  return c.json({ scope, ...(await bestCalls(c.env.DB, c.get("user"), scope, limit)) });
});

// ---------------------------------------------------------------------------
// Salkku ja sijoittajat
// ---------------------------------------------------------------------------

smart.get("/contact/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const t = todayFi();
  const [purchases, awake, matches] = await Promise.all([loadPurchases(db, id), findAwakened(db, id), openSuggestions(db, id)]);
  const list = purchases.get(id) ?? [];
  const portfolio: Portfolio | null = list.length ? buildPortfolio(id, list, t) : null;
  const a = awake.items[0] ?? null;
  return c.json({
    portfolio,
    awakening: a ? { text: a.text, returned_at: a.awakening.returned_at, viewed: a.viewed } : null,
    matches: matches.slice(0, 3).map((m) => ({ suggestion_id: m.id, property_id: m.property_id, title: m.title, price: m.price, kind: m.kind, score: m.score })),
  });
});

smart.get("/investors", async (c) => {
  const db = c.env.DB;
  const t = todayFi();
  const [purchases, suggestions] = await Promise.all([loadPurchases(db), openSuggestions(db)]);
  const cids = [...purchases.keys()];
  if (!cids.length) return c.json({ items: [], counts: { total: 0, ready: 0, repeat: 0, investors: 0 } });
  const [contactsRes, touches] = await Promise.all([
    db.prepare("SELECT id, name, email, phone, owner_id, marketing_ok FROM contacts WHERE id IN (SELECT value FROM json_each(?))").bind(ids(cids)).all<BestCallContact>(),
    lastTouches(db, cids),
  ]);
  const contacts = new Map(contactsRes.results.map((r) => [r.id, r]));
  const best = new Map<number, MatchRow>();
  for (const m of suggestions) if (!best.has(m.contact_id)) best.set(m.contact_id, m);
  const rank: Record<string, number> = { nyt: 0, pian: 1, ei_viela: 2, tuntematon: 3, oma_kaytto: 4 };
  const items = cids.map((cid) => {
    const pf = buildPortfolio(cid, purchases.get(cid)!, t);
    const m = best.get(cid);
    return {
      contact: contacts.get(cid) ?? { id: cid, name: null, email: null, phone: null, owner_id: null, marketing_ok: 0 },
      count: pf.count, total_eur: pf.total_eur, areas: pf.areas.slice(0, 3), last_date: pf.last_date, investor: pf.investor, rhythm: pf.rhythm,
      last_touch: touches.get(cid) ?? null,
      match: m ? { suggestion_id: m.id, property_id: m.property_id, title: m.title, price: m.price, kind: m.kind, score: m.score } : null,
    };
  }).sort((a, b) => rank[a.rhythm.level] - rank[b.rhythm.level] || b.count - a.count || (b.total_eur ?? 0) - (a.total_eur ?? 0));
  return c.json({
    items,
    counts: { total: items.length, ready: items.filter((i) => i.rhythm.level === "nyt").length, repeat: items.filter((i) => i.count >= 2).length, investors: items.filter((i) => i.investor).length },
  });
});

// ---------------------------------------------------------------------------
// Kohteen terveystarkastus
// ---------------------------------------------------------------------------

interface WindowStats { views: number; days: number; contacts: number; spend: number }

/** Katselut ja yhteydenotot aikaväliltä; katselupäivät rajataan siihen, mistä alkaen seurantaa on. */
function windowStats(viewDays: { day: string; views: number }[], leadDays: string[], spend: number, from: string, to: string, trackingFrom: string | null): WindowStats | null {
  const start = trackingFrom && trackingFrom > from ? trackingFrom : from;
  if (start > to) return null;
  const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(start)) / DAY) + 1);
  const views = viewDays.filter((v) => v.day >= start && v.day <= to).reduce((s, v) => s + v.views, 0);
  const contacts = leadDays.filter((d) => d >= start && d <= to).length;
  return { views, days, contacts, spend };
}

smart.get("/property/:id/health", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const p = await db.prepare(
    "SELECT id, status, price, sale_price, image_url, sales_text, site_url, web_published, holding_use FROM properties WHERE id = ?",
  ).bind(id).first<{ id: number; status: string; price: number | null; sale_price: number | null; image_url: string | null; sales_text: string | null; site_url: string | null; web_published: number; holding_use: string | null }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  if (p!.holding_use || !["markkinoinnissa", "tuleva"].includes(p!.status)) return c.json({ applicable: false });

  const settings = await loadSettings(db);
  const [{ rows }, viewsRes, leadsRes, spendRes, firstView] = await Promise.all([
    compute(db, settings, false),
    db.prepare("SELECT property_id, day, views FROM property_views WHERE day >= ?").bind(addDays(todayFi(), -400)).all<{ property_id: number; day: string; views: number }>(),
    db.prepare("SELECT property_id, substr(created_at, 1, 10) AS day FROM leads WHERE property_id IS NOT NULL AND intent = 'yhteydenotto'").all<{ property_id: number; day: string }>(),
    db.prepare("SELECT property_id, SUM(spend_eur) AS s FROM marketing_channels WHERE spend_eur > 0 GROUP BY property_id").all<{ property_id: number; s: number }>(),
    db.prepare("SELECT MIN(day) AS d FROM property_views").first<{ d: string | null }>(),
  ]);
  const trackingFrom = firstView?.d ?? null;
  const viewsOf = new Map<number, { day: string; views: number }[]>();
  for (const v of viewsRes.results) viewsOf.set(v.property_id, [...(viewsOf.get(v.property_id) ?? []), v]);
  const leadsOf = new Map<number, string[]>();
  for (const l of leadsRes.results) leadsOf.set(l.property_id, [...(leadsOf.get(l.property_id) ?? []), l.day]);
  const spendOf = new Map(spendRes.results.map((r) => [r.property_id, r.s]));
  const t = todayFi();
  const me = rows.find((r) => r.id === id);
  const listed = me?.time.listed_on ?? null;

  // Vertailu: myydyt kohteet myyntiaikanaan; jos niitä on alle 3, muut myynnissä olevat viimeisen 4 viikon ajalta
  const statsRow = (pid: number, from: string, to: string) => {
    const w = windowStats(viewsOf.get(pid) ?? [], leadsOf.get(pid) ?? [], spendOf.get(pid) ?? 0, from, to, trackingFrom);
    if (!w || w.days < 7 || w.views === 0) return null;
    return { views_per_week: (w.views / w.days) * 7, contacts_per_100: w.views >= 30 ? (w.contacts / w.views) * 100 : null, ad_spend: w.spend };
  };
  const sold = rows.filter((r) => r.id !== id && r.time.sold_on && r.time.listed_on && ["varattu", "myyty"].includes(r.status))
    .map((r) => { const s = statsRow(r.id, r.time.listed_on!, r.time.sold_on!); return s ? { ...s, days_to_sale: r.time.days_on_market } : null; })
    .filter((x): x is NonNullable<typeof x> => !!x);
  let bench: HealthBenchmark;
  if (sold.length >= 3) bench = benchmarkFrom(sold, "myydyt");
  else {
    const active = rows.filter((r) => r.id !== id && r.status === "markkinoinnissa" && r.time.listed_on && (r.time.days_on_market ?? 0) >= 14)
      .map((r) => { const s = statsRow(r.id, addDays(t, -27) > r.time.listed_on! ? addDays(t, -27) : r.time.listed_on!, t); return s ? { ...s, days_to_sale: null } : null; })
      .filter((x): x is NonNullable<typeof x> => !!x);
    bench = active.length >= 3 ? benchmarkFrom(active, "myynnissa") : { ...HEALTH_FALLBACK };
    if (sold.length) bench.days_to_sale = benchmarkFrom(sold, "myydyt").days_to_sale;
  }

  // Tämän kohteen luvut: viimeiset 4 viikkoa (tai myyntiin tulosta, jos myöhemmin)
  const from = listed && listed > addDays(t, -27) ? listed : addDays(t, -27);
  const w = windowStats(viewsOf.get(id) ?? [], leadsOf.get(id) ?? [], spendOf.get(id) ?? 0, from, t, trackingFrom);
  const sinceListed = listed ?? "2000-01-01";
  const [fav, contactsRes, uncontacted, interest, showRes, attRes, offRes, sugg] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM favorites WHERE property_id = ? AND removed_at IS NULL").bind(id).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM leads WHERE property_id = ? AND intent = 'yhteydenotto' AND created_at >= ?").bind(id, sinceListed).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM leads WHERE property_id = ? AND intent = 'yhteydenotto' AND stage = 'uusi' AND created_at < ?").bind(id, daysAgoIso(2)).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM leads WHERE property_id = ? AND intent = 'kiinnostus' AND created_at >= ?").bind(id, sinceListed).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM showings WHERE property_id = ? AND status = 'pidetty'").bind(id).first<{ n: number }>(),
    db.prepare(
      "SELECT a.interest, a.feedback, a.price_view FROM showing_attendees a JOIN showings s ON s.id = a.showing_id WHERE s.property_id = ? AND s.status <> 'peruttu'",
    ).bind(id).all<{ interest: string; feedback: string | null; price_view: string | null }>(),
    db.prepare("SELECT COUNT(*) AS n, MAX(amount) AS best FROM offers WHERE property_id = ? AND status NOT IN ('peruttu')").bind(id).first<{ n: number; best: number | null }>(),
    db.prepare("SELECT COUNT(*) AS n FROM buyer_suggestions WHERE property_id = ? AND status = 'uusi'").bind(id).first<{ n: number }>(),
  ]);
  const att = attRes.results;
  const metrics: HealthMetrics = {
    status: p!.status,
    days_on_market: me?.time.days_on_market ?? null,
    target_days: settings.warn_days, alert_days: settings.alert_days,
    weeks_measured: w ? Math.floor(w.days / 7) : 0,
    views: w?.views ?? 0,
    views_per_week: w && w.days >= 7 ? (w.views / w.days) * 7 : null,
    favorites: fav?.n ?? 0,
    contacts: contactsRes?.n ?? 0,
    interest: interest?.n ?? 0,
    uncontacted: uncontacted?.n ?? 0,
    showings_held: showRes?.n ?? 0,
    attendees: att.length,
    attendees_hot: att.filter((a) => a.interest === "kuuma" || a.interest === "kiinnostunut").length,
    price_complaints: att.filter((a) => isPriceComplaint(a.price_view) || isPriceComplaint(a.feedback)).length,
    offers: offRes?.n ?? 0,
    best_offer: offRes?.best ?? null,
    price: p!.price ?? p!.sale_price,
    ad_spend: spendOf.get(id) ?? 0,
    has_image: !!p!.image_url,
    has_sales_text: !!p!.sales_text?.trim(),
    on_site: !!p!.site_url || !!p!.web_published,
    open_suggestions: sugg?.n ?? 0,
  };
  // Tuleva kohde: myyntisuppiloa ei vielä ole, mutta näkyvyys ja ostajaehdotukset ovat silti hyödyllisiä
  if (p!.status === "tuleva") { metrics.days_on_market = null; metrics.views_per_week = null; }
  return c.json({ applicable: true, ...diagnoseHealth(metrics, bench), listed_on: listed, listed_estimate: me?.time.listed_source === "arvio" });
});

// ---------------------------------------------------------------------------
// Kirjaus ja siirto
// ---------------------------------------------------------------------------

const LOG_OUTCOMES = ["kiinnostunut", "ei_kiinnostunut", "ei_vastannut", "viesti", "myohemmin", "ohita"] as const;
type LogOutcome = (typeof LOG_OUTCOMES)[number];
const OUTCOME_TEXT: Record<LogOutcome, string> = {
  kiinnostunut: "soitti: kiinnostunut", ei_kiinnostunut: "soitti: ei kiinnostunut", ei_vastannut: "yritti soittaa, ei vastausta",
  viesti: "lähetti viestin", myohemmin: "siirsi soiton myöhemmäksi", ohita: "ohitti soittoehdotuksen",
};
// Kuinka pitkäksi aikaa henkilö poistuu parhaista soitoista tuloksen jälkeen
const SNOOZE_DAYS: Record<LogOutcome, number> = { kiinnostunut: 14, ei_kiinnostunut: 60, ei_vastannut: 1, viesti: 3, myohemmin: 1, ohita: 30 };
const KIND_TEXT: Record<BestCallKind, string> = {
  heranyt: "heräsi taas", ostovalmis: "ostovalmis sijoittaja", aiempi_ostaja: "aiempi ostaja", hakutoive: "sopii hakutoiveisiin",
  soittolista: "soittolista", tarjous: "avoin tarjous", lampea: "kuuma kävijä",
};

const snoozeStmt = (db: D1Database, contactId: number, until: string, reason: string, kind: string | null, userId: number) =>
  db.prepare(
    `INSERT INTO smart_snooze (contact_id, until, reason, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(contact_id) DO UPDATE SET until = excluded.until, reason = excluded.reason, kind = excluded.kind, created_by = excluded.created_by, created_at = excluded.created_at`,
  ).bind(contactId, until, reason, kind, userId, nowIso());

smart.post("/log", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const outcome = String(b.outcome ?? "") as LogOutcome;
  if (!LOG_OUTCOMES.includes(outcome)) fail(400, "Valitse soiton tulos");
  const contactId = Number(b.contact_id);
  const ct = await db.prepare("SELECT id, name, email, phone, owner_id FROM contacts WHERE id = ?").bind(contactId).first<{ id: number; name: string | null; email: string | null; phone: string | null; owner_id: number | null }>();
  if (!ct) fail(404, "Henkilöä ei löytynyt");
  const kind = BEST_CALL_KINDS.includes(b.kind as BestCallKind) ? (b.kind as BestCallKind) : null;
  const propertyId = b.property_id == null || b.property_id === "" ? null : Number(b.property_id);
  const p = propertyId ? await db.prepare("SELECT id, title, owner_id FROM properties WHERE id = ?").bind(propertyId).first<{ id: number; title: string; owner_id: number | null }>() : null;
  if (propertyId && !p) fail(404, "Kohdetta ei löytynyt");
  const note = clip(b.note, 500);
  const t = todayFi();
  const ts = nowIso();
  const who = ct!.name || ct!.email || ct!.phone || "henkilö";
  const why = kind ? ` (${KIND_TEXT[kind]})` : "";

  // Liidi: kiinnostunut saa liidin kohteeseen (uusi tai olemassa oleva); muut kirjataan olemassa olevaan
  let lead = p ? await db.prepare(
    "SELECT id, stage FROM leads WHERE contact_id = ? AND property_id = ? ORDER BY (stage IN ('kauppa','menetetty')), updated_at DESC LIMIT 1",
  ).bind(contactId, p.id).first<{ id: number; stage: string }>() : null;
  if (outcome === "kiinnostunut" && p) {
    const nextAction = clip(b.next_action, 300) ?? "Sovi näyttö";
    const nextDate = isYmd(b.next_date) ? b.next_date : addDays(t, 1);
    if (!lead) {
      lead = await db.prepare(
        `INSERT INTO leads (contact_id, property_id, stage, source, title, owner_id, next_action, next_action_date, created_by, intent)
         VALUES (?, ?, 'yhteydessa', 'puhelu', ?, ?, ?, ?, ?, 'tarjottu') RETURNING id, stage`,
      ).bind(contactId, p.id, `Päivän soitot: ${kind ? KIND_TEXT[kind] : "soitto"}`, p.owner_id ?? me.id, nextAction, nextDate, me.id).first<{ id: number; stage: string }>();
      await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (?, 'lead', ?, 'created')").bind(me.id, lead!.id).run();
      background(c, () => onLeadCreated(hookEnv(c), lead!.id));
    } else {
      const from = lead.stage;
      const to = from === "uusi" || from === "menetetty" ? "yhteydessa" : from;
      await db.prepare(`UPDATE leads SET stage = ?, next_action = ?, next_action_date = ?, updated_at = ?${to !== from ? ", lost_reason = NULL, closed_at = NULL" : ""} WHERE id = ?`)
        .bind(to, nextAction, nextDate, ts, lead.id).run();
      if (to !== from) {
        await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'lead', ?, 'updated', ?)")
          .bind(me.id, lead.id, JSON.stringify({ stage: [from, to] })).run();
        background(c, () => onLeadStageChanged(hookEnv(c), lead!.id, from, to));
      }
    }
  }

  const until = outcome === "myohemmin" && isYmd(b.retry_date) && b.retry_date > t ? b.retry_date : addDays(t, SNOOZE_DAYS[outcome]);
  const text = `${OUTCOME_TEXT[outcome]}${outcome === "myohemmin" ? ` (${fiDate(until)})` : ""}`;
  const stmts: D1PreparedStatement[] = [
    snoozeStmt(db, contactId, until, outcome, kind, me.id),
    logStmt(db, me.id, "contact", contactId, `${text}${p ? ` – ${p.title}` : ""}${why}${note ? `: ${note}` : ""}`),
  ];
  if (p && outcome !== "ohita" && outcome !== "myohemmin") stmts.push(logStmt(db, me.id, "property", p.id, `päivän soitot: ${who}, ${OUTCOME_TEXT[outcome].replace(/^soitti: /, "")}${note ? `: ${note}` : ""}`));
  if (lead && outcome !== "ohita" && outcome !== "myohemmin") stmts.push(logStmt(db, me.id, "lead", lead.id, `${text}${why}${note ? `: ${note}` : ""}`));
  // Sama henkilö ja kohde ostajaehdotuksissa: kuitataan tarjotuksi tai ohitetuksi, ettei sitä tarjota uudelleen
  if (p && ["kiinnostunut", "ei_kiinnostunut", "viesti"].includes(outcome)) {
    stmts.push(db.prepare(
      "UPDATE buyer_suggestions SET status = 'tarjottu', channel = ?, lead_id = COALESCE(?, lead_id), handled_by = ?, handled_at = ?, updated_at = ? WHERE property_id = ? AND contact_id = ? AND status = 'uusi'",
    ).bind(outcome === "viesti" ? "tekstiviesti" : "puhelu", lead?.id ?? null, me.id, ts, ts, p.id, contactId));
  }
  await db.batch(stmts);
  return c.json({ ok: true, until, lead_id: lead?.id ?? null });
});

smart.post("/snooze", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const contactId = Number(b.contact_id);
  const days = Math.min(365, Math.max(1, Number(b.days) || 7));
  const ct = await db.prepare("SELECT id FROM contacts WHERE id = ?").bind(contactId).first();
  if (!ct) fail(404, "Henkilöä ei löytynyt");
  const until = addDays(todayFi(), days);
  const kind = BEST_CALL_KINDS.includes(b.kind as BestCallKind) ? String(b.kind) : null;
  await db.batch([
    snoozeStmt(db, contactId, until, "myohemmin", kind, me.id),
    logStmt(db, me.id, "contact", contactId, `siirsi soittoehdotuksen ${fiDate(until)} asti`),
  ]);
  return c.json({ ok: true, until });
});

// Aamukoostetta varten (worker/digests/content.ts)
export async function bestCallsFor(db: D1Database, user: User, limit = 5) {
  return (await bestCalls(db, user, "me", limit)).items;
}
