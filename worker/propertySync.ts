// Kohteiden kaksisuuntainen synkka WordPress-lisäosan kanssa. Sopimus: shared/propertySync.ts
//
//   POST /api/ingest/properties/sync   lisäosa -> CRM: sivuston kohteet (Sheets + Linear)
//   GET  /api/ingest/properties/feed   CRM -> lisäosa: CRM:n muutokset, piilotukset ja CRM:ssä luodut kohteet
//
// Molemmat on suojattu INGEST_TOKEN-tunnisteella (Access ohitetaan polulla /api/ingest).
// Kun kohdetta muokataan CRM:ssä, notifySite() pyytää sivustoa päivittämään kohdelistansa heti.

import { Hono } from "hono";
import { ingestTokenOk } from "./security";
import type { Context } from "hono";
import {
  SYNC_FIELDS, SYNC_COLUMNS, coerce, statusFromSite, statusToSite, crmKohdeId, crmSiteRef,
  type SiteFeed, type SiteListing,
} from "../shared/propertySync";
import type { PropertyStatus } from "../shared/constants";
import { ingestHistory } from "./siteHistory";
import { previewData } from "./propertyPreview";
import { feedMedia } from "./propertyFiles";
import { sameApartment } from "../shared/propertyImport";
import { autoMergeDuplicates } from "./propertyMerge";

type Env = { DB: D1Database; INGEST_TOKEN?: string; WP_SITE_URL?: string };
type C = Context<{ Bindings: Env }>;
export type Row = Record<string, unknown> & { id: number };

const now = () => new Date().toISOString();
const SITE_REF_RE = /^[a-z0-9][a-z0-9_-]{2,119}$/i;

export const isNative = (p: Record<string, unknown>) => !p.site_ref || String(p.site_ref).startsWith("sheets_crm-");

