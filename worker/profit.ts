// Kohteen kannattavuus, myyntiaika ja kysyntätieto ostopäätöksiin. Liitetään polkuun /api/profit.
//
// - Myyntiaika ja varoitus liian pitkään myynnissä olevasta kohteesta näkyvät kaikille.
// - Hankintahinnat, kulut ja kate ovat arkaluonteisia: ne näkyvät vain johdolle ja ylläpitäjälle,
//   ellei ylläpitäjä salli niitä kaikille (integration_state 'profit.settings').
// - Kysyntä lasketaan CRM:n omasta datasta: hakutoiveet ja hakuvahdit, katselut, yhteydenotot,
//   suosikit, näytöt, tarjoukset, toteutuneet kaupat ja myyntiajat.
// Kaikki lasketaan pyynnön yhteydessä (ei cron-triggeriä). Muutokset kirjataan tekijän nimellä.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import { listedEstimate, statusChanges, type SiteEvent } from "../shared/siteHistory";
import { loadSiteEvents } from "./siteHistory";
import { MATCH_THRESHOLD, matchProperty, propertyRooms, type BuyerProfile, type MatchProperty } from "../shared/sales";
import {
  COST_CATEGORIES, COST_CATEGORY_LABELS, DEFAULT_PROFIT_SETTINGS, DEMAND_DIMENSIONS, FINANCE_FIELDS, FINANCE_LABELS, PRICE_BANDS,
  computeProfit, daysBetween, normArea, normType, priceBand, priceBandLabel, roomBand, roomBandLabel, suggestTransferTax, timeLevel, typeLabel,
  type CostCategory, type DemandDimension, type DemandIdea, type DemandReport, type DemandRow, type DemandSignal, type EvaluateInput,
  type EvaluateResult, type ListedSource, type ProfitList, type ProfitRow, type ProfitSettings, type PropertyCost, type PropertyFinance,
  type PropertyProfitDetail, type SaleTime,
} from "../shared/profit";

