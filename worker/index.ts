import { Hono } from "hono";
import type { Context, Next } from "hono";
import { verifyAccessJwt, nameFromEmail } from "./auth";
import { createPreview } from "./propertyPreview";
import { apiSecurityHeaders, auditTarget, ingestTokenOk, isLocalRequest, sameOriginOnly, writeAudit } from "./security";
import { ensureMigrated } from "./migrate";
import { leadRoutes } from "./leads";
import { propertyMergeRoutes } from "./propertyMerge";
import integrationRoutes from "./integrations/routes";
import { marketing, marketingIngest } from "./marketing";
import contracts from "./contracts";
import { reports } from "./reports";
import sales from "./sales";
import { alerts, alertsIngest } from "./alerts";
import ideas from "./ideas";
import { rentals, rentalsIngest } from "./rentals";
import { portals, portalsIngest } from "./portals/routes";
import { emailQuality } from "./emailQuality/routes";
import { mdata, mdataIngest } from "./mdata/routes";
import { maybeBackgroundSync, runScheduled } from "./mdata/cron";
import { digests, maybeRunDigests } from "./digests";
import { profit } from "./profit";
import { adSignals } from "./adSignals/routes";
import { maybeSignalsSync } from "./adSignals/run";
import { propertySyncIngest, notifySite, affectsSite, isNative, parseCrmFields } from "./propertySync";
import { publishRoutes, publishIngest } from "./sitePublish";
import { holdings, applyHolding, HoldingError, getHoldingUses } from "./holdings";
import { addressKey, addressOnlyKey, resolveHoldingUse, sameApartment } from "../shared/propertyImport";
import { holdingLabel } from "../shared/holdings";
import { SYNC_COLUMNS, crmSiteRef } from "../shared/propertySync";
import {
  ISSUE_STATUSES,
  PROPERTY_STATUSES,
  ROLES,
  type User,
} from "../shared/constants";

type Env = {
  DB: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  DEV_USER_EMAIL?: string;
  INGEST_TOKEN?: string;
  WP_SITE_URL?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  CRM_URL?: string;
};
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

const app = new Hono<{ Bindings: Env; Variables: Vars }>().basePath("/api");

const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

// Tietoturvaotsakkeet ja välimuistin esto kaikkiin rajapinnan vastauksiin (worker/security.ts)
app.use("*", apiSecurityHeaders);

app.use("*", async (c, next) => {
  await ensureMigrated(c.env.DB);
  // Aamukoosteet ja myyjäraportit lähetetään taustalla, kun ne erääntyvät (ks. worker/digests/index.ts).
  try {
    maybeRunDigests(c.env, c.executionCtx, new URL(c.req.url).origin);
  } catch (e) {
    console.error("Koosteiden tarkistus epäonnistui", e);
  }
  await next();
});

// ---------------------------------------------------------------------------
// Integraatiot (WordPress-lisäosa). Suojattu jaetulla salaisuudella, ei Accessilla.
// ---------------------------------------------------------------------------

async function requireIngestToken(c: C, next: Next) {
  if (!ingestTokenOk(c.env.INGEST_TOKEN, c.req.header("authorization"))) throw new HttpError(401, "Virheellinen integraatiotunniste");
  await next();
}

// Kohdesivun katselu: { site_ref?: string, site_url?: string, views?: number, day?: "YYYY-MM-DD" }
app.post("/ingest/view", requireIngestToken, async (c) => {
  const body = await c.req.json<{ site_ref?: string; site_url?: string; views?: number; day?: string }>();
  const views = Math.max(1, Math.min(10000, Math.floor(body.views ?? 1)));
  const day = body.day && /^\d{4}-\d{2}-\d{2}$/.test(body.day) ? body.day : today();
  const prop = await c.env.DB.prepare(
    "SELECT id FROM properties WHERE (site_ref = ?1 AND ?1 IS NOT NULL) OR (site_url = ?2 AND ?2 IS NOT NULL) LIMIT 1",
  )
    .bind(body.site_ref ?? null, body.site_url ?? null)
    .first<{ id: number }>();
  if (!prop) return c.json({ ok: false, error: "Kohdetta ei löytynyt" }, 404);
  await c.env.DB.prepare(
    `INSERT INTO property_views (property_id, day, views) VALUES (?, ?, ?)
     ON CONFLICT(property_id, day) DO UPDATE SET views = views + excluded.views`,
  )
    .bind(prop.id, day, views)
    .run();
  return c.json({ ok: true, property_id: prop.id });
});

