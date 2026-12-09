// Myynti: näytöt, tarjoukset, kaupat (tulos ja ennuste), ostajien hakutoiveet ja kohteen Drive-tiedostot.
// Liitetään index.ts:ssä polkuun /api/sales. Jokainen kirjaus tallentuu tapahtumalokiin tekijän nimellä
// (action 'marketing', changes.kuvaus = valmis lause, jonka aikajana ja Toiminta-sivu näyttävät sellaisenaan).
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import { onContactSaved, onDealBuyers, onLeadCreated, onLeadStageChanged, type HookEnv } from "./integrations/hooks";
import { normalizePhone } from "./leads";
import suggestionRoutes from "./suggestions";
import callListRoutes from "./callLists";
import { fileResponse, findPropertyFolder, getRootFolder, rootTree, serviceAccount, setRootFolder, syncProperty, type DriveEnv } from "./drive";
import {
  DEAL_STATUSES, DEAL_STATUS_LABELS, DOC_REQUIREMENTS, INTERESTS, INTEREST_LABELS, MATCH_THRESHOLD, OFFER_STATUSES, OFFER_STATUS_LABELS,
  SHOWING_KINDS, SHOWING_KIND_LABELS, SHOWING_STATUSES, buildChecklist, dealCommission, driveFolderId, isPhoto,
  cleanTags, matchProperty, propertyKind, propertyRooms, addressKey, addressMatches,
  type BuyerMatch, type DealBuyer, type BuyerProfile, type BuyerRow, type Deal, type DriveFile, type ForecastRow, type MatchProperty, type PropertyDriveData,
  type SalesSummary, type Showing, type ImportMatch,
} from "../shared/sales";

