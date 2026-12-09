// Sivustolle julkaistava sisältö CRM:stä (lisäosa 4.51.0):
//
//  - Kohteen kuvat ja asiakirjat ladataan CRM:ssä. Tiedosto tallentuu sivuston mediakirjastoon
//    (POST /wp-json/aku/v1/crm/media), ja CRM muistaa liitteen osoitteen. Kohdesivu näyttää CRM:ssä
//    ladatut kuvat Driven kuvien sijaan ja CRM:n asiakirjat ensimmäisinä (kohdesynkan feed.media).
//  - Taloyhtiösivut (/taloyhtiot/<slug>/) tehdään CRM:ssä. Tiedot ovat taloyhtiölisäosan omassa
//    muodossa (_akt), joten sivusto piirtää sivun täsmälleen kuten ennenkin. Sivu viedään sivustolle
//    luonnoksena, ajastettuna (WordPressin oma ajastus) tai julkaistuna.
//  - Esikatselun piirtää sivusto itse allekirjoitetulla 2 tunnin linkillä, kuten kohteilla.
//
// Worker ei ajasta mitään itse (ei cron-triggeriä): kohteen ajastus ratkaistaan aina, kun sivusto
// hakee kohdelistan, ja lisäosa ajastaa itselleen haun julkaisuhetkeen (feed.seuraava).

import { Hono } from "hono";
import type { Context } from "hono";
import { ingestTokenOk } from "./security";
import { safeEqual } from "./integrations/util";
import { siteBase } from "./propertyPreview";
import { notifySite } from "./propertySync";
import { PREVIEW_TTL_S } from "../shared/propertySync";
import { attachmentIds, mergeData, slugify, type AktData, type HousingImage } from "../shared/housing";
import type { User } from "../shared/constants";

type Env = { DB: D1Database; INGEST_TOKEN?: string; WP_SITE_URL?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class PubError extends Error {
  constructor(public status: 400 | 404 | 409 | 413 | 502, message: string, public extra?: Record<string, unknown>) { super(message); }
}
const fail = (status: PubError["status"], message: string, extra?: Record<string, unknown>): never => { throw new PubError(status, message, extra); };
const onError = (err: Error, c: Context) => {
  if (err instanceof PubError) return c.json({ error: err.message, ...(err.extra ?? {}) }, err.status);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
};

const now = () => new Date().toISOString();
const MAX_FILE = 40 * 1024 * 1024;
const IMAGE_RE = /^image\/(jpeg|png|webp|gif|avif|heic|heif)$/;
const DOC_RE = /^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.[a-z.]+|application\/vnd\.ms-excel|text\/plain|image\/(jpeg|png|webp))$/;

const idParam = (c: C, name = "id") => {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};

// --- Yhteys sivustoon -------------------------------------------------------

type SiteResp = Record<string, unknown> & { ok?: boolean; virhe?: string };

async function site(env: Env, method: string, path: string, body?: unknown): Promise<{ status: number; data: SiteResp }> {
  if (!env.INGEST_TOKEN) fail(400, "Sivustoyhteys puuttuu (INGEST_TOKEN).");
  const base = await siteBase(env);
  if (!base) fail(400, "Sivuston osoite ei ole vielä tiedossa. Se tallentuu, kun WordPress-lisäosa synkkaa kohteet ensimmäisen kerran.");
  const headers: Record<string, string> = { Authorization: `Bearer ${env.INGEST_TOKEN}`, Accept: "application/json" };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { payload = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
  let res: Response;
  try {
    res = await fetch(`${base}/wp-json/aku/v1/crm${path}`, { method, headers, body: payload, redirect: "manual" });
  } catch {
    return fail(502, "Sivusto ei vastannut. Yritä hetken päästä uudelleen.");
  }
  const data = (await res.json().catch(() => ({}))) as SiteResp;
  if (res.status === 404 && (data as { code?: string }).code === "rest_no_route")
    fail(502, "Sivuston lisäosa on liian vanha. Asenna Asuntokauppa Unified 4.51.0.");
  if (res.status === 401 || res.status === 403) fail(502, "Sivusto ei hyväksynyt CRM:n avainta. Tarkista CRM-silta lisäosan asetuksista.");
  return { status: res.status, data };
}

// --- Esikatselutunniste taloyhtiösivuille (eri muoto kuin kohteilla, joten niitä ei voi sekoittaa) --

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (ch) => ch.charCodeAt(0));
async function sign(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("taloyhtio:" + secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}
export async function makeHousingToken(secret: string, id: number, nowS = Math.floor(Date.now() / 1000)) {
  const exp = nowS + PREVIEW_TTL_S;
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ h: id, e: exp })));
  return { token: `${payload}.${await sign(secret, payload)}`, exp };
}
export async function readHousingToken(secret: string, token: string, nowS = Math.floor(Date.now() / 1000)): Promise<number | null> {
  const m = /^([A-Za-z0-9_-]{8,200})\.([A-Za-z0-9_-]{20,100})$/.exec(token);
  if (!m || !safeEqual(await sign(secret, m[1]), m[2])) return null;
  try {
    const d = JSON.parse(new TextDecoder().decode(fromB64url(m[1]))) as { h?: unknown; e?: unknown };
    return typeof d.h === "number" && typeof d.e === "number" && d.e >= nowS ? d.h : null;
  } catch {
    return null;
  }
}

