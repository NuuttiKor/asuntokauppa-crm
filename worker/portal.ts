// Oma salkku: asiakkaan (sijoittajan) oma näkymä asuntokauppa.comissa. Tyypit ja laskenta: shared/portal.ts.
//
// Asiakas ei koskaan puhu CRM:lle suoraan: sivuston WP-lisäosa kutsuu /api/ingest/portal/* -reittejä
// palvelimelta (Bearer INGEST_TOKEN, Access ohitetaan kuten muissakin ingest-reiteissä) ja näyttää sivun.
//
//   POST /login-request { email }        → { send, token?, name? }  Lisäosa lähettää kirjautumislinkin wp_maililla.
//                                           Vain kutsutuille; muille send=false (lisäosa näyttää saman viestin).
//   POST /login         { token }        → { session }               Kertakäyttöinen linkki vaihdetaan istuntoon.
//   POST /logout        { session }
//   POST /me            { session }      → PortalData                Salkku, hakutoiveet, sopivat kohteet.
//   POST /holding       { session, deal_id, rented, rent_eur, charge_eur, plan }
//   POST /profile       { session, areas, property_types, rooms_min, rooms_max, price_min, price_max, timeline, financing, wishes }
//   POST /ask           { session, property_id, message? } → liidi myyjälle (henkilökohtainen yhteydenotto)
//
// CRM (kirjautunut käyttäjä) → /api/portal/*: henkilön Oma salkku -laatikko, kutsu ja sulkeminen, yleiskuva.
//
// Tunnisteista tallennetaan vain SHA-256-tiiviste. Ei ajastusta (cron kaatoi julkaisun): vanhentuneet rivit
// siivotaan kirjautumisen yhteydessä.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import { matchProperty, addressKey, type BuyerProfile, type MatchProperty } from "../shared/sales";
import {
  HOLDING_PLANS, HOLDING_PLAN_LABELS, LOGIN_REQUESTS_PER_HOUR, LOGIN_TOKEN_MINUTES, PORTAL_MATCH_LIMIT, PORTAL_MATCH_THRESHOLD,
  SESSION_DAYS, firstName, holdingYield, matchReason, parseEur, portfolioSummary,
  type HoldingPlan, type PortalContactInfo, type PortalData, type PortalHolding, type PortalMatch, type PortalOverviewRow,
  type PortalProfile, type PortalStatus,
} from "../shared/portal";
import { ingestTokenOk } from "./security";
import { onLeadCreated, type HookEnv } from "./integrations/hooks";

type Env = { DB: D1Database; INGEST_TOKEN?: string; WP_SITE_URL?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class PortalError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 429, message: string) { super(message); }
}
const fail = (status: PortalError["status"], message: string): never => { throw new PortalError(status, message); };
const onError = (err: Error, c: Context) => {
  if (err instanceof PortalError) return c.json({ ok: false, error: err.message }, err.status);
  console.error(err);
  return c.json({ ok: false, error: "Palvelinvirhe" }, 500);
};

