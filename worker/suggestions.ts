// Ostajaehdotukset ja muistutukset. Liitetään worker/sales.ts:ssä polkuun /api/sales.
//
// - Aiemmat ostajat: kun myynnissä tai tulossa on kohde, joka muistuttaa jonkun aiemmin ostamaa asuntoa,
//   ostaja ehdotetaan vastuuhenkilölle. Myös ostajat, joiden hakutoiveisiin kohde sopii.
// - Tarjoa yhdellä napilla: kirjaa tarjoamisen tekijän nimellä, luo liidin ja seuraavan toimenpiteen.
// - Seuranta: avoimet liidit, joihin ei ole oltu yhteydessä N päivään (oletus 2).
//
// Cron-ajastusta ei käytetä (se kaatoi tuotantojulkaisun), joten ehdotukset päivitetään käyttäjän
// pyyntöjen yhteydessä aina, kun kohteet, kaupat, hakutoiveet tai liidit ovat muuttuneet.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import { ensureCallLists } from "./callLists";
import { onLeadCreated, onLeadStageChanged, type HookEnv } from "./integrations/hooks";
import { MATCH_THRESHOLD, cleanTags, matchProperty, type BuyerProfile, type MatchProperty } from "../shared/sales";
import {
  DEFAULT_FOLLOWUP_DAYS, MAX_SUGGESTIONS_PER_KIND, OFFER_CHANNELS, OFFER_CHANNEL_LABELS, PAST_BUYER_THRESHOLD,
  agoText, matchPastPurchase, purchaseSummary,
  type Followup, type OfferChannel, type PastPurchase, type PropertySuggestionGroup, type RemindersData, type Suggestion, type SuggestionKind,
} from "../shared/suggestions";