// Markkinoinnin automaattinen data (mainosalustat, ActiveCampaign), ks. worker/marketing.ts
app.route("/ingest/marketing", marketingIngest);
// Kohteiden synkka WordPressin kanssa, ks. worker/propertySync.ts
app.route("/ingest/properties", propertySyncIngest);
// Taloyhtiösivujen esikatselu sivustolle (lisäosa 4.51.0), ks. worker/sitePublish.ts
app.route("/ingest/housing", publishIngest);
// Markkinointidata skripteiltä (Google Ads, Google Analytics / Search Console), ks. worker/mdata/routes.ts
app.route("/ingest/mdata", mdataIngest);
// Hakuvahti ja suosikit sivustolta, ks. worker/alerts.ts
app.route("/ingest/alerts", alertsIngest);
// Vuokralaisten yhteydenotot sivustolta ja myöhemmin portaaleista, ks. worker/rentals.ts
app.route("/ingest/rentals", rentalsIngest);
// Etuovi, Oikotie ja Vuokraovi hakevat kohteet täältä, ks. worker/portals/routes.ts
app.route("/ingest/portals", portalsIngest);

// ---------------------------------------------------------------------------
// Kirjautunut käyttäjä
// ---------------------------------------------------------------------------

app.use("*", async (c, next) => {
  if (c.req.path.startsWith("/api/ingest/")) return next();
  const csrf = sameOriginOnly(c);
  if (csrf) throw new HttpError(403, csrf);
  let email: string | null = null;
  // DEV_USER_EMAIL ohittaa kirjautumisen vain paikallisessa kehityksessä, ei koskaan julkisessa osoitteessa.
  if (c.env.DEV_USER_EMAIL && isLocalRequest(c.req.url)) {
    email = c.env.DEV_USER_EMAIL.toLowerCase();
  } else {
    if (!c.env.ACCESS_TEAM_DOMAIN) {
      throw new HttpError(
        401,
        "Kirjautumista ei ole vielä otettu käyttöön. Ylläpitäjä: aseta ACCESS_TEAM_DOMAIN (ohje README:ssä).",
      );
    }
    // Access lähettää tunnisteen otsakkeessa. Kun Worker on suojattu Workerin omalta Access-välilehdeltä
    // ja käyttää staattisia tiedostoja, otsake voi puuttua, joten luetaan myös selaimen CF_Authorization-eväste.
    const cookieToken = (c.req.header("cookie") ?? "")
      .split(/;\s*/)
      .find((p) => p.startsWith("CF_Authorization="))
      ?.slice("CF_Authorization=".length);
    const token = c.req.header("cf-access-jwt-assertion") || cookieToken;
    if (!token) {
      throw new HttpError(401, "Kirjautumistietoa ei saatu. Ylläpitäjä: tarkista, että Workerin Access-välilehdellä on valittu \"Protect this Worker behind Access\".");
    }
    try {
      email = await verifyAccessJwt(token, c.env.ACCESS_TEAM_DOMAIN, c.env.ACCESS_AUD ?? "");
    } catch (e) {
      throw new HttpError(401, `Kirjautuminen epäonnistui: ${(e as Error).message}`);
    }
  }
  let user = await c.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<User>();
  if (!user) {
    // Ensimmäinen kirjautuja saa ylläpitäjän oikeudet. Muut uudet tunnukset luodaan suljettuina:
    // ylläpitäjä ottaa ne käyttöön Tiimi-sivulla, joten pelkkä @ap-kodit.fi-osoite ei avaa asiakastietoja.
    const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
    const isAdmin = (count?.n ?? 0) === 0 ? 1 : 0;
    user = await c.env.DB.prepare(
      "INSERT INTO users (email, name, role, is_admin, active) VALUES (?, ?, ?, ?, ?) RETURNING *",
    )
      .bind(email, nameFromEmail(email), isAdmin ? "johto" : "myynti", isAdmin, isAdmin)
      .first<User>();
  }
  if (!user || !user.active) {
    throw new HttpError(403, `Tunnus ${email} odottaa ylläpitäjän hyväksyntää. Pyydä ylläpitäjää ottamaan se käyttöön CRM:n Tiimi-sivulla.`);
  }
  c.set("user", user);
  await next();
  // Henkilötietojen katselu ja vienti kirjataan käyttölokiin (ei hidasta vastausta).
  const what = auditTarget(c.req.path);
  if (what && c.req.method === "GET") {
    const u = new URL(c.req.url);
    const p = writeAudit(c.env.DB, {
      userId: user.id,
      method: c.req.method,
      path: c.req.path,
      query: u.search,
      what,
      status: c.res.status,
      ip: c.req.header("cf-connecting-ip") ?? null,
    }).catch((e) => console.error("access_log", e));
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      await p;
    }
  }
});

