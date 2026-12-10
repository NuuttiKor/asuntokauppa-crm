// Vuokrailmoitukset ja vuokralaiset. Yhteinen rajapinnalle (worker/rentals.ts) ja käyttöliittymälle (src/views/rentals).
//
// Vuokrailmoitus käyttää kohteen perustietoja (osoite, koko, huoneet, kerros, kuvat) sellaisenaan, joten ne
// muokataan yhdessä paikassa kohteen Myyntisivulla. Ilmoitukselle tallennetaan vain vuokrakohtaiset tiedot.

export const RENTAL_STATUSES = ["luonnos", "haussa", "vuokrattu", "arkisto"] as const;
export type RentalStatus = (typeof RENTAL_STATUSES)[number];
export const RENTAL_STATUS_LABELS: Record<RentalStatus, string> = {
  luonnos: "Luonnos",
  haussa: "Haussa",
  vuokrattu: "Vuokrattu",
  arkisto: "Arkistossa",
};

export const APPLICANT_STAGES = ["uusi", "yhteydessa", "naytto", "hakemus", "hyvaksytty", "vuokrattu", "hylatty"] as const;
export type ApplicantStage = (typeof APPLICANT_STAGES)[number];
export const APPLICANT_STAGE_LABELS: Record<ApplicantStage, string> = {
  uusi: "Uusi",
  yhteydessa: "Yhteydessä",
  naytto: "Näyttö sovittu",
  hakemus: "Hakemus saatu",
  hyvaksytty: "Valittu",
  vuokrattu: "Sopimus tehty",
  hylatty: "Ei valittu",
};
/** Vaiheet, joissa ehdokas on vielä mukana. */
export const OPEN_STAGES: ApplicantStage[] = ["uusi", "yhteydessa", "naytto", "hakemus", "hyvaksytty"];

export const APPLICANT_SOURCES = ["manuaalinen", "puhelu", "sahkoposti", "sivusto", "vuokraovi", "oikotie", "vuokranet", "muu"] as const;
export type ApplicantSource = (typeof APPLICANT_SOURCES)[number];
export const APPLICANT_SOURCE_LABELS: Record<ApplicantSource, string> = {
  manuaalinen: "Kirjattu käsin",
  puhelu: "Puhelu",
  sahkoposti: "Sähköposti",
  sivusto: "asuntokauppa.com",
  vuokraovi: "Vuokraovi",
  oikotie: "Oikotie",
  vuokranet: "Vuokranet",
  muu: "Muu",
};

export interface RentalListing {
  id: number;
  property_id: number;
  status: RentalStatus;
  headline: string | null;
  description: string | null;
  rent: number | null;
  deposit: number | null;
  available_from: string | null;
  available_note: string | null;
  lease_type: "toistaiseksi" | "maaraaikainen";
  lease_end: string | null;
  water_fee: string | null;
  electricity: string | null;
  internet: string | null;
  sauna: string | null;
  parking: string | null;
  furnished: number;
  pets: string | null;
  smoking: string | null;
  other_fees: string | null;
  viewing_info: string | null;
  contact_user_id: number | null;
  portals: string;
  published_at: string | null;
  rented_at: string | null;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  // Listauksissa mukana
  applicants_open?: number;
  applicants_new?: number;
  applicants_total?: number;
  property_title?: string;
  property_address?: string | null;
  property_city?: string | null;
}

export interface RentalApplicant {
  id: number;
  listing_id: number | null;
  property_id: number | null;
  contact_id: number | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  message: string | null;
  source: ApplicantSource;
  stage: ApplicantStage;
  move_in: string | null;
  household: string | null;
  notes: string | null;
  owner_id: number | null;
  external_ref: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  property_title?: string | null;
  property_address?: string | null;
}

/** Kentät, joita käyttäjä saa muuttaa (PATCH /rentals/listings/:id). */
export const LISTING_TEXT_FIELDS = [
  "headline", "description", "available_from", "available_note", "lease_end", "water_fee", "electricity", "internet",
  "sauna", "parking", "pets", "smoking", "other_fees", "viewing_info",
] as const;
export const LISTING_NUMBER_FIELDS = ["rent", "deposit"] as const;

export const LISTING_LABELS: Record<string, string> = {
  status: "tila", headline: "otsikko", description: "ilmoitusteksti", rent: "vuokra", deposit: "vakuus",
  available_from: "vapautumispäivä", available_note: "vapautuminen", lease_type: "sopimustyyppi", lease_end: "määräajan loppu",
  water_fee: "vesimaksu", electricity: "sähkö", internet: "nettiyhteys", sauna: "sauna", parking: "pysäköinti",
  furnished: "kalustus", pets: "lemmikit", smoking: "tupakointi", other_fees: "muut maksut", viewing_info: "näyttöohje",
  contact_user_id: "yhteyshenkilö",
};

export const APPLICANT_FIELDS = ["name", "email", "phone", "message", "move_in", "household", "notes"] as const;

/** Kohteen tiedot, joita ilmoitus lainaa. */
export type RentalPropertyBase = {
  title: string; address: string | null; postal_code: string | null; city: string | null; district: string | null;
  property_type: string | null; rooms: string | null; room_count: string | null; size_m2: number | null; floor: string | null;
  rent: number | null; housing_company?: string | null;
};

