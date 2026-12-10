// Vuokrailmoitukset ja vuokralaiset.
//
// CRM (kirjautunut käyttäjä) → /api/rentals/*:
//   GET    /listings                    kaikki vuokrailmoitukset hakijamäärineen
//   GET    /properties/:id              kohteen vuokrailmoitus (tai null) + hakijat
//   POST   /properties/:id              tee vuokrailmoitus (pohjana kohteen tiedot)
//   PATCH  /listings/:id                muokkaa vuokrakohtaisia tietoja / tilaa
//   GET    /applicants?stage=&contact_id=  vuokralaiset
//   POST   /applicants                  kirjaa vuokralainen käsin
//   PATCH  /applicants/:id              vaihe, tiedot, muistiinpanot
//   DELETE /applicants/:id              poista virheellinen kirjaus
//
// Sivusto ja myöhemmin portaalit → /api/ingest/rentals/inquiry (Bearer INGEST_TOKEN, Access ohitetaan).
//
// Vuokralaiset ovat omassa taulussaan: ne eivät luo liidejä eivätkä henkilöitä, joten myynnin raportit,
// ostajaehdotukset, mainosyleisöt ja ActiveCampaign eivät sekoitu. Jos sama sähköposti on jo henkilönä
// CRM:ssä, vuokralainen linkitetään häneen (näkyy asiakkaan sivulla).
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import {
  APPLICANT_FIELDS, APPLICANT_SOURCES, APPLICANT_STAGES, APPLICANT_STAGE_LABELS, LISTING_LABELS, LISTING_NUMBER_FIELDS,
  LISTING_TEXT_FIELDS, RENTAL_STATUSES, RENTAL_STATUS_LABELS, defaultDescription, defaultHeadline,
  type ApplicantStage, type RentalApplicant, type RentalListing, type RentalPropertyBase, type RentalStatus,
} from "../shared/rentals";
import { normalizeEmail, normalizePhone, safeEqual } from "./integrations/util";

