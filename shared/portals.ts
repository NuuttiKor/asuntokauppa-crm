// Kohteiden julkaisu Etuoveen, Oikotielle ja Vuokraoveen.
//
// Kaikki kolme portaalia hakevat kohteet itse CRM:n tarjoamasta osoitteesta (HTTP-nouto, täysaineisto):
//   Etuovi    realty2-XML   (Alma: EO_realty2_xml_definitions_fin.xls, saate_asunnot.pdf)
//   Vuokraovi canonical-XML (Alma: Vuokraovi Material Transfer Description 1.4.7, canonical_model.xsd)
//   Oikotie   Apartments-XML (Oikotie Asunnot - Aineistonsiirron kuvaus, päivitetty 1.10.2026)
// Täysaineistossa on aina kaikki portaalissa näkyväksi tarkoitetut kohteet. Kohde, joka puuttuu
// aineistosta, poistuu portaalista seuraavalla haulla. Siksi CRM:ään ei tarvita ajastusta.
//
// Tämä tiedosto on yhteinen käyttöliittymälle ja Workerille: portaalit, lisätiedot, joita portaalit
// tarvitsevat sivuston kenttien lisäksi, ja tarkistus siitä, mitä kohteelta vielä puuttuu.

export const PORTALS = ["etuovi", "oikotie", "vuokraovi", "oikotie_vuokra"] as const;
export type Portal = (typeof PORTALS)[number];

export const PORTAL_LABELS: Record<Portal, string> = {
  etuovi: "Etuovi.com",
  oikotie: "Oikotie (myynti)",
  vuokraovi: "Vuokraovi.com",
  oikotie_vuokra: "Oikotie (vuokra)",
};

/** Myynti-ilmoitukset tulevat kohteen myyntitiedoista, vuokrailmoitukset kohteen vuokrailmoituksesta. */
export const PORTAL_KIND: Record<Portal, "myynti" | "vuokra"> = {
  etuovi: "myynti",
  oikotie: "myynti",
  vuokraovi: "vuokra",
  oikotie_vuokra: "vuokra",
};

/** Syöte, josta portaali hakee kohteet. Oikotien myynti- ja vuokrakohteet ovat samassa aineistossa. */
export const PORTAL_FEED: Record<Portal, "etuovi" | "oikotie" | "vuokraovi"> = {
  etuovi: "etuovi",
  oikotie: "oikotie",
  vuokraovi: "vuokraovi",
  oikotie_vuokra: "oikotie",
};
export const FEEDS = ["etuovi", "oikotie", "vuokraovi"] as const;
export type Feed = (typeof FEEDS)[number];
export const FEED_LABELS: Record<Feed, string> = { etuovi: "Etuovi", oikotie: "Oikotie", vuokraovi: "Vuokraovi" };

// ---------------------------------------------------------------------------
// Asetukset (ylläpitäjä, Asetukset → Portaalit). Tunnukset tulevat portaaleilta.
// ---------------------------------------------------------------------------

export type FeedStage = "pois" | "testi" | "tuotanto";
export const STAGE_LABELS: Record<FeedStage, string> = { pois: "Pois päältä", testi: "Testissä", tuotanto: "Käytössä" };

export interface PortalSettings {
  etuovi: { stage: FeedStage; transfer_group: string; office_code: string };
  oikotie: { stage: FeedStage; vendor_id: string };
  vuokraovi: { stage: FeedStage; office_code: string };
  /** Yhteyshenkilö, joka näytetään ilmoituksella. Yhteydenotot portaaleista tulevat tähän sähköpostiin. */
  contact: { name: string; title: string; email: string; phone: string; image_url: string };
}

export function defaultSettings(): PortalSettings {
  return {
    etuovi: { stage: "pois", transfer_group: "", office_code: "" },
    oikotie: { stage: "pois", vendor_id: "" },
    vuokraovi: { stage: "pois", office_code: "" },
    contact: { name: "", title: "", email: "", phone: "", image_url: "" },
  };
}

const str = (v: unknown, n = 200) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const stage = (v: unknown): FeedStage => (v === "testi" || v === "tuotanto" ? v : "pois");

