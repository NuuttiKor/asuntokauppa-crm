// Oma salkku: asiakkaan (sijoittajan) oma näkymä asuntokauppa.comissa. Palvelin: worker/portal.ts.
//
// Mitä asiakkaalle näytetään: hänen omat toteutuneet kauppansa (kohde, kauppapäivä, kauppahinta ja velaton
// hinta), hänen itse antamansa vuokra- ja vastiketiedot, niistä laskettu bruttotuotto, hänen hakutoiveensa
// (sijoitussuunnitelma) ja niihin sopivat myynnissä olevat kohteet.
// Mitä EI näytetä: yrityksen hankintahinnat ja kulut (property_finance), kaupan ja henkilön muistiinpanot,
// pyyntihinnat, lämpöpisteet, liidit, muiden ostajien tiedot.

export const PORTAL_STATUSES = ["kutsuttu", "aktiivinen", "suljettu"] as const;
export type PortalStatus = (typeof PORTAL_STATUSES)[number];
export const PORTAL_STATUS_LABELS: Record<PortalStatus, string> = {
  kutsuttu: "Kutsuttu, ei vielä kirjautunut",
  aktiivinen: "Käytössä",
  suljettu: "Pääsy suljettu",
};

export const HOLDING_PLANS = ["pidan", "myyn", "en_tieda"] as const;
export type HoldingPlan = (typeof HOLDING_PLANS)[number];
export const HOLDING_PLAN_LABELS: Record<HoldingPlan, string> = {
  pidan: "Pidän sijoituksena",
  myyn: "Harkitsen myyntiä",
  en_tieda: "En osaa sanoa",
};

/** Kirjautumislinkin voimassaolo ja istunnon pituus. */
export const LOGIN_TOKEN_MINUTES = 30;
export const SESSION_DAYS = 30;
/** Kirjautumislinkkejä enintään näin monta tunnissa samalle henkilölle. */
export const LOGIN_REQUESTS_PER_HOUR = 5;
/** Sopivia kohteita näytetään asiakkaalle enintään näin monta. */
export const PORTAL_MATCH_LIMIT = 6;
/** Raja, jonka ylittävät kohteet näytetään asiakkaalle (sama kuin myyjän näkymässä). */
export const PORTAL_MATCH_THRESHOLD = 60;

export interface PortalHolding {
  deal_id: number;
  property_id: number | null;
  title: string;
  address: string | null;
  city: string | null;
  property_type: string | null;
  room_count: string | null;
  rooms: string | null;
  size_m2: number | null;
  closing_date: string | null;
  price: number | null;           // kauppahinta, jonka asiakas maksoi
  debt_free_price: number | null; // velaton hinta
  image_url: string | null;
  site_url: string | null;
  // Asiakkaan omat tiedot
  rented: number | null;
  rent_eur: number | null;
  charge_eur: number | null;
  plan: HoldingPlan | null;
  updated_at: string | null;
  gross_yield_pct: number | null;
  net_yield_pct: number | null;
}

export interface PortalSummary {
  count: number;
  first_purchase: string | null;
  total_debt_free: number;
  rent_total: number;
  rent_known: number;
  gross_yield_pct: number | null;
}

export interface PortalProfile {
  areas: string[];
  property_types: string[];
  rooms_min: number | null;
  rooms_max: number | null;
  price_min: number | null;
  price_max: number | null;
  timeline: string | null;
  financing: string | null;
  wishes: string | null;
  updated_at: string | null;
}

export interface PortalMatch {
  property_id: number;
  title: string;
  city: string | null;
  property_type: string | null;
  room_count: string | null;
  rooms: string | null;
  size_m2: number | null;
  price: number | null;
  rent: number | null;
  image_url: string | null;
  site_url: string | null;
  reason: string;
  score: number;
  asked: boolean;
}

export interface PortalContactPerson { name: string; email: string | null }

/** /api/ingest/portal/me: kaikki, mitä sivuston Oma salkku -sivu tarvitsee. */
export interface PortalData {
  first_name: string | null;
  name: string | null;
  email: string | null;
  holdings: PortalHolding[];
  summary: PortalSummary;
  profile: PortalProfile | null;
  matches: PortalMatch[];
  contact_person: PortalContactPerson | null;
  labels: { plans: Record<HoldingPlan, string> };
}