type Env = DriveEnv & { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

const sales = new Hono<{ Bindings: Env; Variables: Vars }>();

class SalesError extends Error {
  constructor(public status: 400 | 403 | 404 | 409, message: string) { super(message); }
}
const fail = (status: 400 | 403 | 404 | 409, message: string): never => { throw new SalesError(status, message); };

sales.onError((err, c) => {
  if (err instanceof SalesError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);
const idParam = (c: C, name = "id") => {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};
const body = async (c: C) => (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;
const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = (v: unknown) => typeof v === "string" && /^\d{1,2}[:.]\d{2}$/.test(v);
const clip = (v: unknown, n: number) => (v == null || v === "" ? null : String(v).trim().slice(0, n) || null);
const fiDate = (iso: string | null | undefined) => (iso ? `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}.${iso.slice(0, 4)}` : "");
const fiEur = (n: number | null | undefined) => (n == null ? "" : `${Math.round(n).toLocaleString("fi-FI").replace(/ /g, " ")} €`);
const numOrNull = (v: unknown, what: string) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0) fail(400, `Virheellinen ${what}`);
  return n;
};
const hookEnv = (c: C) => c.env as unknown as HookEnv;
function background(c: C, task: () => Promise<void>) {
  const p = task().catch((e) => console.error("Taustatehtävä epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* ei suoritusympäristöä */ }
}
const canManage = (u: User) => !!u.is_admin || u.role === "johto";

/** Kirjaa lauseen tapahtumalokiin tekijän nimellä. */
async function log(c: C, entityType: string, entityId: number, kuvaus: string, extra?: Record<string, [unknown, unknown]>) {
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(c.get("user").id, entityType, entityId, JSON.stringify({ kuvaus: [null, kuvaus], ...extra }))
    .run();
}

async function propertyTitle(db: D1Database, id: number) {
  const p = await db.prepare("SELECT title FROM properties WHERE id = ?").bind(id).first<{ title: string }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  return p!.title;
}

// ---------------------------------------------------------------------------
// Liidin vaihe: siirretään eteenpäin automaattisesti (näyttö → tarjous → kauppa), ei koskaan taaksepäin.
// Kirjataan samalla tavalla kuin liidisivulla, jotta raportit ja ActiveCampaign-koukut toimivat.
// ---------------------------------------------------------------------------

const STAGE_ORDER = ["uusi", "yhteydessa", "naytto", "tarjous", "kauppa"];

async function advanceLead(c: C, leadId: number | null, to: "naytto" | "tarjous" | "kauppa") {
  if (!leadId) return;
  const db = c.env.DB;
  const lead = await db.prepare("SELECT stage FROM leads WHERE id = ?").bind(leadId).first<{ stage: string }>();
  if (!lead) return;
  const from = lead.stage;
  const fi = STAGE_ORDER.indexOf(from);
  if (from === "menetetty" ? to === "naytto" : fi < 0 || fi >= STAGE_ORDER.indexOf(to)) return;
  const closed = to === "kauppa" ? now() : null;
  await db.prepare("UPDATE leads SET stage = ?, closed_at = ?, updated_at = ? WHERE id = ?").bind(to, closed, now(), leadId).run();
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'lead', ?, 'updated', ?)")
    .bind(c.get("user").id, leadId, JSON.stringify({ stage: [from, to] })).run();
  background(c, () => onLeadStageChanged(hookEnv(c), leadId, from, to));
}

/** Etsi henkilön avoin liidi kohteeseen tai luo uusi. */
async function ensureLead(c: C, contactId: number, propertyId: number, title: string, intent: "yhteydenotto" | "tarjottu" = "yhteydenotto"): Promise<number> {
  const db = c.env.DB;
  const existing = await db.prepare(
    "SELECT id FROM leads WHERE contact_id = ? AND property_id = ? ORDER BY (stage IN ('kauppa','menetetty')), updated_at DESC LIMIT 1",
  ).bind(contactId, propertyId).first<{ id: number }>();
  if (existing) return existing.id;
  const me = c.get("user").id;
  const row = await db.prepare(
    "INSERT INTO leads (contact_id, property_id, stage, source, title, owner_id, created_by, intent) VALUES (?, ?, 'uusi', 'manuaalinen', ?, ?, ?, ?) RETURNING id",
  ).bind(contactId, propertyId, title, me, me, intent).first<{ id: number }>();
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (?, 'lead', ?, 'created')").bind(me, row!.id).run();
  background(c, () => onLeadCreated(hookEnv(c), row!.id));
  return row!.id;
}

/** Löydä henkilö sähköpostilla tai puhelimella, muuten luo uusi. */
async function ensureContact(c: C, input: Record<string, unknown>, source = "naytto"): Promise<number> {
  const db = c.env.DB;
  if (input.contact_id) {
    const id = Number(input.contact_id);
    const ok = await db.prepare("SELECT id FROM contacts WHERE id = ?").bind(id).first();
    if (!ok) fail(404, "Henkilöä ei löytynyt");
    return id;
  }
  const name = clip(input.name, 120);
  const email = clip(input.email, 200)?.toLowerCase() ?? null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, "Virheellinen sähköpostiosoite");
  const rawPhone = clip(input.phone, 40);
  const phone = rawPhone ? normalizePhone(rawPhone) : null;
  if (rawPhone && !phone) fail(400, "Virheellinen puhelinnumero");
  if (!name && !email && !phone) fail(400, "Anna kävijän nimi, puhelin tai sähköposti");
  const found = await db.prepare(
    `SELECT id, marketing_ok, name, phone, email FROM contacts WHERE (lower(email) = ?1 AND ?1 IS NOT NULL) OR (phone = ?2 AND ?2 IS NOT NULL)
     ORDER BY CASE WHEN lower(email) = ?1 THEN 0 ELSE 1 END LIMIT 1`,
  ).bind(email, phone).first<{ id: number; marketing_ok: number; name: string | null; phone: string | null; email: string | null }>();
  const me = c.get("user").id;
  if (found) {
    // Täydennetään vain puuttuvat tiedot (esim. AC:stä tuodulta henkilöltä puuttuva puhelin), olemassa olevia ei korvata.
    const fill: Record<string, [string | null, string]> = {};
    if (name && !found.name) fill.name = [null, name];
    if (phone && !found.phone) {
      const taken = await db.prepare("SELECT id FROM contacts WHERE phone = ? AND id != ?").bind(phone, found.id).first();
      if (!taken) fill.phone = [null, phone];
    }
    if (email && !found.email) fill.email = [null, email];
    const keys = Object.keys(fill);
    if (keys.length) {
      await db.prepare(`UPDATE contacts SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
        .bind(...keys.map((k) => fill[k][1]), now(), found.id).run();
      await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'contact', ?, 'updated', ?)")
        .bind(me, found.id, JSON.stringify(fill)).run();
      background(c, () => onContactSaved(hookEnv(c), found.id));
    }
    if (input.marketing_ok && !found.marketing_ok) {
      await db.prepare("UPDATE contacts SET marketing_ok = 1, updated_at = ? WHERE id = ?").bind(now(), found.id).run();
      await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'contact', ?, 'updated', ?)")
        .bind(me, found.id, JSON.stringify({ marketing_ok: [0, 1] })).run();
      background(c, () => onContactSaved(hookEnv(c), found.id));
    }
    return found.id;
  }
  const row = await db.prepare(
    "INSERT INTO contacts (name, email, phone, kind, owner_id, marketing_ok, source, created_by) VALUES (?, ?, ?, 'ostaja', ?, ?, ?, ?) RETURNING id",
  ).bind(name, email, phone, me, input.marketing_ok ? 1 : 0, source, me).first<{ id: number }>();
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (?, 'contact', ?, 'created')").bind(me, row!.id).run();
  background(c, () => onContactSaved(hookEnv(c), row!.id));
  return row!.id;
}

// ---------------------------------------------------------------------------
// Näytöt
// ---------------------------------------------------------------------------

/** Markkinointikalenterin esittelyt, joilla ei vielä ole näyttöä, otetaan näytöiksi (kerran). */
async function adoptCalendarShowings(db: D1Database) {
  const { results } = await db.prepare(
    `SELECT e.id, e.property_id, e.date, e.time, e.notes, e.owner_id, e.done, e.created_by FROM marketing_events e
     WHERE e.type = 'esittely' AND e.property_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM showings s WHERE s.marketing_event_id = e.id)`,
  ).all<{ id: number; property_id: number; date: string; time: string | null; notes: string | null; owner_id: number | null; done: number; created_by: number | null }>();
  if (!results.length) return;
  await db.batch(results.map((e) => db.prepare(
    `INSERT INTO showings (property_id, date, start_time, kind, status, host_id, notes, marketing_event_id, created_by)
     VALUES (?, ?, ?, 'yleisesittely', ?, ?, ?, ?, ?)`,
  ).bind(e.property_id, e.date, e.time, e.done ? "pidetty" : "suunniteltu", e.owner_id, e.notes, e.id, e.created_by)));
}

const SHOWING_SELECT = `
  SELECT s.id, s.property_id, COALESCE(e.date, s.date) AS date, COALESCE(e.time, s.start_time) AS start_time, s.end_time,
         s.kind, s.status, s.host_id, s.visitor_count, s.notes, s.marketing_event_id, s.created_by, s.updated_by,
         s.created_at, s.updated_at, p.title AS property_title
  FROM showings s
  JOIN properties p ON p.id = s.property_id
  LEFT JOIN marketing_events e ON e.id = s.marketing_event_id`;

const ATTENDEE_SELECT = `
  SELECT a.*, ct.name AS contact_name, ct.phone AS contact_phone, ct.email AS contact_email, ct.marketing_ok, l.stage AS lead_stage
  FROM showing_attendees a
  LEFT JOIN contacts ct ON ct.id = a.contact_id
  LEFT JOIN leads l ON l.id = a.lead_id`;

async function withAttendees(db: D1Database, rows: Omit<Showing, "attendees">[]): Promise<Showing[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const { results } = await db.prepare(`${ATTENDEE_SELECT} WHERE a.showing_id IN (${ids.map(() => "?").join(",")}) ORDER BY a.id`)
    .bind(...ids).all<Showing["attendees"][number]>();
  return rows.map((r) => ({ ...r, attendees: results.filter((a) => a.showing_id === r.id) }));
}

async function getShowing(db: D1Database, id: number) {
  const row = await db.prepare(`${SHOWING_SELECT} WHERE s.id = ?`).bind(id).first<Omit<Showing, "attendees">>();
  if (!row) fail(404, "Näyttöä ei löytynyt");
  return (await withAttendees(db, [row!]))[0];
}

const showingLabel = (s: { kind: string; date: string; start_time: string | null }) =>
  `${SHOWING_KIND_LABELS[s.kind as keyof typeof SHOWING_KIND_LABELS]?.toLowerCase() ?? "näyttö"} ${fiDate(s.date)}${s.start_time ? ` klo ${s.start_time}` : ""}`;

sales.get("/showings", async (c) => {
  const db = c.env.DB;
  await adoptCalendarShowings(db);
  const where: string[] = [];
  const args: unknown[] = [];
  const q = c.req.query();
  if (q.property_id) { where.push("s.property_id = ?"); args.push(Number(q.property_id)); }
  if (q.from && isDate(q.from)) { where.push("COALESCE(e.date, s.date) >= ?"); args.push(q.from); }
  if (q.to && isDate(q.to)) { where.push("COALESCE(e.date, s.date) <= ?"); args.push(q.to); }
  if (q.lead_id || q.contact_id) {
    where.push("s.id IN (SELECT showing_id FROM showing_attendees WHERE lead_id = ? OR contact_id = ?)");
    args.push(Number(q.lead_id ?? 0), Number(q.contact_id ?? 0));
  }
  const order = q.order === "asc" ? "ASC" : "DESC";
  const { results } = await db.prepare(
    `${SHOWING_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY date ${order}, start_time ${order} LIMIT 300`,
  ).bind(...args).all<Omit<Showing, "attendees">>();
  return c.json(await withAttendees(db, results));
});

function validateShowing(b: Record<string, unknown>, partial: boolean) {
  const out: Record<string, unknown> = {};
  if (!partial || "date" in b) { if (!isDate(b.date)) fail(400, "Anna näytön päivämäärä"); out.date = b.date; }
  for (const f of ["start_time", "end_time"]) if (f in b) {
    if (b[f] && !isTime(b[f])) fail(400, "Kellonaika muodossa 17.00");
    out[f] = b[f] ? String(b[f]).replace(".", ":").padStart(5, "0") : null;
  }
  if ("kind" in b) { if (!SHOWING_KINDS.includes(b.kind as never)) fail(400, "Tuntematon näyttötyyppi"); out.kind = b.kind; }
  if ("status" in b) { if (!SHOWING_STATUSES.includes(b.status as never)) fail(400, "Tuntematon tila"); out.status = b.status; }
  if ("host_id" in b) out.host_id = b.host_id ? Number(b.host_id) : null;
  if ("visitor_count" in b) out.visitor_count = numOrNull(b.visitor_count, "kävijämäärä");
  if ("notes" in b) out.notes = clip(b.notes, 5000);
  return out;
}

sales.post("/showings", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const propertyId = Number(b.property_id);
  const title = await propertyTitle(db, propertyId);
  const v = validateShowing(b, false);
  const me = c.get("user").id;
  const kind = (v.kind as string) ?? "yleisesittely";
  const host = (v.host_id as number | null | undefined) ?? me;
  const ev = await db.prepare(
    "INSERT INTO marketing_events (property_id, date, time, type, title, notes, owner_id, created_by) VALUES (?, ?, ?, 'esittely', ?, ?, ?, ?) RETURNING id",
  ).bind(propertyId, v.date, v.start_time ?? null, `${SHOWING_KIND_LABELS[kind as keyof typeof SHOWING_KIND_LABELS]}: ${title}`, v.notes ?? null, host, me).first<{ id: number }>();
  const row = await db.prepare(
    `INSERT INTO showings (property_id, date, start_time, end_time, kind, status, host_id, visitor_count, notes, marketing_event_id, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, 'suunniteltu', ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(propertyId, v.date, v.start_time ?? null, v.end_time ?? null, kind, host, v.visitor_count ?? null, v.notes ?? null, ev!.id, me, me).first<{ id: number }>();
  const s = await getShowing(db, row!.id);
  await log(c, "property", propertyId, `lisäsi ${showingLabel(s)}`);
  return c.json(s, 201);
});

sales.patch("/showings/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const before = await getShowing(db, id);
  const v = validateShowing(await body(c), true);
  if (!Object.keys(v).length) return c.json(before);
  const cols = Object.keys(v);
  await db.prepare(`UPDATE showings SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE id = ?`)
    .bind(...cols.map((k) => v[k]), c.get("user").id, now(), id).run();
  if (before.marketing_event_id) {
    const after = { ...before, ...v } as Showing;
    await db.prepare("UPDATE marketing_events SET date = ?, time = ?, owner_id = ?, done = ? WHERE id = ?")
      .bind(after.date, after.start_time, after.host_id, after.status === "pidetty" ? 1 : 0, before.marketing_event_id).run();
    if (after.status === "peruttu") await db.prepare("DELETE FROM marketing_events WHERE id = ?").bind(before.marketing_event_id).run();
  }
  const s = await getShowing(db, id);
  const what: string[] = [];
  if ("status" in v && v.status !== before.status) what.push(v.status === "pidetty" ? "merkitsi pidetyksi" : v.status === "peruttu" ? "perui" : "palautti tulevaksi");
  if (("date" in v && v.date !== before.date) || ("start_time" in v && v.start_time !== before.start_time)) what.push(`siirsi ajalle ${fiDate(s.date)}${s.start_time ? ` klo ${s.start_time}` : ""}`);
  if ("visitor_count" in v && v.visitor_count !== before.visitor_count) what.push(`kirjasi kävijämääräksi ${v.visitor_count ?? "–"}`);
  if ("notes" in v && v.notes !== before.notes) what.push("päivitti muistiinpanot");
  if ("host_id" in v && v.host_id !== before.host_id) what.push("vaihtoi pitäjän");
  if ("kind" in v && v.kind !== before.kind) what.push("vaihtoi tyypin");
  if (what.length) await log(c, "property", s.property_id, `${what.join(", ")}: ${showingLabel(before)}`);
  return c.json(s);
});

sales.delete("/showings/:id", async (c) => {
  const db = c.env.DB;
  const s = await getShowing(db, idParam(c));
  await db.prepare("DELETE FROM showings WHERE id = ?").bind(s.id).run();
  if (s.marketing_event_id) await db.prepare("DELETE FROM marketing_events WHERE id = ?").bind(s.marketing_event_id).run();
  await log(c, "property", s.property_id, `poisti ${showingLabel(s)}`);
  return c.json({ ok: true });
});

sales.post("/showings/:id/attendees", async (c) => {
  const db = c.env.DB;
  const s = await getShowing(db, idParam(c));
  const b = await body(c);
  const interest = (b.interest as string) || "ei_tiedossa";
  if (!INTERESTS.includes(interest as never)) fail(400, "Tuntematon kiinnostus");
  const contactId = await ensureContact(c, b);
  if (s.attendees.some((a) => a.contact_id === contactId)) fail(409, "Henkilö on jo kirjattu tähän näyttöön");
  const leadId = await ensureLead(c, contactId, s.property_id, `Näytöllä ${fiDate(s.date)}`);
  const contact = await db.prepare("SELECT name, email, phone FROM contacts WHERE id = ?").bind(contactId).first<{ name: string | null; email: string | null; phone: string | null }>();
  await db.prepare(
    "INSERT INTO showing_attendees (showing_id, contact_id, lead_id, name, interest, feedback, price_view, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(s.id, contactId, leadId, contact?.name ?? null, interest, clip(b.feedback, 5000), clip(b.price_view, 200), c.get("user").id).run();
  if (s.status === "suunniteltu" && s.date <= today()) {
    await db.prepare("UPDATE showings SET status = 'pidetty', updated_at = ? WHERE id = ?").bind(now(), s.id).run();
    if (s.marketing_event_id) await db.prepare("UPDATE marketing_events SET done = 1 WHERE id = ?").bind(s.marketing_event_id).run();
  }
  await advanceLead(c, leadId, "naytto");
  const who = contact?.name || contact?.email || contact?.phone || "kävijän";
  const fb = interest !== "ei_tiedossa" ? ` (${INTEREST_LABELS[interest as keyof typeof INTEREST_LABELS].toLowerCase()})` : "";
  await log(c, "property", s.property_id, `kirjasi kävijän ${who}${fb}: ${showingLabel(s)}`);
  await log(c, "lead", leadId, `kirjasi käynnin näytössä ${fiDate(s.date)}${fb}`);
  return c.json(await getShowing(db, s.id), 201);
});

sales.patch("/attendees/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const a = await db.prepare("SELECT * FROM showing_attendees WHERE id = ?").bind(id).first<{ showing_id: number; lead_id: number | null; interest: string; feedback: string | null; name: string | null }>();
  if (!a) fail(404, "Kävijää ei löytynyt");
  const b = await body(c);
  const patch: Record<string, unknown> = {};
  if ("interest" in b) { if (!INTERESTS.includes(b.interest as never)) fail(400, "Tuntematon kiinnostus"); patch.interest = b.interest; }
  if ("feedback" in b) patch.feedback = clip(b.feedback, 5000);
  if ("price_view" in b) patch.price_view = clip(b.price_view, 200);
  const cols = Object.keys(patch);
  if (cols.length) {
    await db.prepare(`UPDATE showing_attendees SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).bind(...cols.map((k) => patch[k]), now(), id).run();
    const s = await getShowing(db, a!.showing_id);
    const parts: string[] = [];
    if ("interest" in patch && patch.interest !== a!.interest) parts.push(`kiinnostus: ${INTEREST_LABELS[patch.interest as keyof typeof INTEREST_LABELS].toLowerCase()}`);
    if ("feedback" in patch && patch.feedback !== a!.feedback) parts.push("palaute päivitetty");
    if ("price_view" in patch) parts.push("hinta-arvio päivitetty");
    if (parts.length) {
      await log(c, "property", s.property_id, `päivitti kävijän ${a!.name ?? ""} tiedot (${parts.join(", ")}): ${showingLabel(s)}`);
      if (a!.lead_id) await log(c, "lead", a!.lead_id, `päivitti näytön ${fiDate(s.date)} palautteen (${parts.join(", ")})`);
    }
    return c.json(s);
  }
  return c.json(await getShowing(db, a!.showing_id));
});

sales.delete("/attendees/:id", async (c) => {
  const db = c.env.DB;
  const a = await db.prepare("SELECT * FROM showing_attendees WHERE id = ?").bind(idParam(c)).first<{ id: number; showing_id: number; name: string | null }>();
  if (!a) fail(404, "Kävijää ei löytynyt");
  await db.prepare("DELETE FROM showing_attendees WHERE id = ?").bind(a!.id).run();
  const s = await getShowing(db, a!.showing_id);
  await log(c, "property", s.property_id, `poisti kävijän ${a!.name ?? ""}: ${showingLabel(s)}`);
  return c.json(s);
});

// ---------------------------------------------------------------------------
// Tarjoukset
// ---------------------------------------------------------------------------

const OFFER_SELECT = `
  SELECT o.*, p.title AS property_title, p.price AS property_price, ct.name AS contact_name, ct.phone AS contact_phone, ct.email AS contact_email
  FROM offers o
  JOIN properties p ON p.id = o.property_id
  LEFT JOIN contacts ct ON ct.id = o.contact_id`;

async function getOffer(db: D1Database, id: number) {
  const o = await db.prepare(`${OFFER_SELECT} WHERE o.id = ?`).bind(id).first<Record<string, unknown> & { id: number; property_id: number; lead_id: number | null; contact_id: number | null; amount: number; status: string; contact_name: string | null }>();
  if (!o) fail(404, "Tarjousta ei löytynyt");
  return o!;
}

sales.get("/offers", async (c) => {
  const q = c.req.query();
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.property_id) { where.push("o.property_id = ?"); args.push(Number(q.property_id)); }
  if (q.lead_id || q.contact_id) { where.push("(o.lead_id = ? OR o.contact_id = ?)"); args.push(Number(q.lead_id ?? 0), Number(q.contact_id ?? 0)); }
  if (q.open === "1") where.push("o.status IN ('jatetty','vastatarjous')");
  const { results } = await c.env.DB.prepare(
    `${OFFER_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY o.offer_date DESC, o.id DESC LIMIT 300`,
  ).bind(...args).all();
  return c.json(results);
});

function validateOffer(b: Record<string, unknown>, partial: boolean) {
  const out: Record<string, unknown> = {};
  if (!partial || "amount" in b) {
    const n = numOrNull(b.amount, "tarjoussumma");
    if (!n) fail(400, "Anna tarjouksen summa");
    out.amount = Math.round(n!);
  }
  if (!partial || "offer_date" in b) out.offer_date = isDate(b.offer_date) ? b.offer_date : today();
  if ("valid_until" in b) { if (b.valid_until && !isDate(b.valid_until)) fail(400, "Virheellinen päivämäärä"); out.valid_until = b.valid_until || null; }
  if ("conditions" in b) out.conditions = clip(b.conditions, 3000);
  if ("notes" in b) out.notes = clip(b.notes, 5000);
  if ("status" in b) { if (!OFFER_STATUSES.includes(b.status as never)) fail(400, "Tuntematon tila"); out.status = b.status; }
  if ("counter_amount" in b) { const n = numOrNull(b.counter_amount, "vastatarjous"); out.counter_amount = n == null ? null : Math.round(n); }
  return out;
}

sales.post("/offers", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const propertyId = Number(b.property_id);
  const title = await propertyTitle(db, propertyId);
  const v = validateOffer(b, false);
  let leadId = b.lead_id ? Number(b.lead_id) : null;
  let contactId = b.contact_id ? Number(b.contact_id) : null;
  if (leadId) {
    const l = await db.prepare("SELECT contact_id, property_id FROM leads WHERE id = ?").bind(leadId).first<{ contact_id: number | null; property_id: number | null }>();
    if (!l) fail(404, "Liidiä ei löytynyt");
    contactId = contactId ?? l!.contact_id;
    if (l!.property_id && l!.property_id !== propertyId) leadId = null;
  }
  if (!contactId && (b.name || b.email || b.phone)) contactId = await ensureContact(c, b);
  if (!leadId && contactId) leadId = await ensureLead(c, contactId, propertyId, `Tarjous ${fiDate(String(v.offer_date))}`);
  const me = c.get("user").id;
  const row = await db.prepare(
    `INSERT INTO offers (property_id, lead_id, contact_id, amount, offer_date, valid_until, conditions, notes, status, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'jatetty', ?, ?) RETURNING id`,
  ).bind(propertyId, leadId, contactId, v.amount, v.offer_date, v.valid_until ?? null, v.conditions ?? null, v.notes ?? null, me, me).first<{ id: number }>();
  const o = await getOffer(db, row!.id);
  await advanceLead(c, leadId, "tarjous");
  await log(c, "property", propertyId, `kirjasi tarjouksen ${fiEur(o.amount)}${o.contact_name ? ` (${o.contact_name})` : ""}`);
  if (leadId) await log(c, "lead", leadId, `kirjasi tarjouksen ${fiEur(o.amount)} kohteeseen ${title}`);
  return c.json(o, 201);
});

sales.patch("/offers/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const before = await getOffer(db, id);
  const v = validateOffer(await body(c), true);
  const cols = Object.keys(v);
  if (!cols.length) return c.json({ offer: before, deal: null });
  await db.prepare(`UPDATE offers SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE id = ?`)
    .bind(...cols.map((k) => v[k]), c.get("user").id, now(), id).run();
  const o = await getOffer(db, id);
  let deal: Deal | null = null;
  const parts: string[] = [];
  if ("status" in v && v.status !== before.status) {
    parts.push(`tila: ${OFFER_STATUS_LABELS[v.status as keyof typeof OFFER_STATUS_LABELS].toLowerCase()}`);
    if (v.status === "hyvaksytty") {
      // Hyväksytty tarjous → sovittu kauppa (jos ei vielä ole)
      const existing = await db.prepare("SELECT id FROM deals WHERE offer_id = ? AND status != 'peruttu'").bind(id).first<{ id: number }>();
      deal = existing ? await getDeal(db, existing.id) : await createDeal(c, {
        property_id: o.property_id, lead_id: o.lead_id, buyer_contact_id: o.contact_id, offer_id: id, status: "sovittu",
        debt_free_price: o.counter_amount ?? o.amount, probability: 90,
      });
    }
  }
  if ("amount" in v && v.amount !== before.amount) parts.push(`summa ${fiEur(Number(v.amount))}`);
  if ("counter_amount" in v && v.counter_amount !== before.counter_amount && v.counter_amount != null) parts.push(`vastatarjous ${fiEur(Number(v.counter_amount))}`);
  if ("conditions" in v || "notes" in v || "valid_until" in v) parts.push("tiedot päivitetty");
  const desc = `päivitti tarjousta ${fiEur(before.amount)}${before.contact_name ? ` (${before.contact_name})` : ""}: ${parts.join(", ")}`;
  await log(c, "property", o.property_id, desc);
  if (o.lead_id) await log(c, "lead", o.lead_id, desc);
  return c.json({ offer: o, deal });
});

sales.delete("/offers/:id", async (c) => {
  const db = c.env.DB;
  const o = await getOffer(db, idParam(c));
  await db.prepare("DELETE FROM offers WHERE id = ?").bind(o.id).run();
  await log(c, "property", o.property_id, `poisti tarjouksen ${fiEur(o.amount)}${o.contact_name ? ` (${o.contact_name})` : ""}`);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Kaupat
// ---------------------------------------------------------------------------

const DEAL_SELECT = `
  SELECT d.*, COALESCE(p.title, d.title, d.address) AS property_title, p.status AS property_status, ct.name AS buyer_name,
         k.title AS contract_title, k.status AS contract_status
  FROM deals d
  LEFT JOIN properties p ON p.id = d.property_id
  LEFT JOIN contacts ct ON ct.id = d.buyer_contact_id
  LEFT JOIN contracts k ON k.id = d.contract_id`;

const daysBetween = (a: string | null, b: string | null) =>
  a && b ? Math.max(0, Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86400000)) : null;
const withDays = (d: Deal): Deal => ({ ...d, days_on_market: daysBetween(d.listed_date, d.closing_date ?? (d.status === "toteutunut" ? null : today())) });

const parseTags = (v: unknown): string[] => { try { return cleanTags(JSON.parse(String(v ?? "[]"))); } catch { return []; } };

/** Ostajat kaupoittain (järjestyksessä). */
async function buyersByDeal(db: D1Database, dealIds: number[]): Promise<Map<number, DealBuyer[]>> {
  const out = new Map<number, DealBuyer[]>();
  for (let i = 0; i < dealIds.length; i += 90) {
    const ids = dealIds.slice(i, i + 90);
    if (!ids.length) continue;
    const { results } = await db.prepare(
      `SELECT db.deal_id, ct.id, ct.name, ct.email, ct.phone, ct.marketing_ok FROM deal_buyers db JOIN contacts ct ON ct.id = db.contact_id
       WHERE db.deal_id IN (${ids.map(() => "?").join(",")}) ORDER BY db.position, ct.id`,
    ).bind(...ids).all<DealBuyer & { deal_id: number }>();
    for (const { deal_id, ...b } of results) out.set(deal_id, [...(out.get(deal_id) ?? []), b]);
  }
  return out;
}

async function hydrateDeals(db: D1Database, rows: (Omit<Deal, "tags" | "buyers"> & { tags: unknown })[]): Promise<Deal[]> {
  const buyers = await buyersByDeal(db, rows.map((r) => r.id));
  return rows.map((r) => withDays({ ...r, tags: parseTags(r.tags), buyers: buyers.get(r.id) ?? [] } as Deal));
}

async function getDeal(db: D1Database, id: number): Promise<Deal> {
  const d = await db.prepare(`${DEAL_SELECT} WHERE d.id = ?`).bind(id).first<Omit<Deal, "tags" | "buyers"> & { tags: unknown }>();
  if (!d) fail(404, "Kauppaa ei löytynyt");
  return (await hydrateDeals(db, [d!]))[0];
}

/** Kaupan ostajat syötteestä: buyers-lista ({contact_id} tai {name, email, phone, marketing_ok}) tai vanhat buyer_*-kentät.
 *  Henkilö löytyy sähköpostilla tai puhelinnumerolla, muuten se luodaan. Palauttaa null, jos ostajia ei annettu. */
async function resolveBuyers(c: C, input: Record<string, unknown>): Promise<number[] | null> {
  let list: Record<string, unknown>[] | null = null;
  if (Array.isArray(input.buyers)) list = (input.buyers as unknown[]).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  else if (input.buyer_contact_id) list = [{ contact_id: input.buyer_contact_id }];
  else if (input.buyer_name || input.buyer_email || input.buyer_phone)
    list = [{ name: input.buyer_name, email: input.buyer_email, phone: input.buyer_phone, marketing_ok: input.buyer_marketing_ok }];
  if (!list) return null;
  const ids: number[] = [];
  for (const b of list.slice(0, 6)) {
    const cid = b.contact_id ?? b.id;
    if (!cid && !b.name && !b.email && !b.phone) continue;
    const id = await ensureContact(c, cid ? { contact_id: cid } : { name: b.name, email: b.email, phone: b.phone, marketing_ok: b.marketing_ok }, "kauppa");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Tallentaa kaupan ostajat ja pitää deals.buyer_contact_id:n ensimmäisenä ostajana. Palauttaa lisätyt henkilöt. */
async function setDealBuyers(db: D1Database, dealId: number, ids: number[]): Promise<number[]> {
  const { results } = await db.prepare("SELECT contact_id FROM deal_buyers WHERE deal_id = ?").bind(dealId).all<{ contact_id: number }>();
  const before = new Set(results.map((r) => r.contact_id));
  await db.batch([
    db.prepare("DELETE FROM deal_buyers WHERE deal_id = ?").bind(dealId),
    ...ids.map((id, i) => db.prepare("INSERT INTO deal_buyers (deal_id, contact_id, position) VALUES (?, ?, ?)").bind(dealId, id, i)),
    db.prepare("UPDATE deals SET buyer_contact_id = ? WHERE id = ?").bind(ids[0] ?? null, dealId),
  ]);
  return ids.filter((id) => !before.has(id));
}

const tagText = (tags: string[]) => (tags.length ? ` (${tags.join(", ").toLowerCase()})` : "");

/** Kirjaa ostajien sivuille ja vie ostajat tägeineen ActiveCampaigniin, kun kauppa on sovittu tai toteutunut. */
async function announceBuyers(c: C, d: Deal, contactIds: number[], verb: string) {
  for (const id of contactIds) {
    if (d.lead_id && id === (await leadContact(c.env.DB, d.lead_id))) continue; // liidin henkilö näkee kaupan liidin kautta
    await log(c, "contact", id, `${verb}${d.property_title ? `: ${d.property_title}` : ""}${tagText(d.tags)}`);
  }
  if ((d.status === "toteutunut" || d.status === "sovittu") && d.buyers.length) {
    const ids = d.buyers.map((b) => b.id);
    background(c, () => onDealBuyers(hookEnv(c), ids, d.tags));
  }
}
async function leadContact(db: D1Database, leadId: number): Promise<number | null> {
  return (await db.prepare("SELECT contact_id FROM leads WHERE id = ?").bind(leadId).first<{ contact_id: number | null }>())?.contact_id ?? null;
}

/** Markkinoille tulon päivä: markkinointisuunnitelman julkaisupäivä, ensimmäinen "markkinoinnissa"-tila tai luontipäivä. */
async function listedDate(db: D1Database, propertyId: number): Promise<string | null> {
  const plan = await db.prepare("SELECT publish_date FROM property_marketing WHERE property_id = ?").bind(propertyId).first<{ publish_date: string | null }>();
  if (plan?.publish_date && plan.publish_date <= today()) return plan.publish_date;
  const log = await db.prepare(
    `SELECT MIN(created_at) AS at FROM activity_log WHERE entity_type = 'property' AND entity_id = ? AND action = 'updated'
       AND json_extract(changes, '$.status[1]') = 'markkinoinnissa'`,
  ).bind(propertyId).first<{ at: string | null }>().catch(() => null);
  if (log?.at) return log.at.slice(0, 10);
  const p = await db.prepare("SELECT created_at FROM properties WHERE id = ?").bind(propertyId).first<{ created_at: string }>();
  return p?.created_at.slice(0, 10) ?? null;
}

async function defaultCommissionPct(db: D1Database): Promise<number> {
  const r = await db.prepare("SELECT value FROM integration_state WHERE key = 'sales.default_commission_pct'").first<{ value: string }>();
  const n = Number(r?.value);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

const DEAL_FIELDS = [
  "property_id", "lead_id", "buyer_contact_id", "offer_id", "contract_id", "status", "price", "debt_free_price", "listing_price",
  "listed_date", "closing_date", "expected_date", "probability", "commission_eur", "commission_pct", "owner_id", "notes",
  "title", "address", "postal_code", "city", "district", "property_type", "room_count", "size_m2", "source", "tags",
] as const;
/** Kohteen tiedot, jotka kopioidaan kaupalle (ostajien aikajanaa ja vanhoja kauppoja varten). */
const SNAPSHOT_FIELDS = ["title", "address", "postal_code", "city", "district", "property_type", "room_count", "size_m2"] as const;

function validateDeal(b: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of DEAL_FIELDS) if (f in b) out[f] = b[f] === "" ? null : b[f];
  if ("status" in out && !DEAL_STATUSES.includes(out.status as never)) fail(400, "Tuntematon tila");
  for (const f of ["listed_date", "closing_date", "expected_date"]) if (out[f] != null && !isDate(out[f])) fail(400, "Virheellinen päivämäärä");
  for (const f of ["price", "debt_free_price", "listing_price"]) if (f in out) { const n = numOrNull(out[f], "hinta"); out[f] = n == null ? null : Math.round(n); }
  for (const f of ["commission_eur", "commission_pct"]) if (f in out) out[f] = numOrNull(out[f], "palkkio");
  if (out.commission_pct != null && Number(out.commission_pct) > 30) fail(400, "Palkkioprosentti on liian suuri");
  if ("probability" in out) { const n = Math.round(Number(out.probability)); if (!(n >= 0 && n <= 100)) fail(400, "Todennäköisyys 0–100 %"); out.probability = n; }
  for (const f of ["property_id", "lead_id", "buyer_contact_id", "offer_id", "contract_id", "owner_id"]) if (f in out && out[f] != null) out[f] = Number(out[f]);
  if ("notes" in out) out.notes = clip(out.notes, 5000);
  for (const f of ["title", "address", "city", "district", "property_type"]) if (f in out) out[f] = clip(out[f], 200);
  for (const f of ["postal_code", "room_count"]) if (f in out) out[f] = clip(out[f], 20);
  if ("size_m2" in out) out.size_m2 = numOrNull(out.size_m2, "pinta-ala");
  if ("source" in out) out.source = out.source === "tuonti" ? "tuonti" : "crm";
  if ("tags" in out) { const t = cleanTags(out.tags); out.tags = t.length ? JSON.stringify(t) : null; }
  return out;
}

async function createDeal(c: C, input: Record<string, unknown>, opts: { quiet?: boolean; allowNoDate?: boolean } = {}): Promise<Deal> {
  const db = c.env.DB;
  const v = validateDeal(input);
  const me = c.get("user").id;
  let buyerIds = await resolveBuyers(c, input);
  if (buyerIds?.length) v.buyer_contact_id = buyerIds[0];
  if (v.property_id) {
    const p = await db.prepare(`SELECT price, owner_id, ${SNAPSHOT_FIELDS.join(", ")}, rooms FROM properties WHERE id = ?`).bind(v.property_id)
      .first<Record<string, unknown> & { price: number | null; owner_id: number | null; title: string; rooms: string | null }>();
    if (!p) fail(404, "Kohdetta ei löytynyt");
    for (const f of SNAPSHOT_FIELDS) if (v[f] == null && p![f] != null) v[f] = p![f];
    if (v.room_count == null) { const n = propertyRooms({ room_count: null, rooms: p!.rooms }); if (n) v.room_count = String(n); }
    if (!("listing_price" in v)) v.listing_price = p!.price;
    if (!("listed_date" in v)) v.listed_date = await listedDate(db, Number(v.property_id));
    if (!("owner_id" in v)) v.owner_id = p!.owner_id ?? me;
  }
  if (v.lead_id && !v.buyer_contact_id) {
    const l = await db.prepare("SELECT contact_id FROM leads WHERE id = ?").bind(v.lead_id).first<{ contact_id: number | null }>();
    v.buyer_contact_id = l?.contact_id ?? null;
  }
  if (!buyerIds?.length && v.buyer_contact_id) buyerIds = [Number(v.buyer_contact_id)];
  if (!v.status) v.status = "ennuste";
  // Vanhoille kaupoille päivä voi puuttua (täydennetään myöhemmin), muuten toteutunut kauppa saa tämän päivän.
  if (v.status === "toteutunut" && !v.closing_date && !opts.allowNoDate) v.closing_date = today();
  if (!("commission_eur" in v) && !("commission_pct" in v)) v.commission_pct = await defaultCommissionPct(db);
  const cols = Object.keys(v);
  const row = await db.prepare(
    `INSERT INTO deals (${[...cols, "created_by", "updated_by"].join(", ")}) VALUES (${[...cols, 1, 2].map(() => "?").join(", ")}) RETURNING id`,
  ).bind(...cols.map((k) => v[k]), me, me).first<{ id: number }>();
  if (buyerIds?.length) await setDealBuyers(db, row!.id, buyerIds);
  const d = await getDeal(db, row!.id);
  const desc = `kirjasi kaupan (${DEAL_STATUS_LABELS[d.status].toLowerCase()})${d.debt_free_price ?? d.price ? ` ${fiEur(d.debt_free_price ?? d.price)}` : ""}`;
  if (d.property_id && !opts.quiet) await log(c, "property", d.property_id, `${desc}${tagText(d.tags)}`);
  if (d.lead_id && !opts.quiet) await log(c, "lead", d.lead_id, `${desc}${d.property_title ? ` kohteeseen ${d.property_title}` : ""}${tagText(d.tags)}`);
  if (!opts.quiet) await announceBuyers(c, d, d.buyers.map((b) => b.id), desc);
  else if ((d.status === "toteutunut" || d.status === "sovittu") && d.buyers.length) {
    const ids = d.buyers.map((b) => b.id);
    background(c, () => onDealBuyers(hookEnv(c), ids, d.tags));
  }
  if (d.status === "toteutunut") await advanceLead(c, d.lead_id, "kauppa");
  return d;
}

sales.get("/deals", async (c) => {
  const q = c.req.query();
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.property_id) { where.push("d.property_id = ?"); args.push(Number(q.property_id)); }
  if (q.lead_id || q.contact_id) {
    where.push("(d.lead_id = ? OR d.buyer_contact_id = ? OR d.id IN (SELECT deal_id FROM deal_buyers WHERE contact_id = ?))");
    args.push(Number(q.lead_id ?? 0), Number(q.contact_id ?? 0), Number(q.contact_id ?? 0));
  }
  if (q.status && DEAL_STATUSES.includes(q.status as never)) { where.push("d.status = ?"); args.push(q.status); }
  const { results } = await c.env.DB.prepare(
    `${DEAL_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY CASE d.status WHEN 'sovittu' THEN 0 WHEN 'ennuste' THEN 1 WHEN 'toteutunut' THEN 2 ELSE 3 END,
              COALESCE(d.closing_date, d.expected_date) DESC, d.id DESC LIMIT 500`,
  ).bind(...args).all<Omit<Deal, "tags" | "buyers"> & { tags: unknown }>();
  return c.json(await hydrateDeals(c.env.DB, results));
});

sales.post("/deals", async (c) => c.json(await createDeal(c, await body(c)), 201));

sales.patch("/deals/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const before = await getDeal(db, id);
  const input = await body(c);
  const v = validateDeal(input);
  delete v.buyer_contact_id; // ostajat muutetaan buyers-listalla
  if (v.status === "toteutunut" && before.status !== "toteutunut" && !("closing_date" in v) && !before.closing_date) v.closing_date = today();
  const buyerIds = await resolveBuyers(c, input);
  const cols = Object.keys(v);
  if (!cols.length && !buyerIds) return c.json(before);
  if (cols.length) await db.prepare(`UPDATE deals SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE id = ?`)
    .bind(...cols.map((k) => v[k]), c.get("user").id, now(), id).run();
  const added = buyerIds ? await setDealBuyers(db, id, buyerIds) : [];
  const d = await getDeal(db, id);
  const removed = before.buyers.filter((b) => !d.buyers.some((x) => x.id === b.id));
  const parts: string[] = [];
  if (d.status !== before.status) parts.push(`tila ${DEAL_STATUS_LABELS[d.status].toLowerCase()}`);
  if (d.price !== before.price) parts.push(`kauppahinta ${fiEur(d.price) || "–"}`);
  if (d.debt_free_price !== before.debt_free_price) parts.push(`velaton hinta ${fiEur(d.debt_free_price) || "–"}`);
  if (d.closing_date !== before.closing_date) parts.push(`kauppapäivä ${fiDate(d.closing_date) || "–"}`);
  if (d.commission_eur !== before.commission_eur || d.commission_pct !== before.commission_pct) parts.push(`palkkio ${fiEur(dealCommission(d)) || "–"}`);
  if (d.expected_date !== before.expected_date || d.probability !== before.probability) parts.push("ennuste päivitetty");
  if (d.contract_id !== before.contract_id) parts.push(d.contract_id ? `kauppakirja ${d.contract_title ?? ""}` : "kauppakirja irrotettu");
  const tagsChanged = d.tags.join("|") !== before.tags.join("|");
  if (tagsChanged) parts.push(d.tags.length ? `käyttötarkoitus ${d.tags.join(", ").toLowerCase()}` : "tägit poistettu");
  if (added.length || removed.length) parts.push(`ostajat ${d.buyers.map((b) => b.name || b.email || b.phone).join(", ") || "–"}`);
  if (!parts.length) parts.push("tiedot päivitetty");
  const desc = `päivitti kauppaa: ${parts.join(", ")}`;
  if (d.property_id) await log(c, "property", d.property_id, desc);
  if (d.lead_id) await log(c, "lead", d.lead_id, desc);
  for (const b of removed) await log(c, "contact", b.id, `poisti henkilön kaupan ostajista${d.property_title ? `: ${d.property_title}` : ""}`);
  const statusUp = (d.status === "toteutunut" || d.status === "sovittu") && d.status !== before.status;
  // Uudet ostajat saavat kaupan omalle sivulleen; tilan tai tägien muutos viedään kaikille ostajille ActiveCampaigniin.
  if (added.length) await announceBuyers(c, d, added, `lisäsi henkilön kaupan ostajaksi (${DEAL_STATUS_LABELS[d.status].toLowerCase()})`);
  else if ((statusUp || tagsChanged) && (d.status === "toteutunut" || d.status === "sovittu") && d.buyers.length) {
    const ids = d.buyers.map((b) => b.id);
    background(c, () => onDealBuyers(hookEnv(c), ids, d.tags));
  }
  if (d.status === "toteutunut" && before.status !== "toteutunut") await advanceLead(c, d.lead_id, "kauppa");
  return c.json(d);
});

sales.delete("/deals/:id", async (c) => {
  const db = c.env.DB;
  const d = await getDeal(db, idParam(c));
  const me = c.get("user");
  if (!canManage(me) && d.created_by !== me.id) fail(403, "Vain kaupan kirjaaja tai johto voi poistaa kaupan");
  await db.prepare("DELETE FROM deals WHERE id = ?").bind(d.id).run();
  if (d.property_id) await log(c, "property", d.property_id, `poisti kaupan (${DEAL_STATUS_LABELS[d.status].toLowerCase()})`);
  return c.json({ ok: true });
});

/** Kauppakirjan tiedot kaupan pohjaksi: hinnat, kauppapäivä, ostaja ja kohde. */
sales.get("/contract-prefill/:id", async (c) => {
  const db = c.env.DB;
  const k = await db.prepare("SELECT id, title, status, property_id, data, signed_at FROM contracts WHERE id = ?").bind(idParam(c))
    .first<{ id: number; title: string; status: string; property_id: number | null; data: string; signed_at: string | null }>();
  if (!k) fail(404, "Kauppakirjaa ei löytynyt");
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(k!.data || "{}"); } catch { /* tyhjä */ }
  const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/[^\d,.-]/g, "").replace(",", ".")); return Number.isFinite(n) && n > 0 ? Math.round(n) : null; };
  const velaton = num(data.velaton_hinta);
  const velka = num(data.velkaosuus) ?? 0;
  const hinta = num(data.kauppahinta) ?? (velaton != null ? velaton - velka : null);
  const buyers = Array.isArray(data.ostajat) ? (data.ostajat as { nimi?: string; email?: string; puhelin?: string }[]) : [];
  let buyerContactId: number | null = null;
  // Kauppakirjan ostajat: CRM:ssä jo olevat henkilöt tunnistetaan sähköpostilla tai puhelimella, muut ehdotetaan uusiksi.
  const buyerList: { contact_id: number | null; name: string | null; email: string | null; phone: string | null }[] = [];
  for (const b of buyers) {
    const email = b.email?.trim().toLowerCase() || null;
    const phone = b.puhelin ? normalizePhone(b.puhelin) : null;
    const name = b.nimi?.trim() || null;
    if (!email && !phone && !name) continue;
    const ct = email || phone
      ? await db.prepare("SELECT id FROM contacts WHERE (email = ?1 AND ?1 IS NOT NULL) OR (phone = ?2 AND ?2 IS NOT NULL) LIMIT 1").bind(email, phone).first<{ id: number }>()
      : null;
    if (ct && !buyerContactId) buyerContactId = ct.id;
    buyerList.push({ contact_id: ct?.id ?? null, name, email, phone: phone ?? b.puhelin?.trim() ?? null });
  }
  let leadId: number | null = null;
  if (buyerContactId && k!.property_id) {
    const l = await db.prepare("SELECT id FROM leads WHERE contact_id = ? AND property_id = ? ORDER BY updated_at DESC LIMIT 1").bind(buyerContactId, k!.property_id).first<{ id: number }>();
    leadId = l?.id ?? null;
  }
  const closing = isDate(data.kauppapaiva) ? String(data.kauppapaiva) : k!.signed_at?.slice(0, 10) ?? null;
  return c.json({
    contract_id: k!.id, contract_title: k!.title, contract_status: k!.status, property_id: k!.property_id,
    price: hinta, debt_free_price: velaton ?? hinta, closing_date: closing,
    buyer_names: buyers.map((b) => b.nimi).filter(Boolean), buyer_contact_id: buyerContactId, lead_id: leadId, buyers: buyerList,
  });
});

/** Käytössä olevat kauppojen tägit ehdotuksiksi (valmiit käyttötarkoitukset ensin). */
sales.get("/deal-tags", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT tags FROM deals WHERE tags IS NOT NULL").all<{ tags: string }>();
  const n = new Map<string, number>();
  for (const r of results) for (const t of parseTags(r.tags)) n.set(t, (n.get(t) ?? 0) + 1);
  return c.json([...n.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, n: count })));
});

sales.get("/settings", async (c) => c.json({ default_commission_pct: await defaultCommissionPct(c.env.DB), can_manage: canManage(c.get("user")) }));

sales.patch("/settings", async (c) => {
  if (!canManage(c.get("user"))) fail(403, "Vain johto tai ylläpitäjä voi muuttaa oletuspalkkiota");
  const b = await body(c);
  const pct = Number(String(b.default_commission_pct ?? "").replace(",", "."));
  if (!(pct > 0 && pct <= 30)) fail(400, "Anna palkkio prosentteina, esim. 3,5");
  const before = await defaultCommissionPct(c.env.DB);
  await c.env.DB.prepare(
    "INSERT INTO integration_state (key, value, updated_at) VALUES ('sales.default_commission_pct', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).bind(String(pct), now()).run();
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'user', ?, 'marketing', ?)")
    .bind(c.get("user").id, c.get("user").id, JSON.stringify({ kuvaus: [null, `muutti oletuspalkkioksi ${pct} % (oli ${before} %)`] })).run();
  return c.json({ default_commission_pct: pct, can_manage: true });
});

// --- Tulos ja ennuste -------------------------------------------------------

const monthKey = (iso: string) => iso.slice(0, 7);
function addMonths(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
const addDays = (iso: string, n: number) => new Date(Date.parse(iso.slice(0, 10)) + n * 86400000).toISOString().slice(0, 10);

sales.get("/summary", async (c) => {
  const db = c.env.DB;
  const year = Number(c.req.query("year")) || new Date().getUTCFullYear();
  const pct = await defaultCommissionPct(db);
  const { results: deals } = await db.prepare(`${DEAL_SELECT} WHERE d.status != 'peruttu'`).all<Deal>();
  const commissionOf = (d: Deal, fallbackPrice?: number | null) =>
    dealCommission(d) ?? (((d.debt_free_price ?? d.price ?? fallbackPrice) ?? 0) * pct) / 100;

  const closed = deals.filter((d) => d.status === "toteutunut" && d.closing_date);
  const todayIso = today();
  const sameDayLastYear = `${year - 1}${todayIso.slice(4)}`;
  const inYear = closed.filter((d) => d.closing_date!.startsWith(String(year)));
  const prev = closed.filter((d) => d.closing_date!.startsWith(String(year - 1)) && (year !== Number(todayIso.slice(0, 4)) || d.closing_date! <= sameDayLastYear));
  const sum = (arr: Deal[], f: (d: Deal) => number) => arr.reduce((s, d) => s + f(d), 0);
  const days = inYear.map((d) => daysBetween(d.listed_date, d.closing_date)).filter((n): n is number => n != null);
  const ratios = inYear.filter((d) => d.listing_price && (d.debt_free_price ?? d.price)).map((d) => (d.debt_free_price ?? d.price)! / d.listing_price!);

  const months: SalesSummary["months"] = Array.from({ length: 12 }, (_, i) => {
    const m = `${year}-${String(i + 1).padStart(2, "0")}`;
    const ds = inYear.filter((d) => monthKey(d.closing_date!) === m);
    return { month: m, deals: ds.length, volume: sum(ds, (d) => d.debt_free_price ?? d.price ?? 0), commission: sum(ds, (d) => commissionOf(d)) };
  });

  const ownerIds = [...new Set(inYear.map((d) => d.owner_id))];
  const owners = ownerIds.map((o) => {
    const ds = inYear.filter((d) => d.owner_id === o);
    const dd = ds.map((d) => daysBetween(d.listed_date, d.closing_date)).filter((n): n is number => n != null);
    return { owner_id: o, deals: ds.length, volume: sum(ds, (d) => d.debt_free_price ?? d.price ?? 0), commission: sum(ds, (d) => commissionOf(d)), avg_days: dd.length ? Math.round(dd.reduce((a, b) => a + b, 0) / dd.length) : null };
  }).sort((a, b) => b.commission - a.commission);

  // Ennuste: kirjatut ennusteet ja sovitut kaupat + arvio kohteista, joilla ei ole kauppaa
  const avgDays = days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : 60;
  const thisMonth = monthKey(todayIso);
  const horizon = Array.from({ length: 6 }, (_, i) => addMonths(thisMonth, i));
  const forecast: ForecastRow[] = horizon.map((m) => ({ month: m, deals: 0, commission: 0, weighted: 0, items: [] }));
  const put = (date: string, item: ForecastRow["items"][number]) => {
    const m = monthKey(date < todayIso ? todayIso : date);
    const row = forecast.find((r) => r.month === m);
    if (!row) return;
    row.deals++;
    row.commission += item.commission;
    row.weighted += (item.commission * item.probability) / 100;
    row.items.push(item);
  };
  const open = deals.filter((d) => d.status === "ennuste" || d.status === "sovittu");
  for (const d of open) {
    const prob = d.status === "sovittu" ? Math.max(d.probability, 80) : d.probability;
    put(d.expected_date ?? d.closing_date ?? addDays(todayIso, 30), {
      kind: "deal", id: d.id, title: d.property_title ?? `Kauppa #${d.id}`, commission: Math.round(commissionOf(d)), probability: prob, status: d.status,
    });
  }
  const withDeal = new Set(deals.filter((d) => d.property_id && d.status !== "peruttu").map((d) => d.property_id));
  const { results: props } = await db.prepare(
    `SELECT p.id, p.title, p.status, p.price, p.sale_price, pm.publish_date FROM properties p
     LEFT JOIN property_marketing pm ON pm.property_id = p.id WHERE p.status IN ('markkinoinnissa','varattu','tuleva')`,
  ).all<{ id: number; title: string; status: string; price: number | null; sale_price: number | null; publish_date: string | null }>();
  for (const p of props) {
    if (withDeal.has(p.id)) continue;
    const price = p.price ?? p.sale_price;
    if (!price) continue;
    const commission = Math.round((price * pct) / 100);
    if (p.status === "varattu") put(addDays(todayIso, 21), { kind: "property", id: p.id, title: p.title, commission, probability: 70, status: "varattu" });
    else if (p.status === "markkinoinnissa") {
      const start = p.publish_date && p.publish_date <= todayIso ? p.publish_date : todayIso;
      const exp = addDays(start, avgDays);
      put(exp < todayIso ? addDays(todayIso, 30) : exp, { kind: "property", id: p.id, title: p.title, commission, probability: 40, status: "markkinoinnissa" });
    } else if (p.publish_date) {
      put(addDays(p.publish_date, avgDays), { kind: "property", id: p.id, title: p.title, commission, probability: 20, status: "tuleva" });
    }
  }
  for (const r of forecast) { r.commission = Math.round(r.commission); r.weighted = Math.round(r.weighted); }

  // Putki
  const offerRow = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(counter_amount, amount)), 0) AS v FROM offers WHERE status IN ('jatetty','vastatarjous')").first<{ n: number; v: number }>();
  const showRow = await db.prepare("SELECT COUNT(*) AS n FROM showings WHERE status = 'suunniteltu' AND date >= ?").bind(todayIso).first<{ n: number }>();
  const agreed = deals.filter((d) => d.status === "sovittu");

  // Kirjaamatta: myydyt kohteet ja allekirjoitetut kauppakirjat ilman toteutunutta kauppaa
  const closedProps = new Set(closed.map((d) => d.property_id));
  const linkedContracts = new Set(deals.map((d) => d.contract_id).filter(Boolean));
  const { results: sold } = await db.prepare("SELECT id, title FROM properties WHERE status = 'myyty' ORDER BY updated_at DESC LIMIT 50").all<{ id: number; title: string }>();
  const { results: signed } = await db.prepare(
    "SELECT k.id, k.property_id, COALESCE(p.title, k.title) AS title FROM contracts k LEFT JOIN properties p ON p.id = k.property_id WHERE k.status = 'allekirjoitettu' ORDER BY k.updated_at DESC LIMIT 50",
  ).all<{ id: number; property_id: number | null; title: string }>();
  const unrecorded: SalesSummary["unrecorded"] = [];
  for (const k of signed) if (!linkedContracts.has(k.id) && !(k.property_id && closedProps.has(k.property_id)))
    unrecorded.push({ property_id: k.property_id ?? 0, title: k.title, reason: "Kauppakirja on allekirjoitettu, mutta kauppaa ei ole kirjattu", contract_id: k.id });
  for (const p of sold) if (!closedProps.has(p.id) && !unrecorded.some((u) => u.property_id === p.id))
    unrecorded.push({ property_id: p.id, title: p.title, reason: "Kohde on merkitty myydyksi, mutta kaupan tietoja ei ole kirjattu" });

  const summary: SalesSummary = {
    year,
    default_commission_pct: pct,
    ytd: {
      deals: inYear.length,
      volume: sum(inYear, (d) => d.debt_free_price ?? d.price ?? 0),
      commission: Math.round(sum(inYear, (d) => commissionOf(d))),
      avg_days: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null,
      avg_price_ratio: ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : null,
    },
    prev_ytd: { deals: prev.length, volume: sum(prev, (d) => d.debt_free_price ?? d.price ?? 0), commission: Math.round(sum(prev, (d) => commissionOf(d))) },
    months,
    owners,
    forecast,
    pipeline: {
      open_offers: offerRow?.n ?? 0, open_offer_value: offerRow?.v ?? 0, upcoming_showings: showRow?.n ?? 0,
      agreed: agreed.length, agreed_commission: Math.round(sum(agreed, (d) => commissionOf(d))),
    },
    unrecorded,
  };
  return c.json(summary);
});

// ---------------------------------------------------------------------------
// Ostajien aikajana: kuka osti mitä ja milloin, vapaasti rajattavissa
// ---------------------------------------------------------------------------

const normTxt = (x: string) => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

sales.get("/buyers", async (c) => {
  const db = c.env.DB;
  const q = c.req.query();
  const { results } = await db.prepare(
    `SELECT d.id, d.property_id, d.lead_id, d.closing_date, d.price, d.debt_free_price, d.listing_price, d.listed_date, d.owner_id, d.source,
            d.commission_eur, d.commission_pct, d.tags,
            COALESCE(d.title, p.title) AS title, COALESCE(d.address, p.address) AS address, COALESCE(d.postal_code, p.postal_code) AS postal_code,
            COALESCE(d.city, p.city) AS city, COALESCE(d.district, p.district) AS district, COALESCE(d.property_type, p.property_type) AS property_type,
            COALESCE(d.room_count, p.room_count) AS room_count, p.rooms AS rooms, COALESCE(d.size_m2, p.size_m2) AS size_m2
     FROM deals d
     LEFT JOIN properties p ON p.id = d.property_id
     WHERE d.status = 'toteutunut'
     ORDER BY d.closing_date IS NULL DESC, d.closing_date DESC, d.id DESC`,
  ).all<Omit<BuyerRow, "rooms_n" | "price_eff" | "price_m2" | "days_on_market" | "buyer_purchases" | "buyers" | "tags" | "buyer_id" | "buyer_name" | "buyer_email" | "buyer_phone" | "buyer_marketing_ok">
    & { price: number | null; debt_free_price: number | null; rooms: string | null; listed_date: string | null; tags: string | null }>();
  const { results: links } = await db.prepare(
    `SELECT db.deal_id, ct.id, ct.name, ct.email, ct.phone, ct.marketing_ok
     FROM deal_buyers db JOIN contacts ct ON ct.id = db.contact_id JOIN deals d ON d.id = db.deal_id
     WHERE d.status = 'toteutunut' ORDER BY db.deal_id, db.position`,
  ).all<DealBuyer & { deal_id: number }>();
  const byDeal = new Map<number, DealBuyer[]>();
  const purchases = new Map<number, number>();
  for (const { deal_id, ...b } of links) {
    byDeal.set(deal_id, [...(byDeal.get(deal_id) ?? []), b]);
    purchases.set(b.id, (purchases.get(b.id) ?? 0) + 1);
  }

  const list = (v?: string) => (v ?? "").split(",").map((x) => normTxt(x)).filter(Boolean);
  const num = (v?: string) => { if (!v) return null; const n = Number(v.replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
  const types = list(q.types);
  const areas = list(q.areas);
  const tagFilter = list(q.tags);
  const text = normTxt(q.q ?? "");
  const [rmin, rmax, pmin, pmax, smin, smax] = [q.rooms_min, q.rooms_max, q.price_min, q.price_max, q.size_min, q.size_max].map(num);

  const all = results.map((r): BuyerRow => {
    const rooms = propertyRooms({ room_count: r.room_count, rooms: r.rooms });
    const price = r.debt_free_price ?? r.price;
    const buyers = (byDeal.get(r.id) ?? []).map((b) => ({ ...b, purchases: purchases.get(b.id) ?? 1 }));
    const first = buyers[0];
    const { rooms: _r, tags, price: _p, debt_free_price: _d, listed_date, ...rest } = r;
    return {
      ...rest, rooms_n: rooms, price_eff: price,
      price_m2: price && r.size_m2 ? Math.round(price / r.size_m2) : null,
      days_on_market: daysBetween(listed_date, r.closing_date),
      tags: parseTags(tags), buyers,
      buyer_id: first?.id ?? null, buyer_name: first?.name ?? null, buyer_email: first?.email ?? null, buyer_phone: first?.phone ?? null,
      buyer_marketing_ok: first?.marketing_ok ?? null,
      buyer_purchases: Math.max(0, ...buyers.map((b) => b.purchases)),
    };
  });
  const rows = all.filter((r) => {
    // Kaupat ilman kauppapäivää näytetään aina (aikarajaus ei koske niitä), jotta päivä muistetaan täydentää.
    if (q.nodate === "1" && r.closing_date) return false;
    if (r.closing_date && q.from && isDate(q.from) && r.closing_date < q.from) return false;
    if (r.closing_date && q.to && isDate(q.to) && r.closing_date > q.to) return false;
    if (types.length && !types.some((t) => normTxt(String(r.property_type ?? "")).includes(t))) return false;
    if (areas.length) {
      const hay = normTxt([r.city, r.district, r.postal_code, r.address, r.title].filter(Boolean).join(" "));
      if (!areas.some((a) => hay.includes(a))) return false;
    }
    if (tagFilter.length && !r.tags.some((t) => tagFilter.includes(normTxt(t)))) return false;
    if (rmin != null && (r.rooms_n == null || r.rooms_n < rmin)) return false;
    if (rmax != null && (r.rooms_n == null || r.rooms_n > rmax)) return false;
    if (pmin != null && (r.price_eff == null || r.price_eff < pmin)) return false;
    if (pmax != null && (r.price_eff == null || r.price_eff > pmax)) return false;
    if (smin != null && (r.size_m2 == null || r.size_m2 < smin)) return false;
    if (smax != null && (r.size_m2 == null || r.size_m2 > smax)) return false;
    if (q.owner && Number(q.owner) !== r.owner_id) return false;
    if (q.marketing === "1" && !r.buyers.some((b) => b.marketing_ok)) return false;
    if (q.repeat === "1" && r.buyer_purchases < 2) return false;
    if (text && !normTxt([...r.buyers.flatMap((b) => [b.name, b.email, b.phone]), r.title, r.address, ...r.tags].filter(Boolean).join(" ")).includes(text)) return false;
    return true;
  });
  const prices = rows.map((r) => r.price_eff).filter((n): n is number => n != null);
  const m2 = rows.map((r) => r.price_m2).filter((n): n is number => n != null);
  const buyerIds = new Set(rows.flatMap((r) => r.buyers.map((b) => b.id)));
  const withOk = new Set(rows.flatMap((r) => r.buyers.filter((b) => b.marketing_ok).map((b) => b.id)));
  const typesAll = [...new Set(all.map((r) => String(r.property_type ?? "").trim().toLowerCase()).filter(Boolean))].sort();
  const tagCount = new Map<string, number>();
  for (const r of all) for (const t of r.tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  return c.json({
    total_all: all.length,
    rows,
    summary: {
      deals: rows.length, buyers: buyerIds.size, marketing_ok: withOk.size, without_buyer: rows.filter((r) => !r.buyers.length).length,
      without_date: rows.filter((r) => !r.closing_date).length,
      avg_price: prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : null,
      avg_price_m2: m2.length ? Math.round(m2.reduce((a, b) => a + b, 0) / m2.length) : null,
    },
    types: typesAll,
    tags: [...tagCount.entries()].sort((a, b) => b[1] - a[1]).map(([tag, n]) => ({ tag, n })),
  });
});

/** Päivämäärä muodoissa 2026-02-01, 1.2.2026 tai 1/2/2026 (pv/kk/vuosi). */
function parseDateFi(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(s);
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  const iso = `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}
const parseNum = (v: unknown) => {
  const s = String(v ?? "").replace(/[\s\u00a0€]/g, "").replace(/m2|m²/gi, "").replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const truthy = (v: unknown) => /^(1|x|k|kyll|on|true|yes)/i.test(String(v ?? "").trim());

/** Vanhojen kauppojen tuonti taulukosta. Rivit: { closing_date, buyer_name, ..., title/address, property_type, room_count, size_m2, debt_free_price }. */
sales.post("/deals/import", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const rows = Array.isArray(b.rows) ? (b.rows as Record<string, unknown>[]).slice(0, 2000) : [];
  if (!rows.length) fail(400, "Ei tuotavia rivejä");
  const dry = b.dry_run === true;
  const result = { created: 0, skipped: 0, linked: 0, buyers_created: 0, errors: [] as { row: number; error: string }[] };
  const { results: props } = await db.prepare(
    `SELECT p.id, p.title, p.address, p.status, p.room_count, p.rooms,
            EXISTS (SELECT 1 FROM deals d WHERE d.property_id = p.id AND d.status != 'peruttu') AS has_deal
     FROM properties p WHERE p.address IS NOT NULL OR p.title IS NOT NULL`,
  ).all<{ id: number; title: string; address: string | null; status: string; room_count: string | null; rooms: string | null; has_deal: number }>();
  const keyed = props.map((p) => ({ ...p, key: addressKey(p.address) ?? addressKey(p.title), n: propertyRooms(p) }));
  const used = new Set<number>();
  const statusRank: Record<string, number> = { myyty: 0, arkisto: 1, varattu: 2 };
  /** Kytketään CRM-kohteeseen: 1) täsmälleen sama osoite, 2) väljä osoitevertailu myytyihin kohteisiin, joilla ei ole vielä kauppaa.
   *  Väljässä vertailussa kytketään automaattisesti vain, jos ehdokkaita on yksi; muuten käyttäjä valitsee tuonti-ikkunassa. */
  const matchProp = (r: Record<string, unknown>, rowNo: number): ImportMatch => {
    const chosen = r.property_id;
    if (chosen === "none" || chosen === 0) return { row: rowNo, property_id: null, how: null, candidates: [] };
    if (chosen != null && chosen !== "") {
      const p = props.find((x) => x.id === Number(chosen));
      if (!p) throw new SalesError(400, "Valittua CRM-kohdetta ei löytynyt");
      return { row: rowNo, property_id: p.id, how: "valittu", candidates: [] };
    }
    const addr = clip(r.address, 200) ?? clip(r.title, 200);
    const a = addr ? normTxt(addr) : null;
    const exact = a ? props.find((p) => p.address && normTxt(p.address) === a) : undefined;
    if (exact) return { row: rowNo, property_id: exact.id, how: "osoite", candidates: [] };
    const k = addressKey(addr);
    if (!k) return { row: rowNo, property_id: null, how: null, candidates: [] };
    const rooms = r.room_count != null && r.room_count !== "" ? Math.floor(Number(String(r.room_count).replace(",", "."))) || null : null;
    const cands = keyed
      .filter((p) => p.key && addressMatches(k, p.key) && !p.has_deal && p.status in statusRank && !(rooms && p.n && rooms !== p.n))
      .sort((x, y) => statusRank[x.status] - statusRank[y.status] || x.id - y.id)
      .map((p) => ({ id: p.id, title: p.title, address: p.address, status: p.status, rooms: p.n }));
    const free = cands.filter((c) => !used.has(c.id));
    return { row: rowNo, property_id: free.length === 1 && cands.length === 1 ? free[0].id : null, how: free.length === 1 && cands.length === 1 ? "arvio" : null, candidates: cands };
  };
  const matches: ImportMatch[] = [];
  const before = (await db.prepare("SELECT COUNT(*) AS n FROM contacts").first<{ n: number }>())?.n ?? 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    try {
      const rawDate = String(r.closing_date ?? "").trim();
      const closing = parseDateFi(rawDate);
      if (rawDate && !closing) throw new SalesError(400, "Kauppapäivä on väärässä muodossa (esim. 15.3.2025). Jätä tyhjäksi, jos päivä ei ole tiedossa");
      const title = clip(r.title, 200);
      const address = clip(r.address, 200);
      if (!title && !address) throw new SalesError(400, "Kohteen nimi tai osoite puuttuu");
      const price = parseNum(r.debt_free_price) ?? parseNum(r.price);
      // Päivättömän rivin kaksoiskappale tunnistetaan kohteesta ja ostajasta (päivä on voitu jo täydentää CRM:ssä,
      // ja samasta talosta voi olla usean eri ostajan kauppoja).
      const email = clip(r.buyer_email, 200)?.toLowerCase() ?? null;
      const dup = closing
        ? await db.prepare(
          "SELECT id FROM deals WHERE closing_date = ? AND COALESCE(address, '') = COALESCE(?, '') AND COALESCE(title, '') = COALESCE(?, '') LIMIT 1",
        ).bind(closing, address, title ?? address).first()
        : await db.prepare(
          `SELECT d.id FROM deals d WHERE d.status = 'toteutunut' AND COALESCE(d.address, '') = COALESCE(?1, '') AND COALESCE(d.title, '') = COALESCE(?2, '')
             AND (?3 IS NULL OR EXISTS (SELECT 1 FROM deal_buyers db JOIN contacts ct ON ct.id = db.contact_id WHERE db.deal_id = d.id AND lower(ct.email) = ?3))
           LIMIT 1`,
        ).bind(address, title ?? address, email).first();
      if (dup) { result.skipped++; continue; }
      const match = matchProp(r, i + 1);
      if (match.property_id) { used.add(match.property_id); result.linked++; }
      if (match.property_id || match.candidates.length) matches.push(match);
      if (dry) { result.created++; continue; }
      const propertyId = match.property_id;
      const buyers = [
        { name: r.buyer_name, email: r.buyer_email, phone: r.buyer_phone, marketing_ok: truthy(r.marketing_ok) },
        { name: r.buyer2_name, email: r.buyer2_email, phone: r.buyer2_phone, marketing_ok: truthy(r.marketing_ok) },
      ].filter((x) => x.name || x.email || x.phone);
      await createDeal(c, {
        status: "toteutunut", closing_date: closing, source: "tuonti", property_id: propertyId,
        title: title ?? address, address, postal_code: r.postal_code, city: r.city, district: r.district,
        property_type: r.property_type, room_count: r.room_count != null && r.room_count !== "" ? String(parseNum(r.room_count) ?? r.room_count) : null,
        size_m2: parseNum(r.size_m2), debt_free_price: price, price: parseNum(r.price) ?? price, listing_price: parseNum(r.listing_price),
        listed_date: parseDateFi(r.listed_date), commission_eur: parseNum(r.commission_eur), owner_id: null, notes: clip(r.notes, 2000),
        tags: r.tags, ...(buyers.length ? { buyers } : {}),
      }, { quiet: true, allowNoDate: true });
      result.created++;
    } catch (e) {
      result.errors.push({ row: i + 1, error: e instanceof SalesError ? e.message : "Rivin tallennus epäonnistui" });
    }
  }
  if (!dry) {
    result.buyers_created = ((await db.prepare("SELECT COUNT(*) AS n FROM contacts").first<{ n: number }>())?.n ?? 0) - before;
    if (result.created) {
      const me = c.get("user").id;
      await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'user', ?, 'marketing', ?)")
        .bind(me, me, JSON.stringify({ kuvaus: [null, `toi ${result.created} vanhaa kauppaa taulukosta (${result.buyers_created} uutta ostajaa)`] })).run();
    }
  }
  return c.json({ ...result, matches });
});

// ---------------------------------------------------------------------------
// Ostajien hakutoiveet ja sopivat ostajat
// ---------------------------------------------------------------------------

type ProfileRow = Omit<BuyerProfile, "areas" | "property_types"> & { areas: string; property_types: string };
const parseList = (s: string | null | undefined): string[] => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
const toProfile = (r: ProfileRow): BuyerProfile => ({ ...r, areas: parseList(r.areas), property_types: parseList(r.property_types) });

sales.get("/profiles/:contactId", async (c) => {
  const id = idParam(c, "contactId");
  const r = await c.env.DB.prepare("SELECT * FROM buyer_profiles WHERE contact_id = ?").bind(id).first<ProfileRow>();
  return c.json(r ? toProfile(r) : null);
});

const PROFILE_LABELS: Record<string, string> = {
  areas: "alueet", property_types: "talotyypit", rooms_min: "huoneita vähintään", rooms_max: "huoneita enintään",
  size_min: "pinta-ala vähintään", size_max: "pinta-ala enintään", price_min: "hinta vähintään", price_max: "budjetti",
  timeline: "aikataulu", financing: "rahoitus", wishes: "muut toiveet", active: "haku",
};

sales.patch("/profiles/:contactId", async (c) => {
  const db = c.env.DB;
  const id = idParam(c, "contactId");
  const ct = await db.prepare("SELECT id FROM contacts WHERE id = ?").bind(id).first();
  if (!ct) fail(404, "Henkilöä ei löytynyt");
  const b = await body(c);
  const beforeRow = await db.prepare("SELECT * FROM buyer_profiles WHERE contact_id = ?").bind(id).first<ProfileRow>();
  const before = beforeRow ? toProfile(beforeRow) : null;
  const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? "").split(/[,;\n]/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 30).map((x) => x.slice(0, 60));
  const p: Record<string, unknown> = {
    active: "active" in b ? (b.active ? 1 : 0) : before?.active ?? 1,
    areas: JSON.stringify("areas" in b ? list(b.areas) : before?.areas ?? []),
    property_types: JSON.stringify("property_types" in b ? list(b.property_types) : before?.property_types ?? []),
  };
  for (const f of ["rooms_min", "rooms_max", "size_min", "size_max", "price_min", "price_max"] as const) {
    const n = f in b ? numOrNull(b[f], PROFILE_LABELS[f]) : before?.[f] ?? null;
    p[f] = n == null ? null : f.startsWith("size") ? n : Math.round(n);
  }
  for (const f of ["timeline", "financing"] as const) p[f] = f in b ? clip(b[f], 40) : before?.[f] ?? null;
  p.wishes = "wishes" in b ? clip(b.wishes, 3000) : before?.wishes ?? null;
  const cols = Object.keys(p);
  await db.prepare(
    `INSERT INTO buyer_profiles (contact_id, ${cols.join(", ")}, updated_by, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, ?, ?)
     ON CONFLICT(contact_id) DO UPDATE SET ${cols.map((k) => `${k} = excluded.${k}`).join(", ")}, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ).bind(id, ...cols.map((k) => p[k]), c.get("user").id, now()).run();
  const after = toProfile((await db.prepare("SELECT * FROM buyer_profiles WHERE contact_id = ?").bind(id).first<ProfileRow>())!);
  const changed = Object.keys(PROFILE_LABELS).filter((k) => JSON.stringify((before as Record<string, unknown> | null)?.[k] ?? null) !== JSON.stringify((after as unknown as Record<string, unknown>)[k] ?? null));
  if (changed.length) {
    const desc = !before ? "kirjasi hakutoiveet" : changed.includes("active") && changed.length === 1
      ? (after.active ? "aktivoi haun" : "merkitsi haun päättyneeksi")
      : `päivitti hakutoiveita (${changed.map((k) => PROFILE_LABELS[k]).join(", ")})`;
    await log(c, "contact", id, desc);
  }
  return c.json(after);
});

const MATCH_PROPERTY_COLS = "id, title, city, district, postal_code, address, property_type, room_count, rooms, size_m2, price, sale_price, status";

sales.get("/matches/property/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const p = await db.prepare(`SELECT ${MATCH_PROPERTY_COLS} FROM properties WHERE id = ?`).bind(id).first<MatchProperty>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const { results } = await db.prepare(
    `SELECT bp.*, ct.name, ct.email, ct.phone, ct.marketing_ok,
       (SELECT l.id FROM leads l WHERE l.contact_id = ct.id AND l.property_id = ? ORDER BY l.updated_at DESC LIMIT 1) AS lead_id,
       (SELECT l.stage FROM leads l WHERE l.contact_id = ct.id AND l.property_id = ? ORDER BY l.updated_at DESC LIMIT 1) AS lead_stage
     FROM buyer_profiles bp JOIN contacts ct ON ct.id = bp.contact_id WHERE bp.active = 1`,
  ).bind(id, id).all<ProfileRow & { name: string | null; email: string | null; phone: string | null; marketing_ok: number; lead_id: number | null; lead_stage: string | null }>();
  const all = c.req.query("all") === "1";
  const matches: BuyerMatch[] = results.map((r) => {
    const profile = toProfile(r);
    const m = matchProperty(profile, p!);
    return { contact_id: r.contact_id, name: r.name, email: r.email, phone: r.phone, marketing_ok: r.marketing_ok, lead_id: r.lead_id, lead_stage: r.lead_stage, profile, ...m };
  }).filter((m) => all || m.score >= MATCH_THRESHOLD).sort((a, b) => b.score - a.score);
  return c.json({ total_profiles: results.length, matches });
});

sales.get("/matches/contact/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const r = await db.prepare("SELECT * FROM buyer_profiles WHERE contact_id = ?").bind(id).first<ProfileRow>();
  if (!r) return c.json([]);
  const profile = toProfile(r);
  const { results } = await db.prepare(`SELECT ${MATCH_PROPERTY_COLS}, image_url FROM properties WHERE status IN ('tuleva','markkinoinnissa') ORDER BY updated_at DESC`).all<MatchProperty & { status: string; image_url: string | null }>();
  return c.json(results.map((p) => ({ property: p, ...matchProperty(profile, p) })).filter((m) => m.score >= MATCH_THRESHOLD).sort((a, b) => b.score - a.score));
});

/** Lisää valitut sopivat ostajat kohteen liideiksi, jotta myyjä voi soittaa heille. */
sales.post("/matches/property/:id/leads", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const title = await propertyTitle(db, id);
  const b = await body(c);
  const ids = (Array.isArray(b.contact_ids) ? b.contact_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 100);
  let created = 0;
  for (const cid of ids) {
    const had = await db.prepare("SELECT id FROM leads WHERE contact_id = ? AND property_id = ?").bind(cid, id).first();
    if (had) continue;
    const leadId = await ensureLead(c, cid, id, "Sopii hakutoiveisiin", "tarjottu");
    await log(c, "lead", leadId, `lisäsi liidiksi, koska kohde ${title} sopii hakutoiveisiin`);
    created++;
  }
  if (created) await log(c, "property", id, `lisäsi ${created} hakutoiveisiin sopivaa ostajaa liideiksi`);
  return c.json({ created });
});

