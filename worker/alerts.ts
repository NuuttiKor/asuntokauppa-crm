// Hakuvahti ja suosikit.
//
// Sivusto (WP-lisäosa 4.46.0) → /api/ingest/alerts/* (Bearer INGEST_TOKEN, Access ohitetaan):
//   POST /subscribe    kävijä tilaa hakuvahdin (henkilö luodaan tai löydetään sähköpostilla).
//                      mode "henkilokohtainen" (4.47.0, Myytävät kohteet -sivu): voimaan heti, ei automaattisia
//                      kohdeviestejä, vaan liidi myyjälle, joka ottaa yhteyttä kun sopiva kohde tulee myyntiin.
//   POST /confirm      kävijä vahvisti tilauksen sähköpostin linkistä → voimassa, hakutoiveet henkilölle, AC
//   POST /unsubscribe  peruutus viestin linkistä
//   POST /favorite     suosikin lisäys/poisto (vain tilastosuostumuksella, kävijätunnisteella)
//   POST /pending      WordPressin ajastus kysyy, mitä viestejä lähetetään (uudet sopivat kohteet)
//   POST /failed       lähetys epäonnistui → kohteet palautetaan jonoon
//   POST /click        viestin kohdelinkkiä klikattiin → kirjataan henkilölle, palautetaan kohteen osoite
//
// CRM (kirjautunut käyttäjä) → /api/alerts/*: henkilön ja kohteen näkymät, yleiskuva, tauko/peruutus.
//
// Ei ajastusta Cloudflaressa (cron kaatoi julkaisun): WordPressin oma ajastus kysyy /pending-reittiä.
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { User } from "../shared/constants";
import {
  ALERT_FREQUENCIES, ALERT_MAX_PER_CONTACT, ALERT_MAX_PER_EMAIL, ALERT_STATUSES,
  cleanCriteria, cleanDetails, criteriaKey, criteriaSummary, detailsText, matchesAlert,
  type AlertCriteria, type AlertProperty, type AlertStatus, type AlertsOverview, type ContactAlerts, type FavoriteRow,
  type PropertyAlerts, type PropertyPerson, type SavedSearch,
} from "../shared/alerts";
import { normalizeEmail, normalizePhone, safeEqual } from "./integrations/util";
import { onContactSaved, onContactTags, onLeadCreated, type HookEnv } from "./integrations/hooks";
import { tagSlug } from "./integrations/activecampaign";

type Env = { DB: D1Database; INGEST_TOKEN?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class AlertError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 410, message: string) { super(message); }
}
const fail = (status: AlertError["status"], message: string): never => { throw new AlertError(status, message); };
const onError = (err: Error, c: Context) => {
  if (err instanceof AlertError) return c.json({ ok: false, error: err.message }, err.status);
  console.error(err);
  return c.json({ ok: false, error: "Palvelinvirhe" }, 500);
};