type Env = { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

const routes = new Hono<{ Bindings: Env; Variables: Vars }>();

class SuggestionError extends Error {
  constructor(public status: 400 | 403 | 404, message: string) { super(message); }
}
const fail = (status: 400 | 403 | 404, message: string): never => { throw new SuggestionError(status, message); };
routes.onError((err, c) => {
  if (err instanceof SuggestionError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso.slice(0, 10)) + n * 86400000).toISOString().slice(0, 10);
const idParam = (c: C, name = "id") => {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};
const body = async (c: C) => (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;
const clip = (v: unknown, n: number) => (v == null || v === "" ? null : String(v).trim().slice(0, n) || null);
const canManage = (u: User) => !!u.is_admin || u.role === "johto";
const parseJson = <T>(s: string | null | undefined, fallback: T): T => { try { return s ? JSON.parse(s) as T : fallback; } catch { return fallback; } };
const hookEnv = (c: C) => c.env as unknown as HookEnv;
function background(c: C, task: () => Promise<void>) {
  const p = task().catch((e) => console.error("Taustatehtävä epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* ei suoritusympäristöä */ }
}

/** Kirjaa valmiin lauseen tapahtumalokiin tekijän nimellä (sama muoto kuin muualla myynnissä). */
async function log(c: C, entityType: string, entityId: number, kuvaus: string) {
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(c.get("user").id, entityType, entityId, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

// ---------------------------------------------------------------------------
// Asetukset
// ---------------------------------------------------------------------------

const FOLLOWUP_KEY = "sales.followup_days";

async function followupDays(db: D1Database): Promise<number> {
  const r = await db.prepare("SELECT value FROM integration_state WHERE key = ?").bind(FOLLOWUP_KEY).first<{ value: string }>();
  const n = Number(r?.value);
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : DEFAULT_FOLLOWUP_DAYS;
}

routes.patch("/reminder-settings", async (c) => {
  if (!canManage(c.get("user"))) fail(403, "Vain johto tai ylläpitäjä voi muuttaa muistutusten aikarajaa");
  const b = await body(c);
  const n = Number(b.followup_days);
  if (!Number.isInteger(n) || n < 1 || n > 30) fail(400, "Anna päivien määrä väliltä 1–30");
  const before = await followupDays(c.env.DB);
  await c.env.DB.prepare(
    "INSERT INTO integration_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).bind(FOLLOWUP_KEY, String(n), now()).run();
  await log(c, "user", c.get("user").id, `muutti liidien muistutusrajaksi ${n} päivää (oli ${before})`);
  return c.json({ followup_days: n });
});

// ---------------------------------------------------------------------------
// Ehdotusten laskenta
// ---------------------------------------------------------------------------

const ACTIVE_STATUSES = "('tuleva','markkinoinnissa')";
const PROPERTY_COLS = "id, title, city, district, postal_code, address, property_type, room_count, rooms, size_m2, price, sale_price, status, owner_id, image_url, site_url";
type PropRow = MatchProperty & { status: string; owner_id: number | null; image_url: string | null; site_url: string | null };
type ProfileRow = Omit<BuyerProfile, "areas" | "property_types"> & { areas: string; property_types: string };

/** Kasvata, kun pisteytys muuttuu, jotta ehdotukset lasketaan uudelleen julkaisun jälkeen. */
const SCORING_VERSION = 1;

/** Muuttuuko jokin, joka vaikuttaa ehdotuksiin? Yksi kevyt kysely jokaisella pyynnöllä. */
async function fingerprint(db: D1Database): Promise<string> {
  const r = await db.prepare(
    `SELECT (SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at), '') FROM properties) AS p,
            (SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at), '') FROM deals) AS d,
            (SELECT COUNT(*) FROM deal_buyers) AS b,
            (SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at), '') FROM buyer_profiles) AS f,
            (SELECT COUNT(*) FROM leads) AS l`,
  ).first<Record<string, string | number>>();
  return JSON.stringify({ v: SCORING_VERSION, ...r });
}

interface Candidate { contact_id: number; kind: SuggestionKind; score: number; reasons: string[]; deal_id: number | null; also_profile: number }

/** Laske ehdotukset aktiivisille kohteille ja tallenna uudet ja muuttuneet. */
async function refresh(db: D1Database, onlyProperty?: number) {
  const { results: props } = await db.prepare(
    `SELECT ${PROPERTY_COLS} FROM properties WHERE status IN ${ACTIVE_STATUSES}${onlyProperty ? " AND id = ?" : ""}`,
  ).bind(...(onlyProperty ? [onlyProperty] : [])).all<PropRow>();
  if (!props.length) return;

  // Aiemmat ostot: toteutuneet ja sovitut kaupat, kohteen tiedot kaupalta tai CRM-kohteelta
  const { results: deals } = await db.prepare(
    `SELECT d.id AS deal_id, d.property_id, CASE WHEN d.closing_date IS NULL AND d.source = 'tuonti' THEN NULL ELSE COALESCE(d.closing_date, d.expected_date, substr(d.created_at, 1, 10)) END AS closing_date,
            COALESCE(d.title, p.title) AS title, COALESCE(d.address, p.address) AS address, COALESCE(d.postal_code, p.postal_code) AS postal_code,
            COALESCE(d.city, p.city) AS city, COALESCE(d.district, p.district) AS district, COALESCE(d.property_type, p.property_type) AS property_type,
            COALESCE(d.room_count, p.room_count) AS room_count, p.rooms AS rooms, COALESCE(d.size_m2, p.size_m2) AS size_m2,
            COALESCE(d.debt_free_price, d.price, p.price) AS price, d.tags AS tags_raw, db.contact_id
     FROM deals d
     JOIN deal_buyers db ON db.deal_id = d.id
     LEFT JOIN properties p ON p.id = d.property_id
     WHERE d.status IN ('toteutunut','sovittu')`,
  ).all<Omit<PastPurchase, "tags"> & { tags_raw: string | null; contact_id: number }>();
  const purchases = new Map<number, (PastPurchase & { contact_id: number })[]>();
  for (const r of deals) {
    const { tags_raw, ...rest } = r;
    const row = { ...rest, tags: cleanTags(parseJson<unknown>(tags_raw, [])) };
    purchases.set(r.contact_id, [...(purchases.get(r.contact_id) ?? []), row]);
  }

  const { results: profiles } = await db.prepare("SELECT * FROM buyer_profiles WHERE active = 1").all<ProfileRow>();
  const ids = props.map((p) => p.id);
  const marks = ids.map(() => "?").join(",");
  const { results: leadRows } = await db.prepare(`SELECT contact_id, property_id FROM leads WHERE property_id IN (${marks}) AND contact_id IS NOT NULL`).bind(...ids).all<{ contact_id: number; property_id: number }>();
  const hasLead = new Set(leadRows.map((l) => `${l.contact_id}:${l.property_id}`));
  const { results: existing } = await db.prepare(`SELECT property_id, contact_id, kind, score, reasons, deal_id, also_profile, status FROM buyer_suggestions WHERE property_id IN (${marks})`).bind(...ids).all<Candidate & { property_id: number; reasons: string; status: string }>();
  const before = new Map(existing.map((e) => [`${e.property_id}:${e.contact_id}`, e]));

  const writes: D1PreparedStatement[] = [];
  const ts = now();
  for (const p of props) {
    const cands = new Map<number, Candidate>();

    // Aiemmat ostajat: paras vastaavuus kunkin ostajan ostoista (ei tätä samaa kohdetta)
    const past: Candidate[] = [];
    for (const [contactId, list] of purchases) {
      if (list.some((d) => d.property_id === p.id)) continue;
      let best: Candidate | null = null;
      for (const d of list) {
        const m = matchPastPurchase(p, d, list.length);
        if (!m.comparable || m.score < PAST_BUYER_THRESHOLD) continue;
        if (!best || m.score > best.score) best = { contact_id: contactId, kind: "aiempi_ostaja", score: m.score, reasons: m.reasons, deal_id: d.deal_id, also_profile: 0 };
      }
      if (best) past.push(best);
    }
    past.sort((a, b) => b.score - a.score).slice(0, MAX_SUGGESTIONS_PER_KIND).forEach((x) => cands.set(x.contact_id, x));

    // Hakutoiveisiin sopivat
    const fits: Candidate[] = [];
    for (const r of profiles) {
      const profile: BuyerProfile = { ...r, areas: parseJson<string[]>(r.areas, []), property_types: parseJson<string[]>(r.property_types, []) };
      const m = matchProperty(profile, p);
      if (m.score >= MATCH_THRESHOLD) fits.push({ contact_id: r.contact_id, kind: "hakutoive", score: m.score, reasons: m.reasons, deal_id: null, also_profile: 0 });
    }
    for (const f of fits.sort((a, b) => b.score - a.score).slice(0, MAX_SUGGESTIONS_PER_KIND)) {
      const prev = cands.get(f.contact_id);
      if (prev) { prev.also_profile = 1; prev.reasons = [...prev.reasons, "Sopii myös hakutoiveisiin"]; }
      else cands.set(f.contact_id, f);
    }

    for (const x of cands.values()) {
      if (hasLead.has(`${x.contact_id}:${p.id}`)) continue;
      const old = before.get(`${p.id}:${x.contact_id}`);
      const reasons = JSON.stringify(x.reasons.slice(0, 8));
      if (!old) {
        writes.push(db.prepare(
          "INSERT OR IGNORE INTO buyer_suggestions (property_id, contact_id, kind, score, reasons, deal_id, also_profile, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(p.id, x.contact_id, x.kind, x.score, reasons, x.deal_id, x.also_profile, ts, ts));
      } else if (old.status === "uusi" && (old.score !== x.score || old.kind !== x.kind || old.reasons !== reasons || old.deal_id !== x.deal_id || old.also_profile !== x.also_profile)) {
        writes.push(db.prepare(
          "UPDATE buyer_suggestions SET kind = ?, score = ?, reasons = ?, deal_id = ?, also_profile = ?, updated_at = ? WHERE property_id = ? AND contact_id = ? AND status = 'uusi'",
        ).bind(x.kind, x.score, reasons, x.deal_id, x.also_profile, ts, p.id, x.contact_id));
      }
    }
    // Avoimet ehdotukset, jotka eivät enää sovi tai joille on jo liidi, poistetaan
    for (const e of existing) {
      if (e.property_id === p.id && e.status === "uusi" && (!cands.has(e.contact_id) || hasLead.has(`${e.contact_id}:${p.id}`))) {
        writes.push(db.prepare("DELETE FROM buyer_suggestions WHERE property_id = ? AND contact_id = ? AND status = 'uusi'").bind(p.id, e.contact_id));
      }
    }
  }
  for (let i = 0; i < writes.length; i += 50) await db.batch(writes.slice(i, i + 50));
}

let refreshing: Promise<void> | null = null;

/** Päivitä ehdotukset, jos niihin vaikuttava tieto on muuttunut edellisestä kerrasta. */
export async function ensureFresh(db: D1Database) {
  const fp = await fingerprint(db);
  const prev = await db.prepare("SELECT value FROM integration_state WHERE key = 'suggestions.fingerprint'").first<{ value: string }>();
  if (prev?.value === fp) return;
  if (!refreshing) {
    refreshing = (async () => {
      await refresh(db);
      await db.prepare(
        "INSERT INTO integration_state (key, value, updated_at) VALUES ('suggestions.fingerprint', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      ).bind(fp, now()).run();
    })().finally(() => { refreshing = null; });
  }
  await refreshing;
}

// ---------------------------------------------------------------------------
// Ehdotusten haku
// ---------------------------------------------------------------------------

type SuggestionRow = Omit<Suggestion, "reasons" | "purchase"> & {
  reasons: string;
  d_closing: string | null; d_title: string | null; d_address: string | null; d_room_count: string | null; d_rooms: string | null;
  d_size: number | null; d_price: number | null; d_tags: string | null;
};

const SUGGESTION_SELECT = `
  SELECT s.*, ct.name, ct.email, ct.phone, ct.marketing_ok, p.title AS property_title, p.owner_id AS property_owner_id,
         CASE WHEN d.closing_date IS NULL AND d.source = 'tuonti' THEN NULL ELSE COALESCE(d.closing_date, d.expected_date, substr(d.created_at, 1, 10)) END AS d_closing,
         COALESCE(d.title, dp.title) AS d_title, COALESCE(d.address, dp.address) AS d_address,
         COALESCE(d.room_count, dp.room_count) AS d_room_count, dp.rooms AS d_rooms, COALESCE(d.size_m2, dp.size_m2) AS d_size,
         COALESCE(d.debt_free_price, d.price, dp.price) AS d_price, d.tags AS d_tags
  FROM buyer_suggestions s
  JOIN contacts ct ON ct.id = s.contact_id
  JOIN properties p ON p.id = s.property_id
  LEFT JOIN deals d ON d.id = s.deal_id
  LEFT JOIN properties dp ON dp.id = d.property_id`;

function toSuggestion(r: SuggestionRow): Suggestion {
  const { d_closing, d_title, d_address, d_room_count, d_rooms, d_size, d_price, d_tags, reasons, ...rest } = r;
  return {
    ...rest,
    reasons: parseJson<string[]>(reasons, []),
    // Vanhalta tuodulta kaupalta voi puuttua päivä: ostaja ehdotetaan silti, aika näytetään "aiemmin".
    purchase: r.deal_id ? {
      closing_date: d_closing,
      ago: d_closing ? agoText(d_closing, today()) : "aiemmin",
      summary: purchaseSummary({ title: d_title, address: d_address, room_count: d_room_count, rooms: d_rooms, size_m2: d_size, price: d_price }),
      tags: cleanTags(parseJson<unknown>(d_tags, [])),
    } : null,
  };
}

/** Järjestys: aiemmat ostajat ensin, sitten pisteet. */
const bySuggestionOrder = (a: Suggestion, b: Suggestion) =>
  (a.kind === b.kind ? 0 : a.kind === "aiempi_ostaja" ? -1 : 1) || b.score - a.score;

routes.get("/suggestions/property/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const p = await db.prepare("SELECT id, status FROM properties WHERE id = ?").bind(id).first<{ id: number; status: string }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  await ensureFresh(db);
  const { results } = await db.prepare(`${SUGGESTION_SELECT} WHERE s.property_id = ?`).bind(id).all<SuggestionRow>();
  return c.json({ active: ["tuleva", "markkinoinnissa"].includes(p!.status), items: results.map(toSuggestion).sort(bySuggestionOrder) });
});

routes.get("/suggestions/contact/:id", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  await ensureFresh(db);
  const { results } = await db.prepare(`${SUGGESTION_SELECT} WHERE s.contact_id = ? AND p.status IN ${ACTIVE_STATUSES} ORDER BY s.created_at DESC`).bind(id).all<SuggestionRow>();
  return c.json(results.map(toSuggestion));
});

// ---------------------------------------------------------------------------
// Muistutukset: tarjottavat kohteet ja yhteydenotot
// ---------------------------------------------------------------------------

/**
 * Henkilö on avoimella soittolistalla samasta kohteesta (worker/callLists.ts). Silloin häntä ei näytetä
 * muistutuksissa, jottei sama ihminen ole kahdessa listassa samasta syystä. Soiton kirjaus kuittaa molemmat.
 */
const ON_CALL_LIST = (property: string, contact: string) =>
  `SELECT 1 FROM call_list_items ci JOIN call_lists cl ON cl.id = ci.list_id
   WHERE cl.status = 'auki' AND cl.property_id = ${property} AND ci.contact_id = ${contact} AND ci.status IN ('soitettava','soita_myohemmin')`;

type FollowRow = Omit<Followup, "last_touch" | "days" | "reason"> & { created_at: string; a_t: string | null; c_t: string | null; k_t: string | null; s_t: string | null; o_t: string | null };

async function followups(db: D1Database, scope: "me" | "all", me: number, days: number): Promise<Followup[]> {
  const { results } = await db.prepare(
    `SELECT l.id AS lead_id, l.contact_id, ct.name, ct.email, ct.phone, l.property_id, p.title AS property_title, l.stage,
            COALESCE(l.owner_id, p.owner_id) AS owner_id, l.next_action, l.next_action_date, l.created_at,
            (SELECT MAX(a.created_at) FROM activity_log a WHERE a.entity_type = 'lead' AND a.entity_id = l.id AND a.user_id IS NOT NULL) AS a_t,
            (SELECT MAX(cm.created_at) FROM comments cm WHERE cm.entity_type = 'lead' AND cm.entity_id = l.id) AS c_t,
            (SELECT MAX(k.handled_at) FROM calls k WHERE k.lead_id = l.id) AS k_t,
            (SELECT MAX(sa.created_at) FROM showing_attendees sa WHERE sa.lead_id = l.id) AS s_t,
            (SELECT MAX(o.updated_at) FROM offers o WHERE o.lead_id = l.id) AS o_t
     FROM leads l
     LEFT JOIN contacts ct ON ct.id = l.contact_id
     LEFT JOIN properties p ON p.id = l.property_id
     WHERE l.stage IN ('uusi','yhteydessa','naytto','tarjous')
       AND NOT EXISTS (${ON_CALL_LIST("l.property_id", "l.contact_id")})
       ${scope === "me" ? "AND (COALESCE(l.owner_id, p.owner_id) = ? OR COALESCE(l.owner_id, p.owner_id) IS NULL)" : ""}`,
  ).bind(...(scope === "me" ? [me] : [])).all<FollowRow>();
  const t = today();
  const nowMs = Date.now();
  const out: Followup[] = [];
  for (const r of results) {
    const touches = [r.a_t, r.c_t, r.k_t, r.s_t, r.o_t].filter((x): x is string => !!x).sort();
    const last = touches.length ? touches[touches.length - 1] : r.created_at;
    const since = Math.floor((nowMs - Date.parse(last)) / 86400000);
    let reason: Followup["reason"] | null = null;
    if (r.next_action_date && r.next_action_date > t) continue; // seuraava toimenpide sovittu myöhemmäksi
    if (r.next_action_date && r.next_action_date < t) reason = "myohassa";
    else if (r.next_action_date === t) reason = "tanaan";
    else if (since >= days) reason = "ei_yhteytta";
    if (!reason) continue;
    const { a_t, c_t, k_t, s_t, o_t, created_at, ...rest } = r;
    out.push({ ...rest, last_touch: last, days: since, reason });
  }
  const rank = { myohassa: 0, tanaan: 1, ei_yhteytta: 2 } as const;
  return out.sort((a, b) => rank[a.reason] - rank[b.reason] || a.days - b.days);
}

routes.get("/suggestions/reminders", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const scope = c.req.query("scope") === "all" ? "all" : "me";
  await Promise.all([ensureFresh(db), ensureCallLists(db)]);
  const days = await followupDays(db);

  const { results } = await db.prepare(
    `${SUGGESTION_SELECT} WHERE s.status = 'uusi' AND p.status IN ${ACTIVE_STATUSES}
       AND NOT EXISTS (${ON_CALL_LIST("s.property_id", "s.contact_id")})
       ${scope === "me" ? "AND (p.owner_id = ? OR p.owner_id IS NULL)" : ""}`,
  ).bind(...(scope === "me" ? [me.id] : [])).all<SuggestionRow>();
  const ids = [...new Set(results.map((r) => r.property_id))];
  const props = ids.length
    ? (await db.prepare(`SELECT id, title, status, owner_id, image_url, price, sale_price, site_url, created_at FROM properties WHERE id IN (${ids.map(() => "?").join(",")})`)
      .bind(...ids).all<{ id: number; title: string; status: string; owner_id: number | null; image_url: string | null; price: number | null; sale_price: number | null; site_url: string | null; created_at: string }>()).results
    : [];
  const groups: PropertySuggestionGroup[] = props.map((p) => {
    const items = results.filter((r) => r.property_id === p.id).map(toSuggestion).sort(bySuggestionOrder);
    return {
      property_id: p.id, title: p.title, status: p.status, owner_id: p.owner_id, image_url: p.image_url, price: p.price ?? p.sale_price, site_url: p.site_url,
      new_count: items.length, previous: items.filter((i) => i.kind === "aiempi_ostaja").length, profile: items.filter((i) => i.kind === "hakutoive").length, items,
    };
  }).sort((a, b) => b.previous - a.previous || b.new_count - a.new_count);

  const follow = await followups(db, scope, me.id, days);
  const data: RemindersData = {
    scope, followup_days: days, can_manage: canManage(me), groups, followups: follow.slice(0, 200),
    counts: { suggestions: results.length, followups: follow.length },
  };
  return c.json(data);
});

// ---------------------------------------------------------------------------
// Toiminnot: tarjoa, ohita, palauta, kirjaa yhteydenotto
// ---------------------------------------------------------------------------

/** Tarjoa kohdetta henkilölle: kirjaa tekijän nimellä, luo liidi ja seuraava toimenpide. */
routes.post("/suggestions/offer", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const b = await body(c);
  const propertyId = Number(b.property_id);
  const contactId = Number(b.contact_id);
  const channel = String(b.channel ?? "") as OfferChannel;
  if (!OFFER_CHANNELS.includes(channel)) fail(400, "Valitse, miten kohdetta tarjottiin");
  const p = await db.prepare("SELECT id, title FROM properties WHERE id = ?").bind(propertyId).first<{ id: number; title: string }>();
  if (!p) fail(404, "Kohdetta ei löytynyt");
  const ct = await db.prepare("SELECT id, name, email, phone FROM contacts WHERE id = ?").bind(contactId).first<{ id: number; name: string | null; email: string | null; phone: string | null }>();
  if (!ct) fail(404, "Henkilöä ei löytynyt");
  const who = ct!.name || ct!.email || ct!.phone || "henkilö";

  let s = await db.prepare("SELECT id, kind, status FROM buyer_suggestions WHERE property_id = ? AND contact_id = ?").bind(propertyId, contactId).first<{ id: number; kind: SuggestionKind; status: string }>();
  if (!s) {
    const kind: SuggestionKind = b.kind === "aiempi_ostaja" ? "aiempi_ostaja" : "hakutoive";
    s = await db.prepare("INSERT INTO buyer_suggestions (property_id, contact_id, kind) VALUES (?, ?, ?) RETURNING id, kind, status").bind(propertyId, contactId, kind).first();
  }
  const why = s!.kind === "aiempi_ostaja" ? "aiempi ostaja" : "sopii hakutoiveisiin";

  // Liidi: olemassa oleva tai uusi. Tarjottu = ollaan yhteydessä, paitsi jos vain lisättiin liidiksi.
  const contacted = channel !== "liidi";
  const nextAction = contacted ? "Kysy, kiinnostaako kohde" : "Tarjoa kohdetta henkilökohtaisesti";
  const nextDate = contacted ? addDays(today(), 2) : today();
  let lead = await db.prepare(
    "SELECT id, stage FROM leads WHERE contact_id = ? AND property_id = ? ORDER BY (stage IN ('kauppa','menetetty')), updated_at DESC LIMIT 1",
  ).bind(contactId, propertyId).first<{ id: number; stage: string }>();
  let created = false;
  if (!lead) {
    lead = await db.prepare(
      `INSERT INTO leads (contact_id, property_id, stage, source, title, owner_id, next_action, next_action_date, created_by, intent)
       VALUES (?, ?, ?, 'manuaalinen', ?, ?, ?, ?, ?, 'tarjottu') RETURNING id, stage`,
    ).bind(contactId, propertyId, contacted ? "yhteydessa" : "uusi", s!.kind === "aiempi_ostaja" ? "Aiempi ostaja" : "Sopii hakutoiveisiin", me.id, nextAction, nextDate, me.id)
      .first<{ id: number; stage: string }>();
    await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (?, 'lead', ?, 'created')").bind(me.id, lead!.id).run();
    created = true;
    background(c, () => onLeadCreated(hookEnv(c), lead!.id));
  } else {
    const fromStage = lead.stage;
    const toStage = contacted && fromStage === "uusi" ? "yhteydessa" : fromStage;
    await db.prepare("UPDATE leads SET stage = ?, next_action = ?, next_action_date = ?, updated_at = ? WHERE id = ?")
      .bind(toStage, nextAction, nextDate, now(), lead.id).run();
    if (toStage !== fromStage) {
      await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'lead', ?, 'updated', ?)")
        .bind(me.id, lead.id, JSON.stringify({ stage: [fromStage, toStage] })).run();
      background(c, () => onLeadStageChanged(hookEnv(c), lead!.id, fromStage, toStage));
    }
  }

  const how = OFFER_CHANNEL_LABELS[channel];
  const note = clip(b.note, 500);
  if (contacted) {
    await log(c, "lead", lead!.id, `tarjosi kohdetta ${p!.title} ${how} (${why})${note ? `: ${note}` : ""}`);
    await log(c, "contact", contactId, `tarjosi kohdetta ${p!.title} ${how} (${why})`);
    await log(c, "property", propertyId, `tarjosi kohdetta henkilölle ${who} ${how} (${why})`);
  } else {
    await log(c, "lead", lead!.id, `lisäsi liidiksi tarjottavaksi (${why})`);
    await log(c, "property", propertyId, `lisäsi henkilön ${who} liidiksi tarjottavaksi (${why})`);
  }
  await db.prepare("UPDATE buyer_suggestions SET status = 'tarjottu', channel = ?, lead_id = ?, handled_by = ?, handled_at = ?, updated_at = ? WHERE id = ?")
    .bind(channel, lead!.id, me.id, now(), now(), s!.id).run();
  return c.json({ lead_id: lead!.id, created });
});

routes.post("/suggestions/:id/dismiss", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const s = await db.prepare("SELECT s.property_id, ct.name, ct.email FROM buyer_suggestions s JOIN contacts ct ON ct.id = s.contact_id WHERE s.id = ?").bind(id).first<{ property_id: number; name: string | null; email: string | null }>();
  if (!s) fail(404, "Ehdotusta ei löytynyt");
  const reason = clip((await body(c)).reason, 200);
  await db.prepare("UPDATE buyer_suggestions SET status = 'ohitettu', handled_by = ?, handled_at = ?, updated_at = ? WHERE id = ?").bind(c.get("user").id, now(), now(), id).run();
  await log(c, "property", s!.property_id, `ohitti ostajaehdotuksen ${s!.name || s!.email || ""}${reason ? `: ${reason}` : ""}`.replace(/ $/, ""));
  return c.json({ ok: true });
});

routes.post("/suggestions/:id/restore", async (c) => {
  const db = c.env.DB;
  const id = idParam(c);
  const s = await db.prepare("SELECT property_id, status FROM buyer_suggestions WHERE id = ?").bind(id).first<{ property_id: number; status: string }>();
  if (!s) fail(404, "Ehdotusta ei löytynyt");
  if (s!.status !== "ohitettu") fail(400, "Vain ohitetun ehdotuksen voi palauttaa");
  await db.prepare("UPDATE buyer_suggestions SET status = 'uusi', handled_by = NULL, handled_at = NULL, updated_at = ? WHERE id = ?").bind(now(), id).run();
  return c.json({ ok: true });
});

const CONTACT_HOW: Record<string, string> = {
  puhelu: "soitti", viesti: "lähetti viestin", tapaaminen: "tapasi", ei_vastannut: "yritti soittaa, ei vastausta",
};

/** Kirjaa yhteydenotto liidiin: kuittaa muistutuksen ja siirtää uuden liidin vaiheeseen "yhteydessä". */
routes.post("/followups/:leadId/contacted", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const id = idParam(c, "leadId");
  const b = await body(c);
  const how = String(b.how ?? "puhelu");
  if (!CONTACT_HOW[how]) fail(400, "Valitse yhteydenoton tapa");
  const lead = await db.prepare("SELECT id, stage FROM leads WHERE id = ?").bind(id).first<{ id: number; stage: string }>();
  if (!lead) fail(404, "Liidiä ei löytynyt");
  const note = clip(b.note, 500);
  let nextDate = typeof b.next_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.next_date) ? b.next_date : null;
  if (!nextDate && how === "ei_vastannut") nextDate = addDays(today(), 1);
  const nextAction = clip(b.next_action, 300) ?? (how === "ei_vastannut" ? "Soita uudelleen" : null);

  await log(c, "lead", id, `${CONTACT_HOW[how]}${note ? `: ${note}` : ""}`);
  const sets: string[] = ["updated_at = ?"];
  const vals: unknown[] = [now()];
  if (nextDate) { sets.push("next_action_date = ?"); vals.push(nextDate); }
  else { sets.push("next_action_date = NULL"); }
  if (nextAction) { sets.push("next_action = ?"); vals.push(nextAction); }
  const toStage = how !== "ei_vastannut" && lead!.stage === "uusi" ? "yhteydessa" : lead!.stage;
  if (toStage !== lead!.stage) { sets.push("stage = ?"); vals.push(toStage); }
  await db.prepare(`UPDATE leads SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, id).run();
  if (toStage !== lead!.stage) {
    await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'lead', ?, 'updated', ?)")
      .bind(me.id, id, JSON.stringify({ stage: [lead!.stage, toStage] })).run();
    background(c, () => onLeadStageChanged(hookEnv(c), id, lead!.stage, toStage));
  }
  return c.json({ ok: true, stage: toStage, next_action_date: nextDate });
});

export default routes;