async function logActivity(
  c: C,
  entityType: string,
  entityId: number,
  action: string,
  changes?: Record<string, [unknown, unknown]> | null,
) {
  await c.env.DB.prepare(
    "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(c.get("user").id, entityType, entityId, action, changes ? JSON.stringify(changes) : null)
    .run();
}

function pick<T extends Record<string, unknown>>(body: T, fields: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f in body) out[f] = body[f] === "" ? null : body[f];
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

async function updateRow(c: C, table: "issues" | "properties" | "users", id: number, patch: Record<string, unknown>) {
  const cols = Object.keys(patch);
  if (cols.length === 0) return;
  const sets = cols.map((k) => `${k} = ?`).join(", ");
  const extra = table === "users" ? "" : ", updated_at = ?";
  const values = cols.map((k) => patch[k]);
  if (table !== "users") values.push(now());
  await c.env.DB.prepare(`UPDATE ${table} SET ${sets}${extra} WHERE id = ?`)
    .bind(...values, id)
    .run();
}

// Mainosalustojen ja ActiveCampaignin luvut haetaan taustalla enintään 3 tunnin välein (ks. worker/mdata/cron.ts).
app.use("*", async (c, next) => {
  await maybeBackgroundSync(c.env, c.executionCtx);
  // CRM:n tapahtumat ja yleisöt mainosalustoille, vain jos ylläpitäjä on kytkenyt lähetyksen päälle (worker/adSignals)
  await maybeSignalsSync(c.env, c.executionCtx);
  return next();
});

app.get("/me", (c) => c.json(c.get("user")));

app.route("/", leadRoutes);
app.route("/", propertyMergeRoutes);

// ---------------------------------------------------------------------------
// Käyttäjät
// ---------------------------------------------------------------------------

app.get("/users", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM users ORDER BY active DESC, name").all<User>();
  return c.json(results);
});