const now = () => new Date().toISOString();
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const clip = (v: unknown, n: number) => (v == null || v === "" ? null : String(v).trim().slice(0, n) || null);
const VISITOR_RE = /^[A-Za-z0-9_-]{8,64}$/;
const TOKEN_RE = /^[A-Za-z0-9]{20,64}$/;
const body = async (c: C) => {
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > 64_000) fail(400, "Liian suuri pyyntö");
  return (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;
};
const idParam = (c: C, name = "id") => {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};
const hookEnv = (c: C) => c.env as unknown as HookEnv;
function background(c: C, task: () => Promise<void>) {
  const p = task().catch((e) => console.error("Taustatehtävä epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* ei suoritusympäristöä (testit) */ }
}

function randomToken(n = 32) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map((b) => abc[b % abc.length]).join("");
}

/** Kirjaa lauseen tapahtumalokiin (user null = sivusto / järjestelmä). */
async function log(db: D1Database, userId: number | null, entityType: string, entityId: number, kuvaus: string) {
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(userId, entityType, entityId, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

type SearchRow = Omit<SavedSearch, "areas" | "property_types" | "extras" | "sent_count" | "click_count"> & {
  areas: string; property_types: string; extras: string | null; token: string; sent_count?: number; click_count?: number;
};
const parseList = (s: string | null | undefined): string[] => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
type CriteriaCols = Pick<SearchRow, "areas" | "property_types" | "rooms_min" | "rooms_max" | "size_min" | "price_max"> & {
  price_min?: number | null; size_max?: number | null;
};
const toCriteria = (r: CriteriaCols): AlertCriteria => {
  const c: AlertCriteria = {
    areas: parseList(r.areas), property_types: parseList(r.property_types),
    rooms_min: r.rooms_min, rooms_max: r.rooms_max, size_min: r.size_min, price_max: r.price_max,
  };
  if (r.price_min != null) c.price_min = r.price_min;
  if (r.size_max != null) c.size_max = r.size_max;
  return c;
};
const toSearch = (r: SearchRow): SavedSearch => {
  const { token: _t, visitor_id: _v, consent_text: _ct, ...rest } = r as SearchRow & { visitor_id?: unknown; consent_text?: unknown };
  return {
    ...rest, ...toCriteria(r), price_min: r.price_min ?? null, size_max: r.size_max ?? null, extras: parseList(r.extras),
    auto_email: r.auto_email ?? 1, lead_id: r.lead_id ?? null, sent_count: r.sent_count ?? 0, click_count: r.click_count ?? 0,
  };
};
const summaryText = (c: AlertCriteria) => criteriaSummary(c).join(", ") || "kaikki kohteet";

const PROPERTY_COLS = "p.id, p.title, p.city, p.district, p.postal_code, p.address, p.property_type, p.room_count, p.rooms, p.size_m2, p.price, p.sale_price, p.site_ref, p.site_url, p.image_url, p.status";
type PropRow = AlertProperty & { id: number; site_ref: string | null; site_url: string | null; image_url: string | null; status: string };

async function resolveProperty(db: D1Database, siteRef: unknown, siteUrl: unknown) {
  const ref = clip(siteRef, 200);
  const url = clip(siteUrl, 1000);
  if (!ref && !url) return null;
  const alt = url ? (url.endsWith("/") ? url.slice(0, -1) : url + "/") : null;
  return db.prepare(
    `SELECT id, title, site_url FROM properties WHERE (site_ref = ?1 AND ?1 IS NOT NULL) OR (?2 IS NOT NULL AND site_url IN (?2, ?3)) LIMIT 1`,
  ).bind(ref, url, alt).first<{ id: number; title: string; site_url: string | null }>();
}

// ===========================================================================
// Sivusto → CRM
// ===========================================================================

export const alertsIngest = new Hono<{ Bindings: Env; Variables: Vars }>();
alertsIngest.onError(onError);

alertsIngest.use("*", async (c: C, next: Next) => {
  const token = c.env.INGEST_TOKEN;
  const given = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!token || !given || !safeEqual(given, token)) fail(401, "Virheellinen integraatiotunniste");
  await next();
});

/** Hakuvahdin tilaus sivustolta. Palauttaa tunnisteen, jolla WordPress lähettää vahvistusviestin. */
alertsIngest.post("/subscribe", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const email = normalizeEmail(b.email);
  if (!email || email.length > 200) fail(400, "Tarkista sähköpostiosoite");
  if (b.consent !== true) fail(400, "Hakuvahdin tilaus vaatii suostumuksen");
  const criteria = cleanCriteria(b.criteria);
  const frequency = ALERT_FREQUENCIES.includes(b.frequency as never) ? String(b.frequency) : "heti";
  const newsletter = b.newsletter === true ? 1 : 0;
  const name = clip(b.name, 120);
  const phone = normalizePhone(b.phone);
  const visitorId = typeof b.visitor_id === "string" && VISITOR_RE.test(b.visitor_id) ? b.visitor_id : null;
  const ts = now();

  // Henkilö sähköpostilla; olemassa olevaa ei ylikirjoiteta, vain puuttuvat täydennetään.
  let contact = await db.prepare("SELECT id, name, phone FROM contacts WHERE email = ? ORDER BY id LIMIT 1").bind(email)
    .first<{ id: number; name: string | null; phone: string | null }>();
  let created = false;
  if (!contact) {
    contact = await db.prepare(
      "INSERT INTO contacts (name, email, phone, kind, marketing_ok, source) VALUES (?, ?, ?, 'ostaja', 0, 'hakuvahti') RETURNING id, name, phone",
    ).bind(name, email, phone).first<{ id: number; name: string | null; phone: string | null }>();
    await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (NULL, 'contact', ?, 'created')").bind(contact!.id).run();
    created = true;
  } else if ((name && !contact.name) || (phone && !contact.phone)) {
    await db.prepare("UPDATE contacts SET name = COALESCE(name, ?), phone = COALESCE(phone, ?), updated_at = ? WHERE id = ?")
      .bind(name, phone, ts, contact.id).run();
  }
  const cid = contact!.id;

  // Kävijätunniste henkilöön (vain jos WordPress sai sen, eli tilastosuostumus on annettu)
  if (visitorId) {
    await db.prepare(
      `INSERT INTO visitors (id, contact_id, first_seen, last_seen, sessions, pageviews) VALUES (?1, ?2, ?3, ?3, 1, 0)
       ON CONFLICT(id) DO UPDATE SET contact_id = COALESCE(visitors.contact_id, excluded.contact_id)`,
    ).bind(visitorId, cid, ts).run();
  }

  // Sivustolla tallennetut suosikit suoraan henkilölle
  const favRefs = (Array.isArray(b.favorites) ? b.favorites : []).map((x) => clip(x, 200)).filter((x): x is string => !!x).slice(0, 50);
  let favAdded = 0;
  for (const ref of favRefs) {
    const p = await resolveProperty(db, ref, null);
    if (!p) continue;
    const had = await db.prepare("SELECT id FROM favorites WHERE contact_id = ? AND property_id = ?").bind(cid, p.id).first<{ id: number }>();
    if (had) await db.prepare("UPDATE favorites SET removed_at = NULL WHERE id = ?").bind(had.id).run();
    else { await db.prepare("INSERT INTO favorites (property_id, contact_id, created_at) VALUES (?, ?, ?)").bind(p.id, cid, ts).run(); favAdded++; }
  }

  const personal = b.mode === "henkilokohtainen";
  const details = cleanDetails(b.details);
  const key = criteriaKey(criteria);
  const { results: mine } = await db.prepare("SELECT * FROM saved_searches WHERE contact_id = ? AND status != 'peruttu' ORDER BY id")
    .bind(cid).all<SearchRow>();
  const same = mine.find((r) => criteriaKey(toCriteria(r)) === key);

  if (personal) {
    const out = await personalSubscribe(c, { cid, criteria, details, frequency, newsletter, visitorId, same, count: mine.length, b, ts, favAdded });
    return c.json({ ...out, contact_created: created, summary: criteriaSummary(criteria) }, out.existing ? 200 : 201);
  }

  // Sama haku jo olemassa? Ei luoda kopiota.
  if (same) {
    const status: AlertStatus = same.status === "tauolla" ? "voimassa" : same.status;
    await db.prepare("UPDATE saved_searches SET status = ?, frequency = ?, newsletter = MAX(newsletter, ?), updated_at = ? WHERE id = ?")
      .bind(status, frequency, newsletter, ts, same.id).run();
    return c.json({ ok: true, token: same.token, status, existing: true, contact_id: cid, summary: criteriaSummary(criteria) });
  }
  if (mine.length >= ALERT_MAX_PER_CONTACT) fail(409, `Sinulla on jo ${ALERT_MAX_PER_CONTACT} hakuvahtia. Peru jokin vanhoista ensin.`);

  const token = randomToken();
  await db.prepare(
    `INSERT INTO saved_searches (contact_id, token, status, frequency, areas, property_types, rooms_min, rooms_max, size_min, price_max,
       newsletter, source, page_url, visitor_id, consent_text, created_at, updated_at)
     VALUES (?, ?, 'vahvistamatta', ?, ?, ?, ?, ?, ?, ?, ?, 'sivusto', ?, ?, ?, ?, ?)`,
  ).bind(cid, token, frequency, JSON.stringify(criteria.areas), JSON.stringify(criteria.property_types),
    criteria.rooms_min, criteria.rooms_max, criteria.size_min, criteria.price_max, newsletter,
    clip(b.page_url, 1000), visitorId, clip(b.consent_text, 500), ts, ts).run();

  await log(db, null, "contact", cid, `tilasi sivustolla hakuvahdin (${summaryText(criteria)}), odottaa sähköpostivahvistusta`
    + (favAdded ? `. Tallensi ${favAdded} suosikkia.` : ""));
  return c.json({ ok: true, token, status: "vahvistamatta", existing: false, contact_id: cid, contact_created: created, summary: criteriaSummary(criteria) }, 201);
});

const addWorkdays = (from: Date, n: number) => {
  const d = new Date(from);
  while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) n--; }
  return d.toISOString().slice(0, 10);
};

