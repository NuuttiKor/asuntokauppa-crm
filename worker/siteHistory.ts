// Kohteiden julkaisu- ja tilahistoria WordPress-sivustolta. Sopimus ja lähteet: shared/siteHistory.ts
//
//   POST /api/ingest/properties/history   lisäosa -> CRM (INGEST_TOKEN, ks. propertySync.ts)
//
// Lisäosa lähettää koko tuntemansa historian kerran päivässä ja aina, kun sen tilaloki kasvaa.
// Tallennus on idempotentti (UNIQUE site_ref + kind + at), joten sama tieto voi tulla monta kertaa.

import type { Context } from "hono";
import { statusFromSite } from "../shared/propertySync";
import { listedEstimate, type SiteEvent, type SiteEventKind } from "../shared/siteHistory";

type Env = { DB: D1Database };
const SITE_REF_RE = /^[a-z0-9][a-z0-9_-]{2,119}$/i;
const MAX_EVENTS = 6000;
// Näin monta kohdetta lähes samaan aikaan = joukkokirjaus (seurannan aloitus, tuonti), ei tarkka päivä.
const BULK_MIN = 3;
const BULK_GAP_MS = 120_000;

export interface HistoryPayload {
  first_seen?: Record<string, unknown>;     // uid -> unix-aika (s)
  source_created?: Record<string, unknown>; // uid -> päivämäärä/aika
  products?: { uid?: unknown; created?: unknown; id?: unknown }[];
  reservations?: { uid?: unknown; paid?: unknown; order?: unknown }[];
  log?: { uid?: unknown; e?: unknown; from?: unknown; to?: unknown; t?: unknown }[];
}

interface Row { site_ref: string; kind: SiteEventKind; at: string; status_from: string | null; status_to: string | null; precise: number; ref: string | null }

/** Hyväksyy unix-ajan (s), ISO-ajan tai "YYYY-MM-DD HH:MM:SS" (UTC). Palauttaa ISO:n tai null. */
export function toIso(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  let d: Date;
  if (typeof v === "number" || /^\d{9,11}$/.test(String(v))) d = new Date(Number(v) * 1000);
  else {
    const s = String(v).trim().slice(0, 40);
    // Suomalainen päiväys 25.2.2026
    const fi = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    if (fi) d = new Date(Date.UTC(+fi[3], +fi[2] - 1, +fi[1], 10));
    else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) d = new Date(s + "T10:00:00Z");
    else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?/.test(s)) d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s.replace(" ", "T") : s.replace(" ", "T") + "Z");
    else return null;
  }
  const t = d.getTime();
  // Järkevä väli: vuodesta 2005 huomiseen
  if (!Number.isFinite(t) || t < Date.UTC(2005, 0, 1) || t > Date.now() + 86400000) return null;
  return d.toISOString();
}

/** Merkitsee joukkokirjaukset: vähintään BULK_MIN tapahtumaa, joiden väli on alle 2 min. */
export function markBulk(rows: Row[]) {
  const sorted = [...rows].sort((a, b) => a.at.localeCompare(b.at));
  let start = 0;
  for (let i = 1; i <= sorted.length; i++) {
    const gap = i < sorted.length ? Date.parse(sorted[i].at) - Date.parse(sorted[i - 1].at) : Infinity;
    if (gap > BULK_GAP_MS) {
      const precise = i - start >= BULK_MIN ? 0 : 1;
      for (let j = start; j < i; j++) sorted[j].precise = precise;
      start = i;
    }
  }
}

export function parsePayload(body: HistoryPayload): { rows: Row[]; skipped: number } {
  const rows: Row[] = [];
  let skipped = 0;
  const add = (r: Omit<Row, "precise" | "status_from" | "status_to" | "ref"> & Partial<Row>) => {
    if (!SITE_REF_RE.test(r.site_ref) || !r.at) { skipped++; return; }
    rows.push({ status_from: null, status_to: null, precise: 1, ref: null, ...r });
  };
  const byKind = (kind: SiteEventKind) => rows.filter((r) => r.kind === kind);

  for (const [uid, v] of Object.entries(body.first_seen ?? {})) add({ site_ref: uid, kind: "first_seen", at: toIso(v) ?? "" });
  markBulk(byKind("first_seen"));
  for (const [uid, v] of Object.entries(body.source_created ?? {})) add({ site_ref: uid, kind: "source_created", at: toIso(v) ?? "" });
  markBulk(byKind("source_created"));
  for (const p of (body.products ?? []).slice(0, 3000)) {
    add({ site_ref: String(p?.uid ?? ""), kind: "product_created", at: toIso(p?.created) ?? "", ref: p?.id ? String(p.id).slice(0, 40) : null });
  }
  markBulk(byKind("product_created"));
  for (const r of (body.reservations ?? []).slice(0, 3000)) {
    add({ site_ref: String(r?.uid ?? ""), kind: "reserved_paid", at: toIso(r?.paid) ?? "", ref: r?.order ? String(r.order).slice(0, 40) : null });
  }
  for (const e of (body.log ?? []).slice(0, 5000)) {
    const at = toIso(e?.t) ?? "";
    const uid = String(e?.uid ?? "");
    if (e?.e === "tila") {
      add({ site_ref: uid, kind: "status", at, status_from: e.from ? statusFromSite(e.from) : null, status_to: statusFromSite(e.to) });
    } else if (e?.e === "ilmestyi") add({ site_ref: uid, kind: "appeared", at, status_to: e.to ? statusFromSite(e.to) : null });
    else if (e?.e === "poistui") add({ site_ref: uid, kind: "removed", at, status_from: e.from ? statusFromSite(e.from) : null });
    else skipped++;
  }
  return { rows: rows.slice(0, MAX_EVENTS), skipped };
}

