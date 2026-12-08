// Hakuvahti ja suosikit: asuntokauppa.comin kävijä tilaa uudet hakuaan vastaavat kohteet sähköpostiin
// ja tallentaa kohteita suosikeiksi. Tiedot tulevat WordPress-lisäosan kautta (POST /api/ingest/alerts/*)
// ja näkyvät henkilön kortilla, kohteen sivulla ja Myynti › Hakuvahdit -välilehdellä.

export const ALERT_STATUSES = ["vahvistamatta", "voimassa", "tauolla", "peruttu"] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];
export const ALERT_STATUS_LABELS: Record<AlertStatus, string> = {
  vahvistamatta: "Odottaa vahvistusta",
  voimassa: "Voimassa",
  tauolla: "Tauolla",
  peruttu: "Peruttu",
};

export const ALERT_FREQUENCIES = ["heti", "viikko"] as const;
export type AlertFrequency = (typeof ALERT_FREQUENCIES)[number];
export const ALERT_FREQUENCY_LABELS: Record<AlertFrequency, string> = {
  heti: "Heti kun uusi kohde tulee",
  viikko: "Kerran viikossa",
};

/** Hakuehdot. Sama merkitys kuin ostajan hakutoiveilla (buyer_profiles), jotta ne voidaan kopioida sinne. */
export interface AlertCriteria {
  areas: string[];
  property_types: string[];
  rooms_min: number | null;
  rooms_max: number | null;
  size_min: number | null;
  price_max: number | null;
}

export interface SavedSearch extends AlertCriteria {
  id: number;
  contact_id: number;
  status: AlertStatus;
  frequency: AlertFrequency;
  newsletter: number;
  source: string;
  page_url: string | null;
  created_at: string;
  confirmed_at: string | null;
  cancelled_at: string | null;
  last_sent_at: string | null;
  created_by: number | null;
  sent_count: number;
  click_count: number;
}

export interface FavoriteRow {
  property_id: number;
  title: string;
  status: string;
  image_url: string | null;
  price: number | null;
  created_at: string;
}

export interface ContactAlerts {
  alerts: SavedSearch[];
  favorites: FavoriteRow[];
}

export interface PropertyPerson {
  contact_id: number;
  name: string | null;
  email: string | null;
  phone: string | null;
  at: string;
  lead_id: number | null;
}

export interface PropertyAlerts {
  favorites_total: number;
  favoriters: PropertyPerson[];
  sent: number;
  clicked: PropertyPerson[];
  matching: number;
  matching_people: PropertyPerson[];
}

export interface AlertsOverview {
  counts: Record<AlertStatus, number>;
  sent_30d: number;
  clicks_30d: number;
  favorites_30d: number;
  alerts: (SavedSearch & { name: string | null; email: string | null })[];
  top_favorites: { property_id: number; title: string; count: number }[];
}

/** Kohde, jota verrataan hakuehtoihin. */
export interface AlertProperty {
  city: string | null;
  district: string | null;
  postal_code: string | null;
  address: string | null;
  title: string;
  property_type: string | null;
  room_count: string | null;
  rooms: string | null;
  size_m2: number | null;
  price: number | null;
  sale_price: number | null;
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

function roomsOf(p: Pick<AlertProperty, "room_count" | "rooms">): number | null {
  const n = Number(String(p.room_count ?? "").replace(",", "."));
  if (p.room_count && Number.isFinite(n) && n > 0) return Math.floor(n);
  const m = /(\d+)\s*h/i.exec(p.rooms ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * Sopiiko kohde hakuvahtiin. Tiukempi kuin myyjän "sopivat ostajat" -pisteytys, koska kävijä valitsi
 * ehdot itse: jokaisen asetetun ehdon pitää täyttyä. Puuttuva tieto kohteelta ei estä (esim. ei pinta-alaa).
 */
export function matchesAlert(c: AlertCriteria, p: AlertProperty): boolean {
  if (c.areas.length) {
    const hay = norm([p.city, p.district, p.postal_code, p.address, p.title].filter(Boolean).join(" "));
    if (!c.areas.some((a) => a.trim() && hay.includes(norm(a)))) return false;
  }
  if (c.property_types.length && p.property_type) {
    const t = norm(p.property_type);
    if (!c.property_types.some((x) => t.includes(norm(x)) || norm(x).includes(t))) return false;
  }
  const price = p.price ?? p.sale_price;
  if (c.price_max != null && price != null && price > c.price_max * 1.05) return false;
  const rooms = roomsOf(p);
  if (rooms != null) {
    if (c.rooms_min != null && rooms < c.rooms_min) return false;
    if (c.rooms_max != null && rooms > c.rooms_max) return false;
  }
  if (c.size_min != null && p.size_m2 != null && p.size_m2 < c.size_min * 0.95) return false;
  return true;
}

const fmtEur = (n: number) => `${Math.round(n).toLocaleString("fi-FI").replace(/\s/g, " ")} €`;

/** Lyhyt kuvaus ehdoista, esim. ["Tampere", "Kerrostalo", "2–3 h", "väh. 45 m²", "enint. 250 000 €"]. */
export function criteriaSummary(c: AlertCriteria): string[] {
  const rooms = c.rooms_min != null && c.rooms_max != null
    ? (c.rooms_min === c.rooms_max ? `${c.rooms_min} h` : `${c.rooms_min}–${c.rooms_max} h`)
    : c.rooms_min != null ? `väh. ${c.rooms_min} h` : c.rooms_max != null ? `enint. ${c.rooms_max} h` : null;
  return [
    c.areas.length ? c.areas.join(", ") : null,
    c.property_types.length ? c.property_types.join(", ") : null,
    rooms,
    c.size_min != null ? `väh. ${c.size_min.toLocaleString("fi-FI")} m²` : null,
    c.price_max != null ? `enint. ${fmtEur(c.price_max)}` : null,
  ].filter((x): x is string => !!x);
}

/** Puhdistaa sivustolta tulleet ehdot. */
export function cleanCriteria(raw: unknown): AlertCriteria {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : [])
    .map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 10);
  const num = (v: unknown, max: number) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(String(v).replace(/\s/g, "").replace(",", "."));
    return Number.isFinite(n) && n > 0 && n <= max ? n : null;
  };
  let rmin = num(o.rooms_min, 20);
  let rmax = num(o.rooms_max, 20);
  if (rmin != null) rmin = Math.round(rmin);
  if (rmax != null) rmax = Math.round(rmax);
  if (rmin != null && rmax != null && rmax < rmin) [rmin, rmax] = [rmax, rmin];
  const price = num(o.price_max, 100_000_000);
  return {
    areas: [...new Set(list(o.areas))],
    property_types: [...new Set(list(o.property_types))],
    rooms_min: rmin,
    rooms_max: rmax,
    size_min: num(o.size_min, 100_000),
    price_max: price == null ? null : Math.round(price),
  };
}

export const criteriaKey = (c: AlertCriteria) => JSON.stringify({
  ...c,
  areas: c.areas.map(norm).sort(),
  property_types: c.property_types.map(norm).sort(),
});

/** Montako kohdetta yhteen viestiin enintään. */
export const ALERT_MAX_PER_EMAIL = 8;
/** Montako hakuvahtia samalla henkilöllä voi olla voimassa. */
export const ALERT_MAX_PER_CONTACT = 10;
