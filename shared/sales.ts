// Näytöt, tarjoukset, kaupat, ostajien hakutoiveet ja kohteen asiakirjat.
// Yhteinen rajapinnalle (worker/sales.ts, worker/drive.ts) ja käyttöliittymälle (src/views/sales/).

// ---------------------------------------------------------------------------
// Näytöt
// ---------------------------------------------------------------------------

export const SHOWING_KINDS = ["yleisesittely", "yksityisnaytto", "virtuaali"] as const;
export type ShowingKind = (typeof SHOWING_KINDS)[number];
export const SHOWING_KIND_LABELS: Record<ShowingKind, string> = {
  yleisesittely: "Yleisesittely",
  yksityisnaytto: "Yksityisnäyttö",
  virtuaali: "Etänäyttö",
};

export const SHOWING_STATUSES = ["suunniteltu", "pidetty", "peruttu"] as const;
export type ShowingStatus = (typeof SHOWING_STATUSES)[number];
export const SHOWING_STATUS_LABELS: Record<ShowingStatus, string> = {
  suunniteltu: "Tulossa",
  pidetty: "Pidetty",
  peruttu: "Peruttu",
};

export const INTERESTS = ["kuuma", "kiinnostunut", "ehka", "ei", "ei_tiedossa"] as const;
export type Interest = (typeof INTERESTS)[number];
export const INTEREST_LABELS: Record<Interest, string> = {
  kuuma: "Tekee tarjouksen",
  kiinnostunut: "Kiinnostunut",
  ehka: "Ehkä",
  ei: "Ei kiinnostunut",
  ei_tiedossa: "Ei tiedossa",
};

export interface Attendee {
  id: number;
  showing_id: number;
  contact_id: number | null;
  lead_id: number | null;
  name: string | null;
  interest: Interest;
  feedback: string | null;
  price_view: string | null;
  created_by: number | null;
  created_at: string;
  // liitetyt
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  marketing_ok?: number | null;
  lead_stage?: string | null;
}

export interface Showing {
  id: number;
  property_id: number;
  date: string;
  start_time: string | null;
  end_time: string | null;
  kind: ShowingKind;
  status: ShowingStatus;
  host_id: number | null;
  visitor_count: number | null;
  notes: string | null;
  marketing_event_id: number | null;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  property_title?: string;
  attendees: Attendee[];
}

// ---------------------------------------------------------------------------
// Tarjoukset
// ---------------------------------------------------------------------------

export const OFFER_STATUSES = ["jatetty", "vastatarjous", "hyvaksytty", "hylatty", "peruttu", "rauennut"] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];
export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  jatetty: "Jätetty",
  vastatarjous: "Vastatarjous",
  hyvaksytty: "Hyväksytty",
  hylatty: "Hylätty",
  peruttu: "Peruttu",
  rauennut: "Rauennut",
};
export const OPEN_OFFER_STATUSES: OfferStatus[] = ["jatetty", "vastatarjous"];

export interface Offer {
  id: number;
  property_id: number;
  lead_id: number | null;
  contact_id: number | null;
  amount: number;
  offer_date: string;
  valid_until: string | null;
  conditions: string | null;
  status: OfferStatus;
  counter_amount: number | null;
  notes: string | null;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  property_title?: string;
  property_price?: number | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
}

// ---------------------------------------------------------------------------
// Kaupat
// ---------------------------------------------------------------------------

export const DEAL_STATUSES = ["ennuste", "sovittu", "toteutunut", "peruttu"] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];
export const DEAL_STATUS_LABELS: Record<DealStatus, string> = {
  ennuste: "Ennuste",
  sovittu: "Sovittu",
  toteutunut: "Toteutunut",
  peruttu: "Peruttu",
};
export const DEAL_STATUS_HINTS: Record<DealStatus, string> = {
  ennuste: "Arvio tulevasta kaupasta",
  sovittu: "Tarjous hyväksytty, kauppaa ei vielä allekirjoitettu",
  toteutunut: "Kauppakirja allekirjoitettu",
  peruttu: "Kauppa ei toteutunut",
};

