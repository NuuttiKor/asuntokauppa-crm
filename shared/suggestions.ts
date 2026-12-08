// Ostajaehdotukset ja muistutukset.
// 1) Aiemmat ostajat: kun myyntiin tulee kohde, joka muistuttaa jonkun aiemmin ostamaa asuntoa
//    (talotyyppi, alue, huoneluku, koko, hinta), ostaja nostetaan vastuuhenkilölle lämpimänä liidinä.
// 2) Hakutoiveisiin sopivat ostajat (shared/sales.ts matchProperty) samaan listaan.
// 3) Seuranta: avoimet liidit, joihin ei ole oltu yhteydessä N päivään.
// Yhteinen rajapinnalle (worker/suggestions.ts) ja käyttöliittymälle (src/views/sales/Suggestions.tsx).

import { propertyRooms, type MatchProperty, type MatchResult } from "./sales";

export const SUGGESTION_KINDS = ["aiempi_ostaja", "hakutoive"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
export const SUGGESTION_KIND_LABELS: Record<SuggestionKind, string> = {
  aiempi_ostaja: "Aiempi ostaja",
  hakutoive: "Sopii hakutoiveisiin",
};

export const SUGGESTION_STATUSES = ["uusi", "tarjottu", "ohitettu"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export const OFFER_CHANNELS = ["sahkoposti", "tekstiviesti", "puhelu", "liidi"] as const;
export type OfferChannel = (typeof OFFER_CHANNELS)[number];
export const OFFER_CHANNEL_LABELS: Record<OfferChannel, string> = {
  sahkoposti: "sähköpostilla",
  tekstiviesti: "tekstiviestillä",
  puhelu: "puhelimessa",
  liidi: "liidiksi",
};

/** Vähimmäispisteet, joilla aiempi ostaja ehdotetaan uudelle kohteelle. */
export const PAST_BUYER_THRESHOLD = 60;
/** Montako ehdotusta kohdetta kohden enintään (kumpaakin lajia). */
export const MAX_SUGGESTIONS_PER_KIND = 20;
/** Oletus: muistuta, jos liidiin ei ole oltu yhteydessä näin moneen päivään. */
export const DEFAULT_FOLLOWUP_DAYS = 2;

/** Käyttötarkoitukset, joiden ostajat ostavat todennäköisimmin uudelleen. */
export const REPEAT_BUYER_TAGS = ["Sijoitusasunnoksi", "Yritykselle"];

export interface PastPurchase {
  deal_id: number;
  property_id: number | null;
  closing_date: string | null;
  title: string | null;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  district: string | null;
  property_type: string | null;
  room_count: string | null;
  rooms: string | null;
  size_m2: number | null;
  price: number | null;
  tags: string[];
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
const fmtK = (n: number) => `${Math.round(n / 1000)} t€`;

/** Talotyypit samaan ryhmään: "kerrostalo" = "kt" = "kerrostaloasunto". */
function typeKey(t: string | null | undefined): string | null {
  const s = norm(t);
  if (!s) return null;
  if (/kerros|^kt$/.test(s)) return "kerrostalo";
  if (/rivi|^rt$/.test(s)) return "rivitalo";
  if (/pari|^pt$/.test(s)) return "paritalo";
  if (/omakoti|^okt$|erillis/.test(s)) return "omakotitalo";
  if (/mokki|loma|vapaa-ajan/.test(s)) return "mokki";
  if (/tontti/.test(s)) return "tontti";
  return s;
}

/** Kuukausia päivämäärästä nykyhetkeen (pyöristettynä alaspäin). */
export function monthsSince(iso: string, nowIso: string): number {
  const [y1, m1, d1] = iso.slice(0, 10).split("-").map(Number);
  const [y2, m2, d2] = nowIso.slice(0, 10).split("-").map(Number);
  return Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0));
}

/** "2 viikkoa sitten", "3 kk sitten", "1 v 2 kk sitten" */
export function agoText(iso: string, nowIso: string): string {
  const m = monthsSince(iso, nowIso);
  if (m === 0) {
    const days = Math.max(0, Math.round((Date.parse(nowIso.slice(0, 10)) - Date.parse(iso.slice(0, 10))) / 86400000));
    if (days < 14) return days <= 1 ? "juuri äsken" : `${days} pv sitten`;
    return `${Math.floor(days / 7)} viikkoa sitten`;
  }
  if (m < 12) return `${m} kk sitten`;
  const y = Math.floor(m / 12);
  const r = m % 12;
  return r ? `${y} v ${r} kk sitten` : `${y} v sitten`;
}

/**
 * Kuinka paljon uusi kohde muistuttaa aiemmin ostettua asuntoa (0–100). Verrataan vain niitä tietoja,
 * jotka molemmista löytyvät. Sijoitusasunnoksi tai yritykselle ostaneet saavat lisäpisteitä, koska he
 * ostavat todennäköisimmin uudelleen.
 */
export function matchPastPurchase(p: MatchProperty, d: PastPurchase, purchases = 1): MatchResult & { comparable: boolean } {
  const reasons: string[] = [];
  const misses: string[] = [];
  let score = 0;
  let max = 0;

  // Talotyyppi
  const ta = typeKey(p.property_type);
  const tb = typeKey(d.property_type);
  if (ta && tb) {
    max += 25;
    if (ta === tb) { score += 25; reasons.push(`Sama talotyyppi (${p.property_type})`); }
    else misses.push(`Osti ${d.property_type}`);
  }

  // Alue: postinumero tai kaupunginosa painaa eniten, sitten kaupunki
  const samePostal = !!p.postal_code && !!d.postal_code && p.postal_code.trim() === d.postal_code.trim();
  const sameDistrict = !!p.district && !!d.district && norm(p.district) === norm(d.district);
  const sameCity = !!p.city && !!d.city && norm(p.city) === norm(d.city);
  if ((p.postal_code || p.district || p.city) && (d.postal_code || d.district || d.city)) {
    max += 30;
    if (samePostal || sameDistrict) { score += 30; reasons.push(`Sama alue (${p.district || p.postal_code})`); }
    else if (sameCity) { score += 18; reasons.push(`Sama kaupunki (${p.city})`); }
    else misses.push(`Osti alueelta ${d.district || d.city || d.postal_code}`);
  }

  // Huoneluku
  const ra = propertyRooms(p);
  const rb = propertyRooms({ room_count: d.room_count, rooms: d.rooms });
  if (ra != null && rb != null) {
    max += 20;
    if (ra === rb) { score += 20; reasons.push(`${ra} h kuten edellinen`); }
    else if (Math.abs(ra - rb) === 1) { score += 10; reasons.push(`${ra} h (edellinen ${rb} h)`); }
    else misses.push(`Edellinen ${rb} h`);
  }

  // Pinta-ala
  if (p.size_m2 && d.size_m2) {
    max += 10;
    const diff = Math.abs(p.size_m2 - d.size_m2) / d.size_m2;
    if (diff <= 0.2) { score += 10; reasons.push(`Koko ${p.size_m2.toLocaleString("fi-FI")} m² (edellinen ${d.size_m2.toLocaleString("fi-FI")} m²)`); }
    else if (diff <= 0.35) score += 5;
    else misses.push(`Edellinen ${d.size_m2.toLocaleString("fi-FI")} m²`);
  }

  // Hinta
  const price = p.price ?? p.sale_price;
  if (price && d.price) {
    max += 15;
    const diff = Math.abs(price - d.price) / d.price;
    if (diff <= 0.2) { score += 15; reasons.push(`Hinta ${fmtK(price)} (edellinen ${fmtK(d.price)})`); }
    else if (diff <= 0.35) score += 7;
    else misses.push(`Edellinen ${fmtK(d.price)}`);
  }

  // Liian vähän vertailtavaa: vähintään tyyppi tai alue ja yhteensä 2 asiaa
  const typeKnown = !!(ta && tb);
  const areaKnown = !!((p.postal_code || p.district || p.city) && (d.postal_code || d.district || d.city));
  const comparable = max >= 40 && (typeKnown || areaKnown);
  if (!comparable) return { score: 0, reasons, misses, comparable: false };

  // Pelkkä samankaltaisuus antaa enintään 90 %, loput tulevat uusintaostajan merkeistä
  let pct = Math.round((score / max) * 90);
  const repeatTag = d.tags.find((t) => REPEAT_BUYER_TAGS.includes(t));
  if (repeatTag) { pct += 10; reasons.unshift(`Osti ${repeatTag.toLowerCase()}`); }
  if (purchases >= 2) { pct += 5; reasons.unshift(`Ostanut meiltä ${purchases} kertaa`); }
  return { score: Math.min(100, pct), reasons, misses, comparable: true };
}

/** Lyhyt kuvaus aiemmasta ostosta: "Kerrostalokaksio, Kallio · 2 h · 54 m² · 289 000 €" */
export function purchaseSummary(d: Pick<PastPurchase, "title" | "address" | "room_count" | "rooms" | "size_m2" | "price">): string {
  const rooms = propertyRooms({ room_count: d.room_count, rooms: d.rooms });
  return [
    d.title || d.address || "Asunto",
    rooms != null ? `${rooms} h` : null,
    d.size_m2 ? `${d.size_m2.toLocaleString("fi-FI")} m²` : null,
    d.price ? `${Math.round(d.price).toLocaleString("fi-FI").replace(/ /g, " ")} €` : null,
  ].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------------------
// Rajapinnan tietotyypit
// ---------------------------------------------------------------------------

export interface Suggestion {
  id: number;
  property_id: number;
  contact_id: number;
  kind: SuggestionKind;
  score: number;
  reasons: string[];
  deal_id: number | null;
  status: SuggestionStatus;
  channel: OfferChannel | null;
  lead_id: number | null;
  handled_by: number | null;
  handled_at: string | null;
  created_at: string;
  /** Myös hakutoiveet sopivat (aiemmalla ostajalla). */
  also_profile: number;
  // liitetyt
  name: string | null;
  email: string | null;
  phone: string | null;
  marketing_ok: number;
  property_title: string;
  property_owner_id: number | null;
  /** Aiempi osto, jos kind = aiempi_ostaja */
  purchase: { closing_date: string | null; summary: string; ago: string; tags: string[] } | null;
}

export interface PropertySuggestionGroup {
  property_id: number;
  title: string;
  status: string;
  owner_id: number | null;
  image_url: string | null;
  price: number | null;
  site_url: string | null;
  new_count: number;
  previous: number;
  profile: number;
  items: Suggestion[];
}

export type FollowupReason = "ei_yhteytta" | "myohassa" | "tanaan";

export interface Followup {
  lead_id: number;
  contact_id: number | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  property_id: number | null;
  property_title: string | null;
  stage: string;
  owner_id: number | null;
  last_touch: string;
  days: number;
  next_action: string | null;
  next_action_date: string | null;
  reason: FollowupReason;
}

export interface RemindersData {
  scope: "me" | "all";
  followup_days: number;
  can_manage: boolean;
  groups: PropertySuggestionGroup[];
  followups: Followup[];
  counts: { suggestions: number; followups: number };
}

/** Henkilökohtaisen tarjousviestin pohja. Käyttäjä voi muokata ennen lähettämistä. */
export function offerMessage(o: {
  firstName: string | null; senderName: string; title: string; price: number | null; url: string | null;
  kind: SuggestionKind; purchaseTitle?: string | null; sms?: boolean;
}): { subject: string; body: string } {
  const hi = o.firstName ? `Hei ${o.firstName}` : "Hei";
  const price = o.price ? ` (velaton hinta ${Math.round(o.price).toLocaleString("fi-FI").replace(/ /g, " ")} €)` : "";
  const why = o.kind === "aiempi_ostaja"
    ? `Tuli mieleen, että tämä voisi kiinnostaa sinua${o.purchaseTitle ? `, kun ostit meiltä aiemmin kohteen ${o.purchaseTitle}` : ""}.`
    : "Tämä vastaa hakutoiveitasi, joten halusin kertoa siitä sinulle ensimmäisten joukossa.";
  const link = o.url ? `\n\nKohteen tiedot: ${o.url}` : "";
  const first = o.senderName.split(" ")[0];
  if (o.sms) {
    return { subject: "", body: `${hi}! Meillä tulee myyntiin ${o.title}${price}. ${why}${o.url ? ` ${o.url}` : ""} Haluatko tulla katsomaan? T. ${first}, Asuntokauppa.com` };
  }
  return {
    subject: `Uusi kohde sinulle: ${o.title}`,
    body: `${hi},\n\nmeillä tulee myyntiin ${o.title}${price}. ${why}${link}\n\nJos haluat tulla katsomaan ennen yleisesittelyä tai kysyä lisää, vastaa tähän viestiin tai soita minulle.\n\nTerveisin\n${o.senderName}\nAsuntokauppa.com`,
  };
}
