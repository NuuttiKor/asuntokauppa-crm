// Soittolistat: kun kohteen hinta laskee tai uusi kohde tulee, CRM kokoaa myyjälle listan ihmisistä,
// joille kannattaa soittaa, tärkeysjärjestyksessä ja syyn kanssa.
// Yhteinen rajapinnalle (worker/callLists.ts) ja käyttöliittymälle (src/views/sales/CallLists.tsx).

export const CALL_LIST_REASONS = ["hinnanlasku", "tuleva", "uusi_myynnissa", "kasin"] as const;
export type CallListReason = (typeof CALL_LIST_REASONS)[number];
export const CALL_LIST_REASON_LABELS: Record<CallListReason, string> = {
  hinnanlasku: "Hinta laski",
  tuleva: "Tulossa myyntiin",
  uusi_myynnissa: "Uusi kohde myynnissä",
  kasin: "Soittolista",
};

/** Mistä henkilö tunnetaan. Sama henkilö voi saada useita, mutta on listalla vain kerran. */
export const SIGNAL_KINDS = [
  "tarjous", "naytto", "liidi", "suosikki", "katselu", "hakuvahti", "hakutoive", "aiempi_ostaja", "vastaava",
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];
export const SIGNAL_LABELS: Record<SignalKind, string> = {
  tarjous: "Teki tarjouksen",
  naytto: "Kävi näytöllä",
  liidi: "Yhteydenotto",
  suosikki: "Suosikki",
  katselu: "Katsoi kohdetta",
  hakuvahti: "Hakuvahti",
  hakutoive: "Hakutoiveet",
  aiempi_ostaja: "Aiempi ostaja",
  vastaava: "Vastaava kohde",
};

export interface Signal { kind: SignalKind; weight: number; text: string }