// Käyttöloki (ylläpitäjä): kuka katsoi tai vei henkilötietoja. GET /api/access-log?user_id=
app.get("/access-log", async (c) => {
  if (!c.get("user").is_admin) throw new HttpError(403, "Vain ylläpitäjä näkee käyttölokin");
  const userId = Number(c.req.query("user_id")) || null;
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.at, a.what, a.path, a.query, a.status, a.ip, u.name AS user_name, u.email AS user_email
     FROM access_log a JOIN users u ON u.id = a.user_id
     WHERE (?1 IS NULL OR a.user_id = ?1) ORDER BY a.id DESC LIMIT 300`,
  ).bind(userId).all();
  return c.json(results);
});

app.patch("/users/:id", async (c) => {
  const me = c.get("user");
  const id = Number(c.req.param("id"));
  const body = await c.req.json<Record<string, unknown>>();
  // Oman nimen saa muuttaa itse, muut kentät vain ylläpitäjä.
  const allowed = me.is_admin ? ["name", "role", "is_admin", "active"] : id === me.id ? ["name"] : [];
  if (allowed.length === 0) throw new HttpError(403, "Ei oikeutta");
  const patch = pick(body, allowed);
  if ("role" in patch && !ROLES.includes(patch.role as never)) throw new HttpError(400, "Tuntematon rooli");
  if ("name" in patch && !String(patch.name ?? "").trim()) throw new HttpError(400, "Nimi puuttuu");
  const before = await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!before) throw new HttpError(404, "Käyttäjää ei löytynyt");
  const changes = diff(before, patch);
  await updateRow(c, "users", id, patch);
  if (Object.keys(changes).length) await logActivity(c, "user", id, "updated", changes);
  return c.json(await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first());
});

// ---------------------------------------------------------------------------
// Kohteet
// ---------------------------------------------------------------------------

const PROPERTY_FIELDS = [
  "title", "address", "postal_code", "city", "property_type", "rooms", "size_m2", "price",
  "status", "owner_id", "drive_url", "site_url", "site_ref", "description",
  "district", "room_count", "sale_price", "company_loan", "maintenance_fee", "financing_fee", "rent",
  "floor", "housing_company", "plot", "image_url", "web_published", "sales_text", "plot_rent", "publish_at",
  "holding_use",
] as const;

const PROPERTY_SELECT = `
  SELECT p.*,
    COALESCE((SELECT SUM(views) FROM property_views v WHERE v.property_id = p.id), 0) AS views_total,
    COALESCE((SELECT SUM(views) FROM property_views v WHERE v.property_id = p.id AND v.day >= date('now','-6 days')), 0) AS views_7d,
    (SELECT COUNT(*) FROM issues i WHERE i.property_id = p.id AND i.status NOT IN ('done','canceled')) AS open_issues
  FROM properties p`;

function validateProperty(patch: Record<string, unknown>) {
  if ("title" in patch && !String(patch.title ?? "").trim()) throw new HttpError(400, "Kohteen nimi puuttuu");
  if ("status" in patch && !PROPERTY_STATUSES.includes(patch.status as never)) throw new HttpError(400, "Tuntematon tila");
  if ("web_published" in patch) patch.web_published = patch.web_published ? 1 : 0;
  if ("site_ref" in patch && patch.site_ref !== null && !/^[a-z0-9][a-z0-9_-]{2,119}$/i.test(String(patch.site_ref)))
    throw new HttpError(400, "Sivustotunnisteessa saa olla vain kirjaimia, numeroita, - ja _");
  if ("sales_text" in patch && patch.sales_text !== null) patch.sales_text = String(patch.sales_text).slice(0, 5000);
  if ("publish_at" in patch) {
    if (patch.publish_at === null || patch.publish_at === "") patch.publish_at = null;
    else {
      const d = new Date(String(patch.publish_at));
      if (Number.isNaN(d.getTime())) throw new HttpError(400, "Virheellinen julkaisuaika");
      patch.publish_at = d.toISOString();
    }
  }
  for (const f of ["size_m2", "price", "owner_id", "sale_price", "company_loan", "maintenance_fee", "financing_fee", "rent", "plot_rent"]) {
    if (f in patch && patch[f] !== null) {
      const n = Number(patch[f]);
      if (!Number.isFinite(n)) throw new HttpError(400, `Virheellinen arvo: ${f}`);
      patch[f] = n;
    }
  }
}

async function holdingRules(c: C, before: Record<string, unknown> | null, patch: Record<string, unknown>) {
  try {
    return await applyHolding(c.env.DB, before, patch);
  } catch (e) {
    if (e instanceof HoldingError) throw new HttpError(400, e.message);
    throw e;
  }
}

app.get("/properties", async (c) => {
  const { results } = await c.env.DB.prepare(`${PROPERTY_SELECT} ORDER BY p.updated_at DESC`).all();
  return c.json(results);
});

app.post("/properties", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const data = pick(body, PROPERTY_FIELDS);
  validateProperty(data);
  if (!data.title) throw new HttpError(400, "Kohteen nimi puuttuu");
  // Ei myynnissä oleva oma kohde (vuokrakohde, autopaikka ym.), ks. worker/holdings.ts
  const holdingText = await holdingRules(c, null, data);
  if (data.holding_use) data.web_published = 0;
  // Sama asunto eri kirjoitusasulla ("as 38" / "A 38") on jo CRM:ssä: ei luoda tuplaa.
  if (data.address) {
    const { results: all } = await c.env.DB.prepare("SELECT id, title, address, city FROM properties").all<{ id: number; title: string; address: string | null; city: string | null }>();
    const same = all.find((p) => sameApartment(p, { address: data.address, city: data.city }));
    if (same) throw new HttpError(409, `Sama asunto on jo CRM:ssä: ${same.title}. Avaa se Kohteet-sivulta hakemalla osoitteella.`);
  }
  const cols = Object.keys(data);
  const row = await c.env.DB.prepare(
    `INSERT INTO properties (${[...cols, "created_by", "source"].join(", ")})
     VALUES (${[...cols, "", ""].map(() => "?").join(", ")}) RETURNING id`,
  )
    .bind(...cols.map((k) => data[k]), c.get("user").id, "crm")
    .first<{ id: number }>();
  await logActivity(c, "property", row!.id, "created", holdingText ? { kuvaus: [null, holdingText], holding: [null, data.holding_use] } : null);
  if (data.web_published && !data.site_ref) {
    await c.env.DB.prepare("UPDATE properties SET site_ref = ? WHERE id = ?").bind(crmSiteRef(row!.id), row!.id).run();
  }
  if (data.web_published) notifySite(c, "kohde luotu");
  return c.json(await c.env.DB.prepare(`${PROPERTY_SELECT} WHERE p.id = ?`).bind(row!.id).first(), 201);
});

// Kohteen poisto (vain ylläpitäjä): tarkoitettu virheellisesti luotujen tai tuotujen kohteiden siivoukseen.
// Sivustolta tulevaa kohdetta ei voi poistaa (synkka toisi sen takaisin), eikä kohdetta, johon on kirjattu
// liidejä, näyttöjä, tarjouksia, kauppoja, tehtäviä tai kuluja: ne siirretään Arkistoon.
app.delete("/properties/:id", async (c) => {
  if (!c.get("user").is_admin) throw new HttpError(403, "Vain ylläpitäjä voi poistaa kohteen");
  const id = Number(c.req.param("id"));
  const p = await c.env.DB.prepare("SELECT id, title, site_ref FROM properties WHERE id = ?").bind(id).first<{ id: number; title: string; site_ref: string | null }>();
  if (!p) throw new HttpError(404, "Kohdetta ei löytynyt");
  if (p.site_ref && !p.site_ref.startsWith("sheets_crm-")) throw new HttpError(409, "Sivustolta tulevaa kohdetta ei voi poistaa CRM:ssä. Siirrä se Arkistoon tai poista se Linearista tai taulukosta.");
  const used = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM leads WHERE property_id = ?1) + (SELECT COUNT(*) FROM showings WHERE property_id = ?1)
      + (SELECT COUNT(*) FROM offers WHERE property_id = ?1) + (SELECT COUNT(*) FROM deals WHERE property_id = ?1)
      + (SELECT COUNT(*) FROM issues WHERE property_id = ?1) + (SELECT COUNT(*) FROM property_costs WHERE property_id = ?1) AS n`,
  ).bind(id).first<{ n: number }>();
  if (used && used.n > 0) throw new HttpError(409, "Kohteeseen on kirjattu liidejä, näyttöjä, kauppoja, tehtäviä tai kuluja, joten sitä ei poisteta. Siirrä se Arkistoon.");
  await c.env.DB.prepare("DELETE FROM properties WHERE id = ?").bind(id).run();
  await logActivity(c, "property", id, "deleted", { title: [p.title, null] });
  if (p.site_ref) notifySite(c, "kohde poistettu");
  return c.json({ ok: true });
});

