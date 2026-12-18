// Kohteiden julkaisu Etuoveen, Oikotielle ja Vuokraoveen.
//
// CRM (kirjautunut käyttäjä) → /api/portals/*:
//   GET   /status                         syötteiden osoitteet, tunnukset ja viimeisimmät haut (johto/ylläpitäjä)
//   PATCH /settings                       portaalien tunnukset, vaihe ja yhteyshenkilö (johto/ylläpitäjä)
//   GET   /properties/:id                 kohteen portaalit, puuttuvat tiedot ja lisätiedot
//   PATCH /properties/:id                 { portal_data?, enabled?: { etuovi: true, ... } }
//   GET   /properties/:id/preview/:feed   kohteen ilmoitus portaalin muodossa (XML) tarkistettavaksi
//
// Portaalit → /api/ingest/portals/:feed/:token.xml (Access ohitetaan). Tunniste on johdettu INGEST_TOKENista,
// joten jokaisella syötteellä on oma osoitteensa eikä INGEST_TOKEN näy portaaleille.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../../shared/constants";
import {
  FEEDS, FEED_LABELS, PORTALS, PORTAL_FEED, PORTAL_KIND, PORTAL_LABELS, SALE_VISIBLE_STATUSES, STAGE_LABELS,
  cleanPortalData, cleanSettings, defaultSettings, parsePortalData, rentalMissing, saleMissing, settingsMissing,
  type Feed, type FeedFetch, type Portal, type PortalPropertyBase, type PortalRow, type PortalSettings,
  type PortalStatus, type PropertyPortals,
} from "../../shared/portals";
import type { RentalListing } from "../../shared/rentals";
import { safeEqual } from "../integrations/util";
import { etuoviFeed, oikotieFeed, vuokraoviFeed, type FeedImage, type FeedItem } from "./xml";

type Env = { DB: D1Database; INGEST_TOKEN?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class PortalError extends Error {
  status: 400 | 403 | 404;
  constructor(status: 400 | 403 | 404, message: string) { super(message); this.status = status; }
}
const fail = (status: PortalError["status"], message: string): never => { throw new PortalError(status, message); };
const onError = (err: Error, c: Context) => {
  if (err instanceof PortalError) return c.json({ ok: false, error: err.message }, err.status);
  console.error(err);
  return c.json({ ok: false, error: "Palvelinvirhe" }, 500);
};
const now = () => new Date().toISOString();
const isManager = (u: User) => !!u.is_admin || u.role === "johto";
const idParam = (c: C) => {
  const n = Number(c.req.param("id"));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};
const isFeed = (v: string): v is Feed => (FEEDS as readonly string[]).includes(v);

// --- asetukset ja syötteiden tunnisteet --------------------------------------

const SETTINGS_KEY = "portals.settings";

export async function loadSettings(db: D1Database): Promise<PortalSettings> {
  const row = await db.prepare("SELECT value FROM integration_state WHERE key = ?").bind(SETTINGS_KEY).first<{ value: string }>();
  if (!row) return defaultSettings();
  try { return cleanSettings(JSON.parse(row.value)); } catch { return defaultSettings(); }
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Syötteen salainen tunniste osoitteessa. Vaihtuu, jos INGEST_TOKEN vaihdetaan. */
export async function feedToken(secret: string, feed: Feed): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("portaali:" + secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(feed)))).slice(0, 32);
}

// --- kohteiden haku syötteeseen ----------------------------------------------

const BASE_COLS = `p.id, p.title, p.address, p.postal_code, p.city, p.district, p.property_type, p.room_count, p.rooms, p.size_m2,
  p.price, p.sale_price, p.company_loan, p.maintenance_fee, p.financing_fee, p.rent, p.floor, p.housing_company, p.plot,
  p.plot_rent, p.sales_text, p.image_url, p.status, p.site_url, p.portal_data`;

type BaseRow = PortalPropertyBase & { title: string; portal_data: string };

const MAX_IMAGES = 40;
const IMAGE_RE = /\.(jpe?g|png|gif|webp)$/i;