export function cleanSettings(raw: unknown): PortalSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, Record<string, unknown> | undefined>;
  const e = r.etuovi ?? {}, o = r.oikotie ?? {}, v = r.vuokraovi ?? {}, c = r.contact ?? {};
  return {
    etuovi: { stage: stage(e.stage), transfer_group: str(e.transfer_group, 100), office_code: str(e.office_code, 100) },
    oikotie: { stage: stage(o.stage), vendor_id: str(o.vendor_id, 100) },
    vuokraovi: { stage: stage(v.stage), office_code: str(v.office_code, 100) },
    contact: {
      name: str(c.name), title: str(c.title), email: str(c.email, 100), phone: str(c.phone, 50),
      image_url: /^https:\/\//.test(str(c.image_url, 500)) ? str(c.image_url, 500) : "",
    },
  };
}

/** Mitä syötteen tunnuksista puuttuu (tyhjä = valmis). */
export function settingsMissing(s: PortalSettings, feed: Feed): string[] {
  const m: string[] = [];
  if (feed === "etuovi") {
    if (!s.etuovi.transfer_group) m.push("siirtotunnus (transferGroup)");
    if (!s.etuovi.office_code) m.push("toimipisteen siirtotunnus");
  } else if (feed === "oikotie") {
    if (!s.oikotie.vendor_id) m.push("yritystunnus (VendorIdentifier)");
  } else if (!s.vuokraovi.office_code) m.push("toimipisteen tunnus (source_office)");
  if (!s.contact.email) m.push("yhteydenottojen sähköposti");
  return m;
}

// ---------------------------------------------------------------------------
// Portaalien lisätiedot kohteelle (properties.portal_data, JSON).
// Sivuston kentät (osoite, hinnat, vastikkeet, huonejako, myyntiteksti…) ovat kohteen omissa sarakkeissa.
// ---------------------------------------------------------------------------

export type PortalFieldType = "text" | "long" | "int" | "num" | "select" | "date";
export interface PortalField {
  key: string;
  label: string;
  type: PortalFieldType;
  group: string;
  options?: [string, string][];
  hint?: string;
  placeholder?: string;
}

export const CONDITIONS: [string, string][] = [["hyva", "Hyvä"], ["tyydyttava", "Tyydyttävä"], ["valttava", "Välttävä"], ["ei_luokiteltu", "Ei luokiteltu"]];
export const YES_NO: [string, string][] = [["kylla", "Kyllä"], ["ei", "Ei"]];
export const SAUNA: [string, string][] = [["oma", "Oma sauna"], ["taloyhtio", "Taloyhtiön sauna"], ["ei", "Ei saunaa"]];
export const ENERGY_CERT: [string, string][] = [["on", "On"], ["ei_edellyteta", "Ei lain edellyttämä"], ["ei", "Ei ole"]];
export const MATERIALS: [string, string][] = [
  ["betoni", "Betoni"], ["elementti", "Elementti"], ["tiili", "Tiili"], ["puu", "Puu"], ["hirsi", "Hirsi"], ["kivi", "Kivi"], ["teras", "Teräs"], ["muu", "Muu"],
];
export const HEATING: [string, string][] = [
  ["kauko", "Kaukolämpö"], ["sahko", "Sähkö"], ["maalampo", "Maalämpö"], ["oljy", "Öljy"], ["puu", "Puu"], ["ilmalampopumppu", "Ilmalämpöpumppu"],
  ["ilmavesilampopumppu", "Ilma-vesilämpöpumppu"], ["poistoilmalampopumppu", "Poistoilmalämpöpumppu"], ["maakaasu", "Maakaasu"], ["muu", "Muu"],
];