const now = () => new Date().toISOString();
const addMs = (ms: number) => new Date(Date.now() + ms).toISOString();
const clip = (v: unknown, n: number) => (v == null || v === "" ? null : String(v).trim().slice(0, n) || null);
const TOKEN_RE = /^[A-Za-z0-9]{32,80}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const body = async (c: C) => {
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > 32_000) fail(400, "Liian suuri pyyntö");
  return (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;
};
const hookEnv = (c: C) => c.env as unknown as HookEnv;
function background(c: C, task: () => Promise<void>) {
  const p = task().catch((e) => console.error("Taustatehtävä epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* ei suoritusympäristöä */ }
}

export function randomToken(n = 40) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const out: string[] = [];
  // Hylkäysotanta, ettei jakojäännös vinouta merkkejä (62 merkkiä, 248 = 4 × 62)
  while (out.length < n) {
    for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) {
      if (b < 248 && out.length < n) out.push(abc[b % 62]);
    }
  }
  return out.join("");
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Kirjaa lauseen tapahtumalokiin (user null = asiakas sivustolla). */
async function log(db: D1Database, userId: number | null, entityType: string, entityId: number, kuvaus: string) {
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(userId, entityType, entityId, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

const parseList = (s: string | null | undefined): string[] => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };

// ---------------------------------------------------------------------------
// Tietojen kokoaminen
// ---------------------------------------------------------------------------

type HoldingRow = Omit<PortalHolding, "gross_yield_pct" | "net_yield_pct" | "title"> & { title: string | null; p_title: string | null };

/** Henkilön toteutuneet kaupat (myös toisena ostajana) ja hänen omat tietonsa niistä. */
async function loadHoldings(db: D1Database, contactId: number): Promise<PortalHolding[]> {
  const { results } = await db.prepare(
    `SELECT d.id AS deal_id, d.property_id, d.title, p.title AS p_title,
       COALESCE(d.address, p.address) AS address, COALESCE(d.city, p.city) AS city,
       COALESCE(d.property_type, p.property_type) AS property_type, COALESCE(d.room_count, p.room_count) AS room_count,
       p.rooms, COALESCE(d.size_m2, p.size_m2) AS size_m2, d.closing_date, d.price, d.debt_free_price,
       p.image_url, p.site_url,
       ph.rented, ph.rent_eur, ph.charge_eur, ph.plan, ph.updated_at
     FROM deals d
     JOIN deal_buyers db ON db.deal_id = d.id AND db.contact_id = ?1
     LEFT JOIN properties p ON p.id = d.property_id
     LEFT JOIN portal_holdings ph ON ph.deal_id = d.id AND ph.contact_id = ?1
     WHERE d.status = 'toteutunut'
     ORDER BY COALESCE(d.closing_date, d.created_at) DESC`,
  ).bind(contactId).all<HoldingRow>();
  return results.map((r) => {
    const y = holdingYield(r);
    const { p_title, ...rest } = r;
    return { ...rest, title: r.address || r.title || p_title || "Asunto", gross_yield_pct: y.gross, net_yield_pct: y.net };
  });
}

type ProfileRow = Omit<BuyerProfile, "areas" | "property_types"> & { areas: string; property_types: string };

async function loadProfile(db: D1Database, contactId: number): Promise<BuyerProfile | null> {
  const r = await db.prepare("SELECT * FROM buyer_profiles WHERE contact_id = ?").bind(contactId).first<ProfileRow>();
  return r ? { ...r, areas: parseList(r.areas), property_types: parseList(r.property_types) } : null;
}

const publicProfile = (p: BuyerProfile | null): PortalProfile | null => p && ({
  areas: p.areas, property_types: p.property_types, rooms_min: p.rooms_min, rooms_max: p.rooms_max,
  price_min: p.price_min, price_max: p.price_max, timeline: p.timeline, financing: p.financing, wishes: p.wishes, updated_at: p.updated_at,
});

const MATCH_COLS = "id, title, city, district, postal_code, address, property_type, room_count, rooms, size_m2, price, sale_price, rent, image_url, site_url";

/**
 * Asiakkaalle sopivat myynnissä olevat kohteet: hakutoiveiden mukaan, ja jos niitä ei ole,
 * ostettujen asuntojen paikkakunnilta. Vain sivustolla julkaistut (site_url) markkinoinnissa olevat kohteet.
 */
async function loadMatches(db: D1Database, contactId: number, profile: BuyerProfile | null, holdings: PortalHolding[]): Promise<PortalMatch[]> {
  const { results } = await db.prepare(
    `SELECT ${MATCH_COLS} FROM properties
     WHERE status = 'markkinoinnissa' AND site_url IS NOT NULL AND site_url != '' AND holding_use IS NULL
     ORDER BY updated_at DESC LIMIT 400`,
  ).all<MatchProperty & { rent: number | null; image_url: string | null; site_url: string | null }>();
  const owned = new Set(holdings.map((h) => h.property_id).filter(Boolean));
  const buildings = holdings.map((h) => addressKey(h.address)).filter((k): k is NonNullable<typeof k> => !!k);
  const cities = new Set(holdings.map((h) => (h.city ?? "").toLowerCase()).filter(Boolean));
  const { results: asked } = await db.prepare("SELECT DISTINCT property_id FROM leads WHERE contact_id = ? AND property_id IS NOT NULL").bind(contactId).all<{ property_id: number }>();
  const askedSet = new Set(asked.map((a) => a.property_id));
  const out: PortalMatch[] = [];
  for (const p of results) {
    if (owned.has(p.id)) continue;
    const k = addressKey(p.address);
    const sameBuilding = !!k && buildings.some((b) => b.street === k.street && b.nums.some((n) => k.nums.includes(n)));
    const sameCity = cities.has((p.city ?? "").toLowerCase());
    let score: number;
    let reasons: string[] = [];
    if (profile && profile.active) {
      const m = matchProperty(profile, p);
      score = m.score;
      reasons = m.reasons;
    } else {
      score = sameCity ? 65 : 0;
    }
    if (sameBuilding) score = Math.max(score, 70) + 10;
    if (score < PORTAL_MATCH_THRESHOLD) continue;
    out.push({
      property_id: p.id, title: p.address || p.title, city: p.city, property_type: p.property_type, room_count: p.room_count, rooms: p.rooms,
      size_m2: p.size_m2, price: p.price ?? p.sale_price, rent: p.rent, image_url: p.image_url, site_url: p.site_url,
      reason: matchReason(reasons, sameBuilding, sameCity), score, asked: askedSet.has(p.id),
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, PORTAL_MATCH_LIMIT);
}

async function contactPerson(db: D1Database, contactId: number): Promise<{ name: string; email: string | null } | null> {
  const r = await db.prepare(
    `SELECT u.name, u.email FROM contacts ct JOIN users u ON u.id = ct.owner_id AND u.active = 1 WHERE ct.id = ?`,
  ).bind(contactId).first<{ name: string; email: string }>();
  if (r) return r;
  // Ei vastuuhenkilöä: viimeisimmän kaupan vastuuhenkilö
  return await db.prepare(
    `SELECT u.name, u.email FROM deal_buyers db JOIN deals d ON d.id = db.deal_id JOIN users u ON u.id = d.owner_id AND u.active = 1
     WHERE db.contact_id = ? ORDER BY COALESCE(d.closing_date, d.created_at) DESC LIMIT 1`,
  ).bind(contactId).first<{ name: string; email: string }>();
}

export async function buildPortalData(db: D1Database, contactId: number): Promise<PortalData> {
  const ct = await db.prepare("SELECT name, email FROM contacts WHERE id = ?").bind(contactId).first<{ name: string | null; email: string | null }>();
  const holdings = await loadHoldings(db, contactId);
  const profile = await loadProfile(db, contactId);
  return {
    first_name: firstName(ct?.name), name: ct?.name ?? null, email: ct?.email ?? null,
    holdings, summary: portfolioSummary(holdings), profile: publicProfile(profile),
    matches: await loadMatches(db, contactId, profile, holdings),
    contact_person: await contactPerson(db, contactId),
    labels: { plans: HOLDING_PLAN_LABELS },
  };
}

// ---------------------------------------------------------------------------
// Sivusto → CRM
// ---------------------------------------------------------------------------

export const portalIngest = new Hono<{ Bindings: Env; Variables: Vars }>();
portalIngest.onError(onError);
portalIngest.use("*", async (c, next) => {
  if (!ingestTokenOk(c.env.INGEST_TOKEN, c.req.header("authorization"))) fail(401, "Virheellinen integraatiotunniste");
  await next();
});

/** Istunnon tarkistus: palauttaa henkilön, jos istunto on voimassa ja pääsy auki. */
async function sessionContact(c: C, b: Record<string, unknown>): Promise<number> {
  const s = String(b.session ?? "");
  if (!TOKEN_RE.test(s)) fail(401, "Kirjaudu uudelleen");
  const db = c.env.DB;
  const hash = await sha256(s);
  const r = await db.prepare(
    `SELECT s.contact_id, s.last_seen_at FROM portal_sessions s JOIN portal_access a ON a.contact_id = s.contact_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND a.status != 'suljettu'`,
  ).bind(hash, now()).first<{ contact_id: number; last_seen_at: string | null }>();
  if (!r) fail(401, "Kirjaudu uudelleen");
  // Viimeksi nähty päivitetään korkeintaan 10 minuutin välein
  if (!r!.last_seen_at || Date.parse(r!.last_seen_at) < Date.now() - 600_000) {
    const t = now();
    await db.batch([
      db.prepare("UPDATE portal_sessions SET last_seen_at = ? WHERE token_hash = ?").bind(t, hash),
      db.prepare("UPDATE portal_access SET last_seen_at = ? WHERE contact_id = ?").bind(t, r!.contact_id),
    ]);
  }
  return r!.contact_id;
}

portalIngest.post("/login-request", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const email = clip(b.email, 200)?.toLowerCase() ?? "";
  if (!EMAIL_RE.test(email)) fail(400, "Tarkista sähköpostiosoite");
  // Sama osoite voi olla useammalla henkilöllä: valitaan se, jolla on avoin pääsy
  const r = await db.prepare(
    `SELECT ct.id, ct.name FROM contacts ct JOIN portal_access a ON a.contact_id = ct.id
     WHERE ct.email = ? AND a.status != 'suljettu' ORDER BY a.status = 'aktiivinen' DESC, a.invited_at DESC LIMIT 1`,
  ).bind(email).first<{ id: number; name: string | null }>();
  if (!r) return c.json({ ok: true, send: false });
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM portal_login_tokens WHERE contact_id = ? AND created_at > ?")
    .bind(r.id, new Date(Date.now() - 3_600_000).toISOString()).first<{ n: number }>();
  if ((recent?.n ?? 0) >= LOGIN_REQUESTS_PER_HOUR) fail(429, "Liian monta kirjautumislinkkiä. Yritä tunnin päästä uudelleen.");
  const token = randomToken(48);
  await db.prepare("INSERT INTO portal_login_tokens (token_hash, contact_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256(token), r.id, addMs(LOGIN_TOKEN_MINUTES * 60_000)).run();
  return c.json({ ok: true, send: true, token, name: firstName(r.name), expires_minutes: LOGIN_TOKEN_MINUTES });
});

portalIngest.post("/login", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const token = String(b.token ?? "");
  if (!TOKEN_RE.test(token)) fail(400, "Kirjautumislinkki ei kelpaa. Pyydä uusi linkki.");
  const t = now();
  const hash = await sha256(token);
  // Merkitään käytetyksi samalla lauseella, jotta linkki toimii vain kerran
  const used = await db.prepare(
    "UPDATE portal_login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING contact_id",
  ).bind(t, hash, t).first<{ contact_id: number }>();
  if (!used) fail(400, "Kirjautumislinkki on vanhentunut tai jo käytetty. Pyydä uusi linkki.");
  const access = await db.prepare("SELECT status, first_login_at FROM portal_access WHERE contact_id = ?").bind(used!.contact_id).first<{ status: PortalStatus; first_login_at: string | null }>();
  if (!access || access.status === "suljettu") fail(403, "Pääsy Omaan salkkuun on suljettu. Ota yhteyttä yhteyshenkilöösi.");
  const session = randomToken(48);
  const cutoff = new Date(Date.now() - 86_400_000).toISOString();
  await db.batch([
    db.prepare("INSERT INTO portal_sessions (token_hash, contact_id, expires_at, last_seen_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(session), used!.contact_id, addMs(SESSION_DAYS * 86_400_000), t),
    db.prepare(
      `UPDATE portal_access SET status = 'aktiivinen', first_login_at = COALESCE(first_login_at, ?1), last_login_at = ?1, last_seen_at = ?1,
         login_count = login_count + 1 WHERE contact_id = ?2`,
    ).bind(t, used!.contact_id),
    // Siivous ilman ajastusta
    db.prepare("DELETE FROM portal_login_tokens WHERE expires_at < ?").bind(cutoff),
    db.prepare("DELETE FROM portal_sessions WHERE expires_at < ?").bind(t),
  ]);
  if (!access!.first_login_at) await log(db, null, "contact", used!.contact_id, "kirjautui ensimmäistä kertaa Omaan salkkuun");
  return c.json({ ok: true, session, expires_days: SESSION_DAYS });
});

portalIngest.post("/logout", async (c) => {
  const b = await body(c);
  const s = String(b.session ?? "");
  if (TOKEN_RE.test(s)) await c.env.DB.prepare("DELETE FROM portal_sessions WHERE token_hash = ?").bind(await sha256(s)).run();
  return c.json({ ok: true });
});

portalIngest.post("/me", async (c) => {
  const b = await body(c);
  const id = await sessionContact(c, b);
  return c.json({ ok: true, ...(await buildPortalData(c.env.DB, id)) });
});

portalIngest.post("/holding", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const id = await sessionContact(c, b);
  const dealId = Number(b.deal_id);
  const own = Number.isInteger(dealId) && await db.prepare(
    "SELECT d.id, COALESCE(d.address, d.title) AS t FROM deals d JOIN deal_buyers db ON db.deal_id = d.id WHERE d.id = ? AND db.contact_id = ? AND d.status = 'toteutunut'",
  ).bind(dealId, id).first<{ id: number; t: string | null }>();
  if (!own) fail(404, "Asuntoa ei löytynyt");
  const rent = parseEur(b.rent_eur);
  const charge = parseEur(b.charge_eur);
  if (rent === undefined) fail(400, "Tarkista vuokra");
  if (charge === undefined) fail(400, "Tarkista vastike");
  const rented = b.rented == null || b.rented === "" ? (rent ? 1 : null) : b.rented === true || b.rented === 1 || b.rented === "1" ? 1 : 0;
  const plan = HOLDING_PLANS.includes(b.plan as HoldingPlan) ? (b.plan as HoldingPlan) : null;
  await db.prepare(
    `INSERT INTO portal_holdings (deal_id, contact_id, rented, rent_eur, charge_eur, plan, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(deal_id, contact_id) DO UPDATE SET rented = excluded.rented, rent_eur = excluded.rent_eur, charge_eur = excluded.charge_eur,
       plan = excluded.plan, updated_at = excluded.updated_at`,
  ).bind(dealId, id, rented, rent ?? null, charge ?? null, plan, now()).run();
  const bits = [rented === 0 ? "tyhjillään" : rent ? `vuokra ${rent} €/kk` : null, charge ? `vastike ${charge} €/kk` : null, plan ? HOLDING_PLAN_LABELS[plan].toLowerCase() : null].filter(Boolean);
  await log(db, null, "contact", id, `päivitti Omassa salkussa asunnon ${(own as { t: string | null }).t ?? ""} tiedot${bits.length ? ` (${bits.join(", ")})` : ""}`);
  return c.json({ ok: true, ...(await buildPortalData(db, id)) });
});

const PROFILE_LABELS: Record<string, string> = {
  areas: "alueet", property_types: "talotyypit", rooms_min: "huoneita vähintään", rooms_max: "huoneita enintään",
  price_min: "hinta vähintään", price_max: "budjetti", timeline: "seuraavan oston ajankohta", financing: "rahoitus", wishes: "muut toiveet",
};

portalIngest.post("/profile", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const id = await sessionContact(c, b);
  const before = await loadProfile(db, id);
  const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? "").split(/[,;\n]/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 15).map((x) => x.slice(0, 60));
  const int = (v: unknown, max: number) => {
    if (v == null || v === "") return null;
    const n = Number(String(v).replace(/[\s €]/g, "").replace(",", "."));
    if (!Number.isFinite(n) || n < 0 || n > max) fail(400, "Tarkista luvut");
    return Math.round(n);
  };
  const p: Record<string, unknown> = {
    active: 1,
    areas: JSON.stringify("areas" in b ? list(b.areas) : before?.areas ?? []),
    property_types: JSON.stringify("property_types" in b ? list(b.property_types) : before?.property_types ?? []),
    rooms_min: "rooms_min" in b ? int(b.rooms_min, 20) : before?.rooms_min ?? null,
    rooms_max: "rooms_max" in b ? int(b.rooms_max, 20) : before?.rooms_max ?? null,
    price_min: "price_min" in b ? int(b.price_min, 50_000_000) : before?.price_min ?? null,
    price_max: "price_max" in b ? int(b.price_max, 50_000_000) : before?.price_max ?? null,
    timeline: "timeline" in b ? clip(b.timeline, 40) : before?.timeline ?? null,
    financing: "financing" in b ? clip(b.financing, 40) : before?.financing ?? null,
    wishes: "wishes" in b ? clip(b.wishes, 2000) : before?.wishes ?? null,
  };
  const cols = Object.keys(p);
  // updated_by NULL = asiakas itse (sama käytäntö kuin hakuvahdissa)
  await db.prepare(
    `INSERT INTO buyer_profiles (contact_id, ${cols.join(", ")}, updated_by, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, NULL, ?)
     ON CONFLICT(contact_id) DO UPDATE SET ${cols.map((k) => `${k} = excluded.${k}`).join(", ")}, updated_by = NULL, updated_at = excluded.updated_at`,
  ).bind(id, ...cols.map((k) => p[k]), now()).run();
  const after = await loadProfile(db, id);
  const norm = (v: unknown) => JSON.stringify(Array.isArray(v) && !v.length ? null : v ?? null);
  const changed = Object.keys(PROFILE_LABELS).filter((k) => norm((before as Record<string, unknown> | null)?.[k]) !== norm((after as unknown as Record<string, unknown>)[k]));
  if (changed.length) await log(db, null, "contact", id, `päivitti Omassa salkussa sijoitussuunnitelmaansa (${changed.map((k) => PROFILE_LABELS[k]).join(", ")})`);
  return c.json({ ok: true, ...(await buildPortalData(db, id)) });
});

portalIngest.post("/ask", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const id = await sessionContact(c, b);
  const propertyId = Number(b.property_id);
  const p = Number.isInteger(propertyId) && await db.prepare(
    "SELECT id, title, address, owner_id FROM properties WHERE id = ? AND status IN ('tuleva','markkinoinnissa','varattu')",
  ).bind(propertyId).first<{ id: number; title: string; address: string | null; owner_id: number | null }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const prop = p as { id: number; title: string; address: string | null; owner_id: number | null };
  const message = clip(b.message, 1000);
  const name = prop.address || prop.title;
  const today = now().slice(0, 10);
  const existing = await db.prepare(
    "SELECT id FROM leads WHERE contact_id = ? AND property_id = ? AND stage NOT IN ('kauppa','menetetty') ORDER BY updated_at DESC LIMIT 1",
  ).bind(id, prop.id).first<{ id: number }>();
  let leadId: number;
  if (existing) {
    leadId = existing.id;
    await db.prepare("UPDATE leads SET next_action = ?, next_action_date = ?, message = COALESCE(?, message), updated_at = ? WHERE id = ?")
      .bind("Soita: kysyi kohteesta Omassa salkussa", today, message, now(), leadId).run();
  } else {
    const owner = (await db.prepare("SELECT owner_id FROM contacts WHERE id = ?").bind(id).first<{ owner_id: number | null }>())?.owner_id ?? prop.owner_id;
    const row = await db.prepare(
      `INSERT INTO leads (contact_id, property_id, stage, source, title, message, owner_id, next_action, next_action_date, created_by, intent, form)
       VALUES (?, ?, 'uusi', 'lomake', ?, ?, ?, 'Soita: kysyi kohteesta Omassa salkussa', ?, NULL, 'yhteydenotto', 'oma_salkku') RETURNING id`,
    ).bind(id, prop.id, `Oma salkku: ${name}`, message, owner, today).first<{ id: number }>();
    leadId = row!.id;
    await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (NULL, 'lead', ?, 'created')").bind(leadId).run();
    background(c, () => onLeadCreated(hookEnv(c), leadId));
  }
  await log(db, null, "contact", id, `kysyi Omassa salkussa kohteesta ${name}`);
  return c.json({ ok: true, lead_id: leadId });
});

