import type { SiteEvent } from "./siteHistory";
// Kohteen kannattavuus, myyntiaika ja kysyntä. Yhteiset tyypit ja laskenta (worker/profit.ts ja src/views/profit/).
// Yritys myy omia asuntojaan, joten kate = myyntihinta − hankinta − kulut − pitokulut. Palkkioita ei ole.

export const COST_CATEGORIES = ["remontti", "siivous", "stailaus", "kuvaus", "markkinointi", "korjaus", "muu"] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];
export const COST_CATEGORY_LABELS: Record<CostCategory, string> = {
  remontti: "Remontti",
  siivous: "Siivous",
  stailaus: "Stailaus",
  kuvaus: "Kuvaus",
  markkinointi: "Markkinointi (muu kuin mainokset)",
  korjaus: "Korjaus / huolto",
  muu: "Muu",
};

/** Keskimääräinen kuukauden pituus päivinä. */
export const MONTH_DAYS = 30.44;

export interface ProfitSettings {
  warn_days: number;          // keltainen varoitus, kun myynnissä näin kauan
  alert_days: number;         // punainen varoitus
  interest_pct: number | null; // pääoman hinta %/v, oletus kaikille kohteille
  visibility: "johto" | "kaikki"; // kuka näkee hankintahinnat, kulut ja katteen
}
export const DEFAULT_PROFIT_SETTINGS: ProfitSettings = { warn_days: 60, alert_days: 90, interest_pct: null, visibility: "johto" };

export interface PropertyFinance {
  property_id: number;
  purchase_price: number | null;
  purchase_date: string | null;
  transfer_tax: number | null;
  listed_on: string | null;
  target_price: number | null;
  target_days: number | null;
  monthly_extra: number | null;
  monthly_income: number | null;
  interest_pct: number | null;
  notes: string | null;
  updated_by: number | null;
  updated_at: string | null;
}
export const FINANCE_FIELDS = [
  "purchase_price", "purchase_date", "transfer_tax", "listed_on", "target_price", "target_days",
  "monthly_extra", "monthly_income", "interest_pct", "notes",
] as const;
export const FINANCE_LABELS: Record<(typeof FINANCE_FIELDS)[number], string> = {
  purchase_price: "hankintahinta",
  purchase_date: "ostopäivä",
  transfer_tax: "varainsiirtovero",
  listed_on: "myyntiin tulo",
  target_price: "tavoitehinta",
  target_days: "myyntiaikatavoite",
  monthly_extra: "muut kuukausikulut",
  monthly_income: "vuokratulo",
  interest_pct: "pääoman hinta",
  notes: "muistiinpanot",
};

export interface PropertyCost {
  id: number;
  property_id: number;
  category: CostCategory;
  amount: number;
  cost_date: string | null;
  description: string | null;
  created_by: number | null;
  created_at: string;
}

/** Mistä myyntiin tulon päivä on saatu. "arvio" = kohteen luontipäivä, kannattaa tarkistaa. */
export type ListedSource = "kasin" | "tilamuutos" | "sivuhistoria" | "sivuhistoria_arvio" | "sivusto" | "kauppa" | "arvio";
export const LISTED_SOURCE_LABELS: Record<ListedSource, string> = {
  kasin: "kirjattu käsin",
  tilamuutos: "tilamuutoksesta Markkinoinnissa-tilaan",
  sivuhistoria: "sivuston historiasta",
  sivuhistoria_arvio: "sivuston historiasta, viimeistään tällöin",
  sivusto: "sivustolle tulosta",
  kauppa: "kaupalle kirjatusta myyntiin tulosta",
  arvio: "arvio kohteen lisäyspäivästä, tarkista",
};

export type TimeLevel = "ok" | "warn" | "alert" | "none";

/** Myyntiaika: näkyy kaikille rooleille. */
export interface SaleTime {
  listed_on: string | null;
  listed_source: ListedSource | null;
  sold_on: string | null;          // varattu / myyty / kauppapäivä
  days_on_market: number | null;
  target_days: number;
  alert_days: number;
  level: TimeLevel;
  text: string;                    // valmis lause, esim. "Myynnissä 95 pv, tavoite 60 pv"
}