app.get("/properties/:id", async (c) => {
  const row = await c.env.DB.prepare(`${PROPERTY_SELECT} WHERE p.id = ?`).bind(Number(c.req.param("id"))).first();
  if (!row) throw new HttpError(404, "Kohdetta ei löytynyt");
  return c.json(row);
});

app.patch("/properties/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const body = await c.req.json<Record<string, unknown>>();
  const patch = pick(body, PROPERTY_FIELDS);
  validateProperty(patch);
  const before = await c.env.DB.prepare("SELECT * FROM properties WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!before) throw new HttpError(404, "Kohdetta ei löytynyt");
  const holdingText = await holdingRules(c, before, patch);
  const changes = diff(before, patch);
  // Sivustolta tuodun kohteen kenttä, jota muokataan CRM:ssä, siirtyy CRM:n hallintaan:
  // seuraava synkka ei enää kirjoita sen yli, ja sivusto näyttää CRM:n arvon.
  const locked = parseCrmFields(before.crm_fields);
  let lockedNext = locked;
  if (body.reset_crm_fields === true) lockedNext = [];
  else if (!isNative({ site_ref: patch.site_ref ?? before.site_ref })) {
    lockedNext = [...new Set([...locked, ...Object.keys(changes).filter((k) => SYNC_COLUMNS.includes(k))])];
  }
  if (JSON.stringify(lockedNext) !== JSON.stringify(locked)) {
    patch.crm_fields = JSON.stringify(lockedNext);
    if (body.reset_crm_fields === true) changes.crm_fields = [locked, []];
  }
  // CRM:ssä luotu kohde saa sivustotunnisteen, kun se julkaistaan.
  if (patch.web_published === 1 && !before.site_ref && !patch.site_ref) patch.site_ref = crmSiteRef(id);
  if (Object.keys(changes).length || patch.crm_fields !== undefined) {
    await updateRow(c, "properties", id, patch);
    if (Object.keys(changes).length) {
      // Käyttötavan muutos kirjataan luettavana lauseena; holding_use/holding_since jäävät pois lokista.
      const logged = { ...changes };
      delete logged.holding_use;
      delete logged.holding_since;
      if (holdingText) {
        logged.kuvaus = [null, holdingText];
        logged.holding = [before.holding_use ?? null, patch.holding_use ?? null]; // käyttöliittymä piilottaa tällöin tilarivin
      }
      await logActivity(c, "property", id, "updated", logged);
    }
    const published = before.web_published || patch.web_published;
    if (published && affectsSite(Object.keys(changes))) notifySite(c, "kohdetta muokattu");
  }
  return c.json(await c.env.DB.prepare(`${PROPERTY_SELECT} WHERE p.id = ?`).bind(id).first());
});

// Myyntisivun esikatselulinkki (sivusto piirtää esikatselun itse), ks. worker/propertyPreview.ts
app.post("/properties/:id/preview", (c) => createPreview(c, Number(c.req.param("id"))));

app.get("/properties/:id/views", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT day, views FROM property_views WHERE property_id = ? AND day >= date('now','-29 days') ORDER BY day",
  )
    .bind(Number(c.req.param("id")))
    .all();
  return c.json(results);
});

// ---------------------------------------------------------------------------
// Tehtävät
// ---------------------------------------------------------------------------