// --- Mediakirjasto ----------------------------------------------------------

type Media = { id: number; url: string; thumb: string; name: string; mime: string; size: number };

async function uploadToSite(env: Env, file: File, purpose: string): Promise<Media> {
  if (file.size > MAX_FILE) fail(413, `Tiedosto on liian suuri (enintään ${MAX_FILE / 1024 / 1024} Mt).`);
  const fd = new FormData();
  fd.append("file", file, file.name || "tiedosto");
  fd.append("tarkoitus", purpose);
  const { status, data } = await site(env, "POST", "/media", fd);
  if (status !== 201 || !data.ok) fail(502, String(data.virhe ?? `Sivusto ei tallentanut tiedostoa (${status}).`));
  return {
    id: Number(data.id), url: String(data.url ?? ""), thumb: String(data.thumb ?? data.url ?? ""),
    name: String(data.name ?? file.name), mime: String(data.mime ?? file.type), size: Number(data.size ?? file.size),
  };
}

async function readUpload(c: C) {
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > MAX_FILE + 64_000) fail(413, `Tiedosto on liian suuri (enintään ${MAX_FILE / 1024 / 1024} Mt).`);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File) || !file.size) fail(400, "Tiedosto puuttuu");
  return { form: form!, file: file as File };
}

export const publishRoutes = new Hono<{ Bindings: Env; Variables: Vars }>();
publishRoutes.onError(onError);

// Yleinen kuvan lataus (taloyhtiösivun kuvat): palauttaa liitteen tiedot.
publishRoutes.post("/media", async (c) => {
  const { file } = await readUpload(c);
  if (!IMAGE_RE.test(file.type) && !DOC_RE.test(file.type)) fail(400, "Tiedostotyyppiä ei tueta. Kuvat: JPG, PNG, WebP. Asiakirjat: PDF, Word, Excel.");
  return c.json(await uploadToSite(c.env, file, "taloyhtio"), 201);
});

// --- Kohteen tiedostot ------------------------------------------------------

export type FileRow = { id: number; property_id: number; kind: string; wp_id: number | null; url: string; thumb: string | null; name: string | null; label: string | null; mime: string | null; size: number | null; sort: number; created_at: string };

publishRoutes.get("/properties/:id/files", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM property_files WHERE property_id = ? ORDER BY kind, sort, id").bind(idParam(c)).all<FileRow>();
  return c.json(results);
});