// ---------------------------------------------------------------------------
// Drive: kuvat ja asiakirjat
// ---------------------------------------------------------------------------

/** Kohteella ei ole Drive-linkkiä: etsi kansio pääkansiosta osoitteella ja tallenna linkki kohteelle.
 *  Palauttaa löydetyn kansion tunnisteen, tai null ja syyn tekstinä. */
async function discoverFolder(c: C, p: { id: number; title: string; address: string | null; city: string | null }): Promise<{ id: string | null; error: string | null }> {
  const address = (p.address || p.title || "").trim();
  try {
    const found = await findPropertyFolder(c.env, address);
    if (!found) return { id: null, error: `Drive-pääkansiosta ei löytynyt kansiota osoitteelle ${address}. Tarkista kansion nimi tai lisää linkki käsin.` };
    const url = `https://drive.google.com/drive/folders/${found.id}`;
    const r = await c.env.DB.prepare("UPDATE properties SET drive_url = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND (drive_url IS NULL OR drive_url = '')").bind(url, p.id).run();
    if (r.meta.changes) await log(c, "property", p.id, `liitti kohteelle Drive-kansion ${found.name} (haettu pääkansiosta osoitteella)`, { drive_url: [null, url] });
    return { id: found.id, error: null };
  } catch (e) {
    return { id: null, error: (e as Error).message };
  }
}

