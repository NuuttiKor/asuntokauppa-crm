// Tuplakohteiden tunnistus ja yhdistäminen.
//
// Tuplia syntyi, kun sama asunto tuli CRM:ään kahta reittiä: taulukosta tuotuna (ei sivustokytkentää, osoite
// esim. "Kalevankatu 8 as 38") ja sivustosynkasta (Linear tai Sheets, "Kalevankatu 8 A 38").
//
// - Varma tupla: sivustokohde ja kytkemätön kohde ovat sama asunto (shared/propertyImport.ts apartmentRelation
//   "same"), kummallakaan ei ole muuta ehdokasta, eikä kytkemätön ole Ei myynnissä -kohde. Yhdistetään
//   automaattisesti jokaisen kohdesynkan jälkeen ja ylläpitäjän napista.
// - Mahdollinen tupla: sama talo, mutta toisesta puuttuu asunnon numero, tai ehdokkaita on useita. Näytetään
//   ylläpitäjälle (Kohteet-sivu), joka yhdistää tai merkitsee "eri kohteiksi" (property_not_duplicates).
//
// Yhdistäminen ei hävitä tietoja: sivustokohde jää, kytkemättömän kohteen liidit, näytöt, tarjoukset, kaupat,
// tehtävät, kulut, kommentit, historia ym. siirretään sille, sen tyhjät kentät täytetään poistuvan kohteen
// tiedoilla, ja poistuvan kohteen koko rivi sekä ristiriitaiset arvot tallentuvat tapahtumalokiin.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import { apartmentRelation } from "../shared/propertyImport";