publishRoutes.post("/properties/:id/files", async (c) => {
  const pid = idParam(c);
  const p = await c.env.DB.prepare("SELECT id FROM properties WHERE id = ?").bind(pid).first();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const { form, file } = await readUpload(c);
  const kind = form.get("kind") === "asiakirja" ? "asiakirja" : "kuva";
  if (kind === "kuva" && !IMAGE_RE.test(file.type)) fail(400, "Kuvan pitää olla JPG, PNG, WebP, GIF tai HEIC.");
  if (kind === "asiakirja" && !DOC_RE.test(file.type)) fail(400, "Asiakirjan pitää olla PDF, Word, Excel tai kuva.");
  const label = String(form.get("label") ?? "").trim().slice(0, 120) || (kind === "asiakirja" ? file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ").slice(0, 120) : null);
  const m = await uploadToSite(c.env, file, kind === "kuva" ? "kohde-kuva" : "kohde-asiakirja");
  const max = await c.env.DB.prepare("SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM property_files WHERE property_id = ? AND kind = ?").bind(pid, kind).first<{ n: number }>();
  const row = await c.env.DB.prepare(
    `INSERT INTO property_files (property_id, kind, wp_id, url, thumb, name, label, mime, size, sort, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  ).bind(pid, kind, m.id, m.url, m.thumb, m.name, label, m.mime, m.size, max?.n ?? 0, c.get("user").id).first<FileRow>();
  await touchProperty(c, pid, `${kind === "kuva" ? "kuva" : "asiakirja"} lisätty`);
  return c.json(row, 201);
});

publishRoutes.patch("/property-files/:id", async (c) => {
  const id = idParam(c);
  const f = await c.env.DB.prepare("SELECT * FROM property_files WHERE id = ?").bind(id).first<FileRow>();
  if (!f) fail(404, "Tiedostoa ei löytynyt");
  const b = await c.req.json<{ label?: unknown }>().catch(() => ({} as { label?: unknown }));
  const label = String(b.label ?? "").trim().slice(0, 120) || null;
  await c.env.DB.prepare("UPDATE property_files SET label = ? WHERE id = ?").bind(label, id).run();
  await touchProperty(c, f!.property_id, "asiakirjan nimi muutettu");
  return c.json({ ...f!, label });
});

publishRoutes.post("/properties/:id/files/order", async (c) => {
  const pid = idParam(c);
  const b = await c.req.json<{ ids?: unknown }>().catch(() => ({} as { ids?: unknown }));
  const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  await c.env.DB.batch(ids.map((fid, i) => c.env.DB.prepare("UPDATE property_files SET sort = ? WHERE id = ? AND property_id = ?").bind(i, fid, pid)));
  await touchProperty(c, pid, "tiedostojen järjestys muutettu");
  return c.json({ ok: true });
});

publishRoutes.delete("/property-files/:id", async (c) => {
  const id = idParam(c);
  const f = await c.env.DB.prepare("SELECT * FROM property_files WHERE id = ?").bind(id).first<FileRow>();
  if (!f) fail(404, "Tiedostoa ei löytynyt");
  await c.env.DB.prepare("DELETE FROM property_files WHERE id = ?").bind(id).run();
  // Poistetaan myös sivuston mediakirjastosta (lisäosa poistaa vain CRM:n lataamia liitteitä).
  if (f!.wp_id) await site(c.env, "DELETE", `/media/${f!.wp_id}`).catch(() => null);
  await touchProperty(c, f!.property_id, "tiedosto poistettu");
  return c.json({ ok: true });
});

async function touchProperty(c: C, pid: number, what: string) {
  await c.env.DB.prepare("UPDATE properties SET updated_at = ? WHERE id = ?").bind(now(), pid).run();
  const p = await c.env.DB.prepare("SELECT web_published, site_ref FROM properties WHERE id = ?").bind(pid).first<{ web_published: number; site_ref: string | null }>();
  if (p?.web_published || p?.site_ref) notifySite(c, `kohteen ${what}`);
}

// --- Taloyhtiösivut ---------------------------------------------------------

type HousingRow = {
  id: number; title: string; slug: string | null; data: string; images: string; status: string; publish_at: string | null;
  wp_post_id: number | null; wp_status: string | null; wp_url: string | null; wp_modified: string | null; dirty: number;
  pushed_at: string | null; created_at: string; updated_at: string;
};

const parse = <T>(s: string | null | undefined, d: T): T => { try { return s ? (JSON.parse(s) as T) : d; } catch { return d; } };
const out = (r: HousingRow) => ({ ...r, data: mergeData(parse(r.data, {})), images: parse<Record<string, HousingImage>>(r.images, {}) });

// Ajastettu sivu on julkaistu, kun hetki on ohitettu (WordPress julkaisee sen itse).
function liveStatus(r: HousingRow) {
  if (r.status === "ajastettu" && r.publish_at && r.publish_at <= now()) return "julkaistu";
  return r.status;
}

async function getHousing(db: D1Database, id: number) {
  const r = await db.prepare("SELECT * FROM housing_pages WHERE id = ?").bind(id).first<HousingRow>();
  if (!r) fail(404, "Taloyhtiösivua ei löytynyt");
  return r!;
}

publishRoutes.get("/housing", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM housing_pages ORDER BY title COLLATE NOCASE").all<HousingRow>();
  return c.json(results.map((r) => ({ ...out(r), status: liveStatus(r) })));
});

publishRoutes.get("/housing/:id", async (c) => {
  const r = await getHousing(c.env.DB, idParam(c));
  return c.json({ ...out(r), status: liveStatus(r) });
});

publishRoutes.post("/housing", async (c) => {
  const b = await c.req.json<{ title?: unknown; address?: unknown; city?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const title = String(b.title ?? "").trim().slice(0, 120);
  if (!title) fail(400, "Anna sivulle nimi, esim. Vesangantie 2");
  const data = mergeData({});
  data.perus.osoite = String(b.address ?? title).trim().slice(0, 120);
  data.perus.kaupunki = String(b.city ?? "").trim().slice(0, 80);
  const uid = c.get("user").id;
  const row = await c.env.DB.prepare(
    "INSERT INTO housing_pages (title, slug, data, created_by, updated_by) VALUES (?, ?, ?, ?, ?) RETURNING *",
  ).bind(title, slugify(title), JSON.stringify(data), uid, uid).first<HousingRow>();
  return c.json(out(row!), 201);
});

publishRoutes.patch("/housing/:id", async (c) => {
  const id = idParam(c);
  const r = await getHousing(c.env.DB, id);
  const b = await c.req.json<{ title?: unknown; slug?: unknown; data?: unknown; images?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const title = b.title !== undefined ? String(b.title).trim().slice(0, 120) || r.title : r.title;
  let slug = r.slug;
  if (b.slug !== undefined) {
    slug = slugify(String(b.slug ?? ""));
    if (!slug) fail(400, "Osoitteessa pitää olla kirjaimia tai numeroita");
  }
  const data = b.data !== undefined ? JSON.stringify(mergeData(b.data)) : r.data;
  if (data.length > 200_000) fail(400, "Sivun tiedot ovat liian suuret");
  let images = r.images;
  if (b.images && typeof b.images === "object") {
    const merged = { ...parse<Record<string, HousingImage>>(r.images, {}), ...(b.images as Record<string, HousingImage>) };
    images = JSON.stringify(merged);
  }
  await c.env.DB.prepare(
    "UPDATE housing_pages SET title = ?, slug = ?, data = ?, images = ?, dirty = 1, updated_at = ?, updated_by = ? WHERE id = ?",
  ).bind(title, slug, data, images, now(), c.get("user").id, id).run();
  const next = await getHousing(c.env.DB, id);
  return c.json({ ...out(next), status: liveStatus(next) });
});

publishRoutes.delete("/housing/:id", async (c) => {
  const r = await getHousing(c.env.DB, idParam(c));
  if (r.wp_post_id && liveStatus(r) !== "luonnos") fail(409, "Sivu on sivustolla. Palauta se ensin luonnokseksi.");
  if (r.wp_post_id) await site(c.env, "POST", `/taloyhtio/${r.wp_post_id}/poista`, {}).catch(() => null);
  await c.env.DB.prepare("DELETE FROM housing_pages WHERE id = ?").bind(r.id).run();
  return c.json({ ok: true });
});

/** Vie sivun sivustolle. tila: luonnos (ei näy), ajastettu (WordPress julkaisee hetkellä) tai julkaistu. */
async function push(c: C, r: HousingRow, tila: "luonnos" | "ajastettu" | "julkaistu", publishAt: string | null, force: boolean) {
  const data = mergeData(parse(r.data, {}));
  const { status, data: res } = await site(c.env, "POST", "/taloyhtio", {
    post_id: r.wp_post_id, crm_id: r.id, title: r.title, slug: r.slug || slugify(r.title), akt: data, tila,
    julkaisu_gmt: tila === "ajastettu" ? publishAt : null, odotettu_muokkaus: force ? null : r.wp_modified,
  });
  if (status === 409) fail(409, "Sivua on muokattu WordPressissä CRM:n viimeisen viennin jälkeen.", { muokattu_wp: true });
  if (status === 412) fail(409, String(res.virhe ?? "Taloyhtiölisäosa ei ole käytössä sivustolla."));
  if (status !== 200 || !res.ok) fail(502, String(res.virhe ?? `Sivusto ei tallentanut sivua (${status}).`));
  const ts = now();
  await c.env.DB.prepare(
    `UPDATE housing_pages SET wp_post_id = ?, wp_status = ?, wp_url = ?, wp_modified = ?, slug = ?, pushed_at = ?,
       status = ?, publish_at = ?, dirty = 0 WHERE id = ?`,
  ).bind(Number(res.post_id), String(res.status ?? ""), String(res.url ?? ""), String(res.modified_gmt ?? ""), String(res.slug ?? r.slug ?? ""),
    ts, tila, tila === "ajastettu" ? publishAt : tila === "julkaistu" ? (r.status === "julkaistu" ? r.publish_at : ts) : null, r.id).run();
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'housing', ?, 'marketing', ?)")
    .bind(c.get("user").id, r.id, JSON.stringify({ kuvaus: `Taloyhtiösivu ${r.title}: ${tila === "julkaistu" ? "julkaistu" : tila === "ajastettu" ? `ajastettu ${publishAt}` : "luonnos"}` }))
    .run().catch(() => {});
  return getHousing(c.env.DB, r.id);
}

publishRoutes.post("/housing/:id/publish", async (c) => {
  const r = await getHousing(c.env.DB, idParam(c));
  const b = await c.req.json<{ mode?: unknown; publish_at?: unknown; force?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const mode = String(b.mode ?? "");
  let tila: "luonnos" | "ajastettu" | "julkaistu";
  let at: string | null = null;
  if (mode === "now") tila = "julkaistu";
  else if (mode === "draft") tila = "luonnos";
  else if (mode === "schedule") {
    const d = new Date(String(b.publish_at ?? ""));
    if (Number.isNaN(d.getTime())) fail(400, "Anna julkaisun päivä ja kellonaika");
    if (d.getTime() < Date.now() + 60_000) fail(400, "Ajastuksen pitää olla tulevaisuudessa");
    if (liveStatus(r) === "julkaistu") fail(400, "Sivu on jo julkaistu. Päivitä se sivulle tai palauta ensin luonnokseksi.");
    tila = "ajastettu";
    at = d.toISOString();
  } else if (mode === "update") {
    // Julkaistun tai ajastetun sivun muutokset sivulle samassa tilassa.
    const live = liveStatus(r) as "luonnos" | "ajastettu" | "julkaistu";
    tila = live;
    at = live === "ajastettu" ? r.publish_at : null;
  } else return fail(400, "Tuntematon toiminto");
  const next = await push(c, r, tila, at, b.force === true);
  return c.json({ ...out(next), status: liveStatus(next) });
});

publishRoutes.post("/housing/:id/preview", async (c) => {
  if (!c.env.INGEST_TOKEN) fail(400, "Esikatselu vaatii sivustoyhteyden (INGEST_TOKEN puuttuu).");
  let r = await getHousing(c.env.DB, idParam(c));
  // Esikatselu tarvitsee sivustolle sivupohjan: uusi sivu viedään ensin luonnoksena (ei näy kenellekään).
  if (!r.wp_post_id) r = await push(c, r, "luonnos", null, false);
  const base = await siteBase(c.env);
  const { token, exp } = await makeHousingToken(c.env.INGEST_TOKEN!, r.id);
  return c.json({ url: `${base}/?aku_ty_esikatselu=${token}`, expires_at: new Date(exp * 1000).toISOString() });
});

// Sivustolla jo olevat taloyhtiösivut CRM:ään (vain ne, joita CRM:ssä ei vielä ole). replace = korvaa
// yhden sivun CRM:n tiedot sivuston versiolla.
publishRoutes.post("/housing/import", async (c) => {
  const b = await c.req.json<{ replace_id?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const { status, data } = await site(c.env, "GET", "/taloyhtiot");
  if (status === 412) fail(409, String(data.virhe ?? "Taloyhtiölisäosa ei ole käytössä sivustolla."));
  if (status !== 200 || !Array.isArray(data.sivut)) fail(502, "Sivusto ei palauttanut taloyhtiösivuja.");
  const sivut = data.sivut as { post_id: number; title: string; slug: string; status: string; date_gmt: string; modified_gmt: string; url: string; akt: unknown; kuvat: Record<string, HousingImage> }[];
  const replaceId = Number(b.replace_id) || 0;
  let created = 0, replaced = 0;
  const uid = c.get("user").id;
  for (const s of sivut) {
    const existing = await c.env.DB.prepare("SELECT * FROM housing_pages WHERE wp_post_id = ?").bind(s.post_id).first<HousingRow>();
    const st = s.status === "publish" ? "julkaistu" : s.status === "future" ? "ajastettu" : "luonnos";
    const pubAt = s.status === "future" || s.status === "publish" ? (s.date_gmt ? new Date(s.date_gmt.replace(" ", "T") + "Z").toISOString() : null) : null;
    const vals = [s.title, s.slug, JSON.stringify(mergeData(s.akt)), JSON.stringify(s.kuvat ?? {}), st, pubAt, s.status, s.url, s.modified_gmt];
    if (!existing) {
      await c.env.DB.prepare(
        `INSERT INTO housing_pages (title, slug, data, images, status, publish_at, wp_status, wp_url, wp_modified, wp_post_id, dirty, pushed_at, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      ).bind(...vals, s.post_id, now(), uid, uid).run();
      created++;
    } else if (existing.id === replaceId) {
      await c.env.DB.prepare(
        `UPDATE housing_pages SET title = ?, slug = ?, data = ?, images = ?, status = ?, publish_at = ?, wp_status = ?, wp_url = ?, wp_modified = ?,
           dirty = 0, updated_at = ?, updated_by = ? WHERE id = ?`,
      ).bind(...vals, now(), uid, existing.id).run();
      replaced++;
    }
  }
  return c.json({ ok: true, created, replaced, total: sivut.length, kaytossa: !!data.kaytossa });
});