const ISSUE_FIELDS = ["title", "description", "status", "priority", "assignee_id", "property_id", "labels", "due_date"] as const;

function parseIssue(row: Record<string, unknown> | null) {
  if (!row) return row;
  return { ...row, labels: JSON.parse(String(row.labels ?? "[]")) };
}

function validateIssue(patch: Record<string, unknown>) {
  if ("title" in patch && !String(patch.title ?? "").trim()) throw new HttpError(400, "Otsikko puuttuu");
  if ("status" in patch && !ISSUE_STATUSES.includes(patch.status as never)) throw new HttpError(400, "Tuntematon tila");
  if ("priority" in patch) {
    const p = Number(patch.priority ?? 0);
    if (!Number.isInteger(p) || p < 0 || p > 4) throw new HttpError(400, "Virheellinen prioriteetti");
    patch.priority = p;
  }
  if ("labels" in patch) {
    const l = patch.labels ?? [];
    if (!Array.isArray(l)) throw new HttpError(400, "Tunnisteet pitää antaa listana");
    patch.labels = JSON.stringify(l.map(String).map((s) => s.trim()).filter(Boolean));
  }
  if ("due_date" in patch && patch.due_date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(patch.due_date))) {
    throw new HttpError(400, "Virheellinen päivämäärä");
  }
  for (const f of ["assignee_id", "property_id"]) if (f in patch && patch[f] !== null) patch[f] = Number(patch[f]);
}

app.get("/issues", async (c) => {
  const where: string[] = [];
  const params: unknown[] = [];
  const q = c.req.query();
  if (q.property_id) { where.push("property_id = ?"); params.push(Number(q.property_id)); }
  if (q.assignee_id) { where.push("assignee_id = ?"); params.push(Number(q.assignee_id)); }
  const sql = `SELECT * FROM issues ${where.length ? "WHERE " + where.join(" AND ") : ""}
               ORDER BY CASE priority WHEN 0 THEN 5 ELSE priority END, updated_at DESC`;
  const { results } = await c.env.DB.prepare(sql).bind(...params).all();
  return c.json(results.map(parseIssue));
});

app.post("/issues", async (c) => {
  const data = pick(await c.req.json<Record<string, unknown>>(), ISSUE_FIELDS);
  validateIssue(data);
  if (!data.title) throw new HttpError(400, "Otsikko puuttuu");
  const cols = Object.keys(data);
  const row = await c.env.DB.prepare(
    `INSERT INTO issues (${[...cols, "created_by", "source"].join(", ")})
     VALUES (${[...cols, "", ""].map(() => "?").join(", ")}) RETURNING id`,
  )
    .bind(...cols.map((k) => data[k]), c.get("user").id, "crm")
    .first<{ id: number }>();
  await logActivity(c, "issue", row!.id, "created");
  return c.json(parseIssue(await c.env.DB.prepare("SELECT * FROM issues WHERE id = ?").bind(row!.id).first()), 201);
});

app.get("/issues/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM issues WHERE id = ?").bind(Number(c.req.param("id"))).first();
  if (!row) throw new HttpError(404, "Tehtävää ei löytynyt");
  return c.json(parseIssue(row));
});

app.patch("/issues/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const patch = pick(await c.req.json<Record<string, unknown>>(), ISSUE_FIELDS);
  validateIssue(patch);
  const before = await c.env.DB.prepare("SELECT * FROM issues WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!before) throw new HttpError(404, "Tehtävää ei löytynyt");
  const changes = diff(before, patch);
  if (Object.keys(changes).length) {
    if ("status" in changes) {
      const done = patch.status === "done" || patch.status === "canceled";
      (patch as Record<string, unknown>).completed_at = done ? now() : null;
    }
    await updateRow(c, "issues", id, patch);
    if ("labels" in changes) changes.labels = [JSON.parse(String(changes.labels[0] ?? "[]")), JSON.parse(String(changes.labels[1]))];
    await logActivity(c, "issue", id, "updated", changes);
  }
  return c.json(parseIssue(await c.env.DB.prepare("SELECT * FROM issues WHERE id = ?").bind(id).first()));
});

app.delete("/issues/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const before = await c.env.DB.prepare("SELECT title FROM issues WHERE id = ?").bind(id).first<{ title: string }>();
  if (!before) throw new HttpError(404, "Tehtävää ei löytynyt");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM comments WHERE entity_type = 'issue' AND entity_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM issues WHERE id = ?").bind(id),
  ]);
  await logActivity(c, "issue", id, "deleted", { title: [before.title, null] });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Kommentit ja tapahtumaloki
// ---------------------------------------------------------------------------