export const PORTAL_FIELDS: PortalField[] = [
  { key: "otsikko", label: "Ilmoituksen otsikko", type: "text", group: "Ilmoitus", hint: "Tyhjänä otsikoksi tulee huoneet ja kaupunginosa, esim. Kaksio, Kortepohja.", placeholder: "Valmiiksi vuokrattu kaksio" },
  { key: "lisatiedot", label: "Muut lisätiedot", type: "long", group: "Ilmoitus", hint: "Näkyy portaalissa lisätietoina. Esittelyteksti tulee Myyntisivun myyntitekstistä." },

  { key: "kunto", label: "Asunnon kunto", type: "select", group: "Asunto", options: CONDITIONS },
  { key: "muu_pinta_ala", label: "Muut tilat m²", type: "num", group: "Asunto", hint: "Esim. varastot asunnon ulkopuolella. Asuinpinta-ala tulee Myyntisivulta." },
  { key: "sauna", label: "Sauna", type: "select", group: "Asunto", options: SAUNA },
  { key: "parveke", label: "Parveke", type: "select", group: "Asunto", options: YES_NO },
  { key: "parveke_kuvaus", label: "Parvekkeen kuvaus", type: "text", group: "Asunto", placeholder: "Lasitettu länsiparveke" },
  { key: "keittio", label: "Keittiö", type: "text", group: "Asunto", placeholder: "Liesi, jääkaappi-pakastin, astianpesukone" },
  { key: "kylpyhuone", label: "Kylpyhuone ja WC", type: "text", group: "Asunto", placeholder: "Suihku, WC, pesukoneliitäntä" },
  { key: "sailytys", label: "Säilytystilat", type: "text", group: "Asunto", placeholder: "Kellarikomero, vaatehuone" },
  { key: "vuokrattu", label: "Asunto on vuokrattu", type: "select", group: "Asunto", options: YES_NO, hint: "Sijoitusasunnoilla nykyinen vuokra tulee Myyntisivun vuokrakentästä." },
  { key: "vapautuminen", label: "Vapautuminen", type: "text", group: "Asunto", placeholder: "Vuokrasopimuksen mukaan" },

  { key: "rakennusvuosi", label: "Rakennusvuosi", type: "int", group: "Rakennus ja taloyhtiö", placeholder: "1985" },
  { key: "kerroksia", label: "Kerroksia talossa", type: "int", group: "Rakennus ja taloyhtiö", hint: "Tyhjänä luetaan Kerros-kentästä, esim. 3/4." },
  { key: "hissi", label: "Hissi", type: "select", group: "Rakennus ja taloyhtiö", options: YES_NO },
  { key: "rakennusmateriaali", label: "Rakennusmateriaali", type: "select", group: "Rakennus ja taloyhtiö", options: MATERIALS },
  { key: "lammitys", label: "Lämmitys", type: "select", group: "Rakennus ja taloyhtiö", options: HEATING },
  { key: "energiatodistus", label: "Energiatodistus", type: "select", group: "Rakennus ja taloyhtiö", options: ENERGY_CERT },
  { key: "energialuokka", label: "Energialuokka", type: "text", group: "Rakennus ja taloyhtiö", placeholder: "C2018", hint: "Kirjain ja todistuksen versio, esim. C2018 tai E2013." },
  { key: "isannointi", label: "Isännöinti", type: "text", group: "Rakennus ja taloyhtiö", placeholder: "Isännöinti Oy, 010 123 4567" },
  { key: "huolto", label: "Kiinteistön huolto", type: "text", group: "Rakennus ja taloyhtiö" },
  { key: "tehdyt_remontit", label: "Tehdyt remontit", type: "long", group: "Rakennus ja taloyhtiö", placeholder: "2019 julkisivuremontti\n2015 vesikatto uusittu" },
  { key: "tulevat_remontit", label: "Tulevat remontit", type: "long", group: "Rakennus ja taloyhtiö" },
  { key: "tontin_pinta_ala", label: "Tontin pinta-ala m²", type: "num", group: "Rakennus ja taloyhtiö" },
  { key: "autopaikka", label: "Autopaikat", type: "text", group: "Rakennus ja taloyhtiö", placeholder: "Pihapaikkoja vuokrattavissa taloyhtiöltä" },

  { key: "vesimaksu", label: "Vesimaksu €/hlö/kk", type: "num", group: "Kustannukset" },
  { key: "muut_maksut", label: "Muut maksut", type: "text", group: "Kustannukset", placeholder: "Sähkö oman sopimuksen mukaan" },

  { key: "palvelut", label: "Palvelut", type: "long", group: "Sijainti", placeholder: "Kauppa 300 m, päiväkoti 500 m" },
  { key: "liikenneyhteydet", label: "Liikenneyhteydet", type: "long", group: "Sijainti", placeholder: "Bussipysäkki 100 m, keskustaan 3 km" },
];
export const PORTAL_GROUPS = ["Ilmoitus", "Asunto", "Rakennus ja taloyhtiö", "Kustannukset", "Sijainti"];

export type PortalData = Record<string, string | number | null>;