/**
 * Henkilökohtainen hakuvahti (Myytävät kohteet -sivu): voimassa heti, ei automaattisia kohdeviestejä.
 * Toiveet kirjataan ostajan hakutoiveiksi (myyjän itse kirjaamia ei muuteta), ja myyjälle tulee liidi
 * seuraavaksi toimenpiteeksi "soita". Kun sopiva kohde tulee myyntiin, se näkyy ostajaehdotuksissa ja kohteen sivulla.
 */
async function personalSubscribe(c: C, a: {
  cid: number; criteria: AlertCriteria; details: ReturnType<typeof cleanDetails>; frequency: string; newsletter: number;
  visitorId: string | null; same: SearchRow | undefined; count: number; b: Record<string, unknown>; ts: string; favAdded: number;
}) {
  const db = c.env.DB;
  const { cid, criteria, ts } = a;
  // Uusi lähetys samoilla ehdoilla: tyhjäksi jätetyt kentät eivät pyyhi aiemmin kerrottua.
  const details = a.same ? {
    extras: a.details.extras.length ? a.details.extras : parseList(a.same.extras),
    notes: a.details.notes ?? a.same.notes, timeline: a.details.timeline ?? a.same.timeline,
    financing: a.details.financing ?? a.same.financing, purpose: a.details.purpose ?? a.same.purpose,
  } : a.details;
  const summary = summaryText(criteria);
  const info = detailsText(details);
  let searchId: number;
  let token: string;
  let existing = false;
  if (a.same) {
    existing = true;
    searchId = a.same.id;
    token = a.same.token;
    await db.prepare(
      `UPDATE saved_searches SET status = 'voimassa', confirmed_at = COALESCE(confirmed_at, ?), auto_email = 0, newsletter = MAX(newsletter, ?),
         extras = ?, notes = ?, timeline = ?, financing = ?, purpose = ?,
         updated_at = ? WHERE id = ?`,
    ).bind(ts, a.newsletter, JSON.stringify(details.extras), details.notes, details.timeline, details.financing, details.purpose, ts, searchId).run();
  } else {
    if (a.count >= ALERT_MAX_PER_CONTACT) fail(409, `Sinulla on jo ${ALERT_MAX_PER_CONTACT} hakuvahtia. Ota meihin yhteyttä, niin päivitämme toiveesi.`);
    token = randomToken();
    const row = await db.prepare(
      `INSERT INTO saved_searches (contact_id, token, status, frequency, areas, property_types, rooms_min, rooms_max, size_min, size_max,
         price_min, price_max, extras, notes, timeline, financing, purpose, auto_email, newsletter, source, page_url, visitor_id, consent_text,
         confirmed_at, created_at, updated_at)
       VALUES (?, ?, 'voimassa', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'sivusto', ?, ?, ?, ?, ?, ?) RETURNING id`,
    ).bind(cid, token, a.frequency, JSON.stringify(criteria.areas), JSON.stringify(criteria.property_types),
      criteria.rooms_min, criteria.rooms_max, criteria.size_min, criteria.size_max ?? null, criteria.price_min ?? null, criteria.price_max,
      JSON.stringify(details.extras), details.notes, details.timeline, details.financing, details.purpose, a.newsletter,
      clip(a.b.page_url, 1000), a.visitorId, clip(a.b.consent_text, 500), ts, ts, ts).first<{ id: number }>();
    searchId = row!.id;
  }
  if (a.newsletter) await db.prepare("UPDATE contacts SET marketing_ok = 1, updated_at = ? WHERE id = ? AND marketing_ok = 0").bind(ts, cid).run();

  // Ostajan hakutoiveet: uusi tai sivuston aiemmin kirjaama päivitetään, myyjän kirjaamaa ei kosketa.
  const wishes = ["Hakuvahti sivustolla", info].filter(Boolean).join("\n").slice(0, 3000);
  const prof = await db.prepare(
    `INSERT INTO buyer_profiles (contact_id, active, areas, property_types, rooms_min, rooms_max, size_min, size_max, price_min, price_max,
       timeline, financing, wishes, updated_by, updated_at)
     VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, ?13)
     ON CONFLICT(contact_id) DO UPDATE SET active = 1, areas = excluded.areas, property_types = excluded.property_types,
       rooms_min = excluded.rooms_min, rooms_max = excluded.rooms_max, size_min = excluded.size_min, size_max = excluded.size_max,
       price_min = excluded.price_min, price_max = excluded.price_max, timeline = excluded.timeline, financing = excluded.financing,
       wishes = excluded.wishes, updated_at = excluded.updated_at
     WHERE buyer_profiles.updated_by IS NULL`,
  ).bind(cid, JSON.stringify(criteria.areas), JSON.stringify(criteria.property_types), criteria.rooms_min, criteria.rooms_max,
    criteria.size_min, criteria.size_max ?? null, criteria.price_min ?? null, criteria.price_max, details.timeline, details.financing, wishes, ts).run();

  // Liidi myyjälle. Jos saman hakuvahdin liidi on yhä auki, päivitetään se eikä tehdä toista.
  const open = a.same?.lead_id
    ? await db.prepare("SELECT id FROM leads WHERE id = ? AND stage NOT IN ('kauppa','menetetty')").bind(a.same.lead_id).first<{ id: number }>()
    : null;
  const message = [`Hakuvahti: ${summary}`, info].filter(Boolean).join("\n").slice(0, 5000);
  const nextDate = addWorkdays(new Date(), 1);
  let leadId: number;
  if (open) {
    leadId = open.id;
    await db.prepare("UPDATE leads SET message = ?, updated_at = ? WHERE id = ?").bind(message, ts, leadId).run();
    await log(db, null, "lead", leadId, "päivitti hakuvahdin toiveet sivustolla");
  } else {
    const lead = await db.prepare(
      `INSERT INTO leads (contact_id, property_id, stage, source, title, message, owner_id, next_action, next_action_date, created_by, intent, form)
       VALUES (?, NULL, 'uusi', 'lomake', ?, ?, NULL, ?, ?, NULL, 'kiinnostus', 'hakuvahti') RETURNING id`,
    ).bind(cid, `Hakuvahti: ${summary}`.slice(0, 200), message, "Soita ja kartoita toiveet, tarjoa sopivia kohteita henkilökohtaisesti", nextDate)
      .first<{ id: number }>();
    leadId = lead!.id;
    await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (NULL, 'lead', ?, 'created')").bind(leadId).run();
    await db.prepare("UPDATE saved_searches SET lead_id = ? WHERE id = ?").bind(leadId, searchId).run();
    background(c, () => onLeadCreated(hookEnv(c), leadId));
  }

  await log(db, null, "contact", cid, (existing ? "päivitti sivustolla hakuvahtinsa" : "jätti sivustolla hakuvahdin")
    + ` (${summary}) ja odottaa henkilökohtaista yhteydenottoa`
    + (prof.meta.changes ? ". Hakutoiveet kirjattiin." : "")
    + (a.newsletter ? " Antoi luvan uutiskirjeeseen." : "")
    + (a.favAdded ? ` Tallensi ${a.favAdded} suosikkia.` : ""));

  const tags = ["crm-hakuvahti", ...criteria.areas.map((x) => `crm-hakuvahti-${tagSlug(x)}`)];
  background(c, async () => {
    await onContactSaved(hookEnv(c), cid);
    await onContactTags(hookEnv(c), cid, tags);
  });
  return { ok: true as const, token, status: "voimassa" as AlertStatus, existing, personal: true, contact_id: cid, lead_id: leadId };
}