// ---------------------------------------------------------------------------
// CRM: myyjän näkymät
// ---------------------------------------------------------------------------

export const portal = new Hono<{ Bindings: Env; Variables: Vars }>();
portal.onError(onError);

const idParam = (c: C) => {
  const n = Number(c.req.param("id"));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};

async function portalUrl(db: D1Database, env: Env): Promise<string | null> {
  const r = await db.prepare("SELECT value FROM integration_state WHERE key = 'portal.url'").first<{ value: string }>();
  if (r?.value) return r.value;
  const site = (env.WP_SITE_URL || "https://asuntokauppa.com").replace(/\/+$/, "");
  return `${site}/oma-salkku/`;
}

portal.get("/contact/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const ct = await db.prepare("SELECT email FROM contacts WHERE id = ?").bind(id).first<{ email: string | null }>();
  if (!ct) fail(404, "Henkilöä ei löytynyt");
  const a = await db.prepare("SELECT * FROM portal_access WHERE contact_id = ?").bind(id).first<{
    status: PortalStatus; invited_at: string; invited_by: number | null; first_login_at: string | null; last_login_at: string | null; last_seen_at: string | null; login_count: number;
  }>();
  const holdings = await loadHoldings(db, id);
  const info: PortalContactInfo = {
    status: a?.status ?? null, invited_at: a?.invited_at ?? null, invited_by: a?.invited_by ?? null,
    first_login_at: a?.first_login_at ?? null, last_login_at: a?.last_login_at ?? null, last_seen_at: a?.last_seen_at ?? null,
    login_count: a?.login_count ?? 0, has_email: !!ct!.email && EMAIL_RE.test(ct!.email), deals: holdings.length,
    holdings, summary: portfolioSummary(holdings), portal_url: await portalUrl(db, c.env),
  };
  return c.json(info);
});