/** Kuvat CRM:n tiedostoista järjestyksessä; jos niitä ei ole, kansikuva. Pohjakuva tunnistetaan nimestä. */
async function loadImages(db: D1Database, rows: BaseRow[]): Promise<Map<number, FeedImage[]>> {
  const out = new Map<number, FeedImage[]>();
  if (!rows.length) return out;
  const ids = rows.map((r) => r.id);
  const files: { property_id: number; url: string; name: string | null; label: string | null }[] = [];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const res = await db.prepare(
      `SELECT property_id, url, name, label FROM property_files
       WHERE kind = 'kuva' AND property_id IN (${chunk.map(() => "?").join(",")}) ORDER BY property_id, sort, id`,
    ).bind(...chunk).all<{ property_id: number; url: string; name: string | null; label: string | null }>();
    files.push(...res.results);
  }
  for (const f of files) {
    if (!/^https?:\/\//.test(f.url) || !IMAGE_RE.test(f.url.split("?")[0])) continue;
    const list = out.get(f.property_id) ?? [];
    if (list.length >= MAX_IMAGES) continue;
    list.push({ url: f.url, name: f.name, floorPlan: /pohja/i.test(`${f.name ?? ""} ${f.label ?? ""} ${f.url}`) });
    out.set(f.property_id, list);
  }
  for (const r of rows) {
    if (!out.has(r.id) && r.image_url && /^https?:\/\//.test(r.image_url)) out.set(r.id, [{ url: r.image_url, name: null, floorPlan: false }]);
  }
  return out;
}

function toItem(r: BaseRow, images: Map<number, FeedImage[]>, rental?: RentalListing | null): FeedItem {
  const { portal_data, ...p } = r;
  return { p, data: parsePortalData(portal_data), images: images.get(r.id) ?? [], rental };
}

/** Myyntikohteet, jotka on valittu portaaliin ja ovat markkinoinnissa (tai varattuja). */
async function saleItems(db: D1Database, portal: Portal, onlyId?: number): Promise<FeedItem[]> {
  const statuses = SALE_VISIBLE_STATUSES.map(() => "?").join(",");
  const res = await db.prepare(
    `SELECT ${BASE_COLS} FROM properties p
     JOIN property_portals pp ON pp.property_id = p.id AND pp.portal = ? AND pp.enabled = 1
     WHERE p.status IN (${statuses}) AND p.holding_use IS NULL
       AND (p.publish_at IS NULL OR p.publish_at <= ?) ${onlyId ? "AND p.id = ?" : ""}
     ORDER BY p.id`,
  ).bind(portal, ...SALE_VISIBLE_STATUSES, now(), ...(onlyId ? [onlyId] : [])).all<BaseRow>();
  const images = await loadImages(db, res.results);
  return res.results.map((r) => toItem(r, images));
}

/** Vuokrailmoitukset, jotka ovat haussa ja on valittu portaaliin. Kohteen myyntitila ei vaikuta. */
async function rentalItems(db: D1Database, portal: Portal, onlyId?: number): Promise<FeedItem[]> {
  const res = await db.prepare(
    `SELECT ${BASE_COLS}, r.id AS r_id FROM properties p
     JOIN property_portals pp ON pp.property_id = p.id AND pp.portal = ? AND pp.enabled = 1
     JOIN rental_listings r ON r.property_id = p.id AND r.status = 'haussa'
     ${onlyId ? "WHERE p.id = ?" : ""} ORDER BY p.id`,
  ).bind(portal, ...(onlyId ? [onlyId] : [])).all<BaseRow & { r_id: number }>();
  if (!res.results.length) return [];
  const rentals = new Map<number, RentalListing>();
  const ids = res.results.map((r) => r.r_id);
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const rr = await db.prepare(`SELECT * FROM rental_listings WHERE id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<RentalListing>();
    for (const l of rr.results) rentals.set(l.property_id, l);
  }
  const images = await loadImages(db, res.results);
  return res.results.map(({ r_id: _r, ...r }) => toItem(r, images, rentals.get(r.id)));
}

/** Koko syöte (tai yhden kohteen esikatselu). */
export async function buildFeed(db: D1Database, feed: Feed, cfg: PortalSettings, onlyId?: number): Promise<{ xml: string; count: number }> {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Helsinki" });
  if (feed === "etuovi") return etuoviFeed(await saleItems(db, "etuovi", onlyId), cfg);
  if (feed === "vuokraovi") return vuokraoviFeed(await rentalItems(db, "vuokraovi", onlyId), cfg, today);
  return oikotieFeed(await saleItems(db, "oikotie", onlyId), await rentalItems(db, "oikotie_vuokra", onlyId), cfg);
}

async function log(db: D1Database, userId: number, propertyId: number, kuvaus: string) {
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'property', ?, 'marketing', ?)")
    .bind(userId, propertyId, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

// =============================================================================
// CRM
// =============================================================================

export const portals = new Hono<{ Bindings: Env; Variables: Vars }>();
portals.onError(onError);

portals.get("/status", async (c) => {
  if (!isManager(c.get("user"))) fail(403, "Vain johto ja ylläpitäjä näkevät portaalien asetukset");
  const db = c.env.DB;
  const settings = await loadSettings(db);
  const origin = new URL(c.req.url).origin;
  const secret = c.env.INGEST_TOKEN ?? "";
  const recent = (await db.prepare("SELECT feed, at, items, user_agent FROM portal_fetches ORDER BY id DESC LIMIT 30").all<FeedFetch>()).results;
  const feeds: PortalStatus["feeds"] = [];
  for (const feed of FEEDS) {
    const built = await buildFeed(db, feed, settings);
    const last = await db.prepare("SELECT feed, at, items, user_agent FROM portal_fetches WHERE feed = ? ORDER BY id DESC LIMIT 1").bind(feed).first<FeedFetch>();
    feeds.push({
      feed,
      url: secret ? `${origin}/api/ingest/portals/${feed}/${await feedToken(secret, feed)}.xml` : null,
      missing: settingsMissing(settings, feed),
      items: built.count,
      last_fetch: last ?? null,
    });
  }
  return c.json({ settings, feeds, recent, token_ready: !!secret } satisfies PortalStatus);
});

portals.patch("/settings", async (c) => {
  const user = c.get("user");
  if (!isManager(user)) fail(403, "Vain johto ja ylläpitäjä voivat muuttaa portaalien asetuksia");
  const before = await loadSettings(c.env.DB);
  const settings = cleanSettings(await c.req.json().catch(() => ({})));
  if (settings.contact.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.contact.email)) fail(400, "Tarkista yhteydenottojen sähköposti");
  for (const feed of FEEDS) {
    if (settings[feed].stage !== "pois" && settingsMissing(settings, feed).length) {
      fail(400, `${FEED_LABELS[feed]}: lisää ensin ${settingsMissing(settings, feed).join(" ja ")}`);
    }
  }
  const t = now();
  await c.env.DB.prepare(
    `INSERT INTO integration_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(SETTINGS_KEY, JSON.stringify(settings), t).run();
  const changed = FEEDS.filter((f) => before[f].stage !== settings[f].stage);
  for (const f of changed) {
    await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'portals', 0, 'marketing', ?)")
      .bind(user.id, JSON.stringify({ kuvaus: [null, `${FEED_LABELS[f]}-siirto: ${STAGE_LABELS[before[f].stage]} → ${STAGE_LABELS[settings[f].stage]}`] })).run();
  }
  return c.json({ ok: true, settings });
});