async function searchByToken(db: D1Database, token: unknown) {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) fail(404, "Hakuvahtia ei löytynyt");
  const r = await db.prepare("SELECT * FROM saved_searches WHERE token = ?").bind(token).first<SearchRow>();
  if (!r) fail(404, "Hakuvahtia ei löytynyt");
  return r!;
}

/** Vahvistuslinkki: hakuvahti voimaan, hakutoiveet henkilölle (jos ei vielä ole), uutiskirjesuostumus, ActiveCampaign. */
alertsIngest.post("/confirm", async (c) => {
  const db = c.env.DB;
  const r = await searchByToken(db, (await body(c)).token);
  const criteria = toCriteria(r);
  if (r.status === "peruttu") fail(410, "Tämä hakuvahti on peruttu. Voit tilata uuden sivustolta.");
  const already = r.status !== "vahvistamatta";
  if (!already) {
    const ts = now();
    await db.prepare("UPDATE saved_searches SET status = 'voimassa', confirmed_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, r.id).run();
    if (r.newsletter) await db.prepare("UPDATE contacts SET marketing_ok = 1, updated_at = ? WHERE id = ? AND marketing_ok = 0").bind(ts, r.contact_id).run();
    // Samat tiedot ostajan hakutoiveiksi, jotta "sopivat ostajat" löytää hänet. Myyjän kirjaamia toiveita ei muuteta.
    const prof = await db.prepare(
      `INSERT INTO buyer_profiles (contact_id, active, areas, property_types, rooms_min, rooms_max, size_min, price_max, wishes, updated_by, updated_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, 'Tilasi hakuvahdin sivustolla', NULL, ?) ON CONFLICT(contact_id) DO NOTHING`,
    ).bind(r.contact_id, r.areas, r.property_types, r.rooms_min, r.rooms_max, r.size_min, r.price_max, ts).run();
    await log(db, null, "contact", r.contact_id, `vahvisti hakuvahdin (${summaryText(criteria)})`
      + (prof.meta.changes ? ". Hakutoiveet kirjattiin hakuvahdin mukaan." : "")
      + (r.newsletter ? " Antoi luvan uutiskirjeeseen." : ""));
    const tags = ["crm-hakuvahti", ...criteria.areas.map((a) => `crm-hakuvahti-${tagSlug(a)}`)];
    background(c, async () => {
      await onContactSaved(hookEnv(c), r.contact_id);
      await onContactTags(hookEnv(c), r.contact_id, tags);
    });
  }
  return c.json({ ok: true, already, frequency: r.frequency, summary: criteriaSummary(criteria) });
});

alertsIngest.post("/unsubscribe", async (c) => {
  const db = c.env.DB;
  const r = await searchByToken(db, (await body(c)).token);
  const criteria = toCriteria(r);
  if (r.status !== "peruttu") {
    const ts = now();
    await db.prepare("UPDATE saved_searches SET status = 'peruttu', cancelled_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, r.id).run();
    await log(db, null, "contact", r.contact_id, `perui hakuvahdin (${summaryText(criteria)})`);
  }
  return c.json({ ok: true, summary: criteriaSummary(criteria) });
});

/** Suosikki: { visitor_id, site_ref | site_url, action: "add" | "remove" } */
alertsIngest.post("/favorite", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const visitorId = typeof b.visitor_id === "string" && VISITOR_RE.test(b.visitor_id) ? b.visitor_id : null;
  if (!visitorId) fail(400, "Kävijätunniste puuttuu");
  const p = await resolveProperty(db, b.site_ref, b.site_url);
  if (!p) return c.json({ ok: false, error: "Kohdetta ei löytynyt" }, 404);
  const ts = now();
  const row = await db.prepare("SELECT id, removed_at FROM favorites WHERE visitor_id = ? AND property_id = ?").bind(visitorId, p.id)
    .first<{ id: number; removed_at: string | null }>();
  const add = b.action !== "remove";
  let changed = false;
  if (add) {
    if (!row) { await db.prepare("INSERT INTO favorites (property_id, visitor_id, created_at) VALUES (?, ?, ?)").bind(p.id, visitorId, ts).run(); changed = true; }
    else if (row.removed_at) { await db.prepare("UPDATE favorites SET removed_at = NULL, created_at = ? WHERE id = ?").bind(ts, row.id).run(); changed = true; }
  } else if (row && !row.removed_at) {
    await db.prepare("UPDATE favorites SET removed_at = ? WHERE id = ?").bind(ts, row.id).run();
    changed = true;
  }
  if (changed) {
    const v = await db.prepare("SELECT contact_id FROM visitors WHERE id = ?").bind(visitorId).first<{ contact_id: number | null }>();
    if (v?.contact_id) await log(db, null, "contact", v.contact_id, add ? `tallensi kohteen ${p.title} suosikiksi` : `poisti kohteen ${p.title} suosikeista`);
  }
  return c.json({ ok: true, property_id: p.id, changed });
});

/**
 * WordPressin ajastus (noin 15 min välein) kysyy lähetettävät viestit. Kohteet merkitään lähetetyiksi heti,
 * jotta sama kohde ei lähde kahdesti, vaikka ajastus käynnistyisi päällekkäin. Epäonnistuneet palautetaan /failed.
 */
alertsIngest.post("/pending", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const limit = Math.max(1, Math.min(100, Number(b.limit) || 40));
  const ts = now();
  await db.prepare(
    "INSERT OR IGNORE INTO property_listed (property_id, listed_at) SELECT id, ? FROM properties WHERE status = 'markkinoinnissa' AND site_url IS NOT NULL",
  ).bind(ts).run();

  const { results: props } = await db.prepare(
    `SELECT ${PROPERTY_COLS}, pl.listed_at FROM property_listed pl JOIN properties p ON p.id = pl.property_id
     WHERE p.status = 'markkinoinnissa' AND p.site_url IS NOT NULL AND pl.listed_at >= ? ORDER BY pl.listed_at`,
  ).bind(daysAgo(60)).all<PropRow & { listed_at: string }>();
  if (!props.length) return c.json({ ok: true, items: [] });

  const { results: alerts } = await db.prepare(
    `SELECT s.*, ct.email, ct.name FROM saved_searches s JOIN contacts ct ON ct.id = s.contact_id
     WHERE s.status = 'voimassa' AND s.auto_email = 1 AND s.confirmed_at IS NOT NULL AND ct.email IS NOT NULL ORDER BY s.last_sent_at IS NOT NULL, s.last_sent_at`,
  ).all<SearchRow & { email: string; name: string | null }>();
  const { results: sentRows } = await db.prepare(
    "SELECT search_id, property_id FROM saved_search_sends WHERE property_id IN (SELECT value FROM json_each(?))",
  ).bind(JSON.stringify(props.map((p) => p.id))).all<{ search_id: number; property_id: number }>();
  const sent = new Set(sentRows.map((r) => `${r.search_id}|${r.property_id}`));
  const weekAgo = daysAgo(7);

  const items: unknown[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const a of alerts) {
    if (items.length >= limit) break;
    if (a.frequency === "viikko" && a.last_sent_at && a.last_sent_at > weekAgo) continue;
    const crit = toCriteria(a);
    const fresh = props.filter((p) => p.listed_at > a.confirmed_at! && !sent.has(`${a.id}|${p.id}`) && matchesAlert(crit, p))
      .slice(-ALERT_MAX_PER_EMAIL).reverse(); // uusimmat ensin
    if (!fresh.length) continue;
    for (const p of fresh) {
      stmts.push(db.prepare("INSERT OR IGNORE INTO saved_search_sends (search_id, property_id, sent_at) VALUES (?, ?, ?)").bind(a.id, p.id, ts));
    }
    stmts.push(db.prepare("UPDATE saved_searches SET last_sent_at = ? WHERE id = ?").bind(ts, a.id));
    const titles = fresh.map((p) => p.title).join(", ");
    stmts.push(db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'contact', ?, 'marketing', ?)")
      .bind(a.contact_id, JSON.stringify({ kuvaus: [null, `sai hakuvahdista ${fresh.length === 1 ? "kohteen" : `${fresh.length} kohdetta`}: ${titles}`.slice(0, 900)] })));
    items.push({
      search_id: a.id, token: a.token, email: a.email, name: a.name, frequency: a.frequency, summary: criteriaSummary(crit),
      properties: fresh.map((p) => ({
        id: p.id, site_ref: p.site_ref, title: p.title, address: p.address, city: p.city, district: p.district,
        url: p.site_url, image_url: p.image_url, price: p.price, sale_price: p.sale_price,
        rooms: p.rooms, room_count: p.room_count, size_m2: p.size_m2, property_type: p.property_type,
      })),
    });
  }
  if (stmts.length) await db.batch(stmts);
  return c.json({ ok: true, items });
});