type Env = { DB: D1Database; INGEST_TOKEN?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class RentalError extends Error {
  constructor(public status: 400 | 401 | 404 | 409, message: string) { super(message); }
}
const fail = (status: RentalError["status"], message: string): never => { throw new RentalError(status, message); };
const onError = (err: Error, c: Context) => {
  if (err instanceof RentalError) return c.json({ ok: false, error: err.message }, err.status);
  console.error(err);
  return c.json({ ok: false, error: "Palvelinvirhe" }, 500);
};

const now = () => new Date().toISOString();
const clip = (v: unknown, n: number) => (v == null || v === "" ? null : String(v).trim().slice(0, n) || null);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const body = async (c: C) => {
  if (Number(c.req.header("content-length") ?? 0) > 64_000) fail(400, "Liian suuri pyyntö");
  return (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;
};
const idParam = (c: C, name = "id") => {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};

async function log(db: D1Database, userId: number | null, entityType: "property" | "rental_applicant", id: number, kuvaus: string) {
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(userId, entityType, id, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

const LISTING_SELECT = `
  SELECT r.*, p.title AS property_title, p.address AS property_address, p.city AS property_city,
    (SELECT COUNT(*) FROM rental_applicants a WHERE a.listing_id = r.id) AS applicants_total,
    (SELECT COUNT(*) FROM rental_applicants a WHERE a.listing_id = r.id AND a.stage IN ('uusi','yhteydessa','naytto','hakemus','hyvaksytty')) AS applicants_open,
    (SELECT COUNT(*) FROM rental_applicants a WHERE a.listing_id = r.id AND a.stage = 'uusi') AS applicants_new
  FROM rental_listings r JOIN properties p ON p.id = r.property_id`;

const APPLICANT_SELECT = `
  SELECT a.*, p.title AS property_title, p.address AS property_address
  FROM rental_applicants a LEFT JOIN properties p ON p.id = a.property_id`;

async function loadListing(db: D1Database, id: number) {
  const r = await db.prepare(`${LISTING_SELECT} WHERE r.id = ?`).bind(id).first<RentalListing>();
  if (!r) fail(404, "Vuokrailmoitusta ei löytynyt");
  return r!;
}

async function loadApplicant(db: D1Database, id: number) {
  const r = await db.prepare(`${APPLICANT_SELECT} WHERE a.id = ?`).bind(id).first<RentalApplicant>();
  if (!r) fail(404, "Vuokralaista ei löytynyt");
  return r!;
}

async function contactIdFor(db: D1Database, email: string | null, phone: string | null) {
  if (!email && !phone) return null;
  const r = await db.prepare("SELECT id FROM contacts WHERE (email = ?1 AND ?1 IS NOT NULL) OR (phone = ?2 AND ?2 IS NOT NULL) ORDER BY id LIMIT 1")
    .bind(email, phone).first<{ id: number }>();
  return r?.id ?? null;
}

function cleanApplicant(b: Record<string, unknown>) {
  const email = b.email != null && b.email !== "" ? normalizeEmail(b.email) : null;
  if (b.email && !email) fail(400, "Tarkista sähköpostiosoite");
  const phone = b.phone != null && b.phone !== "" ? normalizePhone(b.phone) ?? clip(b.phone, 40) : null;
  return {
    name: clip(b.name, 120), email, phone, message: clip(b.message, 4000), move_in: clip(b.move_in, 80),
    household: clip(b.household, 300), notes: clip(b.notes, 4000),
  };
}

const who = (a: { name: string | null; email: string | null; phone: string | null }) => a.name || a.email || a.phone || "vuokralainen";

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

export const rentals = new Hono<{ Bindings: Env; Variables: Vars }>();
rentals.onError(onError);

rentals.get("/listings", async (c) => {
  const { results } = await c.env.DB.prepare(
    `${LISTING_SELECT} ORDER BY CASE r.status WHEN 'haussa' THEN 0 WHEN 'luonnos' THEN 1 WHEN 'vuokrattu' THEN 2 ELSE 3 END, r.updated_at DESC`,
  ).all<RentalListing>();
  return c.json(results);
});

rentals.get("/properties/:id", async (c) => {
  const pid = idParam(c);
  const db = c.env.DB;
  const listing = await db.prepare(`${LISTING_SELECT} WHERE r.property_id = ?`).bind(pid).first<RentalListing>();
  const applicants = listing
    ? (await db.prepare(`${APPLICANT_SELECT} WHERE a.listing_id = ? ORDER BY a.created_at DESC`).bind(listing.id).all<RentalApplicant>()).results
    : [];
  const images = await db.prepare("SELECT COUNT(*) AS n FROM property_files WHERE property_id = ? AND kind = 'kuva'").bind(pid).first<{ n: number }>();
  return c.json({ listing: listing ?? null, applicants, image_count: images?.n ?? 0 });
});

rentals.post("/properties/:id", async (c) => {
  const pid = idParam(c);
  const db = c.env.DB;
  const p = await db.prepare("SELECT * FROM properties WHERE id = ?").bind(pid).first<RentalPropertyBase & { owner_id: number | null }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const existing = await db.prepare("SELECT id FROM rental_listings WHERE property_id = ?").bind(pid).first<{ id: number }>();
  if (existing) return c.json(await loadListing(db, existing.id));
  const user = c.get("user");
  // Pohjana kohteen tiedot: vuokra sijoituslaskelmasta, vakuudeksi oletuksena kahden kuukauden vuokra.
  const rent = p!.rent ?? null;
  const row = await db.prepare(
    `INSERT INTO rental_listings (property_id, headline, description, rent, deposit, contact_user_id, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(pid, defaultHeadline(p!), defaultDescription(p!), rent, rent != null ? Math.round(rent * 2) : null, p!.owner_id ?? user.id, user.id, user.id)
    .first<{ id: number }>();
  await log(db, user.id, "property", pid, "teki kohteelle vuokrailmoituksen (luonnos)");
  return c.json(await loadListing(db, row!.id), 201);
});

rentals.patch("/listings/:id", async (c) => {
  const id = idParam(c);
  const db = c.env.DB;
  const cur = await loadListing(db, id);
  const b = await body(c);
  const set: Record<string, unknown> = {};
  for (const k of LISTING_TEXT_FIELDS) {
    if (!(k in b)) continue;
    const max = k === "description" ? 8000 : k === "headline" ? 160 : 400;
    const v = clip(b[k], max);
    if ((k === "available_from" || k === "lease_end") && v && !DAY_RE.test(v)) fail(400, "Anna päivä muodossa VVVV-KK-PP");
    set[k] = v;
  }
  for (const k of LISTING_NUMBER_FIELDS) {
    if (!(k in b)) continue;
    const v = b[k] == null || b[k] === "" ? null : Number(b[k]);
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 100_000)) fail(400, "Tarkista summa");
    set[k] = v;
  }
  if ("lease_type" in b) {
    if (b.lease_type !== "toistaiseksi" && b.lease_type !== "maaraaikainen") fail(400, "Tuntematon sopimustyyppi");
    set.lease_type = b.lease_type;
  }
  if ("furnished" in b) set.furnished = b.furnished ? 1 : 0;
  if ("contact_user_id" in b) set.contact_user_id = b.contact_user_id == null || b.contact_user_id === "" ? null : Number(b.contact_user_id) || null;
  if ("status" in b) {
    if (!RENTAL_STATUSES.includes(b.status as RentalStatus)) fail(400, "Tuntematon tila");
    set.status = b.status;
    if (b.status === "haussa" && !cur.published_at) set.published_at = now();
    if (b.status === "vuokrattu") set.rented_at = now();
    if (b.status === "haussa" && cur.status === "vuokrattu") set.rented_at = null;
  }
  const keys = Object.keys(set).filter((k) => (set[k] ?? null) !== ((cur as unknown as Record<string, unknown>)[k] ?? null));
  if (!keys.length) return c.json(cur);
  const user = c.get("user");
  keys.push("updated_by", "updated_at");
  set.updated_by = user.id;
  set.updated_at = now();
  await db.prepare(`UPDATE rental_listings SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`)
    .bind(...keys.map((k) => set[k] as string | number | null), id).run();
  const changed = keys.filter((k) => k in LISTING_LABELS);
  const desc = set.status && set.status !== cur.status
    ? `muutti vuokrailmoituksen tilaksi ${RENTAL_STATUS_LABELS[set.status as RentalStatus]}`
    : `muokkasi vuokrailmoitusta (${changed.map((k) => LISTING_LABELS[k]).join(", ")})`;
  await log(db, user.id, "property", cur.property_id, desc);
  return c.json(await loadListing(db, id));
});

rentals.get("/applicants", async (c) => {
  const stage = c.req.query("stage");
  const contactId = Number(c.req.query("contact_id") ?? 0);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (stage === "avoimet") where.push("a.stage IN ('uusi','yhteydessa','naytto','hakemus','hyvaksytty')");
  else if (stage && APPLICANT_STAGES.includes(stage as ApplicantStage)) { where.push("a.stage = ?"); args.push(stage); }
  if (contactId > 0) { where.push("a.contact_id = ?"); args.push(contactId); }
  const { results } = await c.env.DB.prepare(
    `${APPLICANT_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY a.created_at DESC LIMIT 500`,
  ).bind(...args).all<RentalApplicant>();
  return c.json(results);
});

rentals.post("/applicants", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const a = cleanApplicant(b);
  if (!a.name && !a.email && !a.phone) fail(400, "Anna vähintään nimi, sähköposti tai puhelinnumero");
  const listingId = Number(b.listing_id) || null;
  const listing = listingId ? await loadListing(db, listingId) : null;
  const source = APPLICANT_SOURCES.includes(b.source as never) ? String(b.source) : "manuaalinen";
  const user = c.get("user");
  const row = await db.prepare(
    `INSERT INTO rental_applicants (listing_id, property_id, contact_id, name, email, phone, message, source, move_in, household, notes, owner_id, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(listing?.id ?? null, listing?.property_id ?? null, await contactIdFor(db, a.email, a.phone), a.name, a.email, a.phone, a.message,
    source, a.move_in, a.household, a.notes, listing?.contact_user_id ?? user.id, user.id).first<{ id: number }>();
  await log(db, user.id, "rental_applicant", row!.id, `kirjasi vuokralaisen ${who(a)}${listing ? ` kohteeseen ${listing.property_title}` : ""}`);
  return c.json(await loadApplicant(db, row!.id), 201);
});

rentals.patch("/applicants/:id", async (c) => {
  const id = idParam(c);
  const db = c.env.DB;
  const cur = await loadApplicant(db, id);
  const b = await body(c);
  const set: Record<string, unknown> = {};
  const clean = cleanApplicant({ ...cur, ...b });
  for (const k of APPLICANT_FIELDS) if (k in b) set[k] = clean[k];
  if ("stage" in b) {
    if (!APPLICANT_STAGES.includes(b.stage as ApplicantStage)) fail(400, "Tuntematon vaihe");
    set.stage = b.stage;
  }
  if ("owner_id" in b) set.owner_id = Number(b.owner_id) || null;
  if ("email" in set || "phone" in set) set.contact_id = cur.contact_id ?? await contactIdFor(db, clean.email, clean.phone);
  const keys = Object.keys(set).filter((k) => (set[k] ?? null) !== ((cur as unknown as Record<string, unknown>)[k] ?? null));
  if (!keys.length) return c.json(cur);
  const user = c.get("user");
  set.updated_at = now();
  keys.push("updated_at");
  await db.prepare(`UPDATE rental_applicants SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`)
    .bind(...keys.map((k) => set[k] as string | number | null), id).run();
  if (set.stage && set.stage !== cur.stage) {
    await log(db, user.id, "rental_applicant", id, `siirsi vuokralaisen ${who({ ...cur, ...clean })} vaiheeseen ${APPLICANT_STAGE_LABELS[set.stage as ApplicantStage]}`);
  } else {
    await log(db, user.id, "rental_applicant", id, `päivitti vuokralaisen ${who({ ...cur, ...clean })} tietoja`);
  }
  return c.json(await loadApplicant(db, id));
});

rentals.delete("/applicants/:id", async (c) => {
  const id = idParam(c);
  const db = c.env.DB;
  const cur = await loadApplicant(db, id);
  await db.prepare("DELETE FROM rental_applicants WHERE id = ?").bind(id).run();
  await log(db, c.get("user").id, cur.property_id ? "property" : "rental_applicant", cur.property_id ?? id, `poisti vuokralaisen ${who(cur)}`);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Sivusto ja portaalit
// ---------------------------------------------------------------------------

export const rentalsIngest = new Hono<{ Bindings: Env; Variables: Vars }>();
rentalsIngest.onError(onError);

rentalsIngest.use("*", async (c, next) => {
  const token = c.env.INGEST_TOKEN;
  const given = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!token || !given || !safeEqual(given, token)) fail(401, "Virheellinen integraatiotunniste");
  await next();
});

/**
 * Vuokralaisen yhteydenotto. Kohde tunnistetaan site_ref-, site_url- tai property_id-kentästä.
 * { site_ref?, site_url?, property_id?, name?, email?, phone?, message?, move_in?, household?,
 *   source?: "sivusto" | "vuokraovi" | "oikotie" | "vuokranet" | "sahkoposti" | "muu", external_ref? }
 * Sama external_ref samasta lähteestä tai sama sähköposti samaan kohteeseen 7 päivän sisällä ei tee tuplaa.
 */
rentalsIngest.post("/inquiry", async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const a = cleanApplicant(b);
  if (!a.email && !a.phone) fail(400, "Sähköposti tai puhelinnumero puuttuu");
  const source = APPLICANT_SOURCES.includes(b.source as never) && b.source !== "manuaalinen" ? String(b.source) : "sivusto";
  const externalRef = clip(b.external_ref, 200);
  const prop = await db.prepare(
    "SELECT id, title FROM properties WHERE (id = ?1 AND ?1 > 0) OR (site_ref = ?2 AND ?2 IS NOT NULL) OR (site_url = ?3 AND ?3 IS NOT NULL) LIMIT 1",
  ).bind(Number(b.property_id) || 0, clip(b.site_ref, 200), clip(b.site_url, 500)).first<{ id: number; title: string }>();
  const listing = prop
    ? await db.prepare("SELECT id, contact_user_id FROM rental_listings WHERE property_id = ?").bind(prop.id).first<{ id: number; contact_user_id: number | null }>()
    : null;

  const dup = externalRef
    ? await db.prepare("SELECT id FROM rental_applicants WHERE source = ? AND external_ref = ?").bind(source, externalRef).first<{ id: number }>()
    : a.email
      ? await db.prepare("SELECT id FROM rental_applicants WHERE email = ? AND COALESCE(property_id, 0) = ? AND created_at > ?")
        .bind(a.email, prop?.id ?? 0, new Date(Date.now() - 7 * 86_400_000).toISOString()).first<{ id: number }>()
      : null;
  if (dup) {
    if (a.message) {
      await db.prepare("UPDATE rental_applicants SET message = TRIM(COALESCE(message, '') || char(10) || char(10) || ?), updated_at = ? WHERE id = ?")
        .bind(a.message, now(), dup.id).run();
    }
    return c.json({ ok: true, id: dup.id, duplicate: true });
  }

  const row = await db.prepare(
    `INSERT INTO rental_applicants (listing_id, property_id, contact_id, name, email, phone, message, source, move_in, household, owner_id, external_ref)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(listing?.id ?? null, prop?.id ?? null, await contactIdFor(db, a.email, a.phone), a.name, a.email, a.phone, a.message,
    source, a.move_in, a.household, listing?.contact_user_id ?? null, externalRef).first<{ id: number }>();
  await log(db, null, "rental_applicant", row!.id, `uusi vuokralainen ${who(a)} (${source})${prop ? ` kohteeseen ${prop.title}` : ""}`);
  return c.json({ ok: true, id: row!.id, property_id: prop?.id ?? null }, 201);
});