portal.post("/contact/:id/invite", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const ct = await db.prepare("SELECT email FROM contacts WHERE id = ?").bind(id).first<{ email: string | null }>();
  if (!ct) fail(404, "Henkilöä ei löytynyt");
  if (!ct!.email || !EMAIL_RE.test(ct!.email)) fail(400, "Lisää henkilölle ensin sähköpostiosoite. Kirjautumislinkki lähetetään siihen.");
  const me = c.get("user").id;
  const before = await db.prepare("SELECT status FROM portal_access WHERE contact_id = ?").bind(id).first<{ status: PortalStatus }>();
  await db.prepare(
    `INSERT INTO portal_access (contact_id, status, invited_by, invited_at) VALUES (?, 'kutsuttu', ?, ?)
     ON CONFLICT(contact_id) DO UPDATE SET
       status = CASE WHEN portal_access.status = 'suljettu' THEN (CASE WHEN portal_access.first_login_at IS NULL THEN 'kutsuttu' ELSE 'aktiivinen' END) ELSE portal_access.status END,
       invited_by = excluded.invited_by, invited_at = excluded.invited_at, closed_by = NULL, closed_at = NULL`,
  ).bind(id, me, now()).run();
  await log(db, me, "contact", id, before?.status === "suljettu" ? "avasi uudelleen pääsyn Omaan salkkuun" : before ? "kutsui uudelleen Omaan salkkuun" : "kutsui Omaan salkkuun");
  return c.json({ ok: true });
});