export function parseCrmFields(v: unknown): string[] {
  try {
    const a = JSON.parse(String(v ?? "[]"));
    return Array.isArray(a) ? a.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function auth(c: C) {
  return ingestTokenOk(c.env.INGEST_TOKEN, c.req.header("authorization"));
}

// Sivuston kohde -> CRM:n sarakkeet
export function mapListing(l: SiteListing): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  for (const f of SYNC_FIELDS) out[f.column] = coerce(f.kind, l[f.key]);
  out.status = statusFromSite(l.status);
  return out;
}

function absoluteUrl(u: unknown, base?: string): string | null {
  const s = String(u ?? "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s.slice(0, 500);
  if (s.startsWith("/") && base) return base.replace(/\/+$/, "") + s;
  return null;
}

export const propertySyncIngest = new Hono<{ Bindings: Env }>();

propertySyncIngest.use("*", async (c, next) => {
  if (!auth(c)) return c.json({ error: "Virheellinen integraatiotunniste" }, 401);
  await next();
});

propertySyncIngest.post("/sync", async (c) => {
  type Body = { listings?: SiteListing[]; site_url?: string; complete_sources?: unknown };
  const body = await c.req.json<Body>().catch(() => ({} as Body));
  if (!Array.isArray(body.listings)) return c.json({ error: "listings puuttuu" }, 400);
  const base = body.site_url && /^https:\/\//.test(body.site_url) ? body.site_url : c.env.WP_SITE_URL;
  const { results } = await c.env.DB.prepare("SELECT * FROM properties WHERE site_ref IS NOT NULL").all<Row>();
  const byRef = new Map(results.map((r) => [String(r.site_ref), r]));
  // CRM:ssä luodut tai taulukosta tuodut kohteet, joita ei vielä ole kytketty sivustoon: sama asunto sivustolla
  // kytketään niihin eikä luoda toista kohdetta.
  const { results: unlinked } = await c.env.DB.prepare("SELECT * FROM properties WHERE site_ref IS NULL").all<Row>();
  const adopted = new Set<number>();
  const stmts: D1PreparedStatement[] = [];
  let created = 0, updated = 0, unchanged = 0, skipped = 0, returned = 0;
  const ts = now();
  const seen = new Set<string>();

  for (const l of body.listings.slice(0, 2000)) {
    const ref = String(l?.site_ref ?? "");
    if (!SITE_REF_RE.test(ref) || seen.has(ref)) { skipped++; continue; }
    seen.add(ref);
    const siteUrl = absoluteUrl(l.target_url, base);
    const existing = byRef.get(ref);

    // CRM:ssä luotu kohde palaa sivustolta: talletetaan vain kohdesivun osoite.
    if (ref.startsWith("sheets_crm-")) {
      if (existing && siteUrl && existing.site_url !== siteUrl) {
        stmts.push(c.env.DB.prepare("UPDATE properties SET site_url = ?, site_synced_at = ? WHERE id = ?").bind(siteUrl, ts, existing.id));
        updated++;
      } else unchanged++;
      continue;
    }

    const data = mapListing(l);
    if (!existing) {
      // Ei myynnissä -kohdetta ei kytketä: se piilottaisi sivustolla näkyvän kohteen.
      const matches = unlinked.filter((p) => !adopted.has(p.id) && !p.holding_use && sameApartment({ address: p.address, city: p.city }, { address: data.address, city: data.city }));
      if (matches.length === 1) {
        // Kytketään: CRM:n omat tiedot (myös tila) pysyvät, sivusto täyttää vain tyhjät kentät.
        const p = matches[0];
        adopted.add(p.id);
        const source = l.source === "linear" ? "linear" : "sheets";
        const fill = Object.fromEntries(Object.entries(data).filter(([k, v]) => k !== "status" && v !== null && (p[k] ?? null) === null));
        const patch: Record<string, unknown> = { ...fill, site_ref: ref, site_url: siteUrl, source, source_ref: l.id ? String(l.id).slice(0, 100) : null, web_published: 1, site_synced_at: ts, updated_at: ts };
        // CRM:n myyntitila (markkinoinnissa, varattu, myyty) on fakta ja lukitaan; tuleva tai arkisto saa sivuston tilan,
        // koska kohde on nyt sivustolla eikä sitä saa piilottaa.
        const locked = new Set(parseCrmFields(p.crm_fields));
        const crmSale = p.status === "markkinoinnissa" || p.status === "varattu" || p.status === "myyty";
        if (crmSale && p.status !== data.status) locked.add("status");
        if (!crmSale) patch.status = data.status;
        patch.crm_fields = JSON.stringify([...locked]);
        const keys = Object.keys(patch);
        stmts.push(c.env.DB.prepare(`UPDATE properties SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...keys.map((k) => patch[k]), p.id));
        stmts.push(c.env.DB.prepare(
          "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'property', ?, 'updated', ?)",
        ).bind(p.id, JSON.stringify({ kuvaus: [null, "Kytketty sivuston kohteeseen (sama osoite)"] })));
        updated++;
        continue;
      }
      const source = l.source === "linear" ? "linear" : "sheets";
      const title = [data.address, data.city].filter(Boolean).join(", ") || ref;
      const cols = [...Object.keys(data), "title", "site_ref", "site_url", "source", "source_ref", "web_published", "site_synced_at"];
      const vals = [...Object.values(data), title, ref, siteUrl, source, l.id ? String(l.id).slice(0, 100) : null, 1, ts];
      stmts.push(c.env.DB.prepare(`INSERT INTO properties (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...vals));
      stmts.push(c.env.DB.prepare(
        `INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes)
         SELECT NULL, 'property', id, 'imported', ? FROM properties WHERE site_ref = ?`,
      ).bind(JSON.stringify({ source: [null, source] }), ref));
      created++;
      continue;
    }

    // Olemassa oleva: päivitä kentät, joita ei ole muokattu CRM:ssä.
    const locked = new Set(parseCrmFields(existing.crm_fields));
    // Ei myynnissä oleva oma kohde (vuokrakohde, autopaikka ym., ks. worker/holdings.ts): sivusto ei koskaan muuta sen tilaa.
    const holding = !!existing.holding_use;
    if (holding) locked.add("status");
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [k, v] of Object.entries(data)) {
      if (locked.has(k)) continue;
      if ((existing[k] ?? null) !== v) changes[k] = [existing[k] ?? null, v];
    }
    // Sivustolta poistunut kohde palasi (esim. julkaistu uudelleen Linearissa): synkan arkistoima tila
    // palautetaan sivuston tilaan silloinkin, kun tila on lukittu CRM:ssä.
    const back = !!existing.site_missing_at;
    if (back && !holding && existing.status === "arkisto" && data.status !== "arkisto") changes.status = ["arkisto", data.status];
    if (back) changes.kuvaus = [null, "Kohde palasi sivustolle"];
    const patch: Record<string, unknown> = Object.fromEntries(Object.entries(changes).filter(([k]) => k !== "kuvaus").map(([k, [, v]]) => [k, v]));
    if (back) { patch.site_missing_at = null; returned++; }
    if (siteUrl && existing.site_url !== siteUrl) patch.site_url = siteUrl;
    if (Object.keys(patch).length === 0) {
      unchanged++;
      continue;
    }
    const keys = Object.keys(patch);
    stmts.push(c.env.DB.prepare(
      `UPDATE properties SET ${keys.map((k) => `${k} = ?`).join(", ")}, site_synced_at = ?, updated_at = ? WHERE id = ?`,
    ).bind(...keys.map((k) => patch[k]), ts, ts, existing.id));
    if (Object.keys(changes).length) {
      stmts.push(c.env.DB.prepare(
        "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'property', ?, 'updated', ?)",
      ).bind(existing.id, JSON.stringify(changes)));
    }
    updated++;
  }

  // Sivustolta poistuneet kohteet (esim. poistettu myynnistä Linearissa tai rivi poistettu taulukosta).
  const gone = missingFromSite(results, seen, body.listings, body.complete_sources, ts);
  stmts.push(...gone.updates.map(([sql, args]) => c.env.DB.prepare(sql).bind(...args)));

  if (body.site_url && /^https:\/\/[^\s]+$/.test(body.site_url)) {
    stmts.push(c.env.DB.prepare(
      `INSERT INTO integration_state (key, value, updated_at) VALUES ('wp.site_url', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(body.site_url.replace(/\/+$/, "").slice(0, 200), ts));
  }
  for (let i = 0; i < stmts.length; i += 50) await c.env.DB.batch(stmts.slice(i, i + 50));
  // Sivustokohteen ja taulukosta tuodun kohteen varmat tuplat yhdistetään (worker/propertyMerge.ts).
  const dups = await autoMergeDuplicates(c.env.DB).catch((e) => { console.error("tuplien yhdistäminen", e); return { merged: 0, maybe: 0 }; });
  await c.env.DB.prepare(
    `INSERT INTO integration_state (key, value, updated_at) VALUES ('wp.properties_sync', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(JSON.stringify({ created, updated, unchanged, skipped, count: seen.size, removed: gone.removed, returned, held: gone.held, merged: dups.merged }), ts).run().catch(() => {});
  return c.json({ ok: true, created, updated, unchanged, skipped, removed: gone.removed, returned, held: gone.held, merged: dups.merged });
});

// Lähteet, joiden koko kohdelista on tässä lähetyksessä. Lisäosan haku palauttaa lähteestä joko kaikki
// kohteet tai ei mitään (katko, virhe), joten lähde on kattava, kun siitä tuli vähintään yksi kohde.
// Lisäosa voi myös kertoa lähteet itse (complete_sources). Lähde, josta ei tullut mitään, ohitetaan,
// jotta Linearin tai taulukon hetkellinen katko ei arkistoi kohteita.
export function completeSources(listings: SiteListing[], declared: unknown): Set<string> {
  const out = new Set<string>();
  for (const l of listings) {
    const ref = String(l?.site_ref ?? "");
    if (ref.startsWith("linear_")) out.add("linear");
    else if (ref.startsWith("sheets_") && !ref.startsWith("sheets_crm-")) out.add("sheets");
  }
  if (Array.isArray(declared)) for (const d of declared) if (d === "linear" || d === "sheets") out.add(d);
  return out;
}

export const siteSource = (ref: string): string | null =>
  ref.startsWith("sheets_crm-") ? null : ref.startsWith("linear_") ? "linear" : ref.startsWith("sheets_") ? "sheets" : null;

const SOURCE_NAMES: Record<string, string> = { linear: "Linear", sheets: "Google Sheets" };

// Kohteet, jotka ovat CRM:ssä sivuston kohteina mutta puuttuvat sivuston kohdelistasta.
// Myynnissä, varattuna tai tulossa ollut kohde siirtyy Arkistoon; myyty pysyy myytynä.
// Varmistus: jos lähteestä puuttuisi kerralla yli puolet (ja yli 3) sen sivustolla olevista kohteista,
// mitään ei muuteta, koska kyse on todennäköisemmin vajaasta listasta kuin oikeista poistoista.
export function missingFromSite(rows: Row[], seen: Set<string>, listings: SiteListing[], declared: unknown, ts: string) {
  const complete = completeSources(listings, declared);
  const updates: [string, unknown[]][] = [];
  let removed = 0, held = 0;
  const bySource = new Map<string, { onSite: number; missing: Row[] }>();
  for (const r of rows) {
    const ref = String(r.site_ref ?? "");
    const src = siteSource(ref);
    if (!src || !complete.has(src) || r.site_missing_at) continue;
    if (r.holding_use) continue; // ei myynnissä oleva oma kohde: poistuminen sivustolta on odotettua, ei kosketa
    const b = bySource.get(src) ?? { onSite: 0, missing: [] };
    b.onSite++;
    if (!seen.has(ref)) b.missing.push(r);
    bySource.set(src, b);
  }
  for (const [src, b] of bySource) {
    if (!b.missing.length) continue;
    if (b.missing.length > 3 && b.missing.length * 2 > b.onSite) { held += b.missing.length; continue; }
    for (const r of b.missing) {
      const archive = r.status !== "myyty" && r.status !== "arkisto";
      const changes: Record<string, [unknown, unknown]> = {
        kuvaus: [null, `Kohde poistui sivustolta (${SOURCE_NAMES[src]})${archive ? ", siirretty Arkistoon" : ""}`],
      };
      if (archive) changes.status = [r.status, "arkisto"];
      updates.push([
        `UPDATE properties SET site_missing_at = ?${archive ? ", status = 'arkisto'" : ""}, site_synced_at = ?, updated_at = ? WHERE id = ?`,
        [ts, ts, ts, r.id],
      ]);
      updates.push([
        "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'property', ?, 'updated', ?)",
        [r.id, JSON.stringify(changes)],
      ]);
      removed++;
    }
  }
  return { updates, removed, held };
}

// CRM:ssä luotu kohde Sheets-rivin muodossa. Sisäistä kuvausta (description) ei lähetetä sivustolle:
// julkinen teksti on oma kenttänsä (sales_text -> Myyntiteksti).
export function nativeRow(p: Row, siteStatus: string): Record<string, string> {
  const row: Record<string, string> = { "Kohde-ID": crmKohdeId(p.id), Status: siteStatus };
  for (const f of SYNC_FIELDS) {
    const v = p[f.column];
    if (v !== null && v !== undefined && v !== "") row[f.sheet] = String(v);
  }
  row["Lisätty"] = String(p.created_at ?? "").slice(0, 10);
  return row;
}

// Sivustolta tulleen kohteen kentät, joita on muokattu CRM:ssä (CRM:n arvo voittaa).
export function siteOverrides(p: Row, siteStatus: string | null): Record<string, string | number | null> {
  const locked = parseCrmFields(p.crm_fields);
  const o: Record<string, string | number | null> = {};
  for (const f of SYNC_FIELDS) if (locked.includes(f.column)) o[f.key] = (p[f.column] as string | number | null) ?? null;
  if (locked.includes("status") && siteStatus) o.status = siteStatus;
  return o;
}

// Ajastettu CRM-kohde näkyy vasta julkaisuhetkellä. Hetki ratkaistaan aina, kun sivusto hakee
// kohteet (10 min välein ja ajastettuna hetkenä, feed.seuraava), joten Worker ei tarvitse ajastusta.
export const scheduledLater = (p: Row, nowIso = new Date().toISOString()) =>
  typeof p.publish_at === "string" && p.publish_at !== "" && p.publish_at > nowIso;

export async function buildFeed(db: D1Database): Promise<SiteFeed> {
  const { results } = await db.prepare(
    "SELECT * FROM properties WHERE site_ref IS NOT NULL OR (source = 'crm' AND web_published = 1) ORDER BY id",
  ).all<Row>();
  const feed: SiteFeed = { version: "", overrides: {}, hidden: [], rows: [] };
  const nowIso = new Date().toISOString();
  const refs = new Map<number, string>();
  let next: string | null = null;
  for (const p of results) {
    const siteStatus = statusToSite(p.status as PropertyStatus);
    // Ei myynnissä oleva oma kohde ei näy sivustolla missään tilanteessa.
    if (p.holding_use) {
      if (!isNative(p)) feed.hidden.push(String(p.site_ref));
      continue;
    }
    if (isNative(p)) {
      if (!p.web_published || !siteStatus || !p.address || !p.city) continue;
      if (scheduledLater(p, nowIso)) {
        if (!next || String(p.publish_at) < next) next = String(p.publish_at);
        continue;
      }
      feed.rows.push(nativeRow(p, siteStatus));
      refs.set(p.id, crmSiteRef(p.id));
      continue;
    }
    const ref = String(p.site_ref);
    if (!p.web_published || (parseCrmFields(p.crm_fields).includes("status") && !siteStatus)) {
      feed.hidden.push(ref);
      continue;
    }
    const o = siteOverrides(p, siteStatus);
    if (Object.keys(o).length) feed.overrides[ref] = o;
    refs.set(p.id, ref);
  }
  feed.media = await feedMedia(db, refs).catch(() => ({}));
  feed.seuraava = next;
  const json = JSON.stringify([feed.overrides, feed.hidden, feed.rows, feed.media, feed.seuraava]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json));
  feed.version = [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  return feed;
}

propertySyncIngest.get("/feed", async (c) => c.json(await buildFeed(c.env.DB)));

// Myyntisivun esikatselu (lisäosa 4.50.0), ks. worker/propertyPreview.ts
propertySyncIngest.get("/preview", (c) => previewData(c));

// Julkaisu- ja tilahistoria (lisäosa 4.48.0), ks. worker/siteHistory.ts
propertySyncIngest.post("/history", (c) => ingestHistory(c));

// Koskeeko muutos sivustolla näkyvää tietoa?
export function affectsSite(changedKeys: string[]) {
  return changedKeys.some((k) => SYNC_COLUMNS.includes(k) || k === "web_published" || k === "publish_at" || k === "description" || k === "crm_fields");
}

// Pyydä sivustoa hakemaan kohteet heti (ei odoteta vastausta). Ilman WP_SITE_URL:ia
// sivusto päivittyy omalla 10 minuutin ajastuksellaan.
export function notifySite(c: Context<{ Bindings: Env }> | Context, reason: string) {
  const env = c.env as Env;
  if (!env.INGEST_TOKEN) return;
  const p = (async () => {
    // Lisäosa kertoo oman osoitteensa jokaisessa synkassa; WP_SITE_URL on varalla.
    const known = await env.DB.prepare("SELECT value FROM integration_state WHERE key = 'wp.site_url'").first<{ value: string }>();
    const base = known?.value || env.WP_SITE_URL;
    if (!base) return;
    const url = base.replace(/\/+$/, "") + "/wp-json/aku/v1/crm/paivita";
    return fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.INGEST_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ syy: reason }),
  }).then(async (r) => {
    await env.DB.prepare(
      `INSERT INTO integration_state (key, value, updated_at) VALUES ('wp.notify', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(JSON.stringify({ status: r.status }), now()).run();
    });
  })().catch((e) => console.error("WP-ilmoitus epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* testit */ }
}