/** Kannattavuus: vain johdolle (tai kaikille, jos asetus sallii). */
export interface Profit {
  purchase_price: number | null;
  transfer_tax: number;
  costs_total: number;
  marketing_spend: number;
  monthly_cost: number;          // vastikkeet + muut − vuokratulo
  interest_monthly: number;      // pääoman hinta kuukaudessa
  holding_start: string | null;  // ostopäivä tai myyntiin tulo
  holding_days: number;
  holding_cost: number;          // kertyneet pitokulut (vastikkeet + korko)
  daily_cost: number;            // mitä yksi lisäpäivä maksaa
  sale_price: number | null;     // toteutunut, sovittu, tavoite tai pyyntihinta
  sale_price_source: "kauppa" | "tavoite" | "pyynti" | null;
  total_cost: number | null;     // kaikki yhteensä (= kannattavuusraja, jos ei vielä myyty)
  margin: number | null;
  margin_pct: number | null;     // katteen osuus kokonaiskustannuksesta
  break_even: number | null;     // pienin myyntihinta, jolla kohde ei tee tappiota tänään
  margin_at_target: number | null; // ennuste: kate, jos myydään tavoiteajassa
  complete: boolean;             // hankintahinta kirjattu
}

export interface ProfitRow {
  id: number;
  title: string;
  city: string | null;
  district: string | null;
  status: string;
  owner_id: number | null;
  price: number | null;
  property_type: string | null;
  room_count: string | null;
  rooms: string | null;
  size_m2: number | null;
  time: SaleTime;
  profit: Profit | null;           // null, jos käyttäjä ei saa nähdä
}

export interface ProfitList {
  can_see_money: boolean;
  can_edit_settings: boolean;
  settings: ProfitSettings;
  rows: ProfitRow[];
  summary: {
    on_market: number;
    avg_days_on_market: number | null;   // myynnissä olevat
    avg_days_to_sell: number | null;     // myydyt 12 kk
    warn: number;
    alert: number;
    monthly_burn: number | null;         // myynnissä olevien pitokulut / kk
    sold_margin_12m: number | null;
    sold_count_12m: number;
    capital_tied: number | null;         // myymättömiin sidottu hankintahinta + kulut
  };
}

export interface PropertyProfitDetail {
  can_see_money: boolean;
  settings: ProfitSettings;
  row: ProfitRow;
  finance: PropertyFinance | null;
  costs: (PropertyCost & { created_by_name: string | null })[];
  monthly_fees: { maintenance_fee: number | null; financing_fee: number | null };
  suggested_transfer_tax: number | null;
  comparables: { count: number; avg_days: number | null };
  /** Julkaisu- ja tilahistoria sivustolta (lisäosa 4.48.0), vanhin ensin. */
  site_events: SiteEvent[];
}

// ---------------------------------------------------------------------------
// Laskenta
// ---------------------------------------------------------------------------

const DAY = 86400000;
export const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(b.slice(0, 10) + "T12:00:00Z") - Date.parse(a.slice(0, 10) + "T12:00:00Z")) / DAY);

/** Varainsiirtovero-ehdotus: asunto-osake 1,5 %, kiinteistö (omakotitalo, tontti) 3 %. */
export function suggestTransferTax(propertyType: string | null, purchasePrice: number | null): number | null {
  if (!purchasePrice) return null;
  const t = (propertyType ?? "").toLowerCase();
  const estate = /omakoti|erillis|tontti|kiinteist|mökki|huvila/.test(t);
  return Math.round(purchasePrice * (estate ? 0.03 : 0.015));
}

export function timeLevel(days: number | null, target: number, alert: number): TimeLevel {
  if (days == null) return "none";
  if (days >= alert) return "alert";
  if (days >= target) return "warn";
  return "ok";
}