async function propertyPortals(db: D1Database, id: number): Promise<PropertyPortals> {
  const p = await db.prepare(`SELECT ${BASE_COLS}, p.source, p.holding_use, p.publish_at FROM properties p WHERE p.id = ?`).bind(id)
    .first<BaseRow & { source: string | null; holding_use: string | null; publish_at: string | null }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const prop = p!;
  const settings = await loadSettings(db);
  const sel = (await db.prepare("SELECT portal, enabled, first_enabled_at FROM property_portals WHERE property_id = ?").bind(id)
    .all<{ portal: Portal; enabled: number; first_enabled_at: string | null }>()).results;
  const rental = await db.prepare("SELECT status, rent FROM rental_listings WHERE property_id = ?").bind(id)
    .first<{ status: string; rent: number | null }>();
  const images = (await loadImages(db, [prop])).get(id)?.length ?? 0;
  const saleOk = SALE_VISIBLE_STATUSES.includes(prop.status) && !prop.holding_use && (!prop.publish_at || prop.publish_at <= now());
  const rows: PortalRow[] = PORTALS.map((portal) => {
    const s = sel.find((r) => r.portal === portal);
    const enabled = !!s?.enabled;
    const kind = PORTAL_KIND[portal];
    const missing = kind === "myynti" ? saleMissing(prop, images) : rentalMissing(prop, rental?.rent ?? null, images);
    const stage = settings[PORTAL_FEED[portal]].stage;
    let reason: string | null = null;
    if (stage === "pois") reason = `${FEED_LABELS[PORTAL_FEED[portal]]}-siirto ei ole vielä käytössä (Asetukset → Portaalit)`;
    else if (missing.length) reason = "Tietoja puuttuu";
    else if (kind === "myynti" && !saleOk) reason = prop.holding_use ? "Kohde ei ole myynnissä" : prop.publish_at && prop.publish_at > now() ? "Julkaisu on ajastettu" : "Kohde ei ole markkinoinnissa";
    else if (kind === "vuokra" && rental?.status !== "haussa") reason = rental ? "Vuokrailmoitus ei ole haussa" : "Kohteella ei ole vuokrailmoitusta";
    return { portal, enabled, in_feed: enabled && !reason, missing, reason, first_enabled_at: s?.first_enabled_at ?? null };
  });
  return {
    portal_data: parsePortalData(prop.portal_data),
    rows,
    has_rental: !!rental,
    rental_status: rental?.status ?? null,
    images,
    linear: prop.source === "linear",
    settings: { etuovi: settings.etuovi.stage, oikotie: settings.oikotie.stage, vuokraovi: settings.vuokraovi.stage },
  };
}