/** Lähetys epäonnistui: { items: [{ search_id, property_ids: [] }] } → yritetään seuraavalla kerralla uudelleen. */
alertsIngest.post("/failed", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 100) as { search_id?: unknown; property_ids?: unknown }[];
  let n = 0;
  for (const it of items) {
    const sid = Number(it.search_id);
    const pids = (Array.isArray(it.property_ids) ? it.property_ids : []).map(Number).filter((x) => Number.isInteger(x) && x > 0);
    if (!Number.isInteger(sid) || !pids.length) continue;
    const r = await db.prepare("DELETE FROM saved_search_sends WHERE search_id = ? AND clicked_at IS NULL AND property_id IN (SELECT value FROM json_each(?))")
      .bind(sid, JSON.stringify(pids)).run();
    n += r.meta.changes ?? 0;
  }
  return c.json({ ok: true, returned: n });
});

/** Viestin kohdelinkki: { token, property_id } → kirjataan klikki ja palautetaan kohteen osoite. */
alertsIngest.post("/click", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const r = await searchByToken(db, b.token);
  const pid = Number(b.property_id);
  const p = Number.isInteger(pid) && pid > 0
    ? await db.prepare("SELECT id, title, site_url FROM properties WHERE id = ?").bind(pid).first<{ id: number; title: string; site_url: string | null }>()
    : null;
  if (!p) return c.json({ ok: false, url: null }, 404);
  const ts = now();
  const upd = await db.prepare("UPDATE saved_search_sends SET clicked_at = ? WHERE search_id = ? AND property_id = ? AND clicked_at IS NULL")
    .bind(ts, r.id, p.id).run();
  if (upd.meta.changes) await log(db, null, "contact", r.contact_id, `avasi hakuvahtiviestistä kohteen ${p.title}`);
  return c.json({ ok: true, url: p.site_url });
});