function entityParams(c: C) {
  const type = c.req.query("entity_type");
  const id = Number(c.req.query("entity_id"));
  if (!["issue", "property", "lead", "contact"].includes(type ?? "") || !Number.isInteger(id)) throw new HttpError(400, "Kohde puuttuu");
  return { type, id };
}

app.get("/comments", async (c) => {
  const { type, id } = entityParams(c);
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM comments WHERE entity_type = ? AND entity_id = ? ORDER BY created_at",
  )
    .bind(type, id)
    .all();
  return c.json(results);
});

app.post("/comments", async (c) => {
  const body = await c.req.json<{ entity_type: string; entity_id: number; body: string }>();
  if (!["issue", "property", "lead", "contact"].includes(body.entity_type)) throw new HttpError(400, "Kohde puuttuu");
  const text = String(body.body ?? "").trim();
  if (!text) throw new HttpError(400, "Kommentti on tyhjä");
  const row = await c.env.DB.prepare(
    "INSERT INTO comments (entity_type, entity_id, body, user_id) VALUES (?, ?, ?, ?) RETURNING *",
  )
    .bind(body.entity_type, Number(body.entity_id), text, c.get("user").id)
    .first();
  await logActivity(c, body.entity_type, Number(body.entity_id), "commented");
  return c.json(row, 201);
});

app.get("/activity", async (c) => {
  const type = c.req.query("entity_type");
  const id = c.req.query("entity_id");
  const limit = Math.min(200, Number(c.req.query("limit") ?? 50));
  const base = `SELECT a.*,
      CASE a.entity_type
        WHEN 'holding_uses' THEN 'Kohteet › Ei myynnissä'
        WHEN 'issue' THEN (SELECT title FROM issues WHERE id = a.entity_id)
        WHEN 'property' THEN (SELECT title FROM properties WHERE id = a.entity_id)
        WHEN 'user' THEN (SELECT name FROM users WHERE id = a.entity_id)
        WHEN 'email_send' THEN (SELECT title FROM email_sends WHERE id = a.entity_id)
        WHEN 'marketing_event' THEN (SELECT title FROM marketing_events WHERE id = a.entity_id)
        WHEN 'lead' THEN (SELECT COALESCE(l.title, c.name, 'Liidi') FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id WHERE l.id = a.entity_id)
        WHEN 'contact' THEN (SELECT COALESCE(name, email, phone) FROM contacts WHERE id = a.entity_id)
        WHEN 'contract' THEN (SELECT title FROM contracts WHERE id = a.entity_id)
        WHEN 'contract_template' THEN (SELECT name FROM contract_templates WHERE id = a.entity_id)
        WHEN 'idea' THEN (SELECT title FROM ideas WHERE id = a.entity_id)
        WHEN 'idea_group' THEN (SELECT title FROM idea_groups WHERE id = a.entity_id)
        WHEN 'rental_applicant' THEN (SELECT COALESCE(name, email, phone, 'Vuokralainen') FROM rental_applicants WHERE id = a.entity_id)
      END AS entity_title
    FROM activity_log a`;
  const stmt = type && id
    ? c.env.DB.prepare(`${base} WHERE a.entity_type = ? AND a.entity_id = ? ORDER BY a.id DESC LIMIT ?`).bind(type, Number(id), limit)
    : c.env.DB.prepare(`${base} ORDER BY a.id DESC LIMIT ?`).bind(limit);
  const { results } = await stmt.all<Record<string, unknown>>();
  return c.json(results.map((r) => ({ ...r, changes: r.changes ? JSON.parse(String(r.changes)) : null })));
});

// ---------------------------------------------------------------------------
// Tuonti (Google Sheets / Linear CSV:stä muunnetut rivit). Vain ylläpitäjä.
// ---------------------------------------------------------------------------

