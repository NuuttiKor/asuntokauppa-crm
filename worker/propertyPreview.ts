// Kohteen myyntisivun esikatselu.
//
// Esikatselua EI piirretä CRM:ssä, vaan sivusto piirtää sen itse oikealla teemalla ja samalla
// kohdepohjalla kuin julkaistut kohdesivut (lisäosa 4.50.0, includes/class-aku-esikatselu.php).
// Näin esikatselu on täsmälleen sama kuin tuleva sivu, eikä CRM:ään synny ajan myötä erilleen
// ajautuvaa jäljitelmää.
//
//   1) CRM:n käyttäjä pyytää linkin: POST /api/properties/:id/preview  -> { url, expires_at }
//      Linkissä on allekirjoitettu, määräaikainen tunniste (HMAC-SHA256, avain INGEST_TOKEN).
//   2) Sivusto saa pyynnön /kohteet/sheets-esikatselu/?aku_esikatselu=<tunniste> ja hakee kohteen
//      tiedot CRM:stä: GET /api/ingest/properties/preview?t=<tunniste> (Bearer INGEST_TOKEN).
//   3) Sivusto piirtää sivun, ei tallenna mitään, ei laske katselua eikä lähetä seurantaa, ja
//      kieltää välimuistin ja hakukoneet. Ilman voimassa olevaa tunnistetta sivu on 404.

import type { Context } from "hono";
import { ingestTokenOk } from "./security";
import { safeEqual } from "./integrations/util";
import { isNative, nativeRow, siteOverrides, type Row } from "./propertySync";
import { feedMedia } from "./propertyFiles";
import { crmSiteRef } from "../shared/propertySync";
import { PREVIEW_PATH, PREVIEW_TTL_S, statusToSite } from "../shared/propertySync";
import type { PropertyStatus } from "../shared/constants";

type Env = { DB: D1Database; INGEST_TOKEN?: string; WP_SITE_URL?: string };

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (ch) => ch.charCodeAt(0));
};

async function sign(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("esikatselu:" + secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}

export async function makePreviewToken(secret: string, propertyId: number, nowS = Math.floor(Date.now() / 1000)) {
  const exp = nowS + PREVIEW_TTL_S;
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ p: propertyId, e: exp })));
  return { token: `${payload}.${await sign(secret, payload)}`, exp };
}

export async function readPreviewToken(secret: string, token: string, nowS = Math.floor(Date.now() / 1000)): Promise<number | null> {
  const m = /^([A-Za-z0-9_-]{8,200})\.([A-Za-z0-9_-]{20,100})$/.exec(token);
  if (!m) return null;
  if (!safeEqual(await sign(secret, m[1]), m[2])) return null;
  try {
    const d = JSON.parse(new TextDecoder().decode(fromB64url(m[1]))) as { p?: unknown; e?: unknown };
    if (typeof d.p !== "number" || typeof d.e !== "number" || d.e < nowS) return null;
    return d.p;
  } catch {
    return null;
  }
}

export async function siteBase(env: Env): Promise<string | null> {
  const known = await env.DB.prepare("SELECT value FROM integration_state WHERE key = 'wp.site_url'").first<{ value: string }>().catch(() => null);
  const base = known?.value || env.WP_SITE_URL || "";
  return /^https?:\/\//.test(base) ? base.replace(/\/+$/, "") : null;
}

// CRM:n käyttöliittymälle: POST /api/properties/:id/preview
export async function createPreview(c: Context, id: number) {
  const env = c.env as Env;
  if (!env.INGEST_TOKEN) return c.json({ error: "Esikatselu vaatii sivustoyhteyden (INGEST_TOKEN puuttuu)." }, 400);
  const p = await env.DB.prepare("SELECT id FROM properties WHERE id = ?").bind(id).first();
  if (!p) return c.json({ error: "Kohdetta ei löytynyt" }, 404);
  const base = await siteBase(env);
  if (!base) return c.json({ error: "Sivuston osoite ei ole vielä tiedossa. Se tallentuu, kun WordPress-lisäosa synkkaa kohteet ensimmäisen kerran." }, 400);
  const { token, exp } = await makePreviewToken(env.INGEST_TOKEN, id);
  return c.json({ url: `${base}${PREVIEW_PATH}?aku_esikatselu=${token}`, expires_at: new Date(exp * 1000).toISOString() });
}

// Sivustolle: GET /api/ingest/properties/preview?t=<tunniste>
export async function previewData(c: Context<{ Bindings: Env }>) {
  if (!ingestTokenOk(c.env.INGEST_TOKEN, c.req.header("authorization"))) return c.json({ error: "Virheellinen integraatiotunniste" }, 401);
  const id = await readPreviewToken(c.env.INGEST_TOKEN!, String(c.req.query("t") ?? ""));
  if (id === null) return c.json({ error: "Esikatselulinkki on vanhentunut tai virheellinen" }, 404);
  const p = await c.env.DB.prepare("SELECT * FROM properties WHERE id = ?").bind(id).first<Row>();
  if (!p) return c.json({ error: "Kohdetta ei löytynyt" }, 404);
  // Esikatselu näyttää sivun sellaisena kuin se näkyy julkaistuna. Tuleva/arkistoitu kohde näytetään
  // myynnissä olevana, koska juuri sitä sivua ollaan tekemässä.
  const siteStatus = statusToSite(p.status as PropertyStatus) ?? "Myynnissä";
  // CRM:ssä ladatut kuvat ja asiakirjat (lisäosa 4.51.0 näyttää ne, vanhempi ohittaa).
  const ref = isNative(p) ? crmSiteRef(p.id) : String(p.site_ref);
  const media = (await feedMedia(c.env.DB, new Map([[p.id, ref]]), p.id).catch(() => ({})) as Record<string, unknown>)[ref] ?? null;
  if (isNative(p)) return c.json({ ok: true, tyyppi: "rivi", rivi: nativeRow(p, siteStatus), media });
  const o = siteOverrides(p, siteStatus);
  return c.json({ ok: true, tyyppi: "sivusto", site_ref: String(p.site_ref), muutokset: o, media });
}