// ===========================================================================
// CRM-näkymät (kirjautunut käyttäjä)
// ===========================================================================

export const alerts = new Hono<{ Bindings: Env; Variables: Vars }>();
alerts.onError(onError);

const COUNTS = `(SELECT COUNT(*) FROM saved_search_sends x WHERE x.search_id = s.id) AS sent_count,
  (SELECT COUNT(*) FROM saved_search_sends x WHERE x.search_id = s.id AND x.clicked_at IS NOT NULL) AS click_count,
  (SELECT l.stage FROM leads l WHERE l.id = s.lead_id) AS lead_stage`;

alerts.get("/contact/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const { results } = await db.prepare(`SELECT s.*, ${COUNTS} FROM saved_searches s WHERE s.contact_id = ? ORDER BY s.status = 'peruttu', s.created_at DESC`)
    .bind(id).all<SearchRow>();
  const { results: favorites } = await db.prepare(
    `SELECT f.property_id, p.title, p.status, p.image_url, p.price, MIN(f.created_at) AS created_at
     FROM favorites f JOIN properties p ON p.id = f.property_id
     WHERE f.removed_at IS NULL AND (f.contact_id = ?1 OR f.visitor_id IN (SELECT id FROM visitors WHERE contact_id = ?1))
     GROUP BY f.property_id ORDER BY created_at DESC LIMIT 100`,
  ).bind(id).all<FavoriteRow>();
  const out: ContactAlerts = { alerts: results.map(toSearch), favorites };
  return c.json(out);
});

