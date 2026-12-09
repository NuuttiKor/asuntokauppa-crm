// Soittolistat. Liitetään worker/sales.ts:ssä polkuun /api/sales/calllists.
//
// Kun kohteen hinta laskee tai uusi kohde lisätään (tulevaksi tai suoraan myyntiin), CRM kokoaa
// vastuuhenkilölle listan ihmisistä, joille kannattaa soittaa: tarjouksen tehneet, näytöllä käyneet,
// yhteyttä ottaneet, suosikiksi tallentaneet, kohdetta katsoneet, hakuvahdiltaan tai hakutoiveiltaan
// sopivat, vastaavan aiemmin ostaneet ja vastaavasta kohteesta kiinnostuneet. Sama henkilö on listalla
// vain kerran, kaikki syyt yhdessä, ja tärkeysjärjestys tulee vahvimmasta syystä.
//
// Ajastusta (cron) ei käytetä, koska se kaatoi tuotantojulkaisun: muutokset huomataan pyyntöjen
// yhteydessä vertaamalla kohteiden hintaa ja tilaa viimeksi nähtyyn (property_price_seen).
//
// Ostajaehdotukset (worker/suggestions.ts) ja liidimuistutukset jättävät pois henkilöt, jotka ovat
// avoimella soittolistalla samasta kohteesta, joten sama ihminen ei näy kolmessa paikassa.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import { formLabel } from "../shared/leads";
import { onLeadCreated, onLeadStageChanged, type HookEnv } from "./integrations/hooks";
import { MATCH_THRESHOLD, cleanTags, matchProperty, type BuyerProfile, type MatchProperty } from "../shared/sales";
import { PAST_BUYER_THRESHOLD, agoText, matchPastPurchase, purchaseSummary, type PastPurchase } from "../shared/suggestions";
import { criteriaSummary, matchesAlert, type AlertCriteria } from "../shared/alerts";
import {
  BULK_NEW_LIMIT, CALL_LIST_REASON_LABELS, LIST_MAX_AGE_DAYS, MAX_ATTEMPTS, MAX_ITEMS, MIN_PRICE_DROP, OUTCOMES,
  combineSignals, priceDropText,
  type CallItem, type CallList, type CallListReason, type CallListsData, type ItemStatus, type Outcome, type Signal,
} from "../shared/callLists";