const FIELD_BY_KEY = new Map(PORTAL_FIELDS.map((f) => [f.key, f]));
export const ENERGY_RE = /^[A-H](2007|2013|2018)?$/;

/** Siivoaa käyttäjän antamat lisätiedot. Palauttaa virheen tekstinä, jos arvo ei kelpaa. */
export function cleanPortalData(raw: unknown, base: PortalData = {}): { data: PortalData; error?: string } {
  const data: PortalData = { ...base };
  if (!raw || typeof raw !== "object") return { data };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const f = FIELD_BY_KEY.get(k);
    if (!f) continue;
    if (v === null || v === undefined || String(v).trim() === "") { delete data[k]; continue; }
    const s = String(v).trim();
    if (f.type === "int" || f.type === "num") {
      const n = Number(s.replace(/\s/g, "").replace(",", "."));
      if (!Number.isFinite(n) || n < 0) return { data, error: `${f.label}: anna luku` };
      if (f.key === "rakennusvuosi" && (n < 1700 || n > 2100)) return { data, error: "Rakennusvuosi: anna vuosi neljällä numerolla" };
      data[k] = f.type === "int" ? Math.round(n) : Math.round(n * 100) / 100;
    } else if (f.type === "select") {
      if (!f.options!.some(([val]) => val === s)) return { data, error: `${f.label}: tuntematon valinta` };
      data[k] = s;
    } else if (f.type === "date") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { data, error: `${f.label}: anna päivämäärä` };
      data[k] = s;
    } else if (f.key === "energialuokka") {
      const e = s.toUpperCase().replace(/\s/g, "");
      if (!ENERGY_RE.test(e)) return { data, error: "Energialuokka: anna esim. C2018 tai E2013" };
      data[k] = e;
    } else {
      data[k] = s.slice(0, f.type === "long" ? 5000 : 300);
    }
  }
  return { data };
}