async function driveData(c: C, propertyId: number, refresh: boolean): Promise<PropertyDriveData> {
  const db = c.env.DB;
  const p = await db.prepare("SELECT id, title, address, city, drive_url, property_type, housing_company FROM properties WHERE id = ?").bind(propertyId)
    .first<{ id: number; title: string; address: string | null; city: string | null; drive_url: string | null; property_type: string | null; housing_company: string | null }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const sa = serviceAccount(c.env);
  let folderId = driveFolderId(p!.drive_url);
  let sync = await db.prepare("SELECT * FROM drive_sync WHERE property_id = ?").bind(propertyId).first<{ folder_id: string | null; synced_at: string | null; error: string | null }>();
  const stale = !sync?.synced_at || Date.now() - Date.parse(sync.synced_at) > 15 * 60_000 || sync.folder_id !== folderId;
  let discoverError: string | null = null;
  if (sa && !folderId && (refresh || stale) && await getRootFolder(db)) {
    const d = await discoverFolder(c, p!);
    folderId = d.id;
    discoverError = d.error;
  }
  if (sa && (refresh || stale)) {
    await syncProperty(c.env, propertyId, folderId);
    if (discoverError) await db.prepare("UPDATE drive_sync SET error = ? WHERE property_id = ?").bind(discoverError, propertyId).run();
    sync = await db.prepare("SELECT * FROM drive_sync WHERE property_id = ?").bind(propertyId).first();
  }
  const { results: files } = await db.prepare("SELECT file_id, name, mime_type, size, modified_at, folder, web_url, has_thumbnail FROM drive_files WHERE property_id = ? ORDER BY folder, name")
    .bind(propertyId).all<DriveFile>();
  const { results: manual } = await db.prepare("SELECT doc_key, status, file_id, note, updated_by FROM property_documents WHERE property_id = ?").bind(propertyId)
    .all<{ doc_key: string; status: "ok" | "ei_tarvita"; file_id: string | null; note: string | null; updated_by: number | null }>();
  const kind = propertyKind(p!.property_type, p!.housing_company);
  const checklist = buildChecklist(files, kind, manual);
  return {
    configured: !!sa, service_email: sa?.client_email ?? null, folder_id: folderId, root_set: !!(await getRootFolder(db)),
    synced_at: sync?.synced_at ?? null, error: sync?.error ?? null,
    images: files.filter(isPhoto), documents: files.filter((f) => !isPhoto(f)),
    checklist, kind, missing: checklist.filter((d) => d.state === "puuttuu" || d.state === "vanha").length,
  };
}