export interface Deal {
  id: number;
  property_id: number | null;
  lead_id: number | null;
  buyer_contact_id: number | null;
  offer_id: number | null;
  contract_id: number | null;
  status: DealStatus;
  price: number | null;
  debt_free_price: number | null;
  listing_price: number | null;
  listed_date: string | null;
  closing_date: string | null;
  expected_date: string | null;
  probability: number;
  commission_eur: number | null;
  commission_pct: number | null;
  owner_id: number | null;
  notes: string | null;
  title: string | null;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  district: string | null;
  property_type: string | null;
  room_count: string | null;
  size_m2: number | null;
  source: "crm" | "tuonti";
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  property_title?: string | null;
  property_status?: string | null;
  buyer_name?: string | null;
  contract_title?: string | null;
  contract_status?: string | null;
  days_on_market?: number | null;
  /** Käyttötarkoitus ja omat tägit, esim. "Sijoitusasunnoksi". */
  tags: string[];
  /** Kaupan ostajat (ensimmäinen = buyer_contact_id). */
  buyers: DealBuyer[];
}

export interface DealBuyer {
  id: number;
  name: string | null;
  email: string | null;
  phone: string | null;
  marketing_ok: number;
}

/** Valmiit käyttötarkoitukset. Kauppaan voi lisätä myös omia tägejä. */
export const DEAL_TAG_PRESETS = ["Omaan käyttöön", "Sijoitusasunnoksi", "Yritykselle"] as const;