portals.get("/properties/:id", async (c) => c.json(await propertyPortals(c.env.DB, idParam(c))));

portals.patch("/properties/:id", async (c) => {
  const id = idParam(c);
  const user = c.get("user");
  const db = c.env.DB;
  if (Number(c.req.header("content-length") ?? 0) > 64_000) fail(400, "Liian suuri pyyntö");
  const body = (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;
  const cur = await db.prepare("SELECT portal_data FROM properties WHERE id = ?").bind(id).first<{ portal_data: string }>();
  if (!cur) fail(404, "Kohdetta ei löytynyt");
  const t = now();
  if (body.portal_data !== undefined) {
    const { data, error } = cleanPortalData(body.portal_data, parsePortalData(cur!.portal_data));
    if (error) fail(400, error);
    await db.prepare("UPDATE properties SET portal_data = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(data), t, id).run();
  }
  if (body.enabled && typeof body.enabled === "object") {
    for (const [portal, on] of Object.entries(body.enabled as Record<string, unknown>)) {
      if (!(PORTALS as readonly string[]).includes(portal)) continue;
      const p = portal as Portal;
      const prev = await db.prepare("SELECT enabled FROM property_portals WHERE property_id = ? AND portal = ?").bind(id, p).first<{ enabled: number }>();
      if (!!prev?.enabled === !!on) continue;
      await db.prepare(
        `INSERT INTO property_portals (property_id, portal, enabled, first_enabled_at, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(property_id, portal) DO UPDATE SET enabled = excluded.enabled, updated_by = excluded.updated_by,
           updated_at = excluded.updated_at, first_enabled_at = COALESCE(property_portals.first_enabled_at, excluded.first_enabled_at)`,
      ).bind(id, p, on ? 1 : 0, on ? t : null, user.id, user.id, t, t).run();
      await log(db, user.id, id, on ? `Kohde valittiin portaaliin ${PORTAL_LABELS[p]}` : `Kohde otettiin pois portaalista ${PORTAL_LABELS[p]}`);
    }
  }
  return c.json(await propertyPortals(db, id));
});

portals.get("/properties/:id/preview/:feed", async (c) => {
  const id = idParam(c);
  const feed = c.req.param("feed");
  if (!isFeed(feed)) fail(404, "Tuntematon portaali");
  const settings = await loadSettings(c.env.DB);
  const { xml, count } = await buildFeed(c.env.DB, feed as Feed, settings, id);
  return c.body(xml, 200, {
    "content-type": "text/plain; charset=utf-8",
    "x-items": String(count),
    "cache-control": "no-store",
  });
});

// =============================================================================
// Portaalien nouto
// =============================================================================

export const portalsIngest = new Hono<{ Bindings: Env; Variables: Vars }>();
portalsIngest.onError(onError);

portalsIngest.get("/:feed/:file", async (c) => {
  const feed = c.req.param("feed");
  const token = c.req.param("file").replace(/\.xml$/, "");
  const secret = c.env.INGEST_TOKEN;
  if (!secret || !isFeed(feed) || !safeEqual(token, await feedToken(secret, feed))) return c.text("Not found", 404);
  const db = c.env.DB;
  const settings = await loadSettings(db);
  if (settings[feed].stage === "pois" || settingsMissing(settings, feed).length) return c.text("Siirto ei ole käytössä", 404);
  const { xml, count } = await buildFeed(db, feed, settings);
  await db.prepare("INSERT INTO portal_fetches (feed, items, user_agent, ip) VALUES (?, ?, ?, ?)")
    .bind(feed, count, (c.req.header("user-agent") ?? "").slice(0, 200) || null, c.req.header("cf-connecting-ip") ?? null).run();
  await db.prepare("DELETE FROM portal_fetches WHERE id <= (SELECT MAX(id) - 500 FROM portal_fetches)").run();
  return c.body(xml, 200, { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" });
});