sales.get("/drive/property/:id", async (c) => c.json(await driveData(c, idParam(c), c.req.query("refresh") === "1")));

sales.patch("/drive/property/:id/docs/:key", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const key = c.req.param("key");
  const b = await body(c);
  const status = b.status as string | null;
  const label = DOC_REQUIREMENTS.find((r) => r.key === key)?.label;
  if (!label) fail(400, "Tuntematon asiakirja");
  if (status === null || status === "") {
    await db.prepare("DELETE FROM property_documents WHERE property_id = ? AND doc_key = ?").bind(id, key).run();
    await log(c, "property", id, `poisti asiakirjan kuittauksen: ${label}`);
  } else {
    if (!["ok", "ei_tarvita"].includes(status)) fail(400, "Tuntematon tila");
    await db.prepare(
      `INSERT INTO property_documents (property_id, doc_key, status, file_id, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(property_id, doc_key) DO UPDATE SET status = excluded.status, file_id = excluded.file_id, note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).bind(id, key, status, clip(b.file_id, 200), clip(b.note, 500), c.get("user").id, now()).run();
    await log(c, "property", id, status === "ok" ? `kuittasi asiakirjan kunnossa olevaksi: ${label}` : `merkitsi asiakirjan tarpeettomaksi: ${label}`);
  }
  return c.json(await driveData(c, id, false));
});

async function checkFile(c: C) {
  const pid = idParam(c, "pid");
  const fid = c.req.param("fid") ?? "";
  const f = await c.env.DB.prepare("SELECT file_id FROM drive_files WHERE property_id = ? AND file_id = ?").bind(pid, fid).first();
  if (!f) fail(404, "Tiedostoa ei löytynyt");
  return fid;
}
sales.get("/drive/file/:pid/:fid/thumb", async (c) => fileResponse(c.env, await checkFile(c), "thumb"));
sales.get("/drive/file/:pid/:fid/content", async (c) => fileResponse(c.env, await checkFile(c), "content"));

/** Aktiivisten kohteiden asiakirjatilanne välimuistista (Asiakirjat-välilehti ja huomiot). */
sales.get("/drive/overview", async (c) => {
  const db = c.env.DB;
  const sa = serviceAccount(c.env);
  const { results: props } = await db.prepare(
    `SELECT p.id, p.title, p.status, p.drive_url, p.property_type, p.housing_company, s.synced_at, s.error
     FROM properties p LEFT JOIN drive_sync s ON s.property_id = p.id
     WHERE p.status IN ('tuleva','markkinoinnissa','varattu') ORDER BY p.status, p.title`,
  ).all<{ id: number; title: string; status: string; drive_url: string | null; property_type: string | null; housing_company: string | null; synced_at: string | null; error: string | null }>();
  const { results: files } = await db.prepare(
    "SELECT property_id, file_id, name, mime_type, size, modified_at, folder, web_url, has_thumbnail FROM drive_files WHERE property_id IN (SELECT id FROM properties WHERE status IN ('tuleva','markkinoinnissa','varattu'))",
  ).all<DriveFile & { property_id: number }>();
  const { results: manual } = await db.prepare("SELECT property_id, doc_key, status, file_id, note, updated_by FROM property_documents")
    .all<{ property_id: number; doc_key: string; status: "ok" | "ei_tarvita"; file_id: string | null; note: string | null; updated_by: number | null }>();
  const root = await getRootFolder(db);
  return c.json({
    configured: !!sa,
    service_email: sa?.client_email ?? null,
    root_url: root ? `https://drive.google.com/drive/folders/${root}` : null,
    properties: props.map((p) => {
      const f = files.filter((x) => x.property_id === p.id);
      const list = buildChecklist(f, propertyKind(p.property_type, p.housing_company), manual.filter((m) => m.property_id === p.id));
      return {
        id: p.id, title: p.title, status: p.status, has_folder: !!driveFolderId(p.drive_url), synced_at: p.synced_at, error: p.error,
        images: f.filter(isPhoto).length, documents: f.filter((x) => !isPhoto(x)).length,
        missing: list.filter((d) => d.state === "puuttuu").map((d) => d.label),
        old: list.filter((d) => d.state === "vanha").map((d) => d.label),
      };
    }),
  });
});