alerts.patch("/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const b = await body(c);
  const to = String(b.status ?? "");
  if (!ALERT_STATUSES.includes(to as never) || to === "vahvistamatta") fail(400, "Virheellinen tila");
  const r = await db.prepare("SELECT * FROM saved_searches WHERE id = ?").bind(id).first<SearchRow>();
  if (!r) fail(404, "Hakuvahtia ei löytynyt");
  // Peruttua tai vahvistamatonta ei voi käynnistää CRM:stä: lupa viesteihin tulee aina asiakkaalta itseltään.
  if (to === "voimassa" && r!.status !== "tauolla") fail(409, "Vain tauolla olevan hakuvahdin voi käynnistää uudelleen");
  if (to === "tauolla" && r!.status !== "voimassa") fail(409, "Vain voimassa olevan hakuvahdin voi laittaa tauolle");
  if (r!.status === to) return c.json({ ok: true });
  const ts = now();
  await db.prepare("UPDATE saved_searches SET status = ?, cancelled_at = CASE WHEN ? = 'peruttu' THEN ? ELSE cancelled_at END, updated_at = ? WHERE id = ?")
    .bind(to, to, ts, ts, id).run();
  const verb = to === "tauolla" ? "laittoi tauolle" : to === "voimassa" ? "käynnisti uudelleen" : "perui";
  await log(db, c.get("user").id, "contact", r!.contact_id, `${verb} hakuvahdin (${summaryText(toCriteria(r!))})`);
  return c.json({ ok: true });
});

alerts.get("/property/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const p = await db.prepare(`SELECT ${PROPERTY_COLS} FROM properties p WHERE p.id = ?`).bind(id).first<PropRow>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const leadSub = "(SELECT l.id FROM leads l WHERE l.contact_id = ct.id AND l.property_id = ?1 ORDER BY l.updated_at DESC LIMIT 1) AS lead_id";
  const total = await db.prepare("SELECT COUNT(*) AS n FROM favorites WHERE property_id = ? AND removed_at IS NULL").bind(id).first<{ n: number }>();
  const { results: favoriters } = await db.prepare(
    `SELECT ct.id AS contact_id, ct.name, ct.email, ct.phone, MIN(f.created_at) AS at, ${leadSub}
     FROM favorites f LEFT JOIN visitors v ON v.id = f.visitor_id
     JOIN contacts ct ON ct.id = COALESCE(f.contact_id, v.contact_id)
     WHERE f.property_id = ?1 AND f.removed_at IS NULL GROUP BY ct.id ORDER BY at DESC LIMIT 100`,
  ).bind(id).all<PropertyPerson>();
  const sent = await db.prepare("SELECT COUNT(*) AS n FROM saved_search_sends WHERE property_id = ?").bind(id).first<{ n: number }>();
  const { results: clicked } = await db.prepare(
    `SELECT ct.id AS contact_id, ct.name, ct.email, ct.phone, MAX(x.clicked_at) AS at, ${leadSub}
     FROM saved_search_sends x JOIN saved_searches s ON s.id = x.search_id JOIN contacts ct ON ct.id = s.contact_id
     WHERE x.property_id = ?1 AND x.clicked_at IS NOT NULL GROUP BY ct.id ORDER BY at DESC LIMIT 100`,
  ).bind(id).all<PropertyPerson>();
  const { results: active } = await db.prepare(
    `SELECT s.*, ct.name, ct.email, ct.phone, ${leadSub.replace("AS lead_id", "AS prop_lead_id")}
     FROM saved_searches s JOIN contacts ct ON ct.id = s.contact_id WHERE s.status = 'voimassa'`,
  ).bind(id).all<SearchRow & { name: string | null; email: string | null; phone: string | null; prop_lead_id: number | null }>();
  const people = new Map<number, PropertyPerson>();
  for (const a of active) {
    if (!matchesAlert(toCriteria(a), p!) || people.has(a.contact_id)) continue;
    people.set(a.contact_id, { contact_id: a.contact_id, name: a.name, email: a.email, phone: a.phone, at: a.confirmed_at ?? a.created_at, lead_id: a.prop_lead_id });
  }
  const out: PropertyAlerts = {
    favorites_total: total?.n ?? 0, favoriters, sent: sent?.n ?? 0, clicked,
    matching: people.size, matching_people: [...people.values()].slice(0, 100),
  };
  return c.json(out);
});