type Env = { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

const routes = new Hono<{ Bindings: Env; Variables: Vars }>();

class CallListError extends Error {
  constructor(public status: 400 | 403 | 404, message: string) { super(message); }
}
const fail = (status: 400 | 403 | 404, message: string): never => { throw new CallListError(status, message); };
routes.onError((err, c) => {
  if (err instanceof CallListError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

const now = () => new Date().toISOString();
/** Päivämäärä Suomen ajassa (soitot siirretään "huomiseen" suomalaisittain). */
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Helsinki" }).format(new Date());
const addDays = (ymd: string, n: number) => new Date(Date.parse(ymd.slice(0, 10)) + n * 86400000).toISOString().slice(0, 10);
const fiDate = (iso: string | null | undefined) => {
  if (!iso) return "";
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d}.${m}.`;
};
const eur = (n: number) => `${Math.round(n).toLocaleString("fi-FI").replace(/\s/g, " ")} €`;
const idParam = (c: C, name = "id") => {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};
const body = async (c: C) => (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;
const clip = (v: unknown, n: number) => (v == null || v === "" ? null : String(v).trim().slice(0, n) || null);
const parseJson = <T>(s: string | null | undefined, fallback: T): T => { try { return s ? JSON.parse(s) as T : fallback; } catch { return fallback; } };
const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const hookEnv = (c: C) => c.env as unknown as HookEnv;
function background(c: C, task: () => Promise<void>) {
  const p = task().catch((e) => console.error("Taustatehtävä epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* ei suoritusympäristöä */ }
}

/** Valmis lause tapahtumalokiin tekijän nimellä (user_id NULL = CRM itse). Sama muoto kuin muualla myynnissä. */
function logStmt(db: D1Database, userId: number | null, entityType: string, entityId: number, kuvaus: string) {
  return db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(userId, entityType, entityId, JSON.stringify({ kuvaus: [null, kuvaus] }));
}

const ACTIVE = ["tuleva", "markkinoinnissa"];
const PROPERTY_COLS = "id, title, city, district, postal_code, address, property_type, room_count, rooms, size_m2, price, sale_price, status, owner_id";
type PropRow = MatchProperty & { status: string; owner_id: number | null };
const priceOf = (p: { price: number | null; sale_price: number | null }) => p.price ?? p.sale_price ?? null;

// ---------------------------------------------------------------------------
// Ehdokkaat: kuka kannattaa soittaa ja miksi
// ---------------------------------------------------------------------------

/** Kohteen tiedot vertailtavaksi aiemmaksi ostoksi tai kiinnostukseksi (matchPastPurchase). */
const asPurchase = (p: PropRow & { deal_id?: number }, tags: string[] = []): PastPurchase => ({
  deal_id: p.deal_id ?? 0, property_id: p.id, closing_date: null, title: p.title, address: p.address, postal_code: p.postal_code,
  city: p.city, district: p.district, property_type: p.property_type, room_count: p.room_count, rooms: p.rooms,
  size_m2: p.size_m2, price: priceOf(p), tags,
});

async function buildCandidates(
  db: D1Database, p: PropRow, reason: CallListReason, oldPrice: number | null,
): Promise<Map<number, Signal[]>> {
  const out = new Map<number, Signal[]>();
  const add = (cid: number | null | undefined, s: Signal) => {
    if (!cid) return;
    out.set(cid, [...(out.get(cid) ?? []), s]);
  };
  const newPrice = priceOf(p);
  const drop = reason === "hinnanlasku" && oldPrice != null && newPrice != null && newPrice < oldPrice;
  const t = today();

  const [offers, attendees, leads, favs, views, searches, profiles, deals, buyersHere] = await Promise.all([
    db.prepare(
      `SELECT COALESCE(o.contact_id, l.contact_id) AS cid, o.amount, o.counter_amount, o.offer_date, o.status
       FROM offers o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.property_id = ? AND o.status <> 'hyvaksytty'`,
    ).bind(p.id).all<{ cid: number | null; amount: number; counter_amount: number | null; offer_date: string; status: string }>(),
    db.prepare(
      `SELECT COALESCE(a.contact_id, l.contact_id) AS cid, a.interest, a.price_view, s.date
       FROM showing_attendees a JOIN showings s ON s.id = a.showing_id LEFT JOIN leads l ON l.id = a.lead_id
       WHERE s.property_id = ? AND s.status <> 'peruttu'`,
    ).bind(p.id).all<{ cid: number | null; interest: string; price_view: string | null; date: string }>(),
    db.prepare("SELECT contact_id AS cid, stage, lost_reason, created_at, intent, form FROM leads WHERE property_id = ? AND contact_id IS NOT NULL AND stage <> 'kauppa'")
      .bind(p.id).all<{ cid: number; stage: string; lost_reason: string | null; created_at: string; intent: string; form: string | null }>(),
    db.prepare(
      `SELECT COALESCE(f.contact_id, v.contact_id) AS cid, f.created_at FROM favorites f LEFT JOIN visitors v ON v.id = f.visitor_id
       WHERE f.property_id = ? AND f.removed_at IS NULL`,
    ).bind(p.id).all<{ cid: number | null; created_at: string }>(),
    db.prepare(
      `SELECT v.contact_id AS cid, COUNT(*) AS n, MAX(e.created_at) AS last FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
       WHERE e.property_id = ? AND e.type = 'property_view' AND v.contact_id IS NOT NULL GROUP BY v.contact_id`,
    ).bind(p.id).all<{ cid: number; n: number; last: string }>(),
    db.prepare("SELECT contact_id AS cid, areas, property_types, rooms_min, rooms_max, size_min, size_max, price_min, price_max FROM saved_searches WHERE status = 'voimassa'")
      .all<{ cid: number; areas: string; property_types: string; rooms_min: number | null; rooms_max: number | null; size_min: number | null; size_max: number | null; price_min: number | null; price_max: number | null }>(),
    db.prepare("SELECT * FROM buyer_profiles WHERE active = 1").all<Omit<BuyerProfile, "areas" | "property_types"> & { areas: string; property_types: string }>(),
    db.prepare(
      `SELECT d.id AS deal_id, d.property_id, CASE WHEN d.closing_date IS NULL AND d.source = 'tuonti' THEN NULL ELSE COALESCE(d.closing_date, d.expected_date, substr(d.created_at, 1, 10)) END AS closing_date,
              COALESCE(d.title, pp.title) AS title, COALESCE(d.address, pp.address) AS address, COALESCE(d.postal_code, pp.postal_code) AS postal_code,
              COALESCE(d.city, pp.city) AS city, COALESCE(d.district, pp.district) AS district, COALESCE(d.property_type, pp.property_type) AS property_type,
              COALESCE(d.room_count, pp.room_count) AS room_count, pp.rooms AS rooms, COALESCE(d.size_m2, pp.size_m2) AS size_m2,
              COALESCE(d.debt_free_price, d.price, pp.price) AS price, d.tags AS tags_raw, db.contact_id
       FROM deals d JOIN deal_buyers db ON db.deal_id = d.id LEFT JOIN properties pp ON pp.id = d.property_id
       WHERE d.status IN ('toteutunut','sovittu')`,
    ).all<Omit<PastPurchase, "tags"> & { tags_raw: string | null; contact_id: number }>(),
    db.prepare(
      `SELECT db.contact_id AS cid FROM deals d JOIN deal_buyers db ON db.deal_id = d.id WHERE d.property_id = ?1 AND d.status <> 'peruttu'
       UNION SELECT buyer_contact_id FROM deals WHERE property_id = ?1 AND status <> 'peruttu' AND buyer_contact_id IS NOT NULL`,
    ).bind(p.id).all<{ cid: number }>(),
  ]);

  // Tarjouksen tehneet: vahvin syy. Hinnanlaskussa tarjous lähellä uutta hintaa on kuumin mahdollinen.
  for (const o of offers.results) {
    const near = drop && newPrice != null && Math.max(o.amount, o.counter_amount ?? 0) >= newPrice * 0.95;
    const st = o.status === "hylatty" ? ", hylätty" : o.status === "rauennut" ? ", raukesi" : o.status === "peruttu" ? ", peruttu" : "";
    add(o.cid, { kind: "tarjous", weight: near ? 100 : 95, text: `Teki tarjouksen ${eur(o.amount)} (${fiDate(o.offer_date)}${st})${near ? ", lähellä uutta hintaa" : ""}` });
  }
  // Näytöllä käyneet kiinnostuksen mukaan
  const INTEREST: Record<string, [number, string]> = {
    kuuma: [92, "kuuma"], kiinnostunut: [86, "kiinnostunut"], ehka: [76, "ehkä"], ei_tiedossa: [70, ""], ei: [45, "ei kiinnostunut"],
  };
  for (const a of attendees.results) {
    const [w, label] = INTEREST[a.interest] ?? INTEREST.ei_tiedossa;
    const priceIssue = drop && /hint|kallis|kallii/i.test(a.price_view ?? "");
    add(a.cid, {
      kind: "naytto", weight: priceIssue ? Math.max(w, 90) : w,
      text: `Kävi näytöllä ${fiDate(a.date)}${label ? ` (${label})` : ""}${a.price_view ? `, hinnasta: ${a.price_view}` : ""}`,
    });
  }
  // Yhteyttä ottaneet: menetetty liidi on hinnanlaskussa arvokas, varsinkin jos hinta oli syy
  for (const l of leads.results) {
    if (l.stage === "menetetty") {
      const priceIssue = /hint|kallis|kallii|budjet/i.test(l.lost_reason ?? "");
      add(l.cid, {
        kind: "liidi", weight: drop && priceIssue ? 93 : 75,
        text: `Liidi menetetty${l.lost_reason ? `: ${l.lost_reason}` : ""}${drop && priceIssue ? " (hinta oli esteenä)" : ""}`,
      });
    } else {
      const what = l.intent === "kiinnostus" ? (formLabel(l.form) ?? "Näytti kiinnostusta") : l.intent === "tarjottu" ? "Kohdetta tarjottu" : "Otti yhteyttä";
      add(l.cid, { kind: "liidi", weight: l.intent === "yhteydenotto" ? 78 : 70, text: `${what} ${fiDate(l.created_at)} (liidi avoinna)` });
    }
  }
  for (const f of favs.results) add(f.cid, { kind: "suosikki", weight: 72, text: `Tallensi suosikiksi ${fiDate(f.created_at)}` });
  for (const v of views.results) {
    add(v.cid, { kind: "katselu", weight: Math.min(75, 40 + 5 * v.n), text: `Katsoi kohdetta ${v.n === 1 ? "kerran" : `${v.n} kertaa`}, viimeksi ${fiDate(v.last)}` });
  }

  // Hakuvahti: kaikki ehdot täyttyvät. Hinnanlaskussa nostetaan ne, joille kohde sopii vasta nyt.
  for (const s of searches.results) {
    const crit: AlertCriteria = {
      areas: parseJson<string[]>(s.areas, []), property_types: parseJson<string[]>(s.property_types, []),
      rooms_min: s.rooms_min, rooms_max: s.rooms_max, size_min: s.size_min, price_max: s.price_max, price_min: s.price_min, size_max: s.size_max,
    };
    if (!matchesAlert(crit, p)) continue;
    const summary = criteriaSummary(crit).slice(0, 4).join(", ");
    const nowFits = drop && !matchesAlert(crit, { ...p, price: oldPrice, sale_price: null });
    add(s.cid, nowFits
      ? { kind: "hakuvahti", weight: 85, text: `Hinta laski hakuvahdin rajaan${s.price_max ? ` (enint. ${eur(s.price_max)})` : ""}` }
      : { kind: "hakuvahti", weight: 64, text: `Hakuvahti sopii${summary ? `: ${summary}` : ""}` });
  }
  // Hakutoiveet (myyjän kirjaamat tai hakuvahdista kopioidut)
  for (const r of profiles.results) {
    const profile: BuyerProfile = { ...r, areas: parseJson<string[]>(r.areas, []), property_types: parseJson<string[]>(r.property_types, []) };
    const m = matchProperty(profile, p);
    if (m.score < MATCH_THRESHOLD) continue;
    const before = drop ? matchProperty(profile, { ...p, price: oldPrice, sale_price: null }).score : 100;
    add(r.contact_id, before < MATCH_THRESHOLD
      ? { kind: "hakutoive", weight: 82, text: `Hinta laski budjettiin${profile.price_max ? ` (enint. ${eur(profile.price_max)})` : ""}` }
      : { kind: "hakutoive", weight: Math.round(35 + m.score * 0.35), text: `Sopii hakutoiveisiin ${m.score} %${m.reasons.length ? `: ${m.reasons.slice(0, 2).join(", ")}` : ""}` });
  }

  // Aiemmat ostajat, jotka ostivat vastaavan asunnon (sama pisteytys kuin ostajaehdotuksissa)
  const purchases = new Map<number, (PastPurchase & { contact_id: number })[]>();
  for (const r of deals.results) {
    const { tags_raw, ...rest } = r;
    purchases.set(r.contact_id, [...(purchases.get(r.contact_id) ?? []), { ...rest, tags: cleanTags(parseJson<unknown>(tags_raw, [])) }]);
  }
  for (const [cid, list] of purchases) {
    if (list.some((d) => d.property_id === p.id)) continue;
    let best: { score: number; d: PastPurchase } | null = null;
    for (const d of list) {
      const m = matchPastPurchase(p, d, list.length);
      if (m.comparable && m.score >= PAST_BUYER_THRESHOLD && (!best || m.score > best.score)) best = { score: m.score, d };
    }
    if (best) {
      const ago = best.d.closing_date ? agoText(best.d.closing_date, t) : "aiemmin";
      add(cid, { kind: "aiempi_ostaja", weight: Math.round(50 + (best.score - 60) * 0.7), text: `Osti vastaavan ${ago}: ${purchaseSummary(best.d)}` });
    }
  }

  // Uudelle kohteelle: vastaavasta kohteesta viimeisen vuoden aikana kiinnostuneet, jotka eivät ostaneet sitä
  if (reason !== "hinnanlasku") {
    const since = addDays(t, -365);
    const { results: interest } = await db.prepare(
      `SELECT x.cid, x.what, x.at, ${PROPERTY_COLS.split(", ").map((c) => `pp.${c}`).join(", ")} FROM (
         SELECT contact_id AS cid, property_id AS pid, CASE WHEN stage = 'menetetty' THEN 'liidi menetetty' WHEN intent = 'kiinnostus' THEN 'näytti kiinnostusta' WHEN intent = 'tarjottu' THEN 'kohdetta tarjottu' ELSE 'otti yhteyttä' END AS what, created_at AS at
           FROM leads WHERE contact_id IS NOT NULL AND property_id IS NOT NULL AND stage <> 'kauppa' AND created_at >= ?1
         UNION ALL
         SELECT COALESCE(a.contact_id, l.contact_id), s.property_id, 'kävi näytöllä', s.date
           FROM showing_attendees a JOIN showings s ON s.id = a.showing_id LEFT JOIN leads l ON l.id = a.lead_id
           WHERE s.status <> 'peruttu' AND s.date >= ?1 AND a.interest <> 'ei'
         UNION ALL
         SELECT COALESCE(o.contact_id, l.contact_id), o.property_id, 'teki tarjouksen', o.offer_date
           FROM offers o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.status <> 'hyvaksytty' AND o.offer_date >= ?1
       ) x JOIN properties pp ON pp.id = x.pid WHERE x.cid IS NOT NULL AND x.pid <> ?2`,
    ).bind(since, p.id).all<PropRow & { cid: number; what: string; at: string }>();
    for (const r of interest) {
      const m = matchPastPurchase(p, asPurchase(r));
      if (!m.comparable || m.score < 70) continue;
      const bonus = r.what === "teki tarjouksen" ? 8 : r.what === "kävi näytöllä" ? 5 : 0;
      add(r.cid, { kind: "vastaava", weight: Math.min(66, Math.round(45 + bonus + (m.score - 70) * 0.5)), text: `Kiinnostui vastaavasta: ${r.title} (${r.what} ${fiDate(r.at)})` });
    }
  }

  // Tämän kohteen ostajille ei soiteta
  for (const b of buyersHere.results) out.delete(b.cid);
  return out;
}

// ---------------------------------------------------------------------------
// Listan teko ja päivitys
// ---------------------------------------------------------------------------

type PrevCall = { contact_id: number; status: ItemStatus; handled_at: string | null; note: string | null };

/** Edellinen soittolistan tulos samasta kohteesta, esim. "3.12. ei kiinnostunut (Nuutti)". */
async function previousCalls(db: D1Database, propertyId: number): Promise<Map<number, PrevCall & { who: string | null }>> {
  const { results } = await db.prepare(
    `SELECT ci.contact_id, ci.status, ci.handled_at, ci.note, u.name AS who FROM call_list_items ci
     JOIN call_lists cl ON cl.id = ci.list_id LEFT JOIN users u ON u.id = ci.handled_by
     WHERE cl.property_id = ? AND ci.handled_at IS NOT NULL ORDER BY ci.handled_at`,
  ).bind(propertyId).all<PrevCall & { who: string | null }>();
  return new Map(results.map((r) => [r.contact_id, r]));
}

const PREV_LABEL: Partial<Record<ItemStatus, string>> = {
  kiinnostunut: "kiinnostunut", ei_kiinnostunut: "ei kiinnostunut", viesti: "viesti lähetetty", ei_tavoitettu: "ei tavoitettu", ohitettu: "ohitettu",
};

/** Laske listan henkilöt ja lisää uudet. Avoimien rivien syyt ja tärkeys päivitetään, käsiteltyihin ei kosketa. */
async function fillList(db: D1Database, listId: number, p: PropRow, reason: CallListReason, oldPrice: number | null): Promise<number> {
  const cands = await buildCandidates(db, p, reason, oldPrice);
  if (!cands.size) return 0;
  const ids = [...cands.keys()];
  const contacts = new Map<number, { phone: string | null; email: string | null }>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT id, phone, email FROM contacts WHERE id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<{ id: number; phone: string | null; email: string | null }>();
    results.forEach((r) => contacts.set(r.id, r));
  }
  const prev = await previousCalls(db, p.id);
  const cutoff = addDays(today(), -30);
  const rows = [...cands.entries()]
    .filter(([cid]) => { const ct = contacts.get(cid); return !!ct && !!(ct.phone || ct.email); })
    .map(([cid, sigs]) => ({ cid, ...combineSignals(sigs), prev: prev.get(cid) }))
    // Hiljattain kieltäytynyttä ei nosteta uudelleen saman kohteen listalle, paitsi kun hinta laski
    .filter((r) => !(reason !== "hinnanlasku" && r.prev?.status === "ei_kiinnostunut" && (r.prev.handled_at ?? "") >= cutoff))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ITEMS);

  const { results: existing } = await db.prepare("SELECT contact_id, status FROM call_list_items WHERE list_id = ?").bind(listId).all<{ contact_id: number; status: string }>();
  const have = new Map(existing.map((e) => [e.contact_id, e.status]));
  const ts = now();
  const writes: D1PreparedStatement[] = [];
  let added = 0;
  for (const r of rows) {
    const signals = JSON.stringify(r.signals.slice(0, 6));
    const pv = r.prev && PREV_LABEL[r.prev.status]
      ? `${fiDate(r.prev.handled_at)} ${PREV_LABEL[r.prev.status]}${r.prev.who ? ` (${r.prev.who})` : ""}${r.prev.note ? `: ${r.prev.note}` : ""}`.slice(0, 300)
      : null;
    const st = have.get(r.cid);
    if (st == null) {
      writes.push(db.prepare("INSERT OR IGNORE INTO call_list_items (list_id, contact_id, score, signals, prev, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(listId, r.cid, r.score, signals, pv, ts, ts));
      added++;
    } else if (st === "soitettava") {
      writes.push(db.prepare("UPDATE call_list_items SET score = ?, signals = ?, updated_at = ? WHERE list_id = ? AND contact_id = ? AND status = 'soitettava'")
        .bind(r.score, signals, ts, listId, r.cid));
    }
  }
  for (let i = 0; i < writes.length; i += 50) await db.batch(writes.slice(i, i + 50));
  return added;
}

/** Tee uusi lista. Saman kohteen aiempi avoin lista suljetaan (sen tulokset näkyvät uudella listalla "edellinen soitto"). */
async function createList(
  db: D1Database, propertyId: number, reason: CallListReason, userId: number | null, oldPrice: number | null, note: string | null,
): Promise<{ id: number; added: number }> {
  const p = await db.prepare(`SELECT ${PROPERTY_COLS} FROM properties WHERE id = ?`).bind(propertyId).first<PropRow>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const ts = now();
  await db.prepare("UPDATE call_lists SET status = 'suljettu', closed_at = ?, closed_by = ? WHERE property_id = ? AND status = 'auki'").bind(ts, userId, propertyId).run();
  const list = await db.prepare(
    "INSERT INTO call_lists (property_id, reason, old_price, new_price, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
  ).bind(propertyId, reason, oldPrice, priceOf(p!), note, userId, ts).first<{ id: number }>();
  const added = await fillList(db, list!.id, p!, reason, oldPrice);
  const drop = reason === "hinnanlasku" ? priceDropText(oldPrice, priceOf(p!)) : null;
  const what = `${CALL_LIST_REASON_LABELS[reason].toLowerCase()}${drop ? ` ${drop}` : ""}`;
  const stmts = [logStmt(db, userId, "property", propertyId, `${userId ? "teki" : "teki automaattisesti"} soittolistan (${what}): ${added ? `${added} henkilöä` : "ei soitettavia"}`)];
  if (!added) stmts.push(db.prepare("UPDATE call_lists SET status = 'valmis', closed_at = ? WHERE id = ?").bind(ts, list!.id));
  await db.batch(stmts);
  return { id: list!.id, added };
}

// ---------------------------------------------------------------------------
// Muutosten tunnistus: hinnanlasku ja uusi kohde, pyyntöjen yhteydessä
// ---------------------------------------------------------------------------

type SeenRow = { id: number; price: number | null; sale_price: number | null; status: string; seen: number | null; s_price: number | null; s_sale: number | null; s_status: string | null };

async function detect(db: D1Database) {
  const { results } = await db.prepare(
    `SELECT p.id, p.price, p.sale_price, p.status, s.property_id AS seen, s.price AS s_price, s.sale_price AS s_sale, s.status AS s_status
     FROM properties p LEFT JOIN property_price_seen s ON s.property_id = p.id
     WHERE s.property_id IS NULL OR s.price IS NOT p.price OR s.sale_price IS NOT p.sale_price OR s.status IS NOT p.status`,
  ).all<SeenRow>();
  const ts = now();
  const fresh = results.filter((r) => r.seen == null && ACTIVE.includes(r.status));
  // Kohdesynkka voi tuoda kerralla kymmeniä vanhoja kohteita: niistä ei tehdä listoja.
  const bulk = fresh.length > BULK_NEW_LIMIT;
  const events: { id: number; reason: CallListReason; old: number | null }[] = [];

  for (const r of results) {
    // Merkitse nähdyksi ehdollisesti: vain yksi samanaikainen pyyntö "voittaa" ja tekee listan
    const claim = r.seen == null
      ? await db.prepare("INSERT OR IGNORE INTO property_price_seen (property_id, price, sale_price, status, seen_at) VALUES (?, ?, ?, ?, ?)")
        .bind(r.id, r.price, r.sale_price, r.status, ts).run()
      : await db.prepare(
        "UPDATE property_price_seen SET price = ?, sale_price = ?, status = ?, seen_at = ? WHERE property_id = ? AND price IS ? AND sale_price IS ? AND status IS ?",
      ).bind(r.price, r.sale_price, r.status, ts, r.id, r.s_price, r.s_sale, r.s_status).run();
    if (!claim.meta.changes || !ACTIVE.includes(r.status)) continue;

    if (r.seen == null) {
      if (!bulk) events.push({ id: r.id, reason: r.status === "tuleva" ? "tuleva" : "uusi_myynnissa", old: null });
      continue;
    }
    // Verrataan samaa hintaa: velaton, jos se on molemmissa, muuten myyntihinta
    const [oldP, newP] = r.s_price != null && r.price != null ? [r.s_price, r.price] : [r.s_sale, r.sale_price];
    if (oldP != null && newP != null && oldP - newP >= MIN_PRICE_DROP) events.push({ id: r.id, reason: "hinnanlasku", old: oldP });
    else if (r.status === "tuleva" && r.s_status !== "tuleva") events.push({ id: r.id, reason: "tuleva", old: null });
  }
  for (const e of events) {
    try { await createList(db, e.id, e.reason, null, e.old, null); } catch (err) { console.error("Soittolistan teko epäonnistui", e, err); }
  }

  // Vanhat ja myydyt: avoin lista valmiiksi, kun kohde ei ole enää myynnissä tai lista on vanha
  await db.prepare(
    `UPDATE call_lists SET status = 'valmis', closed_at = ?1 WHERE status = 'auki' AND (created_at < ?2
       OR property_id IN (SELECT id FROM properties WHERE status NOT IN ('tuleva','markkinoinnissa')))`,
  ).bind(ts, addDays(today(), -LIST_MAX_AGE_DAYS)).run();
}

let detecting: Promise<void> | null = null;

/** Huomaa hinnanlaskut ja uudet kohteet. Kevyt: yksi kysely, kun mikään ei ole muuttunut. */
export async function ensureCallLists(db: D1Database) {
  if (!detecting) detecting = detect(db).finally(() => { detecting = null; });
  await detecting;
}

// ---------------------------------------------------------------------------
// Haku
// ---------------------------------------------------------------------------

type ListRow = Omit<CallList, "counts" | "items" | "price"> & { price: number | null; sale_price: number | null };
type ItemRow = Omit<CallItem, "signals" | "due"> & { signals: string };

const LIST_SELECT = `
  SELECT cl.*, p.title AS property_title, p.status AS property_status, p.owner_id, p.image_url, p.price, p.sale_price, p.site_url
  FROM call_lists cl JOIN properties p ON p.id = cl.property_id`;

const STATUS_ORDER: Record<ItemStatus, number> = { soitettava: 0, soita_myohemmin: 1, kiinnostunut: 2, viesti: 3, ei_kiinnostunut: 4, ei_tavoitettu: 5, ohitettu: 6 };

async function withItems(db: D1Database, rows: ListRow[]): Promise<CallList[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const { results } = await db.prepare(
    `SELECT ci.*, ct.name, ct.email, ct.phone, ct.marketing_ok FROM call_list_items ci JOIN contacts ct ON ct.id = ci.contact_id
     WHERE ci.list_id IN (${ids.map(() => "?").join(",")})`,
  ).bind(...ids).all<ItemRow>();
  const t = today();
  const items = results.map((r): CallItem => ({
    ...r, signals: parseJson<Signal[]>(r.signals, []),
    due: r.status === "soitettava" || (r.status === "soita_myohemmin" && (!r.retry_date || r.retry_date <= t)),
  }));
  return rows.map(({ sale_price, price, ...l }) => {
    const mine = items.filter((i) => i.list_id === l.id).sort((a, b) =>
      Number(b.due) - Number(a.due) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
      || (a.status === "soita_myohemmin" ? (a.retry_date ?? "").localeCompare(b.retry_date ?? "") : 0) || b.score - a.score);
    return {
      ...l, price: price ?? sale_price, items: mine,
      counts: {
        total: mine.length,
        due: mine.filter((i) => i.due).length,
        later: mine.filter((i) => i.status === "soita_myohemmin" && !i.due).length,
        done: mine.filter((i) => i.status !== "soitettava" && i.status !== "soita_myohemmin").length,
        interested: mine.filter((i) => i.status === "kiinnostunut").length,
      },
    };
  });
}

routes.get("/", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const scope = c.req.query("scope") === "all" ? "all" : "me";
  await ensureCallLists(db);
  const { results } = await db.prepare(
    `${LIST_SELECT} WHERE cl.status = 'auki' ${scope === "me" ? "AND (p.owner_id = ? OR p.owner_id IS NULL)" : ""} ORDER BY cl.created_at DESC`,
  ).bind(...(scope === "me" ? [me.id] : [])).all<ListRow>();
  const lists = (await withItems(db, results)).sort((a, b) => Number(b.counts.due > 0) - Number(a.counts.due > 0) || b.created_at.localeCompare(a.created_at));
  const data: CallListsData = { scope, lists, counts: { lists: lists.length, due: lists.reduce((s, l) => s + l.counts.due, 0) } };
  return c.json(data);
});

routes.get("/property/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  await ensureCallLists(db);
  const { results } = await db.prepare(`${LIST_SELECT} WHERE cl.property_id = ? ORDER BY cl.status = 'auki' DESC, cl.created_at DESC LIMIT 6`).bind(id).all<ListRow>();
  return c.json({ lists: await withItems(db, results) });
});

// ---------------------------------------------------------------------------
// Toiminnot
// ---------------------------------------------------------------------------

/** Tee soittolista käsin (esim. kohde tulee myyntiin tai halutaan kierros kiinnostuneille). */
routes.post("/", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const b = await body(c);
  const propertyId = Number(b.property_id);
  if (!Number.isInteger(propertyId) || propertyId <= 0) fail(400, "Valitse kohde");
  await ensureCallLists(db);
  const r = await createList(db, propertyId, "kasin", me.id, null, clip(b.note, 300));
  return c.json(r);
});

/** Hae listalle uudet henkilöt (esim. uusi hakuvahti tai liidi listan teon jälkeen). */
routes.post("/:id/refresh", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const l = await db.prepare("SELECT id, property_id, reason, old_price, status FROM call_lists WHERE id = ?").bind(id).first<{ id: number; property_id: number; reason: CallListReason; old_price: number | null; status: string }>();
  if (!l) fail(404, "Soittolistaa ei löytynyt");
  if (l!.status !== "auki") fail(400, "Lista on jo valmis");
  const p = await db.prepare(`SELECT ${PROPERTY_COLS} FROM properties WHERE id = ?`).bind(l!.property_id).first<PropRow>();
  const added = await fillList(db, id, p!, l!.reason, l!.old_price);
  if (added) await logStmt(db, c.get("user").id, "property", l!.property_id, `päivitti soittolistan: ${added} uutta henkilöä`).run();
  return c.json({ added });
});

routes.post("/:id/close", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const l = await db.prepare("SELECT property_id, status FROM call_lists WHERE id = ?").bind(id).first<{ property_id: number; status: string }>();
  if (!l) fail(404, "Soittolistaa ei löytynyt");
  if (l!.status !== "auki") return c.json({ ok: true });
  const left = await db.prepare("SELECT COUNT(*) AS n FROM call_list_items WHERE list_id = ? AND status IN ('soitettava','soita_myohemmin')").bind(id).first<{ n: number }>();
  await db.batch([
    db.prepare("UPDATE call_lists SET status = 'valmis', closed_at = ?, closed_by = ? WHERE id = ?").bind(now(), c.get("user").id, id),
    logStmt(db, c.get("user").id, "property", l!.property_id, `merkitsi soittolistan valmiiksi${left?.n ? ` (${left.n} soittamatta)` : ""}`),
  ]);
  return c.json({ ok: true });
});

const OUTCOME_TEXT: Record<Outcome, string> = {
  kiinnostunut: "soitti: kiinnostunut",
  ei_kiinnostunut: "soitti: ei kiinnostunut",
  ei_vastannut: "yritti soittaa, ei vastausta",
  myohemmin: "sopi soitosta myöhemmin",
  viesti: "lähetti viestin",
  ohita: "ohitti soittolistalla",
};

/** Kirjaa soiton tulos tekijän nimellä. Kiinnostunut → liidi ja seuraava toimenpide. */
routes.post("/items/:id/result", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const id = idParam(c);
  const b = await body(c);
  const outcome = String(b.outcome ?? "") as Outcome;
  if (!OUTCOMES.includes(outcome)) fail(400, "Valitse soiton tulos");
  const it = await db.prepare(
    `SELECT ci.id, ci.contact_id, ci.status, ci.attempts, cl.property_id, cl.reason, cl.id AS list_id, p.title, p.owner_id, ct.name, ct.email, ct.phone
     FROM call_list_items ci JOIN call_lists cl ON cl.id = ci.list_id JOIN properties p ON p.id = cl.property_id JOIN contacts ct ON ct.id = ci.contact_id
     WHERE ci.id = ?`,
  ).bind(id).first<{ id: number; contact_id: number; status: ItemStatus; attempts: number; property_id: number; reason: CallListReason; list_id: number; title: string; owner_id: number | null; name: string | null; email: string | null; phone: string | null }>();
  if (!it) fail(404, "Henkilöä ei löytynyt listalta");
  const note = clip(b.note, 500);
  const t = today();
  const ts = now();
  const who = it!.name || it!.email || it!.phone || "henkilö";
  const why = CALL_LIST_REASON_LABELS[it!.reason].toLowerCase();

  // Uusi tila
  let status: ItemStatus;
  let attempts = it!.attempts;
  let retry: string | null = null;
  if (outcome === "ei_vastannut") {
    attempts += 1;
    status = attempts >= MAX_ATTEMPTS ? "ei_tavoitettu" : "soita_myohemmin";
    retry = status === "soita_myohemmin" ? addDays(t, 1) : null;
  } else if (outcome === "myohemmin") {
    status = "soita_myohemmin";
    retry = isYmd(b.retry_date) && b.retry_date >= t ? b.retry_date : addDays(t, 1);
  } else if (outcome === "ohita") status = "ohitettu";
  else status = outcome;

  // Liidi: kiinnostunut saa liidin (uusi tai olemassa oleva), muilla kirjataan olemassa olevaan liidiin
  let lead = await db.prepare(
    "SELECT id, stage FROM leads WHERE contact_id = ? AND property_id = ? ORDER BY (stage IN ('kauppa','menetetty')), updated_at DESC LIMIT 1",
  ).bind(it!.contact_id, it!.property_id).first<{ id: number; stage: string }>();
  if (outcome === "kiinnostunut") {
    const nextAction = clip(b.next_action, 300) ?? "Sovi näyttö";
    const nextDate = isYmd(b.next_date) ? b.next_date : addDays(t, 1);
    if (!lead) {
      lead = await db.prepare(
        `INSERT INTO leads (contact_id, property_id, stage, source, title, owner_id, next_action, next_action_date, created_by, intent)
         VALUES (?, ?, 'yhteydessa', 'puhelu', ?, ?, ?, ?, ?, 'tarjottu') RETURNING id, stage`,
      ).bind(it!.contact_id, it!.property_id, `Soittolista: ${CALL_LIST_REASON_LABELS[it!.reason]}`, it!.owner_id ?? me.id, nextAction, nextDate, me.id)
        .first<{ id: number; stage: string }>();
      await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (?, 'lead', ?, 'created')").bind(me.id, lead!.id).run();
      background(c, () => onLeadCreated(hookEnv(c), lead!.id));
    } else {
      const from = lead.stage;
      const to = from === "uusi" || from === "menetetty" ? "yhteydessa" : from;
      await db.prepare(`UPDATE leads SET stage = ?, next_action = ?, next_action_date = ?, updated_at = ?${to !== from ? ", lost_reason = NULL, closed_at = NULL" : ""} WHERE id = ?`)
        .bind(to, nextAction, nextDate, ts, lead.id).run();
      if (to !== from) {
        await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'lead', ?, 'updated', ?)")
          .bind(me.id, lead.id, JSON.stringify({ stage: [from, to] })).run();
        background(c, () => onLeadStageChanged(hookEnv(c), lead!.id, from, to));
      }
    }
  }

  // Soitto siirtyi: liidin seuraava toimenpide samalle päivälle, ettei liidimuistutus jää huutamaan erikseen
  if (lead && retry && outcome === "myohemmin") {
    await db.prepare("UPDATE leads SET next_action = COALESCE(?, next_action, 'Soita'), next_action_date = ?, updated_at = ? WHERE id = ?").bind(note, retry, ts, lead.id).run();
  }

  const text = `${OUTCOME_TEXT[outcome]}${outcome === "myohemmin" && retry ? ` (${fiDate(retry)})` : ""}${status === "ei_tavoitettu" ? ` (${attempts}. yritys, merkitty tavoittamattomaksi)` : ""}`;
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `UPDATE call_list_items SET status = ?, attempts = ?, retry_date = ?, note = COALESCE(?, note), lead_id = COALESCE(?, lead_id),
         handled_by = ?, handled_at = ?, updated_at = ? WHERE id = ?`,
    ).bind(status, attempts, retry, note, lead?.id ?? null, me.id, ts, ts, id),
    logStmt(db, me.id, "contact", it!.contact_id, `${text} – ${it!.title} (${why})${note ? `: ${note}` : ""}`),
  ];
  if (outcome !== "ohita") stmts.push(logStmt(db, me.id, "property", it!.property_id, `soittolista: ${who}, ${OUTCOME_TEXT[outcome].replace(/^soitti: /, "")}${note ? `: ${note}` : ""}`));
  if (lead && outcome !== "ohita") stmts.push(logStmt(db, me.id, "lead", lead.id, `${text} (soittolista, ${why})${note ? `: ${note}` : ""}`));
  // Sama henkilö ostajaehdotuksissa: kuitataan, ettei häntä tarjota uudelleen toisaalla
  if (["kiinnostunut", "ei_kiinnostunut", "viesti"].includes(outcome)) {
    stmts.push(db.prepare(
      "UPDATE buyer_suggestions SET status = 'tarjottu', channel = ?, lead_id = COALESCE(?, lead_id), handled_by = ?, handled_at = ?, updated_at = ? WHERE property_id = ? AND contact_id = ? AND status = 'uusi'",
    ).bind(outcome === "viesti" ? "tekstiviesti" : "puhelu", lead?.id ?? null, me.id, ts, ts, it!.property_id, it!.contact_id));
  } else if (outcome === "ohita") {
    stmts.push(db.prepare("UPDATE buyer_suggestions SET status = 'ohitettu', handled_by = ?, handled_at = ?, updated_at = ? WHERE property_id = ? AND contact_id = ? AND status = 'uusi'")
      .bind(me.id, ts, ts, it!.property_id, it!.contact_id));
  }
  await db.batch(stmts);
  return c.json({ ok: true, status, retry_date: retry, attempts, lead_id: lead?.id ?? null });
});

/** Peru kirjaus: henkilö takaisin soitettavaksi (esim. väärä nappi). Lokiin jää merkintä. */
routes.post("/items/:id/reopen", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const id = idParam(c);
  const it = await db.prepare("SELECT ci.contact_id, cl.property_id, p.title FROM call_list_items ci JOIN call_lists cl ON cl.id = ci.list_id JOIN properties p ON p.id = cl.property_id WHERE ci.id = ?")
    .bind(id).first<{ contact_id: number; property_id: number; title: string }>();
  if (!it) fail(404, "Henkilöä ei löytynyt listalta");
  await db.batch([
    db.prepare("UPDATE call_list_items SET status = 'soitettava', retry_date = NULL, updated_at = ? WHERE id = ?").bind(now(), id),
    logStmt(db, me.id, "contact", it!.contact_id, `palautti soitettavaksi – ${it!.title} (soittolista)`),
  ]);
  return c.json({ ok: true });
});

export default routes;