sales.post("/drive/sync-all", async (c) => {
  const db = c.env.DB;
  if (!serviceAccount(c.env)) fail(400, "Google-pääsyä ei ole vielä asetettu");
  const root = await getRootFolder(db);
  const { results } = await db.prepare(
    `SELECT p.id, p.title, p.address, p.city, p.drive_url FROM properties p LEFT JOIN drive_sync s ON s.property_id = p.id
     WHERE p.status IN ('tuleva','markkinoinnissa','varattu') AND (p.drive_url IS NOT NULL OR ?) ORDER BY s.synced_at IS NOT NULL, s.synced_at LIMIT 25`,
  ).bind(root ? 1 : 0).all<{ id: number; title: string; address: string | null; city: string | null; drive_url: string | null }>();
  let ok = 0, found = 0, notFound = 0;
  const errors: string[] = [];
  for (const p of results) {
    let folderId = driveFolderId(p.drive_url);
    let discoverError: string | null = null;
    if (!folderId && root) {
      const d = await discoverFolder(c, p);
      folderId = d.id;
      discoverError = d.error;
      if (folderId) found++; else notFound++;
    }
    const err = await syncProperty(c.env, p.id, folderId);
    if (discoverError) await db.prepare("UPDATE drive_sync SET error = ? WHERE property_id = ?").bind(discoverError, p.id).run();
    if (err) errors.push(err); else if (folderId) ok++;
  }
  return c.json({ synced: ok, found, not_found: notFound, errors: [...new Set(errors)] });
});

