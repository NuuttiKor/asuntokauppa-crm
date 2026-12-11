// Vaihe 2: liidit, henkilöt, puhelut ja sivuston kävijäseuranta.
//
// Reitit liitetään pääsovellukseen (worker/index.ts) rivillä app.route("/", leadRoutes).
// Kirjautumisen tarkistus tulee pääsovelluksen middlewaresta; /api/ingest/*-reitit
// suojataan omalla INGEST_TOKEN-tunnisteella (sama tarkistus kuin /api/ingest/view).

import { Hono } from "hono";
import { ingestTokenOk } from "./security";
import type { Context, Next } from "hono";
import type { User } from "../shared/constants";
import {
  LEAD_INTENTS, formIntent, formLabel,
  CONTACT_KINDS, LEAD_STAGES,
  type ContactHeat, type IngestEvent, type IngestLead, type LeadScore,
} from "../shared/leads";
import { computeLeadScore, type ScoreEvent } from "./scoring";
import { cleanAcId, cleanEmail, cleanLinkToken, identifyVisitors, newLinkToken, type IdentifyHint } from "./identify";
import { onContactSaved, onLeadCreated, onLeadStageChanged, type HookEnv } from "./integrations/hooks";
import { screenIngestLead } from "./emailQuality/routes";

type Env = { DB: D1Database; INGEST_TOKEN?: string; WP_SITE_URL?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

export const leadRoutes = new Hono<{ Bindings: Env; Variables: Vars }>();

class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

leadRoutes.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message, ...err.extra }, err.status as 400);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

// ---------------------------------------------------------------------------
// Apufunktiot
// ---------------------------------------------------------------------------

const DAY = 86_400_000;
const nowIso = () => new Date().toISOString();
const daysAgoIso = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const MAX_INGEST_BYTES = 64 * 1024;
const VISITOR_RE = /^[A-Za-z0-9_-]{8,64}$/;
const EVENT_TYPES = new Set(["pageview", "property_view", "phone_click", "email_click", "form_submit", "identify"]);
const CLOSED_STAGES = ["kauppa", "menetetty"];

/** Rajaa merkkijonon pituuden; tyhjä → null. */
function clip(v: unknown, max: number): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

/** Puhelinnumero muotoon +358401234567. Palauttaa null, jos numerosta ei saa järkevää. */
export function normalizePhone(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim().replace(/[\s\-().\/]/g, "");
  if (!s) return null;
  if (s.startsWith("00")) s = "+" + s.slice(2);
  else if (s.startsWith("0")) s = "+358" + s.slice(1);
  else if (/^358\d/.test(s)) s = "+" + s;
  else if (!s.startsWith("+")) s = "+358" + s;
  if (!/^\+\d{6,15}$/.test(s)) return null;
  return s;
}

function normalizeEmail(raw: unknown): string | null {
  const s = clip(raw, 254)?.toLowerCase() ?? null;
  return s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

function cleanUtm(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 12)) {
    const key = clip(k, 40);
    const val = clip(v, 200);
    if (key && val && /^[A-Za-z0-9_]+$/.test(key)) out[key] = val;
  }
  return Object.keys(out).length ? out : null;
}

function parseJson<T>(s: unknown): T | null {
  if (typeof s !== "string" || !s) return null;
  try { return JSON.parse(s) as T; } catch { return null; }
}

async function readJson<T>(c: C, maxBytes: number): Promise<T> {
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > maxBytes) throw new HttpError(413, "Liian suuri pyyntö");
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > maxBytes) throw new HttpError(413, "Liian suuri pyyntö");
  try { return JSON.parse(text) as T; } catch { throw new HttpError(400, "Virheellinen JSON"); }
}

async function body(c: C): Promise<Record<string, unknown>> {
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Virheellinen pyyntö");
  return b;
}

const idParam = (c: C) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Virheellinen tunniste");
  return id;
};

/** Tapahtumaloki. userId null = järjestelmä (esim. WordPress-integraatio). */
async function logActivity(db: D1Database, userId: number | null, entityType: string, entityId: number,
  action: string, changes?: Record<string, [unknown, unknown]> | null) {
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, ?, ?)")
    .bind(userId, entityType, entityId, action, changes && Object.keys(changes).length ? JSON.stringify(changes) : null)
    .run();
}

function pick(b: Record<string, unknown>, fields: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f in b) out[f] = b[f] === "" ? null : b[f];
  return out;
}

function diff(before: Record<string, unknown>, patch: Record<string, unknown>) {
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [k, v] of Object.entries(patch)) {
    const old = before[k];
    if (JSON.stringify(old ?? null) !== JSON.stringify(v ?? null)) changes[k] = [old ?? null, v ?? null];
  }
  return changes;
}