type Env = { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class ProfitError extends Error {
  constructor(public status: 400 | 403 | 404, message: string) {
    super(message);
  }
}
const fail = (status: 400 | 403 | 404, message: string): never => { throw new ProfitError(status, message); };

export const profit = new Hono<{ Bindings: Env; Variables: Vars }>();

profit.onError((err, c) => {
  if (err instanceof ProfitError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Kannattavuuden laskeminen epäonnistui" }, 500);
});

const nowIso = () => new Date().toISOString();
/** Suomen päivämäärä. */
const todayFi = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Helsinki" }).format(new Date());
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const parseJson = <T>(s: string | null | undefined, fallback: T): T => { try { return s ? JSON.parse(s) as T : fallback; } catch { return fallback; } };
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round1 = (n: number | null) => (n == null ? null : Math.round(n * 10) / 10);

// ---------------------------------------------------------------------------
// Asetukset ja oikeudet
// ---------------------------------------------------------------------------

export async function loadSettings(db: D1Database): Promise<ProfitSettings> {
  const r = await db.prepare("SELECT value FROM integration_state WHERE key = 'profit.settings'").first<{ value: string }>();
  return { ...DEFAULT_PROFIT_SETTINGS, ...parseJson<Partial<ProfitSettings>>(r?.value, {}) };
}
const isManager = (u: User) => !!u.is_admin || u.role === "johto";
const canSeeMoney = (u: User, s: ProfitSettings) => isManager(u) || s.visibility === "kaikki";

async function log(c: C, propertyId: number, kuvaus: string) {
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'property', ?, 'marketing', ?)")
    .bind(c.get("user").id, propertyId, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

// ---------------------------------------------------------------------------
// Kohteiden myyntiaika ja kannattavuus
// ---------------------------------------------------------------------------

interface PropRow {
  id: number; title: string; city: string | null; district: string | null; postal_code: string | null; address: string | null;
  status: string; owner_id: number | null;
  price: number | null; sale_price: number | null; property_type: string | null; room_count: string | null; rooms: string | null;
  size_m2: number | null; maintenance_fee: number | null; financing_fee: number | null; created_at: string; updated_at: string;
}
interface DealRow {
  id: number; property_id: number | null; status: string; closing_date: string | null; created_at: string; listed_date: string | null;
  price: number | null; debt_free_price: number | null; title: string | null; city: string | null; district: string | null;
  property_type: string | null; room_count: string | null; size_m2: number | null; address: string | null;
}

const PROP_COLS = `id, title, city, district, postal_code, address, status, owner_id, price, sale_price, property_type, room_count, rooms,
  size_m2, maintenance_fee, financing_fee, created_at, updated_at`;

export interface Computed {
  rows: ProfitRow[];
  props: PropRow[];
  finance: Map<number, PropertyFinance>;
  deals: DealRow[];
  siteEvents: Map<number, SiteEvent[]>;
}

export async function compute(db: D1Database, settings: ProfitSettings, money: boolean, onlyId?: number): Promise<Computed> {
  // Ei myynnissä olevat omat kohteet (vuokrakohteet, autopaikat ym.) eivät kuulu myynnin kannattavuuteen.
  const where = onlyId ? "WHERE id = ?" : "WHERE holding_use IS NULL";
  const pWhere = onlyId ? "WHERE property_id = ?" : "";
  const b = onlyId ? [onlyId] : [];
  const [props, fin, costs, spend, hist, listed, deals, siteEvents] = await Promise.all([
    db.prepare(`SELECT ${PROP_COLS} FROM properties ${where}`).bind(...b).all<PropRow>(),
    db.prepare(`SELECT * FROM property_finance ${pWhere}`).bind(...b).all<PropertyFinance>(),
    db.prepare(`SELECT property_id, SUM(amount) AS s FROM property_costs ${pWhere} GROUP BY property_id`).bind(...b).all<{ property_id: number; s: number }>(),
    db.prepare(`SELECT property_id, SUM(spend_eur) AS s FROM marketing_channels WHERE spend_eur > 0 ${onlyId ? "AND property_id = ?" : ""} GROUP BY property_id`).bind(...b).all<{ property_id: number; s: number }>(),
    db.prepare(
      `SELECT entity_id, created_at, json_extract(changes, '$.status[1]') AS t FROM activity_log
       WHERE entity_type = 'property' AND action = 'updated' AND json_extract(changes, '$.status') IS NOT NULL ${onlyId ? "AND entity_id = ?" : ""}
       ORDER BY created_at`,
    ).bind(...b).all<{ entity_id: number; created_at: string; t: string }>(),
    db.prepare(`SELECT property_id, listed_at FROM property_listed ${pWhere}`).bind(...b).all<{ property_id: number; listed_at: string }>(),
    db.prepare(
      `SELECT id, property_id, status, closing_date, created_at, listed_date, price, debt_free_price, title, city, district, property_type,
         room_count, size_m2, address FROM deals WHERE status IN ('sovittu','toteutunut') ${onlyId ? "AND property_id = ?" : ""}
       ORDER BY COALESCE(closing_date, created_at) DESC`,
    ).bind(...b).all<DealRow>(),
    loadSiteEvents(db, onlyId),
  ]);
  const finance = new Map(fin.results.map((f) => [f.property_id, f]));
  const costOf = new Map(costs.results.map((r) => [r.property_id, r.s]));
  const spendOf = new Map(spend.results.map((r) => [r.property_id, r.s]));
  const listedOf = new Map(listed.results.map((r) => [r.property_id, r.listed_at]));
  const histOf = new Map<number, { at: string; to: string }[]>();
  for (const h of hist.results) {
    const l = histOf.get(h.entity_id) ?? [];
    l.push({ at: h.created_at, to: h.t });
    histOf.set(h.entity_id, l);
  }
  // Sivuston tilamuutokset ja varausmaksut täydentävät CRM:n omaa tilahistoriaa
  for (const [pid, ev] of siteEvents) {
    const extra = statusChanges(ev);
    if (!extra.length) continue;
    histOf.set(pid, [...(histOf.get(pid) ?? []), ...extra].sort((a, b) => a.at.localeCompare(b.at)));
  }
  const dealOf = new Map<number, DealRow>();
  for (const d of deals.results) if (d.property_id && !dealOf.has(d.property_id)) dealOf.set(d.property_id, d);
  const today = todayFi();

  const rows = props.results.map((p): ProfitRow => {
    const f = finance.get(p.id) ?? null;
    const h = histOf.get(p.id) ?? [];
    const deal = dealOf.get(p.id);
    // Myyntiin tulo: käsin > kaupalle kirjattu > tilamuutos > sivustolle tulo > lisäyspäivä (arvio)
    let listed_on: string | null = null;
    let listed_source: ListedSource | null = null;
    const siteListed = listedOf.get(p.id);
    const firstMarket = h.find((x) => x.to === "markkinoinnissa")?.at;
    const site = listedEstimate(siteEvents.get(p.id) ?? []);
    if (f?.listed_on) { listed_on = f.listed_on; listed_source = "kasin"; }
    else if (deal?.listed_date) { listed_on = deal.listed_date; listed_source = "kauppa"; }
    else if (firstMarket || site) {
      // Aikaisempi voittaa: sivuston historia kertoo myös ajan ennen CRM:ää
      if (site && (!firstMarket || site.on <= firstMarket.slice(0, 10))) { listed_on = site.on; listed_source = site.exact ? "sivuhistoria" : "sivuhistoria_arvio"; }
      else { listed_on = firstMarket!.slice(0, 10); listed_source = "tilamuutos"; }
    }
    else if (siteListed && siteListed >= "2001") { listed_on = siteListed.slice(0, 10); listed_source = "sivusto"; }
    else if (p.status !== "tuleva") { listed_on = p.created_at.slice(0, 10); listed_source = "arvio"; }

    // Myynnin päättyminen: ensimmäinen varaus tai myynti myyntiin tulon jälkeen, muuten kauppapäivä
    const endChange = h.find((x) => (x.to === "varattu" || x.to === "myyty") && (!listed_on || x.at.slice(0, 10) >= listed_on))?.at;
    let sold_on: string | null = null;
    if (["varattu", "myyty", "arkisto"].includes(p.status)) {
      // Kauppapäivä voittaa myöhemmän tilamuutoksen (esim. jälkikäteen kirjattu tai tuotu kauppa)
      const ends = [endChange?.slice(0, 10), deal?.closing_date ?? undefined].filter((x): x is string => !!x).sort();
      sold_on = ends[0] ?? (h.filter((x) => x.to === p.status).pop()?.at ?? p.updated_at).slice(0, 10);
    }
    const days = listed_on ? Math.max(0, daysBetween(listed_on, sold_on ?? today)) : null;
    const target = f?.target_days ?? settings.warn_days;
    const alertDays = f?.target_days ? Math.max(f.target_days + 1, Math.round(f.target_days * 1.5)) : Math.max(settings.alert_days, target + 1);
    const active = p.status === "markkinoinnissa";
    const level = active ? timeLevel(days, target, alertDays) : "none";
    let text = "Ei vielä myynnissä";
    if (days != null) {
      if (active) text = level === "alert" ? `Myynnissä ${days} pv, yli ${alertDays} pv:n rajan` : level === "warn" ? `Myynnissä ${days} pv, tavoite ${target} pv` : `Myynnissä ${days} pv`;
      else if (p.status === "varattu") text = `Varattu ${days} päivän myyntiajan jälkeen`;
      else if (p.status === "myyty") text = `Myyty ${days} päivässä`;
      else if (p.status === "arkisto") text = `Arkistoitu, myynnissä ${days} pv`;
    }
    const time: SaleTime = { listed_on, listed_source, sold_on, days_on_market: days, target_days: target, alert_days: alertDays, level, text };

    let pr: ProfitRow["profit"] = null;
    if (money) {
      const closed = deal?.status === "toteutunut" || p.status === "myyty";
      const holdingEnd = closed ? (deal?.closing_date ?? sold_on ?? today) : today;
      const salePrice = deal ? deal.debt_free_price ?? deal.price : f?.target_price ?? p.price ?? null;
      pr = computeProfit({
        purchase_price: f?.purchase_price ?? null,
        transfer_tax: f?.transfer_tax ?? null,
        costs_total: costOf.get(p.id) ?? 0,
        marketing_spend: spendOf.get(p.id) ?? 0,
        maintenance_fee: p.maintenance_fee,
        financing_fee: p.financing_fee,
        monthly_extra: f?.monthly_extra ?? null,
        monthly_income: f?.monthly_income ?? null,
        interest_pct: f?.interest_pct ?? settings.interest_pct,
        holding_start: f?.purchase_date ?? listed_on,
        holding_end: holdingEnd,
        sale_price: salePrice,
        sale_price_source: deal ? "kauppa" : f?.target_price ? "tavoite" : p.price ? "pyynti" : null,
        sold: closed,
        days_left_to_target: !closed && p.status !== "arkisto" && target - (days ?? 0) > 0 ? target - (days ?? 0) : null,
      });
    }
    return {
      id: p.id, title: p.title, city: p.city, district: p.district, status: p.status, owner_id: p.owner_id, price: p.price,
      property_type: p.property_type, room_count: p.room_count, rooms: p.rooms, size_m2: p.size_m2, time, profit: pr,
    };
  });
  return { rows, props: props.results, finance, deals: deals.results, siteEvents };
}

profit.get("/properties", async (c) => {
  const user = c.get("user");
  const settings = await loadSettings(c.env.DB);
  const money = canSeeMoney(user, settings);
  const { rows } = await compute(c.env.DB, settings, money);
  const yearAgo = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const onMarket = rows.filter((r) => r.status === "markkinoinnissa");
  const sold12 = rows.filter((r) => r.status === "myyty" && r.time.sold_on && r.time.sold_on >= yearAgo);
  const unsold = rows.filter((r) => ["tuleva", "markkinoinnissa", "varattu"].includes(r.status));
  const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);
  const out: ProfitList = {
    can_see_money: money,
    can_edit_settings: isManager(user),
    settings,
    rows: rows.filter((r) => r.status !== "arkisto" || (r.time.sold_on ?? "") >= yearAgo),
    summary: {
      on_market: onMarket.length,
      avg_days_on_market: round1(avg(onMarket.map((r) => r.time.days_on_market).filter((x): x is number => x != null))),
      avg_days_to_sell: round1(avg(sold12.map((r) => r.time.days_on_market).filter((x): x is number => x != null))),
      warn: onMarket.filter((r) => r.time.level === "warn").length,
      alert: onMarket.filter((r) => r.time.level === "alert").length,
      monthly_burn: money ? Math.round(sum(onMarket.concat(rows.filter((r) => r.status === "tuleva" || r.status === "varattu"))
        .map((r) => r.profit ? (r.profit.daily_cost * 30.44) : 0))) : null,
      sold_margin_12m: money ? Math.round(sum(sold12.map((r) => r.profit?.margin))) : null,
      sold_count_12m: sold12.length,
      capital_tied: money ? Math.round(sum(unsold.map((r) => r.profit?.complete ? r.profit.purchase_price! + r.profit.transfer_tax + r.profit.costs_total : 0))) : null,
    },
  };
  return c.json(out);
});

/** Etusivun varoitukset: liian pitkään myynnissä olevat kohteet (kaikille). */
profit.get("/alerts", async (c) => {
  const settings = await loadSettings(c.env.DB);
  const money = canSeeMoney(c.get("user"), settings);
  const { rows } = await compute(c.env.DB, settings, money);
  const list = rows
    .filter((r) => r.status === "markkinoinnissa" && (r.time.level === "warn" || r.time.level === "alert"))
    .sort((a, b) => (b.time.days_on_market ?? 0) - (a.time.days_on_market ?? 0))
    .map((r) => ({
      id: r.id, title: r.title, city: r.city, owner_id: r.owner_id, time: r.time,
      monthly_cost: r.profit ? Math.round(r.profit.daily_cost * 30.44) : null,
      margin: r.profit?.margin ?? null,
    }));
  return c.json({ can_see_money: money, settings, rows: list });
});

profit.get("/properties/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) fail(400, "Virheellinen kohde");
  const db = c.env.DB;
  const settings = await loadSettings(db);
  const money = canSeeMoney(c.get("user"), settings);
  const { rows, props, finance, siteEvents } = await compute(db, settings, money, id);
  const row = rows[0] ?? fail(404, "Kohdetta ei löytynyt");
  const p = props[0];
  // Vertailu: saman talotyypin myydyt kohteet, kuinka nopeasti ne menivät kaupaksi
  const all = await compute(db, settings, false);
  const t = normType(p.property_type);
  const comp = all.rows.filter((r) => r.id !== id && ["varattu", "myyty"].includes(r.status) && r.time.days_on_market != null && (!t || normType(r.property_type) === t));
  let costs: PropertyProfitDetail["costs"] = [];
  if (money) {
    costs = (await db.prepare(
      `SELECT pc.*, u.name AS created_by_name FROM property_costs pc LEFT JOIN users u ON u.id = pc.created_by
       WHERE pc.property_id = ? ORDER BY COALESCE(pc.cost_date, pc.created_at) DESC`,
    ).bind(id).all<PropertyCost & { created_by_name: string | null }>()).results;
  }
  const f = finance.get(id) ?? null;
  const out: PropertyProfitDetail = {
    can_see_money: money,
    settings,
    row,
    // Myyntiin tulon päivä ja myyntiaikatavoite eivät ole arkaluonteisia; muut kentät vain oikeutetuille
    finance: f && !money ? { ...emptyFinance(id), listed_on: f.listed_on, target_days: f.target_days, updated_at: f.updated_at, updated_by: f.updated_by } : f,
    costs,
    monthly_fees: { maintenance_fee: p.maintenance_fee, financing_fee: p.financing_fee },
    suggested_transfer_tax: money ? suggestTransferTax(p.property_type, f?.purchase_price ?? null) : null,
    comparables: { count: comp.length, avg_days: round1(avg(comp.map((r) => r.time.days_on_market!))) },
    site_events: siteEvents.get(id) ?? [],
  };
  return c.json(out);
});

function emptyFinance(id: number): PropertyFinance {
  return {
    property_id: id, purchase_price: null, purchase_date: null, transfer_tax: null, listed_on: null, target_price: null, target_days: null,
    monthly_extra: null, monthly_income: null, interest_pct: null, notes: null, updated_by: null, updated_at: null,
  };
}

const PUBLIC_FIELDS = ["listed_on", "target_days"];
const INT_FIELDS = ["purchase_price", "transfer_tax", "target_price", "target_days"];
const NUM_FIELDS = ["monthly_extra", "monthly_income", "interest_pct"];
const DATE_FIELDS = ["purchase_date", "listed_on"];

profit.patch("/properties/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const db = c.env.DB;
  const user = c.get("user");
  const settings = await loadSettings(db);
  const money = canSeeMoney(user, settings);
  const exists = await db.prepare("SELECT id FROM properties WHERE id = ?").bind(id).first();
  if (!exists) fail(404, "Kohdetta ei löytynyt");
  const body = await c.req.json<Record<string, unknown>>();
  const patch: Record<string, unknown> = {};
  for (const k of FINANCE_FIELDS) {
    if (!(k in body)) continue;
    if (!money && !PUBLIC_FIELDS.includes(k)) fail(403, "Kannattavuustietoja voi muokata vain johto");
    let v = body[k] === "" ? null : body[k];
    if (v != null && INT_FIELDS.includes(k)) {
      const n = Number(String(v).replace(/\s/g, "").replace(",", "."));
      if (!Number.isFinite(n) || n < 0) fail(400, `Virheellinen ${FINANCE_LABELS[k]}`);
      v = Math.round(n);
    }
    if (v != null && NUM_FIELDS.includes(k)) {
      const n = Number(String(v).replace(/\s/g, "").replace(",", "."));
      if (!Number.isFinite(n) || n < 0 || (k === "interest_pct" && n > 50)) fail(400, `Virheellinen ${FINANCE_LABELS[k]}`);
      v = n;
    }
    if (v != null && DATE_FIELDS.includes(k) && !isDate(v)) fail(400, `Virheellinen ${FINANCE_LABELS[k]}`);
    if (v != null && k === "notes") v = String(v).slice(0, 4000);
    patch[k] = v;
  }
  const before = (await db.prepare("SELECT * FROM property_finance WHERE property_id = ?").bind(id).first<PropertyFinance>()) ?? emptyFinance(id);
  const changed = Object.keys(patch).filter((k) => (before as unknown as Record<string, unknown>)[k] !== patch[k]);
  if (changed.length) {
    const cols = Object.keys(patch);
    await db.prepare(
      `INSERT INTO property_finance (property_id, ${cols.join(", ")}, updated_by, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, ?, ?)
       ON CONFLICT(property_id) DO UPDATE SET ${cols.map((k) => `${k} = excluded.${k}`).join(", ")}, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).bind(id, ...cols.map((k) => patch[k]), user.id, nowIso()).run();
    // Lokiin vain muutetut kentät, ei summia: tapahtumasyöte näkyy kaikille.
    await log(c, id, `päivitti kohteen kannattavuustietoja (${changed.map((k) => FINANCE_LABELS[k as keyof typeof FINANCE_LABELS]).join(", ")})`);
  }
  return c.json({ ok: true });
});

profit.post("/properties/:id/costs", async (c) => {
  const id = Number(c.req.param("id"));
  const db = c.env.DB;
  const user = c.get("user");
  if (!canSeeMoney(user, await loadSettings(db))) fail(403, "Kuluja voi kirjata vain johto");
  if (!(await db.prepare("SELECT id FROM properties WHERE id = ?").bind(id).first())) fail(404, "Kohdetta ei löytynyt");
  const body = await c.req.json<{ category?: string; amount?: unknown; cost_date?: string; description?: string }>();
  const amount = Number(String(body.amount ?? "").replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 10_000_000) fail(400, "Anna kulun summa euroina");
  const category = (COST_CATEGORIES as readonly string[]).includes(body.category ?? "") ? body.category as CostCategory : "muu";
  if (body.cost_date && !isDate(body.cost_date)) fail(400, "Virheellinen päivämäärä");
  const row = await db.prepare(
    "INSERT INTO property_costs (property_id, category, amount, cost_date, description, created_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
  ).bind(id, category, Math.round(amount * 100) / 100, body.cost_date || todayFi(), (body.description ?? "").trim().slice(0, 500) || null, user.id).first<PropertyCost>();
  await log(c, id, `kirjasi kohteelle kulun (${COST_CATEGORY_LABELS[category]})`);
  return c.json({ ...row, created_by_name: user.name }, 201);
});

profit.delete("/costs/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const db = c.env.DB;
  if (!canSeeMoney(c.get("user"), await loadSettings(db))) fail(403, "Kuluja voi poistaa vain johto");
  const row = await db.prepare("SELECT * FROM property_costs WHERE id = ?").bind(id).first<PropertyCost>();
  if (!row) fail(404, "Kulua ei löytynyt");
  await db.prepare("DELETE FROM property_costs WHERE id = ?").bind(id).run();
  await log(c, row!.property_id, `poisti kohteen kulun (${COST_CATEGORY_LABELS[row!.category] ?? row!.category})`);
  return c.json({ ok: true });
});

profit.get("/settings", async (c) => {
  const settings = await loadSettings(c.env.DB);
  return c.json({ settings, can_edit: isManager(c.get("user")), can_see_money: canSeeMoney(c.get("user"), settings) });
});

profit.patch("/settings", async (c) => {
  const user = c.get("user");
  if (!isManager(user)) fail(403, "Asetuksia voi muuttaa johto tai ylläpitäjä");
  const body = await c.req.json<Partial<ProfitSettings>>();
  const cur = await loadSettings(c.env.DB);
  const next: ProfitSettings = { ...cur };
  const int = (v: unknown, min: number, max: number) => { const n = Math.round(Number(v)); if (!Number.isFinite(n) || n < min || n > max) fail(400, "Virheellinen päivämäärä"); return n; };
  if (body.warn_days !== undefined) next.warn_days = int(body.warn_days, 7, 730);
  if (body.alert_days !== undefined) next.alert_days = int(body.alert_days, 8, 1000);
  if (next.alert_days <= next.warn_days) fail(400, "Punaisen rajan pitää olla suurempi kuin keltaisen");
  if (body.interest_pct !== undefined) {
    if (body.interest_pct === null || (body.interest_pct as unknown) === "") next.interest_pct = null;
    else { const n = Number(String(body.interest_pct).replace(",", ".")); if (!Number.isFinite(n) || n < 0 || n > 50) fail(400, "Virheellinen korko"); next.interest_pct = n; }
  }
  if (body.visibility !== undefined) {
    if (!user.is_admin) fail(403, "Vain ylläpitäjä voi muuttaa, kuka näkee hankintahinnat");
    if (body.visibility !== "johto" && body.visibility !== "kaikki") fail(400, "Tuntematon valinta");
    next.visibility = body.visibility;
  }
  await c.env.DB.prepare(
    "INSERT INTO integration_state (key, value, updated_at) VALUES ('profit.settings', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).bind(JSON.stringify(next), nowIso()).run();
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'user', ?, 'marketing', ?)")
    .bind(user.id, user.id, JSON.stringify({ kuvaus: [null, "muutti kannattavuuden asetuksia (myyntiaikarajat, korko tai näkyvyys)"] })).run();
  return c.json({ settings: next });
});

// ---------------------------------------------------------------------------
// Kysyntä: mitä kannattaa ostaa seuraavaksi
// ---------------------------------------------------------------------------

interface Buyer { contact_id: number; name: string | null; profile: BuyerProfile }

async function loadBuyers(db: D1Database): Promise<Buyer[]> {
  const [profiles, searches] = await Promise.all([
    db.prepare(
      `SELECT bp.*, ct.name FROM buyer_profiles bp JOIN contacts ct ON ct.id = bp.contact_id WHERE bp.active = 1`,
    ).all<Record<string, unknown> & { contact_id: number; name: string | null; areas: string; property_types: string }>(),
    db.prepare(
      `SELECT s.*, ct.name FROM saved_searches s JOIN contacts ct ON ct.id = s.contact_id
       WHERE s.status IN ('voimassa','vahvistamatta')
         AND NOT EXISTS (SELECT 1 FROM buyer_profiles bp WHERE bp.contact_id = s.contact_id AND bp.active = 1)
       ORDER BY s.created_at DESC`,
    ).all<Record<string, unknown> & { contact_id: number; name: string | null; areas: string; property_types: string }>(),
  ]);
  const toProfile = (r: Record<string, unknown> & { contact_id: number; areas: string; property_types: string }): BuyerProfile => ({
    contact_id: r.contact_id, active: 1,
    areas: parseJson<string[]>(r.areas, []).filter(Boolean), property_types: parseJson<string[]>(r.property_types, []).filter(Boolean),
    rooms_min: (r.rooms_min as number | null) ?? null, rooms_max: (r.rooms_max as number | null) ?? null,
    size_min: (r.size_min as number | null) ?? null, size_max: (r.size_max as number | null) ?? null,
    price_min: (r.price_min as number | null) ?? null, price_max: (r.price_max as number | null) ?? null,
    timeline: (r.timeline as string | null) ?? null, financing: (r.financing as string | null) ?? null, wishes: null, updated_by: null, updated_at: "",
  });
  const seen = new Set<number>();
  const out: Buyer[] = [];
  for (const r of [...profiles.results, ...searches.results]) {
    if (seen.has(r.contact_id)) continue;
    seen.add(r.contact_id);
    out.push({ contact_id: r.contact_id, name: r.name, profile: toProfile(r) });
  }
  return out;
}

/** Ostajan hyväksymät arvot kullakin ulottuvuudella. Tyhjä lista = ei rajausta. */
function buyerValues(p: BuyerProfile): Record<DemandDimension, string[]> {
  const rooms: string[] = [];
  if (p.rooms_min != null || p.rooms_max != null) {
    const lo = Math.max(1, p.rooms_min ?? 1), hi = Math.min(4, p.rooms_max ?? 4);
    for (let r = lo; r <= hi; r++) rooms.push(roomBand(r)!);
  }
  const price: string[] = [];
  if (p.price_min != null || p.price_max != null) {
    const hi = p.price_max ?? Infinity;
    const lo = p.price_min ?? (p.price_max != null ? p.price_max * 0.7 : 0);
    for (const band of PRICE_BANDS) if (band.min < hi && band.max > lo) price.push(band.key);
  }
  return {
    area: [...new Set(p.areas.map(normArea).filter((x): x is string => !!x))],
    type: [...new Set(p.property_types.map(normType).filter((x): x is string => !!x))],
    rooms: [...new Set(rooms)],
    price,
  };
}

interface Item { // kohde tai kauppa ulottuvuuksien arvoineen
  values: Record<DemandDimension, string[]>;
}
function itemValues(x: { city: string | null; district: string | null; property_type: string | null; room_count: string | null; rooms?: string | null; price: number | null }): Item["values"] {
  const areas = [normArea(x.district), normArea(x.city)].filter((v, i, a): v is string => !!v && a.indexOf(v) === i);
  const t = normType(x.property_type);
  const r = roomBand(propertyRooms({ room_count: x.room_count, rooms: x.rooms ?? null }));
  const pb = priceBand(x.price);
  return { area: areas, type: t ? [t] : [], rooms: r ? [r] : [], price: pb ? [pb] : [] };
}
const labelOf = (dim: DemandDimension, key: string) =>
  dim === "type" ? typeLabel(key) : dim === "rooms" ? roomBandLabel(key) : dim === "price" ? priceBandLabel(key) : key;

profit.get("/demand", async (c) => {
  const db = c.env.DB;
  const settings = await loadSettings(db);
  const money = canSeeMoney(c.get("user"), settings);
  const months = Math.max(3, Math.min(36, Number(c.req.query("months")) || 12));
  const since = new Date(Date.now() - months * 30.44 * 86400000).toISOString().slice(0, 10);
  const today = todayFi();

  const [{ rows, props, deals }, buyers, views, leads, favs, shows, offs] = await Promise.all([
    compute(db, settings, money),
    loadBuyers(db),
    db.prepare("SELECT property_id, SUM(views) AS n FROM property_views WHERE day >= ? GROUP BY property_id").bind(since).all<{ property_id: number; n: number }>(),
    db.prepare("SELECT property_id, COUNT(*) AS n FROM leads WHERE property_id IS NOT NULL AND intent = 'yhteydenotto' AND created_at >= ? GROUP BY property_id").bind(since).all<{ property_id: number; n: number }>(),
    db.prepare("SELECT property_id, COUNT(*) AS n FROM favorites WHERE removed_at IS NULL GROUP BY property_id").all<{ property_id: number; n: number }>(),
    db.prepare("SELECT property_id, COUNT(*) AS n FROM showings WHERE property_id IS NOT NULL AND status != 'peruttu' AND date >= ? GROUP BY property_id").bind(since).all<{ property_id: number; n: number }>(),
    db.prepare("SELECT property_id, COUNT(*) AS n FROM offers WHERE property_id IS NOT NULL AND created_at >= ? GROUP BY property_id").bind(since).all<{ property_id: number; n: number }>(),
  ]);
  const m = (r: { results: { property_id: number; n: number }[] }) => new Map(r.results.map((x) => [x.property_id, x.n]));
  const viewsOf = m(views), leadsOf = m(leads), favOf = m(favs), showOf = m(shows), offOf = m(offs);
  const rowOf = new Map(rows.map((r) => [r.id, r]));

  // Jakson aikana myynnissä olleet tai nyt myyntiin tulevat kohteet
  const listings = props.filter((p) => {
    const r = rowOf.get(p.id)!;
    if (["tuleva", "markkinoinnissa", "varattu"].includes(p.status)) return true;
    return !!r.time.sold_on && r.time.sold_on >= since;
  }).map((p) => {
    const r = rowOf.get(p.id)!;
    const start = r.time.listed_on && r.time.listed_on > since ? r.time.listed_on : since;
    const end = r.time.sold_on ?? today;
    const weeks = r.time.listed_on ? Math.max(1, daysBetween(start, end) / 7) : null;
    return {
      p, r, values: itemValues({ ...p, price: p.price ?? p.sale_price }), weeks, price: p.price ?? p.sale_price,
      now: p.status === "tuleva" || p.status === "markkinoinnissa",
      views: viewsOf.get(p.id) ?? 0, contacts: leadsOf.get(p.id) ?? 0, favorites: favOf.get(p.id) ?? 0,
      showings: showOf.get(p.id) ?? 0, offers: offOf.get(p.id) ?? 0,
    };
  });
  // Kaupat jakson ajalta (myös vanhat tuodut kaupat ilman CRM-kohdetta)
  const dealItems = deals.filter((d) => (d.closing_date ?? d.created_at.slice(0, 10)) >= since || !d.closing_date).map((d) => {
    const pr = d.property_id ? props.find((p) => p.id === d.property_id) : undefined;
    const r = d.property_id ? rowOf.get(d.property_id) : undefined;
    const price = d.debt_free_price ?? d.price;
    const size = d.size_m2 ?? pr?.size_m2 ?? null;
    return {
      values: itemValues({
        city: d.city ?? pr?.city ?? null, district: d.district ?? pr?.district ?? null, property_type: d.property_type ?? pr?.property_type ?? null,
        room_count: d.room_count ?? pr?.room_count ?? null, rooms: pr?.rooms ?? null, price,
      }),
      price,
      days: r?.time.days_on_market ?? null,
      eur_m2: price && size ? price / size : null,
      margin_pct: r?.profit?.margin_pct ?? null,
    };
  });
  const bValues = buyers.map((b) => ({ b, values: buyerValues(b.profile) }));
  const flexible = bValues.filter((x) => DEMAND_DIMENSIONS.every((d) => !x.values[d].length)).length;

  const dimensions = {} as Record<DemandDimension, DemandRow[]>;
  for (const dim of DEMAND_DIMENSIONS) {
    const keys = new Set<string>();
    for (const x of [...listings, ...dealItems, ...bValues]) for (const v of x.values[dim]) keys.add(v);
    const raw = [...keys].map((key) => {
      const ls = listings.filter((x) => x.values[dim].includes(key));
      const ds = dealItems.filter((x) => x.values[dim].includes(key));
      const bs = bValues.filter((x) => x.values[dim].includes(key));
      const weeks = ls.reduce((a, x) => a + (x.weeks ?? 0), 0);
      const days = ds.map((x) => x.days).filter((x): x is number => x != null);
      const m2 = ds.map((x) => x.eur_m2).filter((x): x is number => x != null);
      const mg = ds.map((x) => x.margin_pct).filter((x): x is number => x != null);
      const contacts = ls.reduce((a, x) => a + x.contacts, 0);
      return {
        key, label: labelOf(dim, key),
        buyers: bs.length,
        listings_now: ls.filter((x) => x.now).length,
        listings_period: ls.length,
        views_per_week: weeks ? round1(ls.reduce((a, x) => a + x.views, 0) / weeks) : null,
        contacts,
        contacts_per_listing: ls.length ? round1(contacts / ls.length) : null,
        favorites: ls.reduce((a, x) => a + x.favorites, 0),
        showings: ls.reduce((a, x) => a + x.showings, 0),
        offers: ls.reduce((a, x) => a + x.offers, 0),
        deals: ds.length,
        avg_days: days.length ? Math.round(avg(days)!) : null,
        avg_eur_m2: m2.length ? Math.round(avg(m2)!) : null,
        avg_margin_pct: money && mg.length ? round1(avg(mg)) : null,
        score: 0, signal: "vahan_dataa" as DemandSignal, reasons: [] as string[],
      } satisfies DemandRow;
    });
    const max = (f: (r: DemandRow) => number | null) => Math.max(0, ...raw.map((r) => f(r) ?? 0)) || 1;
    const mB = max((r) => r.buyers), mC = max((r) => r.contacts_per_listing), mV = max((r) => r.views_per_week), mD = max((r) => r.deals);
    const minDays = Math.min(...raw.map((r) => r.avg_days ?? Infinity));
    const mGap = max((r) => r.buyers / (r.listings_now + 1));
    for (const r of raw) {
      const speed = r.avg_days != null && Number.isFinite(minDays) ? Math.max(1, minDays) / Math.max(1, r.avg_days) : 0;
      r.score = Math.round(100 * (0.3 * r.buyers / mB + 0.15 * (r.contacts_per_listing ?? 0) / mC + 0.15 * (r.views_per_week ?? 0) / mV
        + 0.15 * r.deals / mD + 0.15 * speed + 0.1 * (r.buyers / (r.listings_now + 1)) / mGap));
      const evidence = r.buyers + r.contacts + r.deals * 3 + r.showings + r.offers * 2;
      r.signal = evidence < 3 ? "vahan_dataa" : r.score >= 60 ? "vahva" : r.score >= 35 ? "hyva" : "heikko";
      if (r.buyers) r.reasons.push(`${r.buyers} ${r.buyers === 1 ? "aktiivinen hakija" : "aktiivista hakijaa"}`);
      if (r.buyers && !r.listings_now) r.reasons.push("ei yhtään kohdetta nyt myynnissä");
      if (r.avg_days != null) r.reasons.push(`myyty keskimäärin ${r.avg_days} päivässä`);
      if (r.contacts_per_listing) r.reasons.push(`${String(r.contacts_per_listing).replace(".", ",")} yhteydenottoa kohdetta kohden`);
      if (r.deals) r.reasons.push(`${r.deals} ${r.deals === 1 ? "kauppa" : "kauppaa"}`);
    }
    dimensions[dim] = raw.sort((a, b) => b.score - a.score || b.buyers - a.buyers || a.label.localeCompare(b.label, "fi"));
  }

  // Ideat: hakijoiden toiveista ja onnistuneista kaupoista muodostetut yhdistelmät
  type Crit = DemandIdea["criteria"];
  const combos = new Map<string, Crit>();
  const addCombo = (cr: Crit) => {
    const n = [cr.type, cr.rooms, cr.area, cr.price].filter(Boolean).length;
    if (n < 2) return;
    combos.set(JSON.stringify(cr), cr);
  };
  const pick = (vals: string[]) => (vals.length ? vals.slice(0, 4) : [null]);
  // Huoneluku yhdistelmässä on hakijan toivoma väli (esim. "2-3"), hinta hakijan budjetin yläraja hintaluokkana.
  const ROOM_BANDS = ["1", "2", "3", "4+"];
  const roomsSet = (key: string | null) => {
    if (!key) return null;
    const [lo, hi] = key.split("-");
    const a = ROOM_BANDS.indexOf(lo), b = ROOM_BANDS.indexOf(hi ?? lo);
    return ROOM_BANDS.slice(a, b + 1);
  };
  const budgetMax = (key: string | null) => (key ? PRICE_BANDS.find((x) => x.key === key)?.max ?? Infinity : Infinity);
  for (const { values: v } of bValues) {
    const rooms = v.rooms.length ? (v.rooms.length > 1 ? `${v.rooms[0]}-${v.rooms[v.rooms.length - 1]}` : v.rooms[0]) : null;
    for (const type of pick(v.type)) for (const area of pick(v.area)) {
      addCombo({ type, area, rooms, price: v.price.length ? v.price[v.price.length - 1] : null });
    }
  }
  for (const d of dealItems) addCombo({ type: d.values.type[0] ?? null, rooms: d.values.rooms[0] ?? null, area: d.values.area[0] ?? null, price: null });
  const accepts = (vals: string[], key: string | null) => key == null || !vals.length || vals.includes(key);
  const has = (vals: string[], key: string | null) => key == null || vals.includes(key);
  const ideasRaw: DemandIdea[] = [...combos.values()].map((cr) => {
    const rs = roomsSet(cr.rooms);
    const bs = bValues.filter((x) => DEMAND_DIMENSIONS.some((d) => x.values[d].length)
      && accepts(x.values.type, cr.type) && accepts(x.values.area, cr.area) && accepts(x.values.price, cr.price)
      && (!rs || !x.values.rooms.length || x.values.rooms.some((r) => rs.includes(r))));
    const maxPrice = budgetMax(cr.price);
    const fit = (x: { values: Item["values"]; price?: number | null }) => has(x.values.type, cr.type) && has(x.values.area, cr.area)
      && (!rs || x.values.rooms.some((r) => rs.includes(r))) && (cr.price == null || (x.price != null && x.price <= maxPrice));
    const ls = listings.filter(fit);
    const ds = dealItems.filter(fit);
    const days = ds.map((x) => x.days).filter((x): x is number => x != null);
    const m2 = ds.map((x) => x.eur_m2).filter((x): x is number => x != null);
    const avgDays = days.length ? Math.round(avg(days)!) : null;
    const nowCount = ls.filter((x) => x.now).length;
    const contacts = ls.reduce((a, x) => a + x.contacts, 0);
    const reasons: string[] = [];
    if (bs.length) reasons.push(`${bs.length} ${bs.length === 1 ? "hakija etsii" : "hakijaa etsii"} tällaista`);
    if (bs.length && !nowCount) reasons.push("meillä ei ole nyt yhtään vastaavaa myynnissä");
    else if (nowCount) reasons.push(`${nowCount} vastaavaa nyt myynnissä tai tulossa`);
    if (ds.length) reasons.push(`${ds.length} ${ds.length === 1 ? "vastaava kauppa" : "vastaavaa kauppaa"}${avgDays != null ? `, myyntiaika keskimäärin ${avgDays} pv` : ""}`);
    if (contacts) reasons.push(`${contacts} yhteydenottoa vastaaviin kohteisiin`);
    const raw = bs.length * 3 + ds.length * 2 + Math.min(5, contacts / 3) + (bs.length && !nowCount ? 2 : 0) - nowCount * 0.5
      + (avgDays != null ? Math.max(0, (settings.warn_days - avgDays) / settings.warn_days) * 2 : 0);
    const roomsLabel = !cr.rooms ? null : cr.rooms.endsWith("-4+") ? `vähintään ${cr.rooms.split("-")[0]} h` : cr.rooms.includes("-") ? `${cr.rooms.replace("-", "–")} h` : roomBandLabel(cr.rooms);
    const priceLabel = !cr.price ? null : Number.isFinite(maxPrice) ? `enintään ${Math.round(maxPrice / 1000)} t€` : priceBandLabel(cr.price);
    const parts = [cr.type ? typeLabel(cr.type) : null, roomsLabel, cr.area, priceLabel].filter(Boolean);
    return {
      title: parts.join(", "), criteria: cr, buyers: bs.length, buyer_ids: bs.map((x) => x.b.contact_id).slice(0, 50),
      listings_now: nowCount, deals: ds.length, avg_days: avgDays, avg_eur_m2: m2.length ? Math.round(avg(m2)!) : null,
      score: raw, reasons,
    };
  }).filter((i) => i.buyers > 0 || i.deals > 0);
  const maxRaw = Math.max(1, ...ideasRaw.map((i) => i.score));
  // Sama hakijajoukko tuottaa monta päällekkäistä yhdistelmää: näytetään tarkin (eniten rajauksia) kustakin
  const ideas: DemandIdea[] = [];
  const specificity = (i: DemandIdea) => [i.criteria.type, i.criteria.rooms, i.criteria.area, i.criteria.price].filter(Boolean).length;
  for (const i of ideasRaw.sort((a, b) => b.score - a.score || specificity(b) - specificity(a))) {
    // Sama hakijajoukko ilman eroa kaupoissa tai tarjonnassa = sama idea toisella alueella tai talotyypillä
    const dup = ideas.find((x) => x.buyers === i.buyers && x.deals === i.deals && x.listings_now === i.listings_now && x.buyer_ids.join() === i.buyer_ids.join());
    if (dup) continue;
    ideas.push({ ...i, score: Math.round((i.score / maxRaw) * 100) });
    if (ideas.length >= 6) break;
  }

  const unmet = dimensions.area.filter((r) => r.buyers > 0 && r.listings_now === 0).map((r) => ({ area: r.label, buyers: r.buyers })).slice(0, 12);
  const totals = {
    buyers: buyers.length, buyers_flexible: flexible, listings: listings.length,
    contacts: listings.reduce((a, x) => a + x.contacts, 0), deals: dealItems.length, views: listings.reduce((a, x) => a + x.views, 0),
  };
  const evidence = totals.buyers + totals.deals * 3 + totals.contacts;
  const out: DemandReport = {
    can_see_money: money, months, totals,
    confidence: evidence < 15 ? "vahainen" : evidence < 60 ? "kohtalainen" : "hyva",
    ideas, dimensions, unmet,
  };
  return c.json(out);
});

// ---------------------------------------------------------------------------
// Ostokohteen arviointi: kuka ostaisi, kuinka nopeasti ja millä katteella
// ---------------------------------------------------------------------------

profit.post("/evaluate", async (c) => {
  const db = c.env.DB;
  const settings = await loadSettings(db);
  const money = canSeeMoney(c.get("user"), settings);
  const body = await c.req.json<EvaluateInput>();
  const num = (v: unknown) => { if (v == null || v === "") return null; const n = Number(String(v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) && n >= 0 ? n : null; };
  const input = {
    property_type: normType(body.property_type ?? null),
    room_count: num(body.room_count),
    area: normArea(body.area ?? null),
    size_m2: num(body.size_m2),
    purchase_price: num(body.purchase_price),
    renovation: num(body.renovation) ?? 0,
    expected_price: num(body.expected_price),
    monthly_fee: num(body.monthly_fee),
  };
  const [buyers, { rows, deals, props }] = await Promise.all([loadBuyers(db), compute(db, settings, money)]);
  const rowOf = new Map(rows.map((r) => [r.id, r]));

  // Vertailukaupat: sama tyyppi ja huoneluku, alue jos annettu (löysennetään, jos ei löydy)
  const rb = roomBand(input.room_count);
  const dealView = deals.map((d) => {
    const p = d.property_id ? props.find((x) => x.id === d.property_id) : undefined;
    const vals = itemValues({ city: d.city ?? p?.city ?? null, district: d.district ?? p?.district ?? null, property_type: d.property_type ?? p?.property_type ?? null, room_count: d.room_count ?? p?.room_count ?? null, rooms: p?.rooms ?? null, price: d.debt_free_price ?? d.price });
    return { d, p, vals, days: d.property_id ? rowOf.get(d.property_id)?.time.days_on_market ?? null : null };
  });
  const filt = (useArea: boolean, useRooms: boolean) => dealView.filter((x) =>
    (!input.property_type || x.vals.type.includes(input.property_type)) && (!useRooms || !rb || x.vals.rooms.includes(rb))
    && (!useArea || !input.area || x.vals.area.includes(input.area)));
  let comps = filt(true, true);
  // Hinta-arvio vain saman alueen kaupoista; myyntiaikaan kelpaavat myös muiden alueiden vastaavat
  const sameArea = !input.area || comps.length > 0;
  const priceComps = comps;
  if (comps.length < 2) comps = [...comps, ...filt(false, true).filter((x) => !comps.includes(x))];
  if (comps.length < 2) comps = [...comps, ...filt(false, false).filter((x) => !comps.includes(x))];
  const compDays = comps.map((x) => x.days).filter((x): x is number => x != null);
  const allDays = rows.filter((r) => ["varattu", "myyty"].includes(r.status) && r.time.days_on_market != null).map((r) => r.time.days_on_market!);
  const m2s = (sameArea ? priceComps : []).map((x) => { const pr = x.d.debt_free_price ?? x.d.price; const s = x.d.size_m2 ?? x.p?.size_m2; return pr && s ? pr / s : null; }).filter((x): x is number => x != null);
  const eur_m2 = m2s.length ? Math.round(avg(m2s)!) : null;
  const days = compDays.length ? Math.round(avg(compDays)!) : allDays.length ? Math.round(avg(allDays)!) : settings.warn_days;
  const days_source: EvaluateResult["estimate"]["days_source"] = compDays.length ? "vertailukohteet" : allDays.length ? "kaikki_kaupat" : "asetus";
  const price_from_comps = eur_m2 && input.size_m2 ? Math.round((eur_m2 * input.size_m2) / 1000) * 1000 : null;

  // Sopivat hakijat
  const hypo: MatchProperty = {
    id: 0, title: "", city: input.area, district: input.area, postal_code: null, address: null, property_type: input.property_type,
    room_count: input.room_count != null ? String(input.room_count) : null, rooms: null, size_m2: input.size_m2,
    price: input.expected_price ?? price_from_comps ?? input.purchase_price, sale_price: null,
  };
  const matched = buyers.map((b) => ({ b, m: matchProperty(b.profile, hypo) }))
    .filter((x) => x.m.score >= MATCH_THRESHOLD && (x.b.profile.areas.length || x.b.profile.property_types.length || x.b.profile.price_max != null || x.b.profile.rooms_min != null))
    .sort((a, b) => b.m.score - a.m.score);

  const salePrice = input.expected_price ?? price_from_comps;
  const start = todayFi();
  const end = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const pr = input.purchase_price ? computeProfit({
    purchase_price: input.purchase_price,
    transfer_tax: suggestTransferTax(input.property_type, input.purchase_price),
    costs_total: input.renovation, marketing_spend: 0,
    maintenance_fee: input.monthly_fee, financing_fee: null, monthly_extra: null, monthly_income: null,
    interest_pct: settings.interest_pct, holding_start: start, holding_end: end,
    sale_price: salePrice, sale_price_source: input.expected_price ? "tavoite" : price_from_comps ? "pyynti" : null,
    sold: true, days_left_to_target: null,
  }) : null;

  let verdict: EvaluateResult["verdict"];
  const n = matched.length;
  if (pr && pr.margin == null) verdict = { level: "harkitse", text: `${n ? `${n} ${n === 1 ? "hakija sopii" : "hakijaa sopii"} tähän. ` : ""}Alueelta ei ole vielä kauppoja hinta-arvioon, joten kirjoita arvioitu myyntihinta, niin näet katteen.` };
  else if (pr?.margin != null && pr.margin < 0) verdict = { level: "heikko", text: `Arvion mukaan kohde tekisi tappiota ${Math.abs(pr.margin).toLocaleString("fi-FI")} €. Neuvottele hankintahinta alemmas tai tarkista myyntihinta.` };
  else if (pr?.margin_pct != null && pr.margin_pct >= 8 && n > 0) verdict = { level: "hyva", text: `Hyvä ostokohde: kate noin ${pr.margin_pct.toLocaleString("fi-FI")} % ja ${n} ${n === 1 ? "hakija" : "hakijaa"} etsii tällaista. Soita ${n === 1 ? "hänelle" : "heille"} jo ennen kauppaa.` };
  else if (!pr && n >= 2) verdict = { level: "hyva", text: `${n} hakijaa etsii tällaista. Lisää hankintahinta, niin näet katteen.` };
  else if (n === 0 && !comps.length) verdict = { level: "harkitse", text: "CRM:ssä ei ole vielä hakijoita eikä kauppoja tällaisesta kohteesta. Kysyntä on arvioitava muualta." };
  else verdict = { level: "harkitse", text: pr?.margin_pct != null ? `Kate noin ${pr.margin_pct.toLocaleString("fi-FI")} %${n ? `, ${n} ${n === 1 ? "hakija" : "hakijaa"}` : ", ei vielä hakijoita"}. Harkitse hintaa ja myyntiaikaa.` : `${n} ${n === 1 ? "hakija" : "hakijaa"} sopii. Lisää hankintahinta, niin näet katteen.` };

  const out: EvaluateResult = {
    can_see_money: money,
    buyers: matched.slice(0, 25).map((x) => ({ contact_id: x.b.contact_id, name: x.b.name, score: x.m.score, reasons: x.m.reasons })),
    buyers_total: n,
    comparables: comps.slice(0, 8).map((x) => ({
      id: x.d.property_id, title: x.d.title ?? x.p?.title ?? x.d.address ?? "Kauppa", closing_date: x.d.closing_date,
      price: x.d.debt_free_price ?? x.d.price, size_m2: x.d.size_m2 ?? x.p?.size_m2 ?? null, days: x.days,
    })),
    estimate: { days, days_source, eur_m2, price_from_comps, profit: pr },
    verdict,
  };
  return c.json(out);
});