/** Kohteiden Drive-pääkansio (sama kuin sivuston lisäosan asetuksissa). Tallennus testaa samalla yhteyden. */
sales.post("/drive/root", async (c) => {
  if (!canManage(c.get("user"))) fail(403, "Vain johto tai ylläpitäjä voi muuttaa Drive-pääkansiota");
  const b = await body(c);
  const raw = String(b.url ?? "").trim();
  if (!raw) { await setRootFolder(c.env.DB, null); return c.json({ ok: true, root_url: null, folders: 0 }); }
  const id = driveFolderId(raw);
  if (!id) fail(400, "Linkistä ei löytynyt Drive-kansiota. Kopioi linkki Driven osoiteriviltä (…/folders/…).");
  if (!serviceAccount(c.env)) fail(400, "Google-pääsyä ei ole vielä asetettu");
  await setRootFolder(c.env.DB, id);
  let folders = 0;
  try {
    folders = (await rootTree(c.env, id!, true)).filter((f) => f.level === 1).length;
  } catch (e) {
    fail(400, `Pääkansio tallennettiin, mutta CRM ei päässyt siihen: ${(e as Error).message}`);
  }
  return c.json({ ok: true, root_url: `https://drive.google.com/drive/folders/${id}`, folders });
});

// Ostajaehdotukset (aiemmat ostajat, hakutoiveet) ja liidien muistutukset: worker/suggestions.ts
sales.route("/", suggestionRoutes);
// Soittolistat hinnanlaskuista ja uusista kohteista: worker/callLists.ts
sales.route("/calllists", callListRoutes);

export default sales;