portal.post("/contact/:id/close", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const me = c.get("user").id;
  const r = await db.prepare("UPDATE portal_access SET status = 'suljettu', closed_by = ?, closed_at = ? WHERE contact_id = ? AND status != 'suljettu'")
    .bind(me, now(), id).run();
  if (!r.meta.changes) fail(404, "Henkilöllä ei ole avointa pääsyä");
  await db.batch([
    db.prepare("DELETE FROM portal_sessions WHERE contact_id = ?").bind(id),
    db.prepare("DELETE FROM portal_login_tokens WHERE contact_id = ?").bind(id),
  ]);
  await log(db, me, "contact", id, "sulki pääsyn Omaan salkkuun");
  return c.json({ ok: true });
});

portal.get("/overview", async (c) => {
  const db = c.env.DB;
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const { results } = await db.prepare(
    `SELECT a.contact_id, ct.name, ct.email, a.status, a.invited_at, a.last_login_at, a.last_seen_at, a.login_count,
       (SELECT COUNT(*) FROM deal_buyers db JOIN deals d ON d.id = db.deal_id WHERE db.contact_id = a.contact_id AND d.status = 'toteutunut') AS deals,
       (SELECT COUNT(*) FROM portal_holdings ph WHERE ph.contact_id = a.contact_id) AS filled,
       (SELECT COUNT(*) FROM leads l WHERE l.contact_id = a.contact_id AND l.form = 'oma_salkku' AND l.created_at > ?) AS asks_30d
     FROM portal_access a JOIN contacts ct ON ct.id = a.contact_id
     ORDER BY a.status = 'suljettu', COALESCE(a.last_seen_at, a.invited_at) DESC`,
  ).bind(since).all<PortalOverviewRow>();
  // Kutsuttaviksi sopivat: vähintään yksi toteutunut kauppa, sähköposti, ei vielä kutsuttu
  const { results: candidates } = await db.prepare(
    `SELECT ct.id AS contact_id, ct.name, ct.email, COUNT(DISTINCT d.id) AS deals, MAX(d.closing_date) AS last_purchase
     FROM contacts ct JOIN deal_buyers db ON db.contact_id = ct.id JOIN deals d ON d.id = db.deal_id AND d.status = 'toteutunut'
     WHERE ct.email IS NOT NULL AND ct.email LIKE '%@%' AND NOT EXISTS (SELECT 1 FROM portal_access a WHERE a.contact_id = ct.id)
     GROUP BY ct.id ORDER BY deals DESC, last_purchase DESC LIMIT 50`,
  ).all<{ contact_id: number; name: string | null; email: string; deals: number; last_purchase: string | null }>();
  return c.json({ rows: results, candidates, portal_url: await portalUrl(db, c.env) });
});