type Env = { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

/** Taulut, joissa on property_id ilman yksilöivää rajoitetta: siirretään sellaisenaan. */
export const MOVE_TABLES = [
  "issues", "leads", "visitor_events", "calls", "contracts", "marketing_checklist", "email_queue", "marketing_events",
  "ad_campaigns", "email_events", "showings", "offers", "deals", "digest_log", "property_costs", "ad_signal_log",
  "call_lists", "property_files", "rental_applicants",
] as const;
/** Taulut, joissa property_id on osa yksilöivää avainta: siirretään, ellei säilyvällä kohteella jo ole samaa riviä. */
export const UNIQUE_TABLES = [
  "marketing_channels", "drive_files", "property_documents", "buyer_suggestions", "saved_search_sends", "favorites",
  "property_marketing", "drive_sync", "digest_property", "property_finance", "property_price_seen", "property_listed",
  "rental_listings",
] as const;
/** Päiväkohtaiset luvut: lasketaan yhteen. */
const SUM_TABLES: { table: string; key: string[]; sum: string[] }[] = [
  { table: "property_views", key: ["day"], sum: ["views"] },
  { table: "web_stats_daily", key: ["date", "source"], sum: ["users", "sessions", "pageviews"] },
  { table: "search_daily", key: ["date"], sum: ["clicks", "impressions"] },
];
/** Yhden rivin taulut, joiden poistuvan kohteen rivi tallennetaan lokiin, jos säilyvällä on jo oma. */
const SNAPSHOT_TABLES = ["property_marketing", "property_finance", "drive_sync", "digest_property", "rental_listings", "marketing_channels", "property_documents"];

/** Sarakkeet, joita ei kopioida poistuvalta kohteelta. */
const NO_FILL = new Set(["id", "title", "status", "site_ref", "site_url", "source", "source_ref", "created_at", "updated_at",
  "created_by", "site_synced_at", "site_missing_at", "crm_fields", "web_published"]);

type Prop = Record<string, unknown> & {
  id: number; title: string; address: string | null; city: string | null; site_ref: string | null;
  holding_use: string | null; status: string; price: number | null; size_m2: number | null; rooms: string | null;
};

export interface DupSide { id: number; title: string; address: string | null; city: string | null; status: string; price: number | null; size_m2: number | null; rooms: string | null; on_site: boolean; source: string | null }
export interface DupPair { keep: DupSide; drop: DupSide; sure: boolean; reason: string }

/** Kohde, jonka tiedot tulevat sivustolta (Linear tai Sheets); CRM:stä julkaistut (sheets_crm-) ovat CRM:n omia. */
const onSite = (p: { site_ref: unknown }) => !!p.site_ref && !String(p.site_ref).startsWith("sheets_crm-");
const side = (p: Prop): DupSide => ({
  id: p.id, title: p.title, address: p.address, city: p.city, status: p.status, price: p.price, size_m2: p.size_m2,
  rooms: p.rooms, on_site: onSite(p), source: (p.source as string) ?? null,
});

export async function findDuplicates(db: D1Database): Promise<DupPair[]> {
  const { results } = await db.prepare("SELECT * FROM properties").all<Prop>();
  const dismissed = new Set(
    (await db.prepare("SELECT a_id, b_id FROM property_not_duplicates").all<{ a_id: number; b_id: number }>()).results
      .map((r) => `${Math.min(r.a_id, r.b_id)}-${Math.max(r.a_id, r.b_id)}`),
  );
  const linked = results.filter(onSite);
  const unlinked = results.filter((p) => !p.site_ref);
  const pairs: DupPair[] = [];
  const isDismissed = (a: number, b: number) => dismissed.has(`${Math.min(a, b)}-${Math.max(a, b)}`);

  // Sivustokohde + kytkemätön kohde
  const sameByLinked = new Map<number, number>();
  const found: { l: Prop; u: Prop; rel: "same" | "maybe" }[] = [];
  for (const u of unlinked) {
    for (const l of linked) {
      if (isDismissed(l.id, u.id)) continue;
      const rel = apartmentRelation(l, u);
      if (rel === "different") continue;
      found.push({ l, u, rel });
      if (rel === "same") sameByLinked.set(l.id, (sameByLinked.get(l.id) ?? 0) + 1);
    }
  }
  const sameByUnlinked = new Map<number, number>();
  for (const f of found) if (f.rel === "same") sameByUnlinked.set(f.u.id, (sameByUnlinked.get(f.u.id) ?? 0) + 1);
  for (const { l, u, rel } of found) {
    let sure = rel === "same";
    let reason = rel === "same" ? "Sama asunto, osoite kirjoitettu eri tavalla" : "Sama talo, mutta toisesta puuttuu asunnon numero";
    if (sure && u.holding_use) { sure = false; reason = "Sama asunto, mutta CRM:n kohde on merkitty Ei myynnissä -kohteeksi"; }
    if (sure && ((sameByLinked.get(l.id) ?? 0) > 1 || (sameByUnlinked.get(u.id) ?? 0) > 1)) { sure = false; reason = "Samalle asunnolle on useita ehdokkaita"; }
    pairs.push({ keep: side(l), drop: side(u), sure, reason });
  }

  // Kaksi kytkemätöntä kohdetta samasta asunnosta (esim. tuotu kahdesti): vain tarkistettavaksi.
  for (let i = 0; i < unlinked.length; i++) {
    for (let j = i + 1; j < unlinked.length; j++) {
      const a = unlinked[i], b = unlinked[j];
      if (isDismissed(a.id, b.id) || apartmentRelation(a, b) !== "same") continue;
      const [keep, drop] = a.id < b.id ? [a, b] : [b, a];
      pairs.push({ keep: side(keep), drop: side(drop), sure: false, reason: "Sama asunto on CRM:ssä kahdesti" });
    }
  }
  return pairs.sort((x, y) => Number(y.sure) - Number(x.sure) || x.keep.title.localeCompare(y.keep.title, "fi"));
}

export class MergeError extends Error {
  constructor(public status: 400 | 403 | 404 | 409, message: string) { super(message); }
}

/**
 * Yhdistää kohteen dropId kohteeseen keepId yhdessä tietokantatransaktiossa (D1 batch).
 * Palauttaa säilyneen kohteen id:n.
 */
export async function mergeProperties(db: D1Database, keepId: number, dropId: number, userId: number | null, auto = false): Promise<number> {
  if (keepId === dropId) throw new MergeError(400, "Kohdetta ei voi yhdistää itseensä");
  const keep = await db.prepare("SELECT * FROM properties WHERE id = ?").bind(keepId).first<Prop>();
  const drop = await db.prepare("SELECT * FROM properties WHERE id = ?").bind(dropId).first<Prop>();
  if (!keep || !drop) throw new MergeError(404, "Kohdetta ei löytynyt");
  if (drop.site_ref && onSite(drop)) {
    throw new MergeError(409, "Poistuva kohde tulee sivustolta, joten synkka toisi sen takaisin. Valitse säilyväksi sivustolta tuleva kohde.");
  }
  if (drop.site_ref && keep.site_ref) {
    throw new MergeError(409, "Molemmat kohteet ovat sivustolla. Poista toinen ensin sivustolta (CRM:ssä julkaisu pois päältä).");
  }

  // Kentät: säilyvän kohteen tiedot pysyvät, tyhjät täytetään. Ristiriidat lokiin.
  const fill: Record<string, unknown> = {};
  const conflicts: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(drop)) {
    if (NO_FILL.has(k) || v === null || v === "") continue;
    const cur = keep[k];
    if (cur === null || cur === undefined || cur === "") fill[k] = v;
    else if (String(cur) !== String(v)) conflicts[k] = v;
  }
  if (drop.status !== keep.status) conflicts.status = drop.status;
  if (drop.title !== keep.title) conflicts.title = drop.title;
  // CRM:ssä luotu, sivustolle julkaistu kohde (sheets_crm-) siirtää tunnisteensa kytkemättömälle säilyvälle.
  if (drop.site_ref && !keep.site_ref) {
    Object.assign(fill, { site_ref: drop.site_ref, site_url: drop.site_url, web_published: drop.web_published });
  }

  // Lokiin talteen poistuvan kohteen yhden rivin tiedot, jotka eivät mahdu säilyvälle.
  const lost: Record<string, unknown> = {};
  for (const t of SNAPSHOT_TABLES) {
    const has = await db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE property_id = ?`).bind(keepId).first<{ n: number }>();
    if (!has?.n) continue;
    const { results } = await db.prepare(`SELECT * FROM ${t} WHERE property_id = ?`).bind(dropId).all();
    if (results.length) lost[t] = results;
  }

  const stmts: D1PreparedStatement[] = [];
  // Ensin site_ref pois poistuvalta (UNIQUE), jos se siirtyy säilyvälle.
  if (fill.site_ref) stmts.push(db.prepare("UPDATE properties SET site_ref = NULL WHERE id = ?").bind(dropId));
  const ts = new Date().toISOString();
  const keys = Object.keys(fill);
  stmts.push(db.prepare(`UPDATE properties SET ${[...keys.map((k) => `${k} = ?`), "updated_at = ?"].join(", ")} WHERE id = ?`)
    .bind(...keys.map((k) => fill[k]), ts, keepId));
  for (const t of MOVE_TABLES) stmts.push(db.prepare(`UPDATE ${t} SET property_id = ?1 WHERE property_id = ?2`).bind(keepId, dropId));
  for (const t of UNIQUE_TABLES) {
    stmts.push(db.prepare(`UPDATE OR IGNORE ${t} SET property_id = ?1 WHERE property_id = ?2`).bind(keepId, dropId));
    stmts.push(db.prepare(`DELETE FROM ${t} WHERE property_id = ?`).bind(dropId));
  }
  for (const s of SUM_TABLES) {
    const cols = [...s.key, ...s.sum];
    stmts.push(db.prepare(
      `INSERT INTO ${s.table} (property_id, ${cols.join(", ")}) SELECT ?1, ${cols.join(", ")} FROM ${s.table} WHERE property_id = ?2 AND true
       ON CONFLICT (property_id, ${s.key.join(", ")}) DO UPDATE SET ${s.sum.map((c) => `${c} = ${c} + excluded.${c}`).join(", ")}`,
    ).bind(keepId, dropId));
    stmts.push(db.prepare(`DELETE FROM ${s.table} WHERE property_id = ?`).bind(dropId));
  }
  stmts.push(db.prepare("UPDATE comments SET entity_id = ? WHERE entity_type = 'property' AND entity_id = ?").bind(keepId, dropId));
  stmts.push(db.prepare("UPDATE activity_log SET entity_id = ? WHERE entity_type = 'property' AND entity_id = ?").bind(keepId, dropId));
  stmts.push(db.prepare("DELETE FROM property_not_duplicates WHERE a_id = ?1 OR b_id = ?1").bind(dropId));
  stmts.push(db.prepare("DELETE FROM properties WHERE id = ?").bind(dropId));
  const kuvaus = `${auto ? "yhdisti automaattisesti" : "yhdisti"} tuplakohteen ”${drop.title}” tähän kohteeseen`;
  stmts.push(db.prepare(
    "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'property', ?, 'merged', ?)",
  ).bind(userId, keepId, JSON.stringify({
    kuvaus: [null, kuvaus],
    yhdistetty: [{ kohde: drop, eri_arvot: conflicts, taytetyt: Object.keys(fill), ei_mahtuneet: lost }, null],
  })));
  await db.batch(stmts);
  return keepId;
}

/** Yhdistää kaikki varmat tuplat. Kutsutaan kohdesynkan lopussa ja ylläpitäjän napista. */
export async function autoMergeDuplicates(db: D1Database, userId: number | null = null): Promise<{ merged: number; maybe: number }> {
  let merged = 0;
  const pairs = await findDuplicates(db);
  const used = new Set<number>();
  for (const p of pairs) {
    if (!p.sure || used.has(p.keep.id) || used.has(p.drop.id)) continue;
    used.add(p.keep.id); used.add(p.drop.id);
    try { await mergeProperties(db, p.keep.id, p.drop.id, userId, userId === null); merged++; }
    catch (e) { console.error("tuplan yhdistäminen epäonnistui", p.keep.id, p.drop.id, e); }
  }
  const maybe = pairs.filter((p) => !p.sure).length;
  return { merged, maybe };
}

export const propertyMergeRoutes = new Hono<{ Bindings: Env; Variables: Vars }>();

propertyMergeRoutes.onError((err, c) => {
  if (err instanceof MergeError) return c.json({ error: err.message }, err.status);
  throw err;
});

const admin = (c: C) => {
  if (!c.get("user").is_admin) throw new MergeError(403, "Vain ylläpitäjä voi yhdistää kohteita");
};

propertyMergeRoutes.get("/property-duplicates", async (c) => c.json(await findDuplicates(c.env.DB)));

propertyMergeRoutes.post("/property-duplicates/merge-sure", async (c) => {
  admin(c);
  return c.json(await autoMergeDuplicates(c.env.DB, c.get("user").id));
});

propertyMergeRoutes.post("/property-duplicates/merge", async (c) => {
  admin(c);
  const body = await c.req.json<{ keep_id?: unknown; drop_id?: unknown }>().catch(() => ({} as { keep_id?: unknown; drop_id?: unknown }));
  const keep = Number(body.keep_id), drop = Number(body.drop_id);
  if (!Number.isInteger(keep) || !Number.isInteger(drop)) throw new MergeError(400, "Kohteet puuttuvat");
  await mergeProperties(c.env.DB, keep, drop, c.get("user").id);
  return c.json({ ok: true, id: keep });
});

propertyMergeRoutes.post("/property-duplicates/dismiss", async (c) => {
  admin(c);
  const body = await c.req.json<{ a_id?: unknown; b_id?: unknown }>().catch(() => ({} as { a_id?: unknown; b_id?: unknown }));
  const a = Number(body.a_id), b = Number(body.b_id);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) throw new MergeError(400, "Kohteet puuttuvat");
  await c.env.DB.prepare("INSERT OR IGNORE INTO property_not_duplicates (a_id, b_id, user_id) VALUES (?, ?, ?)")
    .bind(Math.min(a, b), Math.max(a, b), c.get("user").id).run();
  return c.json({ ok: true });
});