export interface ProfitInput {
  purchase_price: number | null;
  transfer_tax: number | null;
  costs_total: number;
  marketing_spend: number;
  maintenance_fee: number | null;
  financing_fee: number | null;
  monthly_extra: number | null;
  monthly_income: number | null;
  interest_pct: number | null;
  holding_start: string | null;
  holding_end: string;               // myyntipäivä tai tänään
  sale_price: number | null;
  sale_price_source: Profit["sale_price_source"];
  sold: boolean;
  days_left_to_target: number | null; // kuinka monta päivää tavoiteaikaan (ennuste)
}

export function computeProfit(i: ProfitInput): Profit {
  const monthly_cost = (i.maintenance_fee ?? 0) + (i.financing_fee ?? 0) + (i.monthly_extra ?? 0) - (i.monthly_income ?? 0);
  const interest_monthly = i.purchase_price && i.interest_pct ? (i.purchase_price * i.interest_pct) / 100 / 12 : 0;
  const holding_days = i.holding_start ? Math.max(0, daysBetween(i.holding_start, i.holding_end)) : 0;
  const daily_cost = (monthly_cost + interest_monthly) / MONTH_DAYS;
  const holding_cost = Math.round(daily_cost * holding_days);
  const transfer_tax = i.transfer_tax ?? 0;
  const complete = !!i.purchase_price;
  const total_cost = complete ? Math.round(i.purchase_price! + transfer_tax + i.costs_total + i.marketing_spend + holding_cost) : null;
  const margin = total_cost != null && i.sale_price != null ? i.sale_price - total_cost : null;
  const margin_pct = margin != null && total_cost ? (margin / total_cost) * 100 : null;
  const margin_at_target = !i.sold && margin != null && i.days_left_to_target != null
    ? Math.round(margin - daily_cost * Math.max(0, i.days_left_to_target))
    : null;
  return {
    purchase_price: i.purchase_price,
    transfer_tax,
    costs_total: Math.round(i.costs_total),
    marketing_spend: Math.round(i.marketing_spend),
    monthly_cost: Math.round(monthly_cost),
    interest_monthly: Math.round(interest_monthly),
    holding_start: i.holding_start,
    holding_days,
    holding_cost,
    daily_cost: Math.round(daily_cost * 10) / 10,
    sale_price: i.sale_price,
    sale_price_source: i.sale_price_source,
    total_cost,
    margin: margin != null ? Math.round(margin) : null,
    margin_pct: margin_pct != null ? Math.round(margin_pct * 10) / 10 : null,
    break_even: total_cost,
    margin_at_target,
    complete,
  };
}

// ---------------------------------------------------------------------------
// Kysyntä
// ---------------------------------------------------------------------------

export const DEMAND_DIMENSIONS = ["area", "type", "rooms", "price"] as const;
export type DemandDimension = (typeof DEMAND_DIMENSIONS)[number];
export const DEMAND_DIMENSION_LABELS: Record<DemandDimension, string> = {
  area: "Alue",
  type: "Talotyyppi",
  rooms: "Huoneluku",
  price: "Hintaluokka",
};

export const PRICE_BANDS = [
  { key: "0-100", label: "alle 100 000 €", min: 0, max: 100000 },
  { key: "100-150", label: "100–150 t€", min: 100000, max: 150000 },
  { key: "150-200", label: "150–200 t€", min: 150000, max: 200000 },
  { key: "200-300", label: "200–300 t€", min: 200000, max: 300000 },
  { key: "300-", label: "yli 300 t€", min: 300000, max: Infinity },
] as const;

export function priceBand(price: number | null | undefined): string | null {
  if (price == null || !(price > 0)) return null;
  return PRICE_BANDS.find((b) => price >= b.min && price < b.max)?.key ?? null;
}
export const priceBandLabel = (key: string) => PRICE_BANDS.find((b) => b.key === key)?.label ?? key;