/** Siistii tägit: trimmaa, poistaa tuplat (kirjainkoosta riippumatta), enintään 10 kpl à 40 merkkiä. */
export function cleanTags(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : [];
  const out: string[] = [];
  for (const x of raw) {
    let t = String(x ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!t) continue;
    const preset = DEAL_TAG_PRESETS.find((p) => p.toLowerCase() === t.toLowerCase()
      || (p === "Omaan käyttöön" && /^(oma|oma(an)? ?käyttö(ön)?|omakäyttö)$/i.test(t))
      || (p === "Sijoitusasunnoksi" && /^sijoitu(s|s ?asunto|s ?asunnoksi|kseen)$/i.test(t))
      || (p === "Yritykselle" && /^(yritys|yritykselle|yritysostaja|yhtiö|yhtiölle)$/i.test(t)));
    if (preset) t = preset;
    if (!out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, 10);
}

/** Palkkio euroina: annettu summa tai prosentti velattomasta hinnasta. */
export function dealCommission(d: Pick<Deal, "commission_eur" | "commission_pct" | "debt_free_price" | "price">): number | null {
  if (d.commission_eur != null) return d.commission_eur;
  const base = d.debt_free_price ?? d.price;
  if (d.commission_pct != null && base != null) return Math.round(base * d.commission_pct) / 100;
  return null;
}

export interface MonthRow { month: string; deals: number; volume: number; commission: number }
export interface OwnerRow { owner_id: number | null; deals: number; volume: number; commission: number; avg_days: number | null }
export interface ForecastRow {
  month: string;
  deals: number;
  commission: number;      // täysi palkkio, jos kaikki toteutuvat
  weighted: number;        // todennäköisyydellä painotettu
  items: { kind: "deal" | "property"; id: number; title: string; commission: number; probability: number; status: string }[];
}
export interface SalesSummary {
  year: number;
  default_commission_pct: number;
  ytd: { deals: number; volume: number; commission: number; avg_days: number | null; avg_price_ratio: number | null };
  prev_ytd: { deals: number; volume: number; commission: number };
  months: MonthRow[];
  owners: OwnerRow[];
  forecast: ForecastRow[];
  pipeline: { open_offers: number; open_offer_value: number; upcoming_showings: number; agreed: number; agreed_commission: number };
  unrecorded: { property_id: number; title: string; reason: string; contract_id?: number | null }[];
}

// ---------------------------------------------------------------------------
// Ostajien hakutoiveet
// ---------------------------------------------------------------------------

export const PROPERTY_TYPE_OPTIONS = ["kerrostalo", "rivitalo", "paritalo", "omakotitalo", "erillistalo", "mökki", "tontti"] as const;

export const TIMELINES = ["heti", "3kk", "6kk", "myohemmin"] as const;
export const TIMELINE_LABELS: Record<string, string> = {
  heti: "Heti", "3kk": "3 kk sisällä", "6kk": "6 kk sisällä", myohemmin: "Myöhemmin",
};
export const FINANCING = ["ei_tiedossa", "lainalupaus", "kateinen", "oma_myytava"] as const;
export const FINANCING_LABELS: Record<string, string> = {
  ei_tiedossa: "Ei tiedossa", lainalupaus: "Lainalupaus pankista", kateinen: "Oma rahoitus", oma_myytava: "Oma asunto myytävänä",
};

export interface BuyerProfile {
  contact_id: number;
  active: number;
  areas: string[];
  property_types: string[];
  rooms_min: number | null;
  rooms_max: number | null;
  size_min: number | null;
  size_max: number | null;
  price_min: number | null;
  price_max: number | null;
  timeline: string | null;
  financing: string | null;
  wishes: string | null;
  updated_by: number | null;
  updated_at: string;
}

export interface MatchProperty {
  id: number;
  title: string;
  city: string | null;
  district: string | null;
  postal_code: string | null;
  address: string | null;
  property_type: string | null;
  room_count: string | null;
  rooms: string | null;
  size_m2: number | null;
  price: number | null;
  sale_price: number | null;
  description?: string | null;
}

export interface MatchResult { score: number; reasons: string[]; misses: string[] }

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

/** Huoneluku kohteelta: "2" tai huonejaosta "3h+k+s". */
export function propertyRooms(p: Pick<MatchProperty, "room_count" | "rooms">): number | null {
  const n = Number(String(p.room_count ?? "").replace(",", "."));
  if (p.room_count && Number.isFinite(n) && n > 0) return Math.floor(n);
  const m = /(\d+)\s*h/i.exec(p.rooms ?? "");
  return m ? Number(m[1]) : null;
}

const fmtK = (n: number) => `${Math.round(n / 1000)} t€`;

/**
 * Kuinka hyvin kohde vastaa ostajan hakutoiveita (0–100). Puuttuva tieto ei pudota pisteitä,
 * mutta selvä ristiriita (väärä alue, budjetti ylittyy yli 10 %) pudottaa.
 */
export function matchProperty(profile: BuyerProfile, p: MatchProperty): MatchResult {
  const reasons: string[] = [];
  const misses: string[] = [];
  let score = 0;
  let max = 0;

  // Alue: kaupunki, kaupunginosa, postinumero tai osoite
  if (profile.areas.length) {
    max += 35;
    const hay = norm([p.city, p.district, p.postal_code, p.address, p.title].filter(Boolean).join(" "));
    const hit = profile.areas.find((a) => a.trim() && hay.includes(norm(a)));
    if (hit) { score += 35; reasons.push(`Alue: ${hit}`); }
    else misses.push(`Alue ei ole toiveissa (${profile.areas.join(", ")})`);
  }

  // Talotyyppi
  if (profile.property_types.length) {
    max += 15;
    const t = norm(p.property_type ?? "");
    if (!t) { score += 8; }
    else if (profile.property_types.some((x) => t.includes(norm(x)) || norm(x).includes(t))) { score += 15; reasons.push(`Tyyppi: ${p.property_type}`); }
    else misses.push(`Tyyppi ${p.property_type}`);
  }

  // Hinta: velaton hinta, muuten myyntihinta
  const price = p.price ?? p.sale_price;
  if (profile.price_max != null || profile.price_min != null) {
    max += 30;
    if (price == null) score += 15;
    else if (profile.price_max != null && price > profile.price_max) {
      const over = (price - profile.price_max) / profile.price_max;
      if (over <= 0.05) { score += 20; reasons.push(`Hinta ${fmtK(price)}, budjetti ylittyy ${Math.round(over * 100)} %`); }
      else if (over <= 0.1) { score += 8; misses.push(`Budjetti ylittyy ${Math.round(over * 100)} %`); }
      else misses.push(`Hinta ${fmtK(price)} ylittää budjetin ${fmtK(profile.price_max)}`);
    } else if (profile.price_min != null && price < profile.price_min * 0.8) {
      score += 15; misses.push(`Hinta selvästi alle haetun`);
    } else { score += 30; reasons.push(`Hinta ${fmtK(price)} sopii budjettiin`); }
  }

  // Huoneet
  const rooms = propertyRooms(p);
  if (profile.rooms_min != null || profile.rooms_max != null) {
    max += 12;
    if (rooms == null) score += 6;
    else if ((profile.rooms_min == null || rooms >= profile.rooms_min) && (profile.rooms_max == null || rooms <= profile.rooms_max)) {
      score += 12; reasons.push(`${rooms} huonetta`);
    } else if ((profile.rooms_min != null && rooms === profile.rooms_min - 1) || (profile.rooms_max != null && rooms === profile.rooms_max + 1)) {
      score += 5; misses.push(`${rooms} huonetta`);
    } else misses.push(`${rooms} huonetta`);
  }

  // Pinta-ala
  if (profile.size_min != null || profile.size_max != null) {
    max += 8;
    const s = p.size_m2;
    if (s == null) score += 4;
    else if ((profile.size_min == null || s >= profile.size_min * 0.95) && (profile.size_max == null || s <= profile.size_max * 1.05)) {
      score += 8; reasons.push(`${s.toLocaleString("fi-FI")} m²`);
    } else misses.push(`${s.toLocaleString("fi-FI")} m²`);
  }

  if (max === 0) return { score: 0, reasons: [], misses: ["Hakutoiveita ei ole kirjattu"] };
  return { score: Math.round((score / max) * 100), reasons, misses };
}

/** Raja, jonka ylittävät kohteet ehdotetaan ostajalle. */
export const MATCH_THRESHOLD = 60;

export interface BuyerMatch {
  contact_id: number;
  name: string | null;
  email: string | null;
  phone: string | null;
  marketing_ok: number;
  lead_id: number | null;
  lead_stage: string | null;
  profile: BuyerProfile;
  score: number;
  reasons: string[];
  misses: string[];
}

// ---------------------------------------------------------------------------
// Kohteen asiakirjat (Drive)
// ---------------------------------------------------------------------------

export interface DocRequirement {
  key: string;
  label: string;
  /** Sanat, joista tiedosto tunnistetaan nimestä (pienet kirjaimet, ilman ääkkösiä) */
  match: string[];
  /** Mille kohteille vaaditaan: asunto-osake, kiinteistö vai molemmat */
  kinds: ("osake" | "kiinteisto")[];
  /** Vanhenee: varoitus, jos tiedosto on vanhempi kuin näin monta päivää */
  max_age_days?: number;
  hint?: string;
}

export const DOC_REQUIREMENTS: DocRequirement[] = [
  { key: "isannoitsijantodistus", label: "Isännöitsijäntodistus", kinds: ["osake"], max_age_days: 90,
    match: ["isannoitsijantodistus", "isannoitsijan todistus", "isannointitodistus", "it-todistus", "isannoitsija"],
    hint: "Ostaja tarvitsee alle 3 kk vanhan todistuksen." },
  { key: "pohjapiirros", label: "Pohjapiirros", kinds: ["osake", "kiinteisto"],
    match: ["pohjapiirros", "pohjakuva", "pohja", "floorplan", "floor plan", "pohjaratkaisu"] },
  { key: "energiatodistus", label: "Energiatodistus", kinds: ["osake", "kiinteisto"],
    match: ["energiatodistus", "energia", "energy"], hint: "Pakollinen myynti-ilmoituksessa (tai energialuokka H, jos ei vaadita)." },
  { key: "tilinpaatos", label: "Taloyhtiön tilinpäätös ja talousarvio", kinds: ["osake"],
    match: ["tilinpaatos", "talousarvio", "toimintakertomus", "budjetti"] },
  { key: "yhtiojarjestys", label: "Yhtiöjärjestys", kinds: ["osake"], match: ["yhtiojarjestys"] },
  { key: "kunnossapito", label: "Kunnossapitotarveselvitys / PTS", kinds: ["osake"],
    match: ["kunnossapito", "pts", "kunnossapitotarve", "korjaussuunnitelma"] },
  { key: "lainhuuto", label: "Lainhuutotodistus", kinds: ["kiinteisto"], max_age_days: 90, match: ["lainhuuto"] },
  { key: "rasitustodistus", label: "Rasitustodistus", kinds: ["kiinteisto"], max_age_days: 90, match: ["rasitustodistus", "rasitus"] },
  { key: "kiinteistorekisteriote", label: "Kiinteistörekisteriote ja kartta", kinds: ["kiinteisto"],
    match: ["kiinteistorekisteri", "rekisteriote", "kiinteistokartta", "karttaote"] },
  { key: "kuntotarkastus", label: "Kuntotarkastusraportti", kinds: ["kiinteisto"],
    match: ["kuntotarkastus", "kuntotutkimus", "kuntoarvio"] },
  { key: "kuvat", label: "Valokuvat (vähintään 5)", kinds: ["osake", "kiinteisto"], match: [] },
];

/** Asunto-osake vai kiinteistö kohteen tyypistä. Kerros-, rivi- ja paritalot ovat yleensä osakkeita. */
export function propertyKind(type: string | null | undefined, housingCompany?: string | null): "osake" | "kiinteisto" {
  const t = norm(type ?? "");
  if (/omakoti|erillis|okt|tontti|mokki|kiinteisto|maatila|vapaa-ajan/.test(t) && !housingCompany) return "kiinteisto";
  return "osake";
}

export interface DriveFile {
  file_id: string;
  name: string;
  mime_type: string | null;
  size: number | null;
  modified_at: string | null;
  folder: string | null;
  web_url: string | null;
  has_thumbnail: number;
}

export interface DocStatus {
  key: string;
  label: string;
  hint?: string;
  state: "ok" | "vanha" | "puuttuu" | "ei_tarvita" | "kuitattu";
  file?: DriveFile | null;
  note?: string | null;
  updated_by?: number | null;
}

export interface PropertyDriveData {
  configured: boolean;            // onko Google-pääsy asetettu
  service_email: string | null;   // jaa kansio tälle osoitteelle
  folder_id: string | null;
  root_set?: boolean;             // onko Drive-pääkansio asetettu (kansio haetaan osoitteella)
  synced_at: string | null;
  error: string | null;
  images: DriveFile[];
  documents: DriveFile[];
  checklist: DocStatus[];
  kind: "osake" | "kiinteisto";
  missing: number;
}

const isImage = (f: Pick<DriveFile, "mime_type" | "name">) =>
  (f.mime_type ?? "").startsWith("image/") || /\.(jpe?g|png|webp|heic|gif)$/i.test(f.name);
export { isImage };

/** Kohdekansion alikansio, josta asiakirjat haetaan ensisijaisesti (kirjainkoolla ei väliä). */
export const DOCS_FOLDER = "asiakirjat";

/** Kansiopolun osat "asiakirjat"-kansion jälkeen, tai null jos tiedosto ei ole asiakirjat-kansiossa.
 *  Esim. "Asiakirjat / PTS" → ["PTS"], "asiakirjat" → []. */
export function docsSubfolders(f: Pick<DriveFile, "folder">): string[] | null {
  if (!f.folder) return null;
  const parts = f.folder.split(" / ");
  const i = parts.findIndex((x) => norm(x) === DOCS_FOLDER);
  return i < 0 ? null : parts.slice(i + 1);
}

/** Valokuva = kuva, joka ei ole asiakirjat-kansiossa (siellä olevat kuvat ovat asiakirjoja, esim. pohjapiirros.jpg). */
export const isPhoto = (f: Pick<DriveFile, "mime_type" | "name" | "folder">) => isImage(f) && docsSubfolders(f) === null;

/** Lyhyet sanat (esim. "pts") vaaditaan kokonaisina, pidemmät saavat olla osa sanaa. */
function nameMatches(name: string, words: string[]): boolean {
  const clean = (x: string) => norm(x).replace(/[_.\-]+/g, " ");
  const n = ` ${clean(name)} `;
  return words.some((raw) => {
    const w = clean(raw);
    return w.length <= 5 ? new RegExp(`[^a-z0-9]${w}[^a-z0-9]`).test(n) : n.includes(w);
  });
}

/** Tunnista asiakirjat tiedostonimistä ja yhdistä käsin tehtyihin kuittauksiin. */
export function buildChecklist(
  files: DriveFile[],
  kind: "osake" | "kiinteisto",
  manual: { doc_key: string; status: "ok" | "ei_tarvita"; file_id: string | null; note: string | null; updated_by: number | null }[],
  nowMs = Date.now(),
): DocStatus[] {
  // Asiakirjat: kaikki muut kuin valokuvat. Asiakirjat-kansion tiedostot tunnistetaan myös
  // alikansion nimestä (asiakirjat / PTS / 2024.pdf → PTS) ja ne menevät muiden edelle.
  const docs = files.filter((f) => !isPhoto(f));
  const images = files.filter(isPhoto);
  const matches = (f: DriveFile, words: string[]) => {
    if (nameMatches(f.name, words)) return true;
    return (docsSubfolders(f) ?? []).some((dir) => nameMatches(dir, words));
  };
  return DOC_REQUIREMENTS.filter((r) => r.kinds.includes(kind)).map((r) => {
    const m = manual.find((x) => x.doc_key === r.key);
    if (m?.status === "ei_tarvita") return { key: r.key, label: r.label, hint: r.hint, state: "ei_tarvita", note: m.note, updated_by: m.updated_by };
    if (r.key === "kuvat") {
      if (images.length >= 5) return { key: r.key, label: `${r.label}: ${images.length} kpl`, state: "ok" };
      if (m?.status === "ok") return { key: r.key, label: r.label, state: "kuitattu", note: m.note, updated_by: m.updated_by };
      return { key: r.key, label: r.label, hint: images.length ? `Kansiossa ${images.length} kuvaa.` : undefined, state: "puuttuu" };
    }
    const linked = m?.file_id ? files.find((f) => f.file_id === m.file_id) : null;
    const found = linked ?? docs
      .filter((f) => matches(f, r.match))
      .sort((a, b) =>
        Number(docsSubfolders(b) !== null) - Number(docsSubfolders(a) !== null)
        || (b.modified_at ?? "").localeCompare(a.modified_at ?? ""))[0];
    if (found) {
      const age = found.modified_at ? (nowMs - Date.parse(found.modified_at)) / 86400000 : 0;
      const old = r.max_age_days != null && age > r.max_age_days;
      return { key: r.key, label: r.label, hint: old ? `Tiedosto on ${Math.floor(age)} päivää vanha. ${r.hint ?? ""}`.trim() : r.hint, state: old ? "vanha" : "ok", file: found };
    }
    if (m?.status === "ok") return { key: r.key, label: r.label, hint: r.hint, state: "kuitattu", note: m.note, updated_by: m.updated_by };
    return { key: r.key, label: r.label, hint: r.hint, state: "puuttuu" };
  });
}

/** Drive-kansion tunniste linkistä (…/folders/<id> tai ?id=<id>). */
export function driveFolderId(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(url) ?? /[?&]id=([A-Za-z0-9_-]{10,})/.exec(url);
  return m ? m[1] : /^[A-Za-z0-9_-]{20,}$/.test(url.trim()) ? url.trim() : null;
}

// ---------------------------------------------------------------------------
// Ostajien aikajana
// ---------------------------------------------------------------------------

export interface BuyerRow {
  id: number;
  property_id: number | null;
  lead_id: number | null;
  /** null = vanha kauppa, jonka päivä täydennetään myöhemmin */
  closing_date: string | null;
  title: string | null;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  district: string | null;
  property_type: string | null;
  room_count: string | null;
  rooms_n: number | null;
  size_m2: number | null;
  price_eff: number | null;
  price_m2: number | null;
  listing_price: number | null;
  days_on_market: number | null;
  owner_id: number | null;
  source: string;
  buyer_id: number | null;
  buyer_name: string | null;
  buyer_email: string | null;
  buyer_phone: string | null;
  buyer_marketing_ok: number | null;
  buyer_purchases: number;
  /** Kaikki kaupan ostajat ja kunkin ostojen määrä. */
  buyers: (DealBuyer & { purchases: number })[];
  tags: string[];
}

export interface BuyersData {
  total_all: number;
  rows: BuyerRow[];
  summary: { deals: number; buyers: number; marketing_ok: number; without_buyer: number; without_date: number; avg_price: number | null; avg_price_m2: number | null };
  types: string[];
  /** Kaikki käytössä olevat tägit ja niiden kauppamäärät. */
  tags: { tag: string; n: number }[];
}

/** Tuotavan kaupan kentät ja otsikot, joista sarake tunnistetaan. */
export const DEAL_IMPORT_FIELDS: { key: string; label: string; required?: boolean; guesses: string[] }[] = [
  { key: "closing_date", label: "Kauppapäivä (voi jättää tyhjäksi)", guesses: ["kauppapäivä", "kauppapaiva", "päivämäärä", "pvm", "myyty", "kaupantekopäivä", "date"] },
  { key: "title", label: "Kohde", guesses: ["kohde", "kohteen nimi", "nimi kohde", "title"] },
  { key: "address", label: "Osoite", guesses: ["osoite", "katuosoite", "address"] },
  { key: "postal_code", label: "Postinumero", guesses: ["postinumero", "postinro", "zip"] },
  { key: "city", label: "Kaupunki", guesses: ["kaupunki", "kunta", "paikkakunta", "city"] },
  { key: "district", label: "Kaupunginosa", guesses: ["kaupunginosa", "alue", "district"] },
  { key: "property_type", label: "Talotyyppi", guesses: ["talotyyppi", "tyyppi", "kohdetyyppi", "type"] },
  { key: "room_count", label: "Huoneita", guesses: ["huoneita", "huoneet", "huoneluku", "h", "rooms"] },
  { key: "size_m2", label: "Pinta-ala m²", guesses: ["pinta-ala", "pinta ala", "m2", "m²", "koko", "size"] },
  { key: "debt_free_price", label: "Velaton hinta €", guesses: ["velaton hinta", "velaton", "hinta", "myyntihinta", "kauppahinta", "price"] },
  { key: "listing_price", label: "Pyyntihinta €", guesses: ["pyyntihinta", "pyyntö", "lähtöhinta"] },
  { key: "commission_eur", label: "Palkkio €", guesses: ["palkkio", "provisio", "commission"] },
  { key: "buyer_name", label: "Ostajan nimi", guesses: ["ostaja", "ostajan nimi", "ostajat", "buyer"] },
  { key: "buyer_email", label: "Ostajan sähköposti", guesses: ["sähköposti", "sahkoposti", "email", "e-mail", "ostajan sähköposti"] },
  { key: "buyer_phone", label: "Ostajan puhelin", guesses: ["puhelin", "puh", "puhelinnumero", "phone", "ostajan puhelin"] },
  { key: "buyer2_name", label: "Toinen ostaja: nimi", guesses: ["ostaja 2", "toinen ostaja", "ostaja2", "ostaja 2 nimi"] },
  { key: "buyer2_email", label: "Toinen ostaja: sähköposti", guesses: ["ostaja 2 sähköposti", "sähköposti 2", "email 2", "toisen ostajan sähköposti"] },
  { key: "buyer2_phone", label: "Toinen ostaja: puhelin", guesses: ["ostaja 2 puhelin", "puhelin 2", "puh 2", "toisen ostajan puhelin"] },
  { key: "tags", label: "Käyttötarkoitus / tägit", guesses: ["käyttötarkoitus", "kayttotarkoitus", "tägit", "tagit", "tägi", "tag", "tags", "tarkoitus", "sijoitus"] },
  { key: "marketing_ok", label: "Markkinointilupa", guesses: ["markkinointilupa", "lupa", "markkinointi"] },
  { key: "notes", label: "Lisätiedot", guesses: ["lisätiedot", "huom", "muistiinpanot", "notes"] },
];

// ---------------------------------------------------------------------------
// Vanhan kaupan kytkeminen CRM-kohteeseen väljällä osoitevertailulla
// ---------------------------------------------------------------------------

export interface AddressKey { street: string; nums: number[]; letter: string | null; apt: string | null }

/** Poimii osoitteesta kadun, numeron (myös 2-4), rapun kirjaimen ja asunnon numeron. "Vesangantie 2 G 15, Lahti" → vesangantie, [2], g, 15. */
export function addressKey(s: string | null | undefined): AddressKey | null {
  const t = String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(",")[0].trim();
  const m = /^([a-z][a-z .-]*?[a-z])\s+(\d+)(?:\s*-\s*(\d+))?\s*([a-z])?(?:\s*(?:as\.?\s*)?(\d+))?\b/.exec(t);
  if (!m) return null;
  const a = Number(m[2]);
  const b = m[3] ? Number(m[3]) : a;
  const nums: number[] = [];
  for (let i = Math.min(a, b); i <= Math.max(a, b) && nums.length < 10; i++) nums.push(i);
  return { street: m[1].replace(/\s+/g, " "), nums, letter: m[4] ?? null, apt: m[5] ?? null };
}

/** Voiko kuvista/taulukosta luettu osoite (usein ilman asunnon numeroa) tarkoittaa CRM-kohteen osoitetta? */
export function addressMatches(from: AddressKey, prop: AddressKey): boolean {
  if (from.street !== prop.street) return false;
  if (!from.nums.some((n) => prop.nums.includes(n))) return false;
  if (from.letter && prop.letter && from.letter !== prop.letter) return false;
  if (from.apt && prop.apt && from.apt !== prop.apt) return false;
  return true;
}

export interface ImportMatchCandidate { id: number; title: string; address: string | null; status: string; rooms: number | null }
export interface ImportMatch { row: number; property_id: number | null; how: "osoite" | "arvio" | "valittu" | null; candidates: ImportMatchCandidate[] }

// ---------------------------------------------------------------------------
// Kohteen Drive-kansion haku pääkansiosta osoitteen perusteella
// Sama rakenne ja samat säännöt kuin sivuston WP-lisäosassa (AKU_Drive::folder_matches_address):
//   Pääkansio / Taloyhtiö / Asunto / { kuvat, asiakirjat }
//   tai Pääkansio / Taloyhtiö tai asunto / { kuvat, asiakirjat }
// ---------------------------------------------------------------------------

export interface DriveFolderNode { id: string; name: string; parent: string; level: 1 | 2 }

const addrTokens = (s: string) => s.toLowerCase().replace(/[^a-z0-9äöå]+/g, " ").trim().split(" ").filter(Boolean);

/** Kansion nimi vastaa osoitetta: kadunnimi osuu ja osoitteen KAIKKI numerot löytyvät kokonaisina
 *  (A 14 ei kelpaa osoitteelle A 19), ja vähintään puolet osoitteen osista osuu. Palauttaa osumaosuuden tai 0. */
export function folderAddressScore(folderName: string, address: string): number {
  const ft = addrTokens(folderName);
  if (!ft.length) return 0;
  let matched = 0, total = 0, word = false, nums = 0, numsHit = 0;
  for (const t of addrTokens(address)) {
    const isNum = /^\d+$/.test(t);
    if (!isNum && t.length < 2) continue;
    total++;
    if (isNum) nums++;
    const hit = ft.some((f) => isNum ? f === t : t.length >= 3 && f.length >= 3 && (f.includes(t) || t.includes(f)));
    if (hit) { matched++; if (isNum) numsHit++; else word = true; }
  }
  if (!total || !word || numsHit !== nums) return 0;
  const r = matched / total;
  return r >= 0.5 ? r : 0;
}

const isMediaFolder = (name: string) => /asiakirja|kuva|document|photo|image|foto|tiedosto/.test(name.toLowerCase());

/** Valitse kohteen kansio. Ensisijaisesti osoitteen täysin vastaava kansio (asuntotaso ennen taloyhtiötasoa).
 *  Varalla taloyhtiötason kansio, jonka nimen kadunnimi ja kaikki numerot ovat osoitteessa ja jonka alla on
 *  suoraan kuvat- tai asiakirjat-kansio (esim. "Hannikaisenkatu 24" osoitteelle "Hannikaisenkatu 24 A 5"). */
export function pickPropertyFolder(folders: DriveFolderNode[], address: string): DriveFolderNode | null {
  if (!address.trim()) return null;
  const hasMedia = (id: string) => folders.some((f) => f.parent === id && isMediaFolder(f.name));
  const scored = folders
    .filter((f) => !isMediaFolder(f.name))
    .map((f) => ({ f, s: folderAddressScore(f.name, address) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || Number(hasMedia(b.f.id)) - Number(hasMedia(a.f.id)) || b.f.level - a.f.level);
  if (scored.length) return scored[0].f;
  // Varahaku: kansion nimi on osa osoitetta
  const fallback = folders
    .filter((f) => f.level === 1 && hasMedia(f.id))
    .map((f) => ({ f, s: folderAddressScore(address, f.name) }))
    .filter((x) => x.s >= 0.99)
    .sort((a, b) => addrTokens(b.f.name).length - addrTokens(a.f.name).length);
  return fallback[0]?.f ?? null;
}