export const ITEM_STATUSES = ["soitettava", "soita_myohemmin", "kiinnostunut", "ei_kiinnostunut", "viesti", "ei_tavoitettu", "ohitettu"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export const ITEM_STATUS_LABELS: Record<ItemStatus, string> = {
  soitettava: "Soitettava",
  soita_myohemmin: "Soita myöhemmin",
  kiinnostunut: "Kiinnostunut",
  ei_kiinnostunut: "Ei kiinnostunut",
  viesti: "Viesti lähetetty",
  ei_tavoitettu: "Ei tavoitettu",
  ohitettu: "Ohitettu",
};
export const OPEN_ITEM_STATUSES: ItemStatus[] = ["soitettava", "soita_myohemmin"];

/** Kirjattava tulos. "ei_vastannut" pitää henkilön listalla ja siirtää soiton seuraavaan päivään. */
export const OUTCOMES = ["kiinnostunut", "ei_kiinnostunut", "ei_vastannut", "myohemmin", "viesti", "ohita"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Montako vastaamatonta soittoa, ennen kuin henkilö merkitään tavoittamattomaksi. */
export const MAX_ATTEMPTS = 3;
/** Pienin hinnanlasku, josta tehdään soittolista (euroa). Pienemmät ovat yleensä korjauksia. */
export const MIN_PRICE_DROP = 500;
/** Enintään näin monta henkilöä yhdelle listalle. */
export const MAX_ITEMS = 80;
/** Jos yhdellä kertaa ilmestyy enemmän uusia kohteita, kyse on tuonnista eikä niistä tehdä listoja. */
export const BULK_NEW_LIMIT = 3;
/** Avoin lista merkitään valmiiksi näin monen päivän jälkeen. */
export const LIST_MAX_AGE_DAYS = 30;

/**
 * Yhdistä henkilön kaikki syyt yhdeksi tärkeydeksi: vahvin syy + 4 jokaisesta muusta erilaisesta syystä.
 * Palauttaa syyt vahvimmasta heikoimpaan, kukin laji kerran.
 */
export function combineSignals(signals: Signal[]): { score: number; signals: Signal[] } {
  const best = new Map<SignalKind, Signal>();
  for (const s of signals) {
    const prev = best.get(s.kind);
    if (!prev || s.weight > prev.weight) best.set(s.kind, s);
  }
  const list = [...best.values()].sort((a, b) => b.weight - a.weight);
  if (!list.length) return { score: 0, signals: [] };
  const score = Math.min(100, Math.round(list[0].weight + 4 * (list.length - 1)));
  return { score, signals: list };
}

export type Priority = "kuuma" | "lammin" | "mahdollinen";
export const priorityOf = (score: number): Priority => (score >= 85 ? "kuuma" : score >= 65 ? "lammin" : "mahdollinen");
export const PRIORITY_LABELS: Record<Priority, string> = { kuuma: "Soita ensin", lammin: "Lämmin", mahdollinen: "Mahdollinen" };

export interface CallItem {
  id: number;
  list_id: number;
  contact_id: number;
  name: string | null;
  email: string | null;
  phone: string | null;
  marketing_ok: number;
  score: number;
  signals: Signal[];
  prev: string | null;
  status: ItemStatus;
  attempts: number;
  retry_date: string | null;
  note: string | null;
  lead_id: number | null;
  handled_by: number | null;
  handled_at: string | null;
  /** Soitettava nyt: uusi tai siirretty tälle päivälle tai aiemmaksi. */
  due: boolean;
}

export interface CallList {
  id: number;
  property_id: number;
  property_title: string;
  property_status: string;
  owner_id: number | null;
  image_url: string | null;
  price: number | null;
  site_url: string | null;
  reason: CallListReason;
  old_price: number | null;
  new_price: number | null;
  status: "auki" | "valmis" | "suljettu";
  note: string | null;
  created_by: number | null;
  created_at: string;
  closed_by: number | null;
  closed_at: string | null;
  counts: { total: number; due: number; later: number; done: number; interested: number };
  items: CallItem[];
}

export interface CallListsData {
  scope: "me" | "all";
  lists: CallList[];
  counts: { lists: number; due: number };
}

const eur = (n: number) => `${Math.round(n).toLocaleString("fi-FI").replace(/\s/g, " ")} €`;

/** "Hinta laski 259 000 € → 245 000 € (−5 %)" */
export function priceDropText(oldPrice: number | null, newPrice: number | null): string | null {
  if (!oldPrice || !newPrice || newPrice >= oldPrice) return null;
  const pct = Math.round(((oldPrice - newPrice) / oldPrice) * 100);
  return `${eur(oldPrice)} → ${eur(newPrice)}${pct >= 1 ? ` (−${pct} %)` : ""}`;
}

/** Lyhyt puhelun runko listan yläosaan. */
export function callScript(l: Pick<CallList, "reason" | "property_title" | "old_price" | "new_price" | "price">): string[] {
  const price = l.new_price ?? l.price;
  if (l.reason === "hinnanlasku") {
    return [
      `Kerro, että ${l.property_title} -kohteen hinta laski${l.new_price ? ` ja on nyt ${eur(l.new_price)}` : ""}.`,
      "Viittaa siihen, miten hän on ollut kohteeseen yhteydessä (syy näkyy nimen alla).",
      "Kysy, haluaako hän tulla katsomaan tai tehdä tarjouksen.",
      "Kirjaa tulos heti puhelun jälkeen: kiinnostunut → CRM tekee liidin ja seuraavan toimenpiteen.",
    ];
  }
  return [
    `Kerro, että meille on ${l.reason === "tuleva" ? "tulossa myyntiin" : "tullut myyntiin"} ${l.property_title}${price ? `, velaton hinta ${eur(price)}` : ""}.`,
    "Kerro, miksi soitat juuri hänelle (syy näkyy nimen alla), ja tarjoa mahdollisuutta nähdä kohde ensimmäisten joukossa.",
    "Kysy, sopiiko yksityisnäyttö tai yleisesittely.",
    "Kirjaa tulos heti puhelun jälkeen: kiinnostunut → CRM tekee liidin ja seuraavan toimenpiteen.",
  ];
}

/** Tekstiviestipohja, jos henkilö ei vastaa. Käyttäjä voi muokata viestisovelluksessa ennen lähettämistä. */
export function callSms(o: {
  firstName: string | null; senderName: string; reason: CallListReason; title: string; price: number | null; url: string | null;
}): string {
  const hi = o.firstName ? `Hei ${o.firstName}` : "Hei";
  const first = o.senderName.split(" ")[0];
  const price = o.price ? ` ${eur(o.price)}` : "";
  const link = o.url ? ` ${o.url}` : "";
  const what = o.reason === "hinnanlasku"
    ? `kohteen ${o.title} hinta laski, velaton hinta nyt${price}.`
    : o.reason === "tuleva"
      ? `meille on tulossa myyntiin ${o.title}${price ? `, velaton hinta${price}` : ""}.`
      : `meillä on myynnissä ${o.title}${price ? `, velaton hinta${price}` : ""}.`;
  return `${hi}! Yritin soittaa: ${what} Ajattelin, että tämä voisi kiinnostaa sinua.${link} Haluatko tulla katsomaan? T. ${first}, Asuntokauppa.com`;
}