app.post("/import/properties", async (c) => {
  if (!c.get("user").is_admin) throw new HttpError(403, "Vain ylläpitäjä voi tuoda tietoja");
  const body = await c.req.json<{ source: string; rows: Record<string, unknown>[] }>();
  if (!Array.isArray(body.rows)) throw new HttpError(400, "Rivit puuttuvat");
  const db = c.env.DB;
  // Tuplat tunnistetaan lähteen tunnisteesta (esim. Kohde-ID, jolla sivustolta tulleet kohteet ovat jo CRM:ssä)
  // tai samasta osoitteesta missä tahansa CRM:n kohteessa, myös sivustolta synkatuissa.
  const { results: existing } = await db.prepare("SELECT source, source_ref, address, city FROM properties").all<{
    source: string | null; source_ref: string | null; address: string | null; city: string | null;
  }>();
  const refs = new Set(existing.filter((p) => p.source_ref).map((p) => String(p.source_ref).toLowerCase()));
  const addrs = new Set(existing.map((p) => addressKey(p.address, p.city)).filter((k): k is string => !!k));
  const addrOnly = new Set(existing.map((p) => addressOnlyKey(p.address)).filter((k): k is string => !!k));
  const uses = await getHoldingUses(db);
  let created = 0;
  let skipped = 0;
  let duplicates = 0;
  let holdingCount = 0;
  for (const raw of body.rows.slice(0, 1000)) {
    const data = pick(raw, PROPERTY_FIELDS);
    try { validateProperty(data); } catch { skipped++; continue; }
    if (!data.title) { skipped++; continue; }
    // Ei myynnissä oleva oma kohde: käyttötapa nimenä tai avaimena, tila aina arkisto eikä sivustolle.
    const holding = resolveHoldingUse(raw.holding_use, uses);
    if (holding === undefined) { skipped++; continue; }
    delete data.holding_use;
    const sourceRef = raw.source_ref ? String(raw.source_ref).slice(0, 200) : null;
    const aKey = addressKey(data.address, data.city);
    const dup = (sourceRef && refs.has(sourceRef.toLowerCase()))
      || (aKey && addrs.has(aKey))
      || (!data.city && data.address && addrOnly.has(addressOnlyKey(data.address)!))
      // sama asunto eri kirjoitusasulla ("Kalevankatu 8 as 38" = "Kalevankatu 8 A 38")
      || (data.address && existing.some((p) => sameApartment(p, { address: data.address, city: data.city })));
    if (dup) { duplicates++; continue; }
    if (sourceRef) refs.add(sourceRef.toLowerCase());
    if (aKey) { addrs.add(aKey); addrOnly.add(addressOnlyKey(data.address)!); }
    if (data.address) existing.push({ source: body.source, source_ref: sourceRef, address: String(data.address), city: (data.city as string) ?? null });
    data.web_published = 0;
    if (holding) {
      data.holding_use = holding;
      data.status = "arkisto";
      data.holding_since = new Date().toISOString();
      holdingCount++;
    }
    const cols = Object.keys(data);
    const row = await db.prepare(
      `INSERT INTO properties (${[...cols, "created_by", "source", "source_ref"].join(", ")})
       VALUES (${[...cols, "", "", ""].map(() => "?").join(", ")}) RETURNING id`,
    )
      .bind(...cols.map((k) => data[k]), c.get("user").id, body.source, sourceRef)
      .first<{ id: number }>();
    await logActivity(c, "property", row!.id, "imported", holding
      ? { source: [null, body.source], kuvaus: [null, `toi kohteen pois myynnistä (${holdingLabel(uses, holding)})`], holding: [null, holding] }
      : { source: [null, body.source] });
    created++;
  }
  return c.json({ created, skipped, duplicates, holdings: holdingCount });
});

app.route("/", integrationRoutes);
// Markkinoinnin tilannekuva, ks. worker/marketing.ts
app.route("/marketing", marketing);
// Kohteen tiedostot ja taloyhtiösivut sivustolle, ks. worker/sitePublish.ts
app.route("/", publishRoutes);
// Kauppakirjat (worker/contracts.ts)
app.route("/contracts", contracts);
// Näytöt, tarjoukset, kaupat, hakutoiveet ja Drive-tiedostot, ks. worker/sales.ts
app.route("/sales", sales);
// Hakuvahdit ja suosikit, ks. worker/alerts.ts
app.route("/alerts", alerts);
// Ideapankki (whiteboard), ks. worker/ideas.ts
app.route("/ideas", ideas);
// Vuokrailmoitukset ja vuokralaiset, ks. worker/rentals.ts
app.route("/rentals", rentals);
// Portaalijulkaisu (Etuovi, Oikotie, Vuokraovi)
app.route("/portals", portals);
// Feikki- ja bottiosoitteiden tarkistus, ks. worker/emailQuality/routes.ts
app.route("/email-quality", emailQuality);

app.route("/reports", reports);
app.route("/mdata", mdata);
app.route("/digests", digests);
// Kohteen kannattavuus, myyntiaika ja kysyntä, ks. worker/profit.ts
app.route("/profit", profit);
// Omat kohteet, jotka eivät ole myynnissä: käyttötapojen lista, ks. worker/holdings.ts
app.route("/holdings", holdings);
// Konversiot ja yleisöt Google Adsiin ja Metaan, ks. worker/adSignals/routes.ts
app.route("/ad-signals", adSignals);

app.all("*", (c) => c.json({ error: "Ei löytynyt" }, 404));

// scheduled jää varalle: jos cron-triggeri lisätään myöhemmin Cloudflaren hallinnasta, sama haku ajetaan.
export default {
  fetch: app.fetch,
  scheduled(_event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  },
} satisfies ExportedHandler<Env>;