export function parsePortalData(v: unknown): PortalData {
  try {
    const o = JSON.parse(String(v ?? "{}"));
    return o && typeof o === "object" && !Array.isArray(o) ? (o as PortalData) : {};
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Kohteen tietojen tulkinta portaalien sanastoon
// ---------------------------------------------------------------------------

export type HouseKind = "kerrostalo" | "rivitalo" | "omakotitalo" | "paritalo" | "erillistalo" | "luhtitalo" | "puutalo";

/** Kohteen vapaamuotoinen tyyppi (esim. "Kerrostalo", "kt", "rivitalokaksio") portaalien talotyypiksi. */
export function houseKind(t: string | null | undefined): HouseKind | null {
  const s = String(t ?? "").toLowerCase().replace(/\s/g, "");
  if (!s) return null;
  if (/luhti/.test(s)) return "luhtitalo";
  if (/puutalo/.test(s)) return "puutalo";
  if (/rivi|^rt$|^rt[^a-z]/.test(s)) return "rivitalo";
  if (/pari|^pt$/.test(s)) return "paritalo";
  if (/erillis|^et$/.test(s)) return "erillistalo";
  if (/omakoti|^okt$|^ok$/.test(s)) return "omakotitalo";
  if (/kerros|^kt$|kerrostalo|asunto|huoneisto|yksiö|kaksio|kolmio/.test(s)) return "kerrostalo";
  return null;
}

const ROOM_WORDS: [RegExp, number][] = [[/yksi[öo]/, 1], [/kaksio/, 2], [/kolmio/, 3], [/neli[öo]/, 4]];

/** Huoneiden lukumäärä kentistä "kaksio", "2", "2h+k" tai "3h+kk+s". */
export function roomCount(roomCountField: string | null | undefined, rooms?: string | null): number | null {
  for (const v of [roomCountField, rooms]) {
    const s = String(v ?? "").toLowerCase().trim();
    if (!s) continue;
    const m = s.match(/^(\d{1,2})/);
    if (m) return Math.max(1, Math.min(99, Number(m[1])));
    for (const [re, n] of ROOM_WORDS) if (re.test(s)) return n;
  }
  return null;
}

/** Kerros-kentästä "3/4", "3. krs", "3" -> { floor: 3, count: 4 }. */
export function parseFloor(v: string | null | undefined): { floor: number | null; count: number | null } {
  const s = String(v ?? "");
  const m = s.match(/(\d{1,3})\s*(?:\/|krs\s*\/|\.?\s*krs.*?\/)\s*(\d{1,3})/i);
  if (m) return { floor: Number(m[1]), count: Number(m[2]) };
  const one = s.match(/(\d{1,3})/);
  return { floor: one ? Number(one[1]) : null, count: null };
}

/** Tontti-kenttä "Oma" / "Vuokra" / "vuokratontti" / "valinnainen". */
export function plotKind(v: string | null | undefined): "oma" | "vuokra" | "valinnainen" | null {
  const s = String(v ?? "").toLowerCase();
  if (!s.trim()) return null;
  if (/valinn/.test(s)) return "valinnainen";
  if (/vuokr/.test(s)) return "vuokra";
  if (/oma/.test(s)) return "oma";
  return null;
}

// ---------------------------------------------------------------------------
// Valmiustarkistus: mitä kohteelta puuttuu ennen kuin portaali hyväksyy sen
// ---------------------------------------------------------------------------

/** Kohteen tiedot, joista ilmoitus koostetaan (properties-rivin osajoukko). */
export interface PortalPropertyBase {
  id: number;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  district: string | null;
  property_type: string | null;
  room_count: string | null;
  rooms: string | null;
  size_m2: number | null;
  price: number | null;
  sale_price: number | null;
  company_loan: number | null;
  maintenance_fee: number | null;
  financing_fee: number | null;
  rent: number | null;
  floor: string | null;
  housing_company: string | null;
  plot: string | null;
  plot_rent: number | null;
  sales_text: string | null;
  image_url: string | null;
  status: string;
  site_url: string | null;
}

/** Puuttuvat tiedot portaalikohtaisesti. Vuokrailmoituksen tiedot tarkistetaan erikseen (rentalMissing). */
export function saleMissing(p: PortalPropertyBase, images: number): string[] {
  const m: string[] = [];
  if (!p.address) m.push("osoite");
  if (!p.city) m.push("kaupunki");
  if (!houseKind(p.property_type)) m.push("talotyyppi (Kerrostalo, Rivitalo, Omakotitalo…)");
  if (!p.price) m.push("velaton hinta");
  if (!p.size_m2) m.push("pinta-ala");
  if (!roomCount(p.room_count, p.rooms)) m.push("huoneita");
  if (!p.sales_text) m.push("myyntiteksti");
  if (!images && !p.image_url) m.push("kuvat");
  return m;
}

export function rentalMissing(p: PortalPropertyBase, rent: number | null, images: number): string[] {
  const m: string[] = [];
  if (!p.address) m.push("osoite");
  if (!p.city) m.push("kaupunki");
  if (!houseKind(p.property_type)) m.push("talotyyppi (Kerrostalo, Rivitalo, Omakotitalo…)");
  if (!rent) m.push("vuokra");
  if (!p.size_m2) m.push("pinta-ala");
  if (!images && !p.image_url) m.push("kuvat");
  return m;
}

/** Myyntikohde näkyy portaalissa, kun se on markkinoinnissa tai varattu. Myyty ja arkistoitu poistuvat. */
export const SALE_VISIBLE_STATUSES = ["markkinoinnissa", "varattu"];

// ---------------------------------------------------------------------------
// Rajapinnan muodot
// ---------------------------------------------------------------------------

export interface PortalRow {
  portal: Portal;
  enabled: boolean;
  /** Näkyykö kohde portaalin syötteessä juuri nyt (päällä + tila + syöte käytössä). */
  in_feed: boolean;
  missing: string[];
  /** Miksi kohde ei ole syötteessä, vaikka se on valittu. */
  reason: string | null;
  first_enabled_at: string | null;
}

export interface PropertyPortals {
  portal_data: PortalData;
  rows: PortalRow[];
  has_rental: boolean;
  rental_status: string | null;
  images: number;
  linear: boolean;
  settings: { etuovi: FeedStage; oikotie: FeedStage; vuokraovi: FeedStage };
}

export interface FeedFetch {
  feed: Feed;
  at: string;
  items: number;
  user_agent: string | null;
}

export interface PortalStatus {
  settings: PortalSettings;
  feeds: { feed: Feed; url: string | null; missing: string[]; items: number; last_fetch: FeedFetch | null }[];
  recent: FeedFetch[];
  token_ready: boolean;
}