const fmtNum = (n: number) => n.toLocaleString("fi-FI", { maximumFractionDigits: 1 });
export const fmtDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return y && m && d ? `${d}.${m}.${y}` : iso;
};

/** Otsikkoehdotus kohteen tiedoista, esim. "Vuokrataan kaksio 48,5 m², Palokunnanmäki, Jyväskylä". */
export function defaultHeadline(p: RentalPropertyBase): string {
  const what = p.room_count && !/^\d+$/.test(p.room_count.trim()) ? p.room_count.trim() : roomWord(p.room_count) || "asunto";
  const parts = [`Vuokrataan ${what}${p.size_m2 ? ` ${fmtNum(p.size_m2)} m²` : ""}`];
  if (p.district) parts.push(p.district);
  if (p.city) parts.push(p.city);
  return parts.join(", ");
}

function roomWord(n: string | null): string {
  const k = Number(n);
  return ({ 1: "yksiö", 2: "kaksio", 3: "kolmio", 4: "neliö" } as Record<number, string>)[k] ?? (k > 4 ? `${k} huoneen asunto` : "");
}

/** Ilmoitustekstin pohja, jota käyttäjä muokkaa. Ei sisällä myyntitekstin sijoittajapuhetta. */
export function defaultDescription(p: RentalPropertyBase): string {
  const lines: string[] = [];
  const where = [p.address, p.district, p.city].filter(Boolean).join(", ");
  lines.push(`Vuokrattavana ${[p.rooms, p.size_m2 ? `${fmtNum(p.size_m2)} m²` : null].filter(Boolean).join(", ") || "asunto"}${where ? ` osoitteessa ${where}` : ""}.`);
  if (p.property_type || p.floor) lines.push([p.property_type, p.floor ? `kerros ${p.floor}` : null].filter(Boolean).join(", ") + ".");
  lines.push("");
  lines.push("Kerro yhteydenotossa toivottu muuttopäivä ja ketkä asuntoon muuttavat. Sovitaan näyttö!");
  return lines.join("\n");
}

export type AdFact = { label: string; value: string };

/** Ilmoituksen tiedot samassa järjestyksessä kuin vuokraportaaleissa. Tyhjät jätetään pois. */
export function adFacts(l: RentalListing, p: RentalPropertyBase): AdFact[] {
  const f: AdFact[] = [];
  const add = (label: string, v: string | null | undefined) => { if (v && String(v).trim()) f.push({ label, value: String(v).trim() }); };
  add("Osoite", [p.address, p.postal_code, p.city].filter(Boolean).join(", "));
  add("Kaupunginosa", p.district);
  add("Tyyppi", p.property_type);
  add("Huoneet", p.rooms || p.room_count);
  add("Pinta-ala", p.size_m2 ? `${fmtNum(p.size_m2)} m²` : null);
  add("Kerros", p.floor);
  add("Vuokra", l.rent != null ? `${fmtNum(l.rent)} €/kk` : null);
  add("Vakuus", l.deposit != null ? `${fmtNum(l.deposit)} €` : null);
  add("Vapautuu", l.available_from ? fmtDay(l.available_from) + (l.available_note ? ` (${l.available_note})` : "") : l.available_note);
  add("Sopimus", l.lease_type === "maaraaikainen" ? `Määräaikainen${l.lease_end ? ` ${fmtDay(l.lease_end)} asti` : ""}` : "Toistaiseksi voimassa oleva");
  add("Vesimaksu", l.water_fee);
  add("Sähkö", l.electricity);
  add("Nettiyhteys", l.internet);
  add("Sauna", l.sauna);
  add("Pysäköinti", l.parking);
  add("Kalustettu", l.furnished ? "Kyllä" : null);
  add("Lemmikit", l.pets);
  add("Tupakointi", l.smoking);
  add("Muut maksut", l.other_fees);
  add("Näyttö", l.viewing_info);
  return f;
}

/** Koko ilmoitus tekstinä (kopioitavaksi esim. Vuokraoveen tai Vuokranetiin, kunnes suora julkaisu on käytössä). */
export function adPlainText(l: RentalListing, p: RentalPropertyBase): string {
  const head = l.headline || defaultHeadline(p);
  const facts = adFacts(l, p).map((x) => `${x.label}: ${x.value}`).join("\n");
  return [head, "", (l.description ?? "").trim(), "", facts].filter((x, i, a) => !(x === "" && a[i - 1] === "")).join("\n").trim();
}

/** Mitä ilmoituksesta puuttuu ennen hakuun laittoa. Samat pakolliset tiedot, joita vuokraportaalit vaativat. */
export function listingMissing(l: RentalListing, p: RentalPropertyBase, imageCount: number): string[] {
  const m: string[] = [];
  if (!p.address) m.push("osoite");
  if (!p.city) m.push("kaupunki");
  if (!p.size_m2) m.push("pinta-ala");
  if (!p.rooms && !p.room_count) m.push("huoneet");
  if (l.rent == null) m.push("vuokra");
  if (l.deposit == null) m.push("vakuus");
  if (!l.available_from && !l.available_note) m.push("vapautuminen");
  if (!l.description || l.description.trim().length < 40) m.push("ilmoitusteksti");
  if (imageCount === 0) m.push("kuvat");
  return m;
}

export const stageOrder = (s: ApplicantStage) => APPLICANT_STAGES.indexOf(s);