/** Myyjän näkymä henkilön sivulla. */
export interface PortalContactInfo {
  status: PortalStatus | null;
  invited_at: string | null;
  invited_by: number | null;
  first_login_at: string | null;
  last_login_at: string | null;
  last_seen_at: string | null;
  login_count: number;
  has_email: boolean;
  deals: number;
  holdings: PortalHolding[];
  summary: PortalSummary;
  portal_url: string | null;
}

export interface PortalOverviewRow {
  contact_id: number;
  name: string | null;
  email: string | null;
  status: PortalStatus;
  invited_at: string;
  last_login_at: string | null;
  last_seen_at: string | null;
  login_count: number;
  deals: number;
  filled: number;
  asks_30d: number;
}

// ---------------------------------------------------------------------------
// Laskenta
// ---------------------------------------------------------------------------

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Bruttotuotto % = vuokra × 12 / velaton hinta. Nettotuotto vähentää vastikkeen. */
export function holdingYield(h: { rent_eur: number | null; charge_eur: number | null; debt_free_price: number | null; price: number | null; rented: number | null }): { gross: number | null; net: number | null } {
  const base = h.debt_free_price ?? h.price;
  if (!base || base <= 0 || h.rent_eur == null || h.rent_eur <= 0 || h.rented === 0) return { gross: null, net: null };
  const gross = round1((h.rent_eur * 12 * 100) / base);
  const net = h.charge_eur != null ? round1(((h.rent_eur - h.charge_eur) * 12 * 100) / base) : null;
  return { gross, net };
}

export function portfolioSummary(holdings: Pick<PortalHolding, "closing_date" | "debt_free_price" | "price" | "rent_eur" | "rented">[]): PortalSummary {
  let total = 0;
  let rentTotal = 0;
  let rentKnown = 0;
  let rentedBase = 0;
  let first: string | null = null;
  for (const h of holdings) {
    const base = h.debt_free_price ?? h.price ?? 0;
    total += base;
    if (h.closing_date && (!first || h.closing_date < first)) first = h.closing_date;
    if (h.rent_eur != null && h.rent_eur > 0 && h.rented !== 0) {
      rentTotal += h.rent_eur;
      rentKnown++;
      rentedBase += base;
    }
  }
  return {
    count: holdings.length,
    first_purchase: first,
    total_debt_free: total,
    rent_total: Math.round(rentTotal),
    rent_known: rentKnown,
    gross_yield_pct: rentedBase > 0 ? round1((rentTotal * 12 * 100) / rentedBase) : null,
  };
}

/** Euromäärä asiakkaan syötteestä: "690", "690,50", "1 190 €". Tyhjä = null. Virhe = undefined. */
export function parseEur(v: unknown, max = 100_000): number | null | undefined {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v * 100) / 100 : undefined;
  const s = String(v).replace(/[€\s ]/g, "").replace(",", ".");
  if (!s) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
  const n = Number(s);
  return n <= max ? n : undefined;
}

/** Etunimi tervehdykseen. */
export function firstName(name: string | null | undefined): string | null {
  const s = (name ?? "").trim();
  if (!s) return null;
  // "Virtanen, Matti" -> Matti
  if (s.includes(",")) return s.split(",")[1].trim().split(/\s+/)[0] || null;
  return s.split(/\s+/)[0];
}

/** Lyhyt syy asiakkaalle, miksi kohde on hänelle (ei pisteitä eikä sisäisiä sanoja). */
export function matchReason(reasons: string[], sameBuilding: boolean, sameCity: boolean): string {
  if (sameBuilding) return "Samassa talossa kuin asuntosi";
  const area = reasons.find((r) => r.startsWith("Alue: "));
  const price = reasons.some((r) => r.includes("sopii budjettiin"));
  if (area && price) return `${area.slice(6)} · hintahaarukassasi`;
  if (area) return `Toivomallasi alueella: ${area.slice(6)}`;
  if (price) return "Hintahaarukassasi";
  if (sameCity) return "Samalla paikkakunnalla kuin asuntosi";
  return "Sopii sijoitussuunnitelmaasi";
}