export async function ingestHistory(c: Context<{ Bindings: Env }>) {
  const body = await c.req.json<HistoryPayload>().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error: "Virheellinen historia" }, 400);
  const db = c.env.DB;
  const { rows, skipped } = parsePayload(body);
  const before = await db.prepare("SELECT COUNT(*) AS n FROM property_site_events").first<{ n: number }>();
  const stmts = rows.map((r) => db.prepare(
    `INSERT INTO property_site_events (site_ref, kind, at, status_from, status_to, precise, ref) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(site_ref, kind, at) DO UPDATE SET precise = excluded.precise, ref = COALESCE(excluded.ref, ref)`,
  ).bind(r.site_ref, r.kind, r.at, r.status_from, r.status_to, r.precise, r.ref));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  const after = await db.prepare("SELECT COUNT(*) AS n FROM property_site_events").first<{ n: number }>();
  const updated = await refreshListed(db);
  const added = (after?.n ?? 0) - (before?.n ?? 0);
  await db.prepare(
    `INSERT INTO integration_state (key, value, updated_at) VALUES ('wp.properties_history', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(JSON.stringify({ received: rows.length, added, skipped, listed_updated: updated, total: after?.n ?? 0 }), new Date().toISOString()).run();
  return c.json({ ok: true, received: rows.length, added, skipped, listed_updated: updated });
}

/** Kohteiden tapahtumat site_refin kautta: property_id -> tapahtumat aikajärjestyksessä. */
export async function loadSiteEvents(db: D1Database, propertyId?: number): Promise<Map<number, SiteEvent[]>> {
  const { results } = await db.prepare(
    `SELECT p.id AS property_id, e.kind, e.at, e.status_from, e.status_to, e.precise, e.ref
     FROM property_site_events e JOIN properties p ON p.site_ref = e.site_ref
     ${propertyId ? "WHERE p.id = ?" : ""} ORDER BY e.at`,
  ).bind(...(propertyId ? [propertyId] : [])).all<SiteEvent & { property_id: number }>().catch(() => ({ results: [] as (SiteEvent & { property_id: number })[] }));
  const out = new Map<number, SiteEvent[]>();
  for (const r of results) {
    const { property_id, ...e } = r;
    const l = out.get(property_id) ?? [];
    l.push(e);
    out.set(property_id, l);
  }
  return out;
}

/**
 * Päivittää property_listed-taulun (hakuvahti, markkinointikanavat) sivuston historian mukaan:
 * vain aiemmaksi tai paikkamerkinnän (2000-01-01) tilalle, ei koskaan myöhemmäksi.
 */
async function refreshListed(db: D1Database): Promise<number> {
  const events = await loadSiteEvents(db);
  const { results } = await db.prepare("SELECT property_id, listed_at FROM property_listed").all<{ property_id: number; listed_at: string }>();
  const cur = new Map(results.map((r) => [r.property_id, r.listed_at]));
  const stmts: D1PreparedStatement[] = [];
  for (const [pid, ev] of events) {
    const est = listedEstimate(ev);
    if (!est) continue;
    const c = cur.get(pid);
    if (c === undefined) {
      stmts.push(db.prepare("INSERT OR IGNORE INTO property_listed (property_id, listed_at) VALUES (?, ?)").bind(pid, est.at));
    } else if (c < "2001" || c > est.at) {
      stmts.push(db.prepare("UPDATE property_listed SET listed_at = ? WHERE property_id = ?").bind(est.at, pid));
    }
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return stmts.length;
}