export function roomBand(rooms: number | null | undefined): string | null {
  if (rooms == null || !(rooms > 0)) return null;
  return rooms >= 4 ? "4+" : String(Math.floor(rooms));
}
export const roomBandLabel = (key: string) => (key === "4+" ? "4 h tai enemmän" : key === "1" ? "Yksiö" : `${key} h`);

const TYPE_ALIASES: [RegExp, string][] = [
  [/kerros|kt\b|ker\b/, "kerrostalo"],
  [/rivi|rt\b/, "rivitalo"],
  [/pari|pt\b/, "paritalo"],
  [/omakoti|okt\b/, "omakotitalo"],
  [/erillis/, "erillistalo"],
  [/mökki|huvila|loma/, "mökki"],
  [/tontti/, "tontti"],
];
export function normType(t: string | null | undefined): string | null {
  const s = (t ?? "").toLowerCase().trim();
  if (!s) return null;
  for (const [re, v] of TYPE_ALIASES) if (re.test(s)) return v;
  return s;
}
export const typeLabel = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function normArea(a: string | null | undefined): string | null {
  const s = (a ?? "").trim().replace(/\s+/g, " ");
  if (!s) return null;
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export type DemandSignal = "vahva" | "hyva" | "heikko" | "vahan_dataa";
export const DEMAND_SIGNAL_LABELS: Record<DemandSignal, string> = {
  vahva: "Vahva kysyntä",
  hyva: "Hyvä kysyntä",
  heikko: "Heikko kysyntä",
  vahan_dataa: "Vähän dataa",
};

export interface DemandRow {
  key: string;
  label: string;
  buyers: number;              // aktiiviset hakutoiveet ja hakuvahdit
  listings_now: number;        // nyt myynnissä tai tulossa
  listings_period: number;     // olleet myynnissä jakson aikana
  views_per_week: number | null; // katselut / kohde / viikko
  contacts: number;            // yhteydenotot (liidit) kohteisiin
  contacts_per_listing: number | null;
  favorites: number;
  showings: number;
  offers: number;
  deals: number;               // toteutuneet ja sovitut kaupat
  avg_days: number | null;     // keskimääräinen myyntiaika
  avg_eur_m2: number | null;
  avg_margin_pct: number | null; // vain johdolle
  score: number;               // 0–100
  signal: DemandSignal;
  reasons: string[];
}

export interface DemandIdea {
  title: string;               // esim. "Kerrostalo, 2 h, Tampere, 100–150 t€"
  criteria: { type: string | null; rooms: string | null; area: string | null; price: string | null };
  buyers: number;
  buyer_ids: number[];
  listings_now: number;
  deals: number;
  avg_days: number | null;
  avg_eur_m2: number | null;
  score: number;
  reasons: string[];
}

export interface DemandReport {
  can_see_money: boolean;
  months: number;
  totals: { buyers: number; buyers_flexible: number; listings: number; contacts: number; deals: number; views: number };
  confidence: "vahainen" | "kohtalainen" | "hyva";
  ideas: DemandIdea[];
  dimensions: Record<DemandDimension, DemandRow[]>;
  unmet: { area: string; buyers: number }[]; // alueet, joilla on hakijoita mutta ei kohteita
}

export interface EvaluateInput {
  property_type?: string | null;
  room_count?: number | null;
  area?: string | null;
  size_m2?: number | null;
  purchase_price?: number | null;
  renovation?: number | null;
  expected_price?: number | null;
  monthly_fee?: number | null;
}

export interface EvaluateResult {
  can_see_money: boolean;
  buyers: { contact_id: number; name: string | null; score: number; reasons: string[] }[];
  buyers_total: number;
  comparables: { id: number | null; title: string; closing_date: string | null; price: number | null; size_m2: number | null; days: number | null }[];
  estimate: {
    days: number;
    days_source: "vertailukohteet" | "kaikki_kaupat" | "asetus";
    eur_m2: number | null;
    price_from_comps: number | null;
    profit: Profit | null;
  };
  verdict: { level: "hyva" | "harkitse" | "heikko"; text: string };
}