/** Valitut henkilöt kohteen liideiksi (suosikiksi tallentaneet, viestistä avanneet tai hakuvahtiin sopivat). */
alerts.post("/property/:id/leads", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const b = await body(c);
  const p = await db.prepare("SELECT id, title, owner_id FROM properties WHERE id = ?").bind(id).first<{ id: number; title: string; owner_id: number | null }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const REASONS: Record<string, string> = { suosikki: "Tallensi kohteen suosikiksi", klikki: "Avasi kohteen hakuvahtiviestistä", hakuvahti: "Kohde sopii hakuvahtiin" };
  const FORMS: Record<string, string> = { suosikki: "suosikki", klikki: "hakuvahti_klikki", hakuvahti: "hakuvahti_sopii" };
  const reasonKey = String(b.reason) in REASONS ? String(b.reason) : "hakuvahti";
  const reason = REASONS[reasonKey];
  const ids = (Array.isArray(b.contact_ids) ? b.contact_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 100);
  const me = c.get("user").id;
  let created = 0;
  for (const cid of ids) {
    const ct = await db.prepare("SELECT id FROM contacts WHERE id = ?").bind(cid).first();
    if (!ct) continue;
    const had = await db.prepare("SELECT id FROM leads WHERE contact_id = ? AND property_id = ?").bind(cid, id).first();
    if (had) continue;
    const lead = await db.prepare(
      `INSERT INTO leads (contact_id, property_id, stage, source, title, message, owner_id, created_by, intent, form)
       VALUES (?, ?, 'uusi', 'lomake', ?, ?, ?, ?, 'kiinnostus', ?) RETURNING id`,
    ).bind(cid, id, `${reason}: ${p!.title}`.slice(0, 200), reason, p!.owner_id ?? me, me, FORMS[reasonKey]).first<{ id: number }>();
    await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (?, 'lead', ?, 'created')").bind(me, lead!.id).run();
    await log(db, me, "lead", lead!.id, `lisäsi liidiksi: ${reason.toLowerCase()}`);
    background(c, () => onLeadCreated(hookEnv(c), lead!.id));
    created++;
  }
  if (created) await log(db, me, "property", id, `lisäsi ${created} kiinnostunutta liidiksi (${reason.toLowerCase()})`);
  return c.json({ created });
});

alerts.get("/overview", async (c) => {
  const db = c.env.DB;
  const { results: counts } = await db.prepare("SELECT status, COUNT(*) AS n FROM saved_searches GROUP BY status").all<{ status: AlertStatus; n: number }>();
  const since = daysAgo(30);
  const one = async (sql: string) => (await db.prepare(sql).bind(since).first<{ n: number }>())?.n ?? 0;
  const { results } = await db.prepare(
    `SELECT s.*, ct.name, ct.email, ${COUNTS} FROM saved_searches s JOIN contacts ct ON ct.id = s.contact_id
     ORDER BY s.status = 'peruttu', s.created_at DESC LIMIT 300`,
  ).all<SearchRow & { name: string | null; email: string | null }>();
  const { results: top } = await db.prepare(
    `SELECT f.property_id, p.title, COUNT(*) AS count FROM favorites f JOIN properties p ON p.id = f.property_id
     WHERE f.removed_at IS NULL AND p.status IN ('tuleva','markkinoinnissa','varattu') GROUP BY f.property_id ORDER BY count DESC LIMIT 10`,
  ).all<{ property_id: number; title: string; count: number }>();
  const out: AlertsOverview = {
    counts: Object.fromEntries(ALERT_STATUSES.map((s) => [s, counts.find((r) => r.status === s)?.n ?? 0])) as Record<AlertStatus, number>,
    awaiting_contact: (await db.prepare(
      "SELECT COUNT(*) AS n FROM saved_searches s JOIN leads l ON l.id = s.lead_id WHERE s.status = 'voimassa' AND s.auto_email = 0 AND l.stage = 'uusi'",
    ).first<{ n: number }>())?.n ?? 0,
    sent_30d: await one("SELECT COUNT(*) AS n FROM saved_search_sends WHERE sent_at >= ?"),
    clicks_30d: await one("SELECT COUNT(*) AS n FROM saved_search_sends WHERE clicked_at >= ?"),
    favorites_30d: await one("SELECT COUNT(*) AS n FROM favorites WHERE created_at >= ? AND removed_at IS NULL"),
    alerts: results.map((r) => ({ ...toSearch(r), name: r.name, email: r.email })),
    top_favorites: top,
  };
  return c.json(out);
});