async function updateRow(db: D1Database, table: "leads" | "contacts", id: number, patch: Record<string, unknown>) {
  const cols = Object.keys(patch);
  if (!cols.length) return;
  await db.prepare(`UPDATE ${table} SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
    .bind(...cols.map((k) => patch[k]), nowIso(), id)
    .run();
}

/** Ajaa integraatiokoukun taustalla; vastaus ei odota eikä koukun virhe kaada pyyntöä. */
function background(c: C, task: () => Promise<void>) {
  const p = task().catch((e) => console.error("Integraatiokoukku epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* ei suoritusympäristöä (testit) */ }
}
const hookEnv = (c: C) => c.env as unknown as HookEnv;

type PropertyRef = { id: number; title: string; owner_id: number | null };

async function resolveProperty(db: D1Database, siteRef: unknown, siteUrl: unknown): Promise<PropertyRef | null> {
  const ref = clip(siteRef, 200);
  const url = clip(siteUrl, 1000);
  if (!ref && !url) return null;
  const alt = url ? (url.endsWith("/") ? url.slice(0, -1) : url + "/") : null;
  return db.prepare(
    `SELECT id, title, owner_id FROM properties
     WHERE (site_ref = ?1 AND ?1 IS NOT NULL) OR (?2 IS NOT NULL AND site_url IN (?2, ?3)) LIMIT 1`,
  ).bind(ref, url, alt).first<PropertyRef>();
}

// ---------------------------------------------------------------------------
// Henkilön haku / luonti (yhteinen WP-lomakkeelle, uudelle liidille ja puhelun kirjaukselle)
// ---------------------------------------------------------------------------

type ContactInput = { name?: unknown; email?: unknown; phone?: unknown; source?: string | null; marketing_ok?: boolean; kind?: unknown };

async function findOrCreateContact(db: D1Database, input: ContactInput, userId: number | null) {
  const name = clip(input.name, 120);
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  if (!name && !email && !phone) throw new HttpError(400, "Anna henkilön nimi, puhelinnumero tai sähköposti");

  let existing: Record<string, unknown> | null = null;
  if (email) existing = await db.prepare("SELECT * FROM contacts WHERE email = ? ORDER BY id LIMIT 1").bind(email).first();
  if (!existing && phone) existing = await db.prepare("SELECT * FROM contacts WHERE phone = ? ORDER BY id LIMIT 1").bind(phone).first();

  if (existing) {
    // Täydennetään vain puuttuvat tiedot; olemassa olevaa ei ylikirjoiteta.
    const patch: Record<string, unknown> = {};
    if (name && !existing.name) patch.name = name;
    if (email && !existing.email) patch.email = email;
    if (phone && !existing.phone) patch.phone = phone;
    if (input.marketing_ok && !existing.marketing_ok) patch.marketing_ok = 1;
    const changes = diff(existing, patch);
    if (Object.keys(changes).length) {
      await updateRow(db, "contacts", Number(existing.id), patch);
      await logActivity(db, userId, "contact", Number(existing.id), "updated", changes);
    }
    return { id: Number(existing.id), created: false, changed: Object.keys(changes).length > 0 };
  }

  const kind = CONTACT_KINDS.includes(input.kind as never) ? String(input.kind) : "ostaja";
  const row = await db.prepare(
    `INSERT INTO contacts (name, email, phone, kind, marketing_ok, source, created_by, owner_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(name, email, phone, kind, input.marketing_ok ? 1 : 0, input.source ?? null, userId, userId).first<{ id: number }>();
  await logActivity(db, userId, "contact", row!.id, "created");
  return { id: row!.id, created: true, changed: true };
}

// ---------------------------------------------------------------------------
// Pisteytys tietokannasta
// ---------------------------------------------------------------------------

type EventRow = ScoreEvent & { key: string };

/** Kiinnostuksen merkin lomake pisteytyksen perusteluja varten (esim. "Latasi vuokrasopimuspohjan"). */
const FORM_COL = "CASE WHEN e.type = 'interest_form' THEN json_extract(e.data, '$.form') END AS form";

/** Hakee 30 päivän tapahtumat henkilöille (kaikki heidän kävijätunnisteensa) ryhmiteltynä. */
async function eventsForContacts(db: D1Database, contactIds: number[]): Promise<Map<number, ScoreEvent[]>> {
  const map = new Map<number, ScoreEvent[]>();
  const ids = [...new Set(contactIds.filter((x) => x != null))];
  if (!ids.length) return map;
  const { results } = await db.prepare(
    `SELECT v.contact_id AS cid, e.type, e.property_id, e.session_id, e.created_at, ${FORM_COL}
     FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
     WHERE v.contact_id IN (SELECT value FROM json_each(?)) AND e.created_at >= ?`,
  ).bind(JSON.stringify(ids), daysAgoIso(30)).all<ScoreEvent & { cid: number }>();
  for (const r of results) {
    const list = map.get(r.cid) ?? [];
    list.push(r);
    map.set(r.cid, list);
  }
  // Uutiskirjeiden avaukset ja linkkiklikit (ActiveCampaign, worker/mdata/email.ts)
  const { results: mails } = await db.prepare(
    `SELECT contact_id AS cid, CASE type WHEN 'open' THEN 'newsletter_open' ELSE 'newsletter_click' END AS type,
            property_id, NULL AS session_id, created_at
     FROM email_events WHERE contact_id IN (SELECT value FROM json_each(?)) AND created_at >= ?`,
  ).bind(JSON.stringify(ids), daysAgoIso(30)).all<ScoreEvent & { cid: number }>();
  for (const r of mails) {
    const list = map.get(r.cid) ?? [];
    list.push(r);
    map.set(r.cid, list);
  }
  return map;
}

const LEAD_SELECT = `
  SELECT l.*, ct.name AS contact_name, ct.email AS contact_email, ct.phone AS contact_phone,
         p.title AS property_title
  FROM leads l
  LEFT JOIN contacts ct ON ct.id = l.contact_id
  LEFT JOIN properties p ON p.id = l.property_id`;

type LeadRow = Record<string, unknown> & { id: number; contact_id: number | null; property_id: number | null; utm: unknown };

async function withScores(db: D1Database, rows: LeadRow[]) {
  const events = await eventsForContacts(db, rows.map((r) => r.contact_id!).filter(Boolean));
  const now = new Date();
  return rows.map((r) => ({
    ...r,
    utm: parseJson(r.utm),
    score: computeLeadScore(r.contact_id ? events.get(r.contact_id) ?? [] : [], { propertyId: r.property_id, now }),
  }));
}

async function getLead(db: D1Database, id: number) {
  const row = await db.prepare(`${LEAD_SELECT} WHERE l.id = ?`).bind(id).first<LeadRow>();
  if (!row) throw new HttpError(404, "Liidiä ei löytynyt");
  return (await withScores(db, [row]))[0];
}

// ---------------------------------------------------------------------------
// WordPress → CRM (Bearer INGEST_TOKEN)
// ---------------------------------------------------------------------------

async function requireIngestToken(c: C, next: Next) {
  if (!ingestTokenOk(c.env.INGEST_TOKEN, c.req.header("authorization"))) throw new HttpError(401, "Virheellinen integraatiotunniste");
  await next();
}

/** Tapahtuman aikaleima: hyväksytään viikon taaksepäin ja 5 min eteenpäin, muuten vastaanottohetki. */
function eventTime(ts: unknown): string {
  if (typeof ts === "string") {
    const t = Date.parse(ts);
    if (Number.isFinite(t) && t <= Date.now() + 5 * 60_000 && t >= Date.now() - 7 * DAY) return new Date(t).toISOString();
  }
  return nowIso();
}

// POST /api/ingest/events { events: IngestEvent[] }
leadRoutes.post("/ingest/events", requireIngestToken, async (c) => {
  const db = c.env.DB;
  const payload = await readJson<{ events?: IngestEvent[] }>(c, MAX_INGEST_BYTES);
  const events = payload?.events;
  if (!Array.isArray(events)) throw new HttpError(400, "events puuttuu");
  if (events.length > 50) throw new HttpError(400, "Enintään 50 tapahtumaa kerralla");

  const propCache = new Map<string, PropertyRef | null>();
  const prop = async (e: IngestEvent) => {
    const key = `${e.site_ref ?? ""}|${e.site_url ?? ""}`;
    if (!propCache.has(key)) propCache.set(key, await resolveProperty(db, e.site_ref, e.site_url));
    return propCache.get(key) ?? null;
  };

  // Hyväksytyt tapahtumat aikajärjestyksessä
  const valid: { e: IngestEvent; ts: string; sid: string | null }[] = [];
  let ignored = 0;
  for (const e of events) {
    if (!e || typeof e !== "object" || typeof e.visitor_id !== "string" || !VISITOR_RE.test(e.visitor_id) || !EVENT_TYPES.has(e.type)) {
      ignored++;
      continue;
    }
    valid.push({ e, ts: eventTime(e.ts), sid: clip(e.session_id, 64) });
  }
  valid.sort((a, b) => a.ts.localeCompare(b.ts));
  if (!valid.length) return c.json({ ok: true, accepted: 0, ignored });

  const visitorIds = [...new Set(valid.map((v) => v.e.visitor_id))];
  const { results: existingRows } = await db.prepare("SELECT * FROM visitors WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(visitorIds)).all<{ id: string; last_session_id: string | null }>();
  const existing = new Map(existingRows.map((r) => [r.id, r]));

  // Avoimet puhelinklikkaukset viimeisen 30 min ajalta: samaa kävijää ei kirjata uudelleen puhelujonoon.
  const { results: openCalls } = await db.prepare(
    "SELECT DISTINCT visitor_id FROM calls WHERE status = 'uusi' AND created_at >= ? AND visitor_id IN (SELECT value FROM json_each(?))",
  ).bind(daysAgoIso(30 / 1440), JSON.stringify(visitorIds)).all<{ visitor_id: string }>();
  const recentCall = new Set(openCalls.map((r) => r.visitor_id));

  type Agg = { isNew: boolean; first: string; last: string; sessions: number; pageviews: number; utm: string | null; cur: string | null };
  const agg = new Map<string, Agg>();
  const stmts: D1PreparedStatement[] = [];
  const eventStmts: D1PreparedStatement[] = [];
  const views = new Map<string, number>(); // "propertyId|day" → katselut
  // Tunnistusvihjeet kävijöittäin; vahvin voittaa: henkilökohtainen linkki > uutiskirje > lomakkeen sähköposti.
  const hints = new Map<string, IdentifyHint>();
  const RANK = { token: 3, ac: 2, email: 1 } as const;
  const hint = (vid: string, h: IdentifyHint | null) => {
    if (!h) return;
    const cur = hints.get(vid);
    if (!cur || RANK[h.kind] > RANK[cur.kind]) hints.set(vid, h);
  };

  for (const { e, ts, sid } of valid) {
    const token = cleanLinkToken(e.link_token);
    hint(e.visitor_id, token ? { kind: "token", value: token } : null);
    const acId = cleanAcId(e.ac_id);
    hint(e.visitor_id, acId ? { kind: "ac", value: acId } : null);
    if (e.type === "identify") {
      const email = cleanEmail(e.email);
      hint(e.visitor_id, email ? { kind: "email", value: email } : null);
    }
    const ex = existing.get(e.visitor_id);
    let a = agg.get(e.visitor_id);
    if (!a) {
      a = { isNew: !ex, first: ts, last: ts, sessions: ex ? 0 : 1, pageviews: 0, utm: null, cur: ex ? ex.last_session_id : null };
      agg.set(e.visitor_id, a);
      if (!ex) a.cur = sid; // ensimmäinen käynti on jo laskettu
    }
    if (sid && sid !== a.cur) { a.sessions++; a.cur = sid; }
    a.last = ts;
    const utm = cleanUtm(e.utm);
    if (a.isNew && !a.utm && utm) a.utm = JSON.stringify(utm);
    if (e.type === "pageview" || e.type === "property_view") a.pageviews++;
    if (e.type === "identify") continue; // ei tallenneta tapahtumaksi eikä pisteytetä (sähköposti ei jää lokiin)

    const p = e.site_ref || e.site_url ? await prop(e) : null;
    const url = clip(e.url, 1000);
    const data: Record<string, unknown> = {};
    const referrer = clip(e.referrer, 1000);
    const phone = clip(e.phone, 40);
    if (referrer) data.referrer = referrer;
    if (utm) data.utm = utm;
    if (phone) data.phone = phone;
    eventStmts.push(db.prepare(
      "INSERT INTO visitor_events (visitor_id, type, property_id, url, session_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(e.visitor_id, e.type, p?.id ?? null, url, sid, Object.keys(data).length ? JSON.stringify(data) : null, ts));

    if (e.type === "property_view" && p) {
      const k = `${p.id}|${ts.slice(0, 10)}`;
      views.set(k, (views.get(k) ?? 0) + 1);
    }
    if (e.type === "phone_click" && !recentCall.has(e.visitor_id)) {
      recentCall.add(e.visitor_id);
      eventStmts.push(db.prepare(
        "INSERT INTO calls (visitor_id, property_id, phone_clicked, url, status, created_at) VALUES (?, ?, ?, ?, 'uusi', ?)",
      ).bind(e.visitor_id, p?.id ?? null, phone, url, ts));
    }
  }

  // Kävijät ensin (tapahtumilla on viiteavain kävijään)
  for (const [id, a] of agg) {
    stmts.push(db.prepare(
      `INSERT INTO visitors (id, first_seen, last_seen, sessions, pageviews, first_utm, last_session_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT(id) DO UPDATE SET
         first_seen = MIN(first_seen, excluded.first_seen),
         last_seen = MAX(last_seen, excluded.last_seen),
         sessions = sessions + ?8,
         pageviews = pageviews + excluded.pageviews,
         last_session_id = COALESCE(excluded.last_session_id, last_session_id)`,
    ).bind(id, a.first, a.last, Math.max(1, a.sessions), a.pageviews, a.utm, a.cur, a.sessions));
  }
  for (const [k, n] of views) {
    const [pid, day] = k.split("|");
    stmts.push(db.prepare(
      `INSERT INTO property_views (property_id, day, views) VALUES (?, ?, ?)
       ON CONFLICT(property_id, day) DO UPDATE SET views = views + excluded.views`,
    ).bind(Number(pid), day, n));
  }
  await db.batch([...stmts, ...eventStmts]);
  // Uutiskirjeen linkistä tullut kävijä liitetään henkilöön (käynnit nostavat hänen lämpöpisteitään).
  if (hints.size) background(c, async () => { await identifyVisitors(hookEnv(c) as never, hints); });
  return c.json({ ok: true, accepted: valid.length, ignored });
});

// POST /api/ingest/lead IngestLead
leadRoutes.post("/ingest/lead", requireIngestToken, async (c) => {
  const db = c.env.DB;
  const b = await readJson<IngestLead>(c, MAX_INGEST_BYTES);
  if (!b || typeof b !== "object") throw new HttpError(400, "Virheellinen pyyntö");
  if (!normalizeEmail(b.email) && !normalizePhone(b.phone)) {
    throw new HttpError(400, "Sähköposti tai puhelinnumero vaaditaan");
  }
  // Feikki- ja bottiosoitteet pysäytetään ennen henkilön ja liidin luontia (worker/emailQuality/routes.ts).
  const esto = await screenIngestLead(db, b);
  if (esto) return c.json(esto);
  const source = typeof b.source === "string" && /^[a-z0-9_-]{1,30}$/.test(b.source) ? b.source : "lomake";
  const contact = await findOrCreateContact(db, { ...b, source, marketing_ok: b.marketing_ok === true }, null);

  const property = await resolveProperty(db, b.site_ref, b.site_url);
  const visitorId = typeof b.visitor_id === "string" && VISITOR_RE.test(b.visitor_id) ? b.visitor_id : null;
  const ts = nowIso();
  let utm = cleanUtm(b.utm);

  if (visitorId) {
    const v = await db.prepare("SELECT first_utm, last_session_id FROM visitors WHERE id = ?").bind(visitorId)
      .first<{ first_utm: string | null; last_session_id: string | null }>();
    if (!utm && v?.first_utm) utm = parseJson(v.first_utm); // ensimmäisen käynnin lähde, jos lomake ei kertonut
    await db.batch([
      db.prepare(
        `INSERT INTO visitors (id, contact_id, first_seen, last_seen, sessions, pageviews, first_utm)
         VALUES (?1, ?2, ?3, ?3, 1, 0, ?4)
         ON CONFLICT(id) DO UPDATE SET contact_id = excluded.contact_id, last_seen = MAX(last_seen, excluded.last_seen)`,
      ).bind(visitorId, contact.id, ts, utm ? JSON.stringify(utm) : null),
      db.prepare(
        "INSERT INTO visitor_events (visitor_id, type, property_id, url, session_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(visitorId, formIntent(b.form as string | null) === "kiinnostus" ? "interest_form" : "form_submit", property?.id ?? null, clip(b.page_url, 1000), v?.last_session_id ?? null,
        b.form ? JSON.stringify({ form: clip(b.form, 100) }) : null, ts),
    ]);
  }

  // Lomakkeen tunniste ratkaisee, onko kyse yhteydenotosta vai kiinnostuksen merkistä (esim. asiakirjan lataus).
  const form = typeof b.form === "string" && /^[a-z0-9_-]{1,64}$/.test(b.form) ? b.form : null;
  const intent = formIntent(form);
  const title = intent === "kiinnostus"
    ? `${formLabel(form)}${property ? `: ${property.title}` : ""}`
    : property ? `Yhteydenotto: ${property.title}` : formLabel(form) ?? "Yhteydenotto: sivusto";
  const lead = await db.prepare(
    `INSERT INTO leads (contact_id, property_id, stage, source, title, message, owner_id, utm, created_by, intent, form)
     VALUES (?, ?, 'uusi', ?, ?, ?, ?, ?, NULL, ?, ?) RETURNING id`,
  ).bind(contact.id, property?.id ?? null, source, clip(title, 200), clip(b.message, 5000), property?.owner_id ?? null,
    utm ? JSON.stringify(utm) : null, intent, form).first<{ id: number }>();
  await logActivity(db, null, "lead", lead!.id, "created");

  if (contact.changed) background(c, () => onContactSaved(hookEnv(c), contact.id));
  background(c, () => onLeadCreated(hookEnv(c), lead!.id));
  return c.json({ ok: true, contact_id: contact.id, lead_id: lead!.id, contact_created: contact.created, property_id: property?.id ?? null }, 201);
});

// ---------------------------------------------------------------------------
// Henkilöt
// ---------------------------------------------------------------------------

const CONTACT_FIELDS = ["name", "email", "phone", "kind", "notes", "owner_id", "marketing_ok", "source"] as const;

function validateContact(patch: Record<string, unknown>) {
  if ("name" in patch) patch.name = clip(patch.name, 120);
  if ("notes" in patch) patch.notes = clip(patch.notes, 10000);
  if ("source" in patch) patch.source = clip(patch.source, 40);
  if ("email" in patch && patch.email !== null) {
    const e = normalizeEmail(patch.email);
    if (!e) throw new HttpError(400, "Virheellinen sähköpostiosoite");
    patch.email = e;
  }
  if ("phone" in patch && patch.phone !== null) {
    const p = normalizePhone(patch.phone);
    if (!p) throw new HttpError(400, "Virheellinen puhelinnumero");
    patch.phone = p;
  }
  if ("kind" in patch && !CONTACT_KINDS.includes(patch.kind as never)) throw new HttpError(400, "Tuntematon henkilötyyppi");
  if ("marketing_ok" in patch) patch.marketing_ok = patch.marketing_ok ? 1 : 0;
  if ("owner_id" in patch && patch.owner_id !== null) patch.owner_id = Number(patch.owner_id);
}

const CONTACT_SELECT = `
  SELECT ct.*,
    (SELECT COUNT(*) FROM leads l WHERE l.contact_id = ct.id) AS lead_count,
    (SELECT COUNT(*) FROM leads l WHERE l.contact_id = ct.id AND l.stage NOT IN ('kauppa','menetetty')) AS open_leads
  FROM contacts ct`;

/** Henkilöt, joilla on sivustokäyntejä tai uutiskirjetapahtumia 30 päivän sisällä. */
async function activeContactIds(db: D1Database): Promise<number[]> {
  const since = daysAgoIso(30);
  const { results } = await db.prepare(
    `SELECT contact_id AS id FROM visitors WHERE contact_id IS NOT NULL AND last_seen >= ?1
     UNION SELECT contact_id AS id FROM email_events WHERE contact_id IS NOT NULL AND created_at >= ?1`,
  ).bind(since).all<{ id: number }>();
  return results.map((r) => r.id);
}

/** Lämpö listaa varten: pisteet, luokka ja tärkein syy (koko perustelulista vain henkilön sivulla). */
async function contactHeat(db: D1Database, ids: number[]) {
  const out = new Map<number, ContactHeat>();
  const now = new Date();
  for (let i = 0; i < ids.length; i += 400) {
    const events = await eventsForContacts(db, ids.slice(i, i + 400));
    for (const [cid, evs] of events) {
      const s = computeLeadScore(evs, { now });
      if (s.score <= 0) continue;
      const last = evs.reduce((m, e) => (e.created_at > m ? e.created_at : m), "");
      out.set(cid, { score: s.score, warmth: s.warmth, reason: s.reasons.find((r) => !r.startsWith("Viimeksi sivustolla")) ?? s.reasons[0] ?? null, last_active: last || null });
    }
  }
  return out;
}

// Palauttaa tavallisen taulukon Contact-olioita (muut osat käyttävät tätä muotoa sellaisenaan).
// sort=lampimmat (oletus): ensin henkilöt, joilla on lämpöpisteitä, kuumimmat ensin; sitten muut
// viimeksi muokattu -järjestyksessä (only=lampimat: vain lämpöiset). sort=muokatut: pelkkä muokkausjärjestys. Jokaisella rivillä heat (tai null).
leadRoutes.get("/contacts", async (c) => {
  const db = c.env.DB;
  const q = (c.req.query("q") ?? "").trim();
  const sort = c.req.query("sort") === "muokatut" ? "muokatut" : "lampimmat";
  const limit = Math.min(1000, Math.max(1, Number(c.req.query("limit") ?? 500) || 500));
  let rows: Record<string, unknown>[];
  let heat = new Map<number, ContactHeat>();
  if (!q) {
    if (sort === "lampimmat") {
      heat = await contactHeat(db, await activeContactIds(db));
      const warmIds = [...heat.entries()].sort((a, b) => b[1].score - a[1].score).map(([id]) => id).slice(0, limit);
      const warm: Record<string, unknown>[] = [];
      for (let i = 0; i < warmIds.length; i += 90) {
        const chunk = warmIds.slice(i, i + 90);
        const { results } = await db.prepare(`${CONTACT_SELECT} WHERE ct.id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all();
        warm.push(...results);
      }
      warm.sort((a, b) => heat.get(b.id as number)!.score - heat.get(a.id as number)!.score);
      const rest = c.req.query("only") === "lampimat" ? 0 : limit - warm.length;
      const { results: others } = rest > 0
        ? await db.prepare(`${CONTACT_SELECT} WHERE ct.id NOT IN (SELECT value FROM json_each(?)) ORDER BY ct.updated_at DESC LIMIT ?`)
          .bind(JSON.stringify(warmIds), rest).all()
        : { results: [] as Record<string, unknown>[] };
      rows = [...warm, ...others];
    } else {
      rows = (await db.prepare(`${CONTACT_SELECT} ORDER BY ct.updated_at DESC LIMIT ?`).bind(limit).all()).results;
      heat = await contactHeat(db, rows.map((r) => r.id as number));
    }
  } else {
    const like = `%${q}%`;
    const digits = q.replace(/\D/g, "").replace(/^(358|0)/, "");
    rows = (await db.prepare(
      `${CONTACT_SELECT} WHERE ct.name LIKE ?1 OR ct.email LIKE ?1 OR (?2 <> '' AND ct.phone LIKE ?2)
       ORDER BY ct.updated_at DESC LIMIT ?3`,
    ).bind(like, digits.length >= 3 ? `%${digits}%` : "", limit).all()).results;
    heat = await contactHeat(db, rows.map((r) => r.id as number));
    if (sort === "lampimmat") rows.sort((a, b) => (heat.get(b.id as number)?.score ?? 0) - (heat.get(a.id as number)?.score ?? 0));
  }
  return c.json(rows.map((r) => ({ ...r, heat: heat.get(r.id as number) ?? null })));
});

leadRoutes.get("/contacts/count", async (c) => {
  const r = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM contacts").first<{ n: number }>();
  return c.json({ total: r?.n ?? 0 });
});

leadRoutes.post("/contacts", async (c) => {
  const db = c.env.DB;
  const data = pick(await body(c), CONTACT_FIELDS);
  validateContact(data);
  if (!data.name && !data.email && !data.phone) throw new HttpError(400, "Anna nimi, puhelinnumero tai sähköposti");
  if (data.email) {
    const dup = await db.prepare("SELECT id FROM contacts WHERE email = ?").bind(data.email).first<{ id: number }>();
    if (dup) throw new HttpError(409, "Henkilö tällä sähköpostilla on jo olemassa", { contact_id: dup.id });
  }
  if (data.phone) {
    const dup = await db.prepare("SELECT id FROM contacts WHERE phone = ?").bind(data.phone).first<{ id: number }>();
    if (dup) throw new HttpError(409, "Henkilö tällä puhelinnumerolla on jo olemassa", { contact_id: dup.id });
  }
  const me = c.get("user").id;
  if (!("owner_id" in data)) data.owner_id = me;
  if (!data.source) data.source = "crm";
  const cols = Object.keys(data);
  const row = await db.prepare(
    `INSERT INTO contacts (${[...cols, "created_by"].join(", ")}) VALUES (${[...cols, ""].map(() => "?").join(", ")}) RETURNING id`,
  ).bind(...cols.map((k) => data[k]), me).first<{ id: number }>();
  await logActivity(db, me, "contact", row!.id, "created");
  background(c, () => onContactSaved(hookEnv(c), row!.id));
  return c.json(await db.prepare(`${CONTACT_SELECT} WHERE ct.id = ?`).bind(row!.id).first(), 201);
});

leadRoutes.get("/contacts/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const contact = await db.prepare(`${CONTACT_SELECT} WHERE ct.id = ?`).bind(id).first();
  if (!contact) throw new HttpError(404, "Henkilöä ei löytynyt");
  const { results: leadRows } = await db.prepare(`${LEAD_SELECT} WHERE l.contact_id = ? ORDER BY l.updated_at DESC`).bind(id).all<LeadRow>();
  const { results: visitors } = await db.prepare(
    "SELECT id, first_seen, last_seen, sessions, pageviews, first_utm FROM visitors WHERE contact_id = ? ORDER BY last_seen DESC",
  ).bind(id).all<Record<string, unknown>>();
  const events = (await eventsForContacts(db, [id])).get(id) ?? [];
  return c.json({
    ...contact,
    leads: await withScores(db, leadRows),
    visitors: visitors.map((v) => ({ ...v, first_utm: parseJson(v.first_utm) })),
    score: computeLeadScore(events),
  });
});

// ---------------------------------------------------------------------------
// Henkilökohtainen linkki: myyjä lähettää linkin, klikkaus tunnistaa vastaanottajan sivustolla.
// ---------------------------------------------------------------------------

const LINK_CHANNELS: Record<string, string> = { kopio: "kopioi", sahkoposti: "lähetti sähköpostilla", tekstiviesti: "lähetti tekstiviestillä", whatsapp: "lähetti WhatsAppilla" };

async function personalLink(c: C, contactId: number, propertyId: number | null) {
  const db = c.env.DB;
  const ct = await db.prepare("SELECT id, link_token FROM contacts WHERE id = ?").bind(contactId).first<{ id: number; link_token: string | null }>();
  if (!ct) throw new HttpError(404, "Henkilöä ei löytynyt");
  let token = ct.link_token;
  if (!token) {
    token = newLinkToken();
    await db.prepare("UPDATE contacts SET link_token = ? WHERE id = ? AND link_token IS NULL").bind(token, contactId).run();
    token = (await db.prepare("SELECT link_token FROM contacts WHERE id = ?").bind(contactId).first<{ link_token: string }>())!.link_token;
  }
  const site = (typeof c.env.WP_SITE_URL === "string" && c.env.WP_SITE_URL) || "https://asuntokauppa.com";
  const base = new URL(site);
  let target = new URL("/", base);
  let title: string | null = null;
  if (propertyId) {
    const p = await db.prepare("SELECT title, site_url FROM properties WHERE id = ?").bind(propertyId).first<{ title: string; site_url: string | null }>();
    if (!p) throw new HttpError(404, "Kohdetta ei löytynyt");
    if (!p.site_url) throw new HttpError(400, "Kohteella ei ole sivuston osoitetta");
    const u = new URL(p.site_url, base);
    if (u.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) throw new HttpError(400, "Kohteen osoite ei ole sivustolla");
    target = u;
    title = p.title;
  }
  target.searchParams.set("akh", token);
  return { url: target.toString(), title };
}

leadRoutes.get("/contacts/:id/link", async (c) => {
  const pid = Number(c.req.query("property_id") ?? 0) || null;
  return c.json(await personalLink(c, idParam(c), pid));
});

// Kirjaa lähetyksen lokiin tekijän nimellä: { property_id?, channel }
leadRoutes.post("/contacts/:id/link/sent", async (c) => {
  const id = idParam(c);
  const b = await body(c);
  const pid = Number(b.property_id ?? 0) || null;
  const channel = typeof b.channel === "string" && b.channel in LINK_CHANNELS ? b.channel : "kopio";
  const { title } = await personalLink(c, id, pid);
  const kuvaus = `${LINK_CHANNELS[channel]} henkilökohtaisen linkin ${title ? `kohteeseen ${title}` : "sivustolle"}`;
  await logActivity(c.env.DB, c.get("user").id, "contact", id, "marketing", { kuvaus: [null, kuvaus] });
  return c.json({ ok: true });
});

leadRoutes.patch("/contacts/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const patch = pick(await body(c), CONTACT_FIELDS);
  validateContact(patch);
  const before = await db.prepare("SELECT * FROM contacts WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!before) throw new HttpError(404, "Henkilöä ei löytynyt");
  const changes = diff(before, patch);
  if (Object.keys(changes).length) {
    await updateRow(db, "contacts", id, patch);
    await logActivity(db, c.get("user").id, "contact", id, "updated", changes);
    background(c, () => onContactSaved(hookEnv(c), id));
  }
  return c.json(await db.prepare(`${CONTACT_SELECT} WHERE ct.id = ?`).bind(id).first());
});

async function visitorTimeline(db: D1Database, contactId: number) {
  const { results } = await db.prepare(
    `SELECT e.*, p.title AS property_title
     FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
     LEFT JOIN properties p ON p.id = e.property_id
     WHERE v.contact_id = ? ORDER BY e.created_at DESC LIMIT 300`,
  ).bind(contactId).all<Record<string, unknown>>();
  return results.map((r) => ({ ...r, data: parseJson(r.data) }));
}

leadRoutes.get("/contacts/:id/timeline", async (c) => c.json(await visitorTimeline(c.env.DB, idParam(c))));

// ---------------------------------------------------------------------------
// Liidit
// ---------------------------------------------------------------------------

const LEAD_FIELDS = [
  "contact_id", "property_id", "stage", "source", "title", "message", "owner_id",
  "lost_reason", "next_action", "next_action_date", "intent",
] as const;

function validateLead(patch: Record<string, unknown>) {
  if ("stage" in patch && !LEAD_STAGES.includes(patch.stage as never)) throw new HttpError(400, "Tuntematon vaihe");
  if ("intent" in patch && !LEAD_INTENTS.includes(patch.intent as never)) throw new HttpError(400, "Tuntematon liidin tyyppi");
  if ("source" in patch) {
    const s = clip(patch.source, 30);
    if (!s || !/^[a-z0-9_-]+$/.test(s)) throw new HttpError(400, "Tuntematon lähde");
    patch.source = s;
  }
  for (const f of ["title", "next_action", "lost_reason"]) if (f in patch) patch[f] = clip(patch[f], 300);
  if ("message" in patch) patch.message = clip(patch.message, 10000);
  if ("next_action_date" in patch && patch.next_action_date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(patch.next_action_date))) {
    throw new HttpError(400, "Virheellinen päivämäärä");
  }
  for (const f of ["contact_id", "property_id", "owner_id"]) {
    if (f in patch && patch[f] !== null) {
      const n = Number(patch[f]);
      if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `Virheellinen arvo: ${f}`);
      patch[f] = n;
    }
  }
}

leadRoutes.get("/leads", async (c) => {
  const where: string[] = [];
  const params: unknown[] = [];
  const q = c.req.query();
  if (q.stage) {
    const stages = q.stage.split(",").filter((s) => LEAD_STAGES.includes(s as never));
    if (stages.length) { where.push(`l.stage IN (${stages.map(() => "?").join(",")})`); params.push(...stages); }
  }
  if (q.owner) {
    if (q.owner === "me") { where.push("l.owner_id = ?"); params.push(c.get("user").id); }
    else if (q.owner === "none") where.push("l.owner_id IS NULL");
    else { where.push("l.owner_id = ?"); params.push(Number(q.owner)); }
  }
  if (q.property) { where.push("l.property_id = ?"); params.push(Number(q.property)); }
  if (q.contact) { where.push("l.contact_id = ?"); params.push(Number(q.contact)); }
  if (q.source) { where.push("l.source = ?"); params.push(q.source); }
  const { results } = await c.env.DB.prepare(
    `${LEAD_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY l.updated_at DESC LIMIT 1000`,
  ).bind(...params).all<LeadRow>();
  let leads = await withScores(c.env.DB, results);
  if (q.warmth) leads = leads.filter((l) => l.score.warmth === q.warmth);
  return c.json(leads);
});

// Kuumimmat avoimet liidit (kuuma tai lämmin), pisteiden mukaan.
leadRoutes.get("/leads/hot", async (c) => {
  const limit = Math.min(20, Math.max(1, Number(c.req.query("limit") ?? 6) || 6));
  const { results } = await c.env.DB.prepare(
    `${LEAD_SELECT} WHERE l.stage NOT IN ('kauppa','menetetty') AND l.contact_id IS NOT NULL ORDER BY l.updated_at DESC LIMIT 500`,
  ).all<LeadRow>();
  const leads = (await withScores(c.env.DB, results))
    .filter((l) => l.score.warmth === "kuuma" || l.score.warmth === "lampea")
    .sort((a, b) => b.score.score - a.score.score)
    .slice(0, limit);
  return c.json(leads);
});

leadRoutes.post("/leads", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const me = c.get("user").id;
  const data = pick(b, LEAD_FIELDS);
  validateLead(data);
  let contactCreated = false;
  if (data.contact_id) {
    const ok = await db.prepare("SELECT id FROM contacts WHERE id = ?").bind(data.contact_id).first();
    if (!ok) throw new HttpError(400, "Henkilöä ei löytynyt");
  } else {
    const ct = await findOrCreateContact(db, { name: b.name, email: b.email, phone: b.phone, source: "crm", kind: b.kind }, me);
    data.contact_id = ct.id;
    contactCreated = ct.created;
    if (ct.changed) background(c, () => onContactSaved(hookEnv(c), ct.id));
  }
  let propTitle: string | null = null;
  if (data.property_id) {
    const p = await db.prepare("SELECT title FROM properties WHERE id = ?").bind(data.property_id).first<{ title: string }>();
    if (!p) throw new HttpError(400, "Kohdetta ei löytynyt");
    propTitle = p.title;
  }
  if (!data.source) data.source = "manuaalinen";
  if (!data.stage) data.stage = "uusi";
  if (!("owner_id" in data)) data.owner_id = me;
  if (!data.title) {
    const name = await db.prepare("SELECT name FROM contacts WHERE id = ?").bind(data.contact_id).first<{ name: string | null }>();
    data.title = propTitle ? `${data.source === "puhelu" ? "Puhelu" : "Kiinnostus"}: ${propTitle}` : name?.name ? `Liidi: ${name.name}` : "Uusi liidi";
  }
  if (CLOSED_STAGES.includes(String(data.stage))) data.closed_at = nowIso();
  const cols = Object.keys(data);
  const row = await db.prepare(
    `INSERT INTO leads (${[...cols, "created_by"].join(", ")}) VALUES (${[...cols, ""].map(() => "?").join(", ")}) RETURNING id`,
  ).bind(...cols.map((k) => data[k]), me).first<{ id: number }>();
  await logActivity(db, me, "lead", row!.id, "created");
  background(c, () => onLeadCreated(hookEnv(c), row!.id));
  return c.json({ ...(await getLead(db, row!.id)), contact_created: contactCreated }, 201);
});

leadRoutes.get("/leads/:id", async (c) => c.json(await getLead(c.env.DB, idParam(c))));

leadRoutes.patch("/leads/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const patch = pick(await body(c), LEAD_FIELDS);
  validateLead(patch);
  if ("stage" in patch && patch.stage === null) throw new HttpError(400, "Vaihe puuttuu");
  if ("source" in patch && patch.source === null) throw new HttpError(400, "Lähde puuttuu");
  const before = await db.prepare("SELECT * FROM leads WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!before) throw new HttpError(404, "Liidiä ei löytynyt");
  const changes = diff(before, patch);
  if (Object.keys(changes).length) {
    if ("stage" in changes) patch.closed_at = CLOSED_STAGES.includes(String(patch.stage)) ? nowIso() : null;
    await updateRow(db, "leads", id, patch);
    await logActivity(db, c.get("user").id, "lead", id, "updated", changes);
    if ("stage" in changes) {
      const [from, to] = changes.stage as [string, string];
      background(c, () => onLeadStageChanged(hookEnv(c), id, from, to));
    }
  }
  return c.json(await getLead(db, id));
});

leadRoutes.get("/leads/:id/timeline", async (c) => {
  const lead = await c.env.DB.prepare("SELECT contact_id FROM leads WHERE id = ?").bind(idParam(c)).first<{ contact_id: number | null }>();
  if (!lead) throw new HttpError(404, "Liidiä ei löytynyt");
  return c.json(lead.contact_id ? await visitorTimeline(c.env.DB, lead.contact_id) : []);
});

// ---------------------------------------------------------------------------
// Puhelut (puhelinnumeron klikkaukset sivustolla)
// ---------------------------------------------------------------------------

leadRoutes.get("/calls/count", async (c) => {
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM calls WHERE status = 'uusi'").first<{ n: number }>();
  return c.json({ uusi: row?.n ?? 0 });
});

leadRoutes.get("/calls", async (c) => {
  const db = c.env.DB;
  const status = c.req.query("status") ?? "uusi";
  if (!["uusi", "kasitelty", "ohitettu"].includes(status)) throw new HttpError(400, "Tuntematon tila");
  const { results } = await db.prepare(
    `SELECT ca.*, p.title AS property_title,
       v.contact_id AS visitor_contact_id, v.sessions AS v_sessions, v.pageviews AS v_pageviews,
       v.first_seen AS v_first_seen, v.last_seen AS v_last_seen,
       ct.name AS ct_name, ct.phone AS ct_phone, ct.email AS ct_email,
       l.title AS lead_title
     FROM calls ca
     LEFT JOIN visitors v ON v.id = ca.visitor_id
     LEFT JOIN contacts ct ON ct.id = v.contact_id
     LEFT JOIN properties p ON p.id = ca.property_id
     LEFT JOIN leads l ON l.id = ca.lead_id
     WHERE ca.status = ? ORDER BY ca.created_at DESC LIMIT 200`,
  ).bind(status).all<Record<string, unknown>>();

  const visitorIds = [...new Set(results.map((r) => r.visitor_id).filter(Boolean))] as string[];
  const recent = new Map<string, { property_id: number; title: string; views: number; last_at: string }[]>();
  const evByVisitor = new Map<string, ScoreEvent[]>();
  if (visitorIds.length) {
    const ids = JSON.stringify(visitorIds);
    const since = daysAgoIso(30);
    const { results: rv } = await db.prepare(
      `SELECT e.visitor_id, e.property_id, p.title, COUNT(*) AS views, MAX(e.created_at) AS last_at
       FROM visitor_events e JOIN properties p ON p.id = e.property_id
       WHERE e.type = 'property_view' AND e.created_at >= ? AND e.visitor_id IN (SELECT value FROM json_each(?))
       GROUP BY e.visitor_id, e.property_id ORDER BY last_at DESC`,
    ).bind(since, ids).all<{ visitor_id: string; property_id: number; title: string; views: number; last_at: string }>();
    for (const r of rv) {
      const list = recent.get(r.visitor_id) ?? [];
      if (list.length < 5) list.push({ property_id: r.property_id, title: r.title, views: r.views, last_at: r.last_at });
      recent.set(r.visitor_id, list);
    }
    const { results: ev } = await db.prepare(
      `SELECT visitor_id, type, property_id, session_id, created_at, ${FORM_COL} FROM visitor_events e
       WHERE created_at >= ? AND visitor_id IN (SELECT value FROM json_each(?))`,
    ).bind(since, ids).all<ScoreEvent & { visitor_id: string }>();
    for (const e of ev) {
      const list = evByVisitor.get(e.visitor_id) ?? [];
      list.push(e);
      evByVisitor.set(e.visitor_id, list);
    }
  }
  const now = new Date();
  return c.json(results.map((r) => {
    const vid = r.visitor_id as string | null;
    return {
      id: r.id, visitor_id: vid, property_id: r.property_id, phone_clicked: r.phone_clicked, url: r.url,
      status: r.status, lead_id: r.lead_id, handled_by: r.handled_by, notes: r.notes,
      created_at: r.created_at, handled_at: r.handled_at,
      property_title: r.property_title, lead_title: r.lead_title,
      contact: r.visitor_contact_id ? { id: r.visitor_contact_id, name: r.ct_name, phone: r.ct_phone, email: r.ct_email } : null,
      visitor: vid && r.v_first_seen ? { sessions: r.v_sessions, pageviews: r.v_pageviews, first_seen: r.v_first_seen, last_seen: r.v_last_seen } : null,
      recent_views: vid ? recent.get(vid) ?? [] : [],
      score: vid ? computeLeadScore(evByVisitor.get(vid) ?? [], { propertyId: r.property_id as number | null, now }) : null,
    };
  }));
});

leadRoutes.post("/calls/:id/handle", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const me = c.get("user").id;
  const b = await body(c);
  const call = await db.prepare("SELECT * FROM calls WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!call) throw new HttpError(404, "Puhelua ei löytynyt");
  if (call.status !== "uusi") throw new HttpError(409, "Puhelu on jo käsitelty");
  const notes = clip(b.notes, 5000);
  const ts = nowIso();

  if (b.action === "ohita") {
    await db.prepare("UPDATE calls SET status = 'ohitettu', handled_by = ?, handled_at = ?, notes = ? WHERE id = ?")
      .bind(me, ts, notes, id).run();
    await logActivity(db, me, "call", id, "updated", { status: ["uusi", "ohitettu"] });
    return c.json({ ok: true, status: "ohitettu" });
  }
  if (b.action !== "kirjaa") throw new HttpError(400, "Tuntematon toiminto");

  // Henkilö: valittu, kävijään jo liitetty tai uusi annetuista tiedoista
  let contactId: number;
  let contactCreated = false;
  const visitor = call.visitor_id
    ? await db.prepare("SELECT id, contact_id FROM visitors WHERE id = ?").bind(call.visitor_id).first<{ id: string; contact_id: number | null }>()
    : null;
  if (b.contact_id) {
    const ok = await db.prepare("SELECT id FROM contacts WHERE id = ?").bind(Number(b.contact_id)).first<{ id: number }>();
    if (!ok) throw new HttpError(400, "Henkilöä ei löytynyt");
    contactId = ok.id;
  } else if (!b.name && !b.phone && !b.email && visitor?.contact_id) {
    contactId = visitor.contact_id;
  } else {
    const ct = await findOrCreateContact(db, { name: b.name, phone: b.phone, email: b.email, source: "puhelu" }, me);
    contactId = ct.id;
    contactCreated = ct.created;
    if (ct.changed) background(c, () => onContactSaved(hookEnv(c), ct.id));
  }
  if (visitor && !visitor.contact_id) {
    await db.prepare("UPDATE visitors SET contact_id = ? WHERE id = ?").bind(contactId, visitor.id).run();
  }

  const propertyId = b.property_id !== undefined && b.property_id !== "" ? (b.property_id === null ? null : Number(b.property_id)) : (call.property_id as number | null);
  let prop: { title: string; owner_id: number | null } | null = null;
  if (propertyId) {
    prop = await db.prepare("SELECT title, owner_id FROM properties WHERE id = ?").bind(propertyId).first();
    if (!prop) throw new HttpError(400, "Kohdetta ei löytynyt");
  }

  // Sama henkilö ja kohde, avoin liidi → liitetään puhelu siihen, muuten uusi liidi.
  const open = await db.prepare(
    `SELECT id FROM leads WHERE contact_id = ? AND property_id IS ? AND stage NOT IN ('kauppa','menetetty')
     ORDER BY updated_at DESC LIMIT 1`,
  ).bind(contactId, propertyId ?? null).first<{ id: number }>();
  let leadId: number;
  let leadCreated = false;
  if (open) {
    leadId = open.id;
    await db.prepare("UPDATE leads SET updated_at = ? WHERE id = ?").bind(ts, leadId).run();
    await logActivity(db, me, "lead", leadId, "call_logged", { call_id: [null, id] });
  } else {
    const row = await db.prepare(
      `INSERT INTO leads (contact_id, property_id, stage, source, title, message, owner_id, created_by)
       VALUES (?, ?, 'yhteydessa', 'puhelu', ?, ?, ?, ?) RETURNING id`,
    ).bind(contactId, propertyId ?? null, prop ? `Puhelu: ${prop.title}` : "Puhelu sivustolta", notes, me, me).first<{ id: number }>();
    leadId = row!.id;
    leadCreated = true;
    await logActivity(db, me, "lead", leadId, "created");
    background(c, () => onLeadCreated(hookEnv(c), leadId));
  }
  if (notes && !leadCreated) {
    await db.prepare("INSERT INTO comments (entity_type, entity_id, body, user_id) VALUES ('lead', ?, ?, ?)")
      .bind(leadId, `Puhelu: ${notes}`, me).run();
  }
  await db.prepare("UPDATE calls SET status = 'kasitelty', lead_id = ?, handled_by = ?, handled_at = ?, notes = ? WHERE id = ?")
    .bind(leadId, me, ts, notes, id).run();
  await logActivity(db, me, "call", id, "updated", { status: ["uusi", "kasitelty"], lead_id: [null, leadId] });
  return c.json({ ok: true, status: "kasitelty", lead_id: leadId, lead_created: leadCreated, contact_id: contactId, contact_created: contactCreated });
});

// ---------------------------------------------------------------------------
// Kohteen kiinnostus: liidit + kävijät 30 pv
// ---------------------------------------------------------------------------

leadRoutes.get("/properties/:id/interest", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const since = daysAgoIso(30);
  const { results: leadRows } = await db.prepare(`${LEAD_SELECT} WHERE l.property_id = ? ORDER BY l.updated_at DESC`).bind(id).all<LeadRow>();
  const leads = await withScores(db, leadRows);

  // Kohdetta katsoneet kävijät; saman henkilön useat tunnisteet lasketaan yhdeksi.
  const { results: viewers } = await db.prepare(
    `SELECT DISTINCT e.visitor_id, v.contact_id FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
     WHERE e.property_id = ? AND e.type = 'property_view' AND e.created_at >= ?`,
  ).bind(id, since).all<{ visitor_id: string; contact_id: number | null }>();
  const keyOf = (vid: string, cid: number | null) => (cid ? `c${cid}` : `v${vid}`);
  const groups = new Map<string, ScoreEvent[]>();
  for (const v of viewers) groups.set(keyOf(v.visitor_id, v.contact_id), []);
  if (viewers.length) {
    const { results: ev } = await db.prepare(
      `SELECT e.visitor_id, v.contact_id, e.type, e.property_id, e.session_id, e.created_at, ${FORM_COL}
       FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
       WHERE e.created_at >= ?1 AND (e.visitor_id IN (SELECT value FROM json_each(?2))
         OR v.contact_id IN (SELECT value FROM json_each(?3)))`,
    ).bind(since, JSON.stringify(viewers.map((v) => v.visitor_id)),
      JSON.stringify([...new Set(viewers.map((v) => v.contact_id).filter(Boolean))])).all<EventRow & { visitor_id: string; contact_id: number | null }>();
    for (const e of ev) groups.get(keyOf(e.visitor_id, e.contact_id))?.push(e);
  }
  const now = new Date();
  const scores: LeadScore[] = [...groups.values()].map((evs) => computeLeadScore(evs, { propertyId: id, now }));
  const counts = await db.prepare(
    `SELECT
       (SELECT COALESCE(SUM(views), 0) FROM property_views WHERE property_id = ?1 AND day >= date('now','-29 days')) AS views_30d,
       (SELECT COUNT(*) FROM visitor_events WHERE property_id = ?1 AND type = 'phone_click' AND created_at >= ?2) AS phone_clicks_30d`,
  ).bind(id, since).first<{ views_30d: number; phone_clicks_30d: number }>();
  return c.json({
    property_id: id,
    leads,
    visitors_30d: groups.size,
    known_visitors_30d: [...groups.keys()].filter((k) => k.startsWith("c")).length,
    warm_visitors_30d: scores.filter((s) => s.warmth === "kuuma" || s.warmth === "lampea").length,
    hot_visitors_30d: scores.filter((s) => s.warmth === "kuuma").length,
    views_30d: counts?.views_30d ?? 0,
    phone_clicks_30d: counts?.phone_clicks_30d ?? 0,
  });
});