// Sivuston kohteet asuntovalitsimeen: unique_id, osoite ja tila suoraan sivustolta (myös ne, joita
// CRM ei tunne), jotta taloyhtiösivulle voi valita minkä tahansa sivuston kohteen.
publishRoutes.get("/housing-listings", async (c) => {
  const { status, data } = await site(c.env, "GET", "/kohteet");
  if (status !== 200 || !Array.isArray(data.kohteet)) fail(502, "Sivusto ei palauttanut kohdelistaa.");
  return c.json(data.kohteet);
});

// --- Sivustolle: esikatselun tiedot ------------------------------------------

export const publishIngest = new Hono<{ Bindings: Env }>();
publishIngest.get("/preview", async (c) => {
  if (!ingestTokenOk(c.env.INGEST_TOKEN, c.req.header("authorization"))) return c.json({ error: "Virheellinen integraatiotunniste" }, 401);
  const id = await readHousingToken(c.env.INGEST_TOKEN!, String(c.req.query("t") ?? ""));
  if (id === null) return c.json({ error: "Esikatselulinkki on vanhentunut tai virheellinen" }, 404);
  const r = await c.env.DB.prepare("SELECT * FROM housing_pages WHERE id = ?").bind(id).first<HousingRow>();
  if (!r || !r.wp_post_id) return c.json({ error: "Sivua ei löytynyt" }, 404);
  const data: AktData = mergeData(parse(r.data, {}));
  return c.json({ ok: true, post_id: r.wp_post_id, title: r.title, akt: data, kuvat: attachmentIds(data) });
});
