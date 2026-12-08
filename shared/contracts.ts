// Kauppakirjat: kenttämäärittelyt, oletuspohjat ja pohjan muuntaminen tulostettavaksi HTML:ksi.
// Sama koodi ajetaan sekä selaimessa (esikatselu ja tulostus) että Workerissa (oletuspohjien luonti).

export const CONTRACT_KINDS = ["asunto_osake", "kiinteisto", "muu"] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];
export const CONTRACT_KIND_LABELS: Record<ContractKind, string> = {
  asunto_osake: "Asunto-osakkeen kauppa",
  kiinteisto: "Kiinteistön kauppa",
  muu: "Muu sopimus",
};

export const CONTRACT_STATUSES = ["luonnos", "tarkistettavana", "valmis", "allekirjoitettu", "peruttu"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];
export const CONTRACT_STATUS_LABELS: Record<ContractStatus, string> = {
  luonnos: "Luonnos",
  tarkistettavana: "Tarkistettavana",
  valmis: "Valmis allekirjoitettavaksi",
  allekirjoitettu: "Allekirjoitettu",
  peruttu: "Peruttu",
};
/** Tiloissa, joissa kauppakirjaa ei voi enää muokata (tilan voi vaihtaa takaisin). */
export const LOCKED_STATUSES: ContractStatus[] = ["allekirjoitettu", "peruttu"];
/** Tulosteeseen tulee LUONNOS-vesileima näissä tiloissa. */
export const DRAFT_STATUSES: ContractStatus[] = ["luonnos", "tarkistettavana"];

export interface Party {
  nimi?: string;
  hetu?: string;
  osoite?: string;
  puhelin?: string;
  email?: string;
  osuus?: string;
  contact_id?: number | null;
}

export type ContractData = Record<string, unknown> & { myyjat?: Party[]; ostajat?: Party[] };

export interface ContractTemplate {
  id: number;
  name: string;
  kind: ContractKind;
  body: string;
  is_default: number;
  default_key: string | null;
  archived: number;
  approved_by: number | null;
  approved_at: string | null;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface Contract {
  id: number;
  title: string;
  kind: ContractKind;
  status: ContractStatus;
  property_id: number | null;
  template_id: number | null;
  template_name: string | null;
  template_approved: number;
  body: string;
  data: ContractData;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  signed_at: string | null;
  printed_at: string | null;
  property_title?: string | null;
}

// ---------------------------------------------------------------------------
// Kentät
// ---------------------------------------------------------------------------

export type FieldType = "text" | "textarea" | "eur" | "number" | "date" | "select";
export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  hint?: string;
  options?: string[];
  /** Arkaluonteinen: arvoa ei kirjata tapahtumalokiin. */
  sensitive?: boolean;
  /** Täytetään automaattisesti, jos kenttä on tyhjä. */
  computed?: boolean;
  kinds?: ContractKind[];
  /** Kohteen kenttä, josta arvo esitäytetään. */
  fromProperty?: string;
  defaultValue?: string;
}
export interface FieldGroup {
  title: string;
  fields: FieldDef[];
}

export const PARTY_FIELDS: FieldDef[] = [
  { key: "nimi", label: "Nimi", type: "text" },
  { key: "hetu", label: "Henkilötunnus tai Y-tunnus", type: "text", sensitive: true },
  { key: "osoite", label: "Osoite", type: "text" },
  { key: "puhelin", label: "Puhelin", type: "text" },
  { key: "email", label: "Sähköposti", type: "text" },
  { key: "osuus", label: "Omistusosuus", type: "text", hint: "esim. 1/2" },
];

const AO: ContractKind[] = ["asunto_osake"];
const KI: ContractKind[] = ["kiinteisto"];

export const FIELD_GROUPS: FieldGroup[] = [
  {
    title: "Kaupan kohde",
    fields: [
      { key: "kohde_osoite", label: "Osoite", type: "text", fromProperty: "address" },
      { key: "postinumero", label: "Postinumero", type: "text", fromProperty: "postal_code" },
      { key: "kaupunki", label: "Kunta / kaupunki", type: "text", fromProperty: "city" },
      { key: "huoneistotyyppi", label: "Huoneistotyyppi", type: "text", fromProperty: "rooms", kinds: AO },
      { key: "pinta_ala", label: "Pinta-ala (m²)", type: "number", fromProperty: "size_m2", kinds: AO },
      { key: "yhtio_nimi", label: "Taloyhtiön nimi", type: "text", kinds: AO, hint: "esim. Asunto Oy Esimerkki" },
      { key: "yhtio_ytunnus", label: "Taloyhtiön Y-tunnus", type: "text", kinds: AO },
      { key: "huoneisto_nro", label: "Huoneiston numero", type: "text", kinds: AO, hint: "esim. A 12" },
      { key: "osakkeet_numerot", label: "Osakkeiden numerot", type: "text", kinds: AO, hint: "esim. 1001–1500" },
      { key: "osakkeiden_lukumaara", label: "Osakkeiden lukumäärä", type: "number", kinds: AO },
      {
        key: "omistuksen_kirjaus", label: "Omistuksen kirjaus", type: "select", kinds: AO,
        options: [
          "Osakkeet on merkitty Maanmittauslaitoksen ylläpitämään osakehuoneistorekisteriin.",
          "Osakkeista on annettu paperinen osakekirja, joka luovutetaan ostajalle siirtomerkinnöin varustettuna.",
        ],
        defaultValue: "Osakkeet on merkitty Maanmittauslaitoksen ylläpitämään osakehuoneistorekisteriin.",
      },
      { key: "kiinteistotunnus", label: "Kiinteistötunnus", type: "text", kinds: KI, hint: "esim. 091-001-0001-0001" },
      { key: "kiinteiston_nimi", label: "Kiinteistön nimi", type: "text", kinds: KI },
      { key: "kiinteiston_pinta_ala", label: "Kiinteistön pinta-ala", type: "text", kinds: KI, hint: "esim. 1 200 m²" },
      { key: "rakennukset", label: "Rakennukset", type: "textarea", kinds: KI, hint: "esim. omakotitalo (rv. 1985, 120 m²), autotalli" },
      { key: "irtaimisto", label: "Kauppaan kuuluva irtaimisto", type: "textarea" },
    ],
  },
  {
    title: "Kauppahinta ja maksu",
    fields: [
      { key: "velaton_hinta", label: "Velaton hinta", type: "eur", kinds: AO, fromProperty: "price" },
      { key: "velkaosuus", label: "Osuus taloyhtiön lainasta", type: "eur", kinds: AO },
      { key: "velkaosuus_pvm", label: "Velkaosuus päivältä", type: "date", kinds: AO },
      { key: "kauppahinta", label: "Kauppahinta", type: "eur", computed: true, hint: "Asunto-osakkeissa lasketaan: velaton hinta − velkaosuus" },
      { key: "kasiraha", label: "Käsiraha", type: "eur" },
      { key: "kasiraha_pvm", label: "Käsiraha maksettu", type: "date" },
      { key: "loppukauppahinta", label: "Loppukauppahinta", type: "eur", computed: true, hint: "Lasketaan: kauppahinta − käsiraha" },
      { key: "maksupaiva", label: "Maksupäivä", type: "date" },
      { key: "myyjan_tili", label: "Myyjän tilinumero (IBAN)", type: "text" },
      { key: "maksuehdot", label: "Muut maksuehdot", type: "textarea" },
      { key: "varainsiirtovero_prosentti", label: "Varainsiirtovero %", type: "text", hint: "Tarkista ajantasainen verokanta vero.fi:stä" },
    ],
  },
  {
    title: "Hallinta, vastikkeet ja kulut",
    fields: [
      { key: "hallinta_pvm", label: "Hallinnan luovutus", type: "date" },
      { key: "hallinta_klo", label: "Kellonaika", type: "text", hint: "esim. 12.00" },
      { key: "hoitovastike", label: "Hoitovastike / kk", type: "eur", kinds: AO },
      { key: "rahoitusvastike", label: "Rahoitusvastike / kk", type: "eur", kinds: AO },
      { key: "kiinteistovero_jako", label: "Kiinteistöveron jako", type: "textarea", kinds: KI },
      { key: "rasitteet", label: "Rasitteet ja käyttöoikeudet", type: "textarea", kinds: KI },
      { key: "kiinnitykset", label: "Kiinnitykset ja panttikirjat", type: "textarea", kinds: KI },
    ],
  },
  {
    title: "Kunto ja ehdot",
    fields: [
      { key: "tiedossa_olevat_viat", label: "Myyjän ilmoittamat viat ja puutteet", type: "textarea" },
      { key: "korjaukset", label: "Päätetyt tai tiedossa olevat korjaukset", type: "textarea" },
      { key: "erityisehdot", label: "Erityiset ehdot", type: "textarea" },
      { key: "liitteet", label: "Liitteet ja luovutetut asiakirjat", type: "textarea" },
    ],
  },
  {
    title: "Kaupanteko",
    fields: [
      { key: "kauppapaikka", label: "Paikka", type: "text", fromProperty: "city" },
      { key: "kauppapaiva", label: "Päivämäärä", type: "date" },
      { key: "kappaleet", label: "Kappaleiden määrä", type: "text", defaultValue: "kolme (3)" },
      { key: "kaupanvahvistaja", label: "Kaupanvahvistaja", type: "text", kinds: KI },
      { key: "valittaja_nimi", label: "Välittäjä", type: "text", hint: "jätä tyhjäksi, jos kaupassa ei ole välittäjää" },
      { key: "valittaja_lisatiedot", label: "Välittäjän tiedot", type: "text", hint: "esim. LKV-nimi, Y-tunnus" },
    ],
  },
];

export const ALL_FIELDS: FieldDef[] = FIELD_GROUPS.flatMap((g) => g.fields);
export const FIELD_BY_KEY: Record<string, FieldDef> = Object.fromEntries(ALL_FIELDS.map((f) => [f.key, f]));
export const LIST_KEYS = ["myyjat", "ostajat"] as const;
const LIST_LABELS: Record<string, string> = { myyjat: "Myyjä", ostajat: "Ostaja" };
/** Erikoismerkinnät, jotka eivät ole syötettäviä kenttiä. */
export const SPECIAL_KEYS = ["allekirjoitukset", "myyjat_nimet", "ostajat_nimet", "nro", "sivunvaihto", "kohde_id"];

export const fieldsForKind = (kind: ContractKind) => ALL_FIELDS.filter((f) => !f.kinds || f.kinds.includes(kind));

/** Arvaa kohdetyypistä, kumpaa pohjaa kannattaa käyttää. */
export function suggestKind(propertyType: string | null | undefined): ContractKind {
  const t = (propertyType ?? "").toLowerCase();
  if (/(omakoti|tontti|kiinteist|mökki|mokki|vapaa-ajan|maatila|erillistalo)/.test(t)) return "kiinteisto";
  return "asunto_osake";
}

/** Uuden kauppakirjan esitäytetyt tiedot kohteesta. */
export function initialData(kind: ContractKind, property?: Record<string, unknown> | null): ContractData {
  const data: ContractData = { myyjat: [{}], ostajat: [{}] };
  for (const f of fieldsForKind(kind)) {
    if (f.defaultValue) data[f.key] = f.defaultValue;
    const v = f.fromProperty && property ? property[f.fromProperty] : null;
    if (v !== null && v !== undefined && v !== "") data[f.key] = typeof v === "number" ? String(v) : v;
  }
  // Kiinteistökaupassa kohteen hinta on suoraan kauppahinta (ei taloyhtiölainaa).
  if (kind !== "asunto_osake" && property?.price != null) data.kauppahinta = String(property.price);
  data.varainsiirtovero_prosentti = kind === "kiinteisto" ? "3" : "1,5";
  data.kauppapaiva = new Date().toISOString().slice(0, 10);
  return data;
}

// ---------------------------------------------------------------------------
// Muotoilu
// ---------------------------------------------------------------------------

export function parseNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/\s| |€/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

export function formatEur(v: unknown): string {
  const n = parseNumber(v);
  if (n === null) return String(v ?? "");
  return new Intl.NumberFormat("fi-FI", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n) + " euroa";
}

export function formatDate(v: unknown): string {
  const s = String(v ?? "");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : s;
}

/** Laskee tyhjiksi jätetyt laskennalliset kentät (kauppahinta, loppukauppahinta). */
export function withComputed(data: ContractData, kind: ContractKind): ContractData {
  const out: ContractData = { ...data };
  const isEmpty = (k: string) => out[k] === undefined || out[k] === null || out[k] === "";
  if (isEmpty("kauppahinta") && kind === "asunto_osake") {
    const vh = parseNumber(out.velaton_hinta);
    if (vh !== null) out.kauppahinta = String(Math.round((vh - (parseNumber(out.velkaosuus) ?? 0)) * 100) / 100);
  }
  if (isEmpty("loppukauppahinta")) {
    const kh = parseNumber(out.kauppahinta);
    if (kh !== null) out.loppukauppahinta = String(Math.round((kh - (parseNumber(out.kasiraha) ?? 0)) * 100) / 100);
  }
  const names = (l?: Party[]) => (l ?? []).map((p) => p.nimi).filter(Boolean).join(" ja ");
  out.myyjat_nimet = names(out.myyjat);
  out.ostajat_nimet = names(out.ostajat);
  return out;
}

// ---------------------------------------------------------------------------
// Tunnusten tarkistus (varoitukset, ei estä tallennusta)
// ---------------------------------------------------------------------------

export function checkHetuOrYtunnus(v: string): string | null {
  const s = v.trim().toUpperCase();
  if (!s) return null;
  const y = /^(\d{7})-(\d)$/.exec(s);
  if (y) {
    const w = [7, 9, 10, 5, 8, 4, 2];
    const sum = y[1].split("").reduce((a, d, i) => a + Number(d) * w[i], 0);
    let check = 11 - (sum % 11);
    if (check === 11) check = 0;
    return check === 10 || check !== Number(y[2]) ? "Y-tunnuksen tarkiste ei täsmää" : null;
  }
  const h = /^(\d{6})([-+A-FU-Y])(\d{3})([0-9A-Y])$/.exec(s);
  if (!h) return "Tarkista muoto (henkilötunnus 010190-123A tai Y-tunnus 1234567-8)";
  const chars = "0123456789ABCDEFHJKLMNPRSTUVWXY";
  return chars[Number(h[1] + h[3]) % 31] === h[4] ? null : "Henkilötunnuksen tarkistusmerkki ei täsmää";
}

// ---------------------------------------------------------------------------
// Pohjan muuntaminen HTML:ksi
//
// Merkinnät:
//   # Otsikko, ## Väliotsikko, - luettelo, **lihavoitu**, tyhjä rivi = uusi kappale
//   {{kentta}}                 kentän arvo
//   {{#kentta}} … {{/kentta}}  näytetään vain, jos kenttä on täytetty
//   {{^kentta}} … {{/kentta}}  näytetään vain, jos kenttä on tyhjä
//   {{#myyjat}} … {{/myyjat}}  toistetaan jokaiselle myyjälle (sama ostajille)
//   {{allekirjoitukset}}       allekirjoitusviivat kaikille osapuolille
//   {{sivunvaihto}}            uusi sivu tulosteessa
// ---------------------------------------------------------------------------

export interface RenderResult {
  html: string;
  missing: string[];
  placeholders: string[];
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const filled = (v: unknown) =>
  Array.isArray(v) ? v.some((x) => x && Object.values(x).some((y) => y !== "" && y != null)) : v !== undefined && v !== null && String(v).trim() !== "";

/** Kaikki pohjassa käytetyt kenttänimet (muut kuin listojen sisäiset). */
export function templatePlaceholders(body: string): string[] {
  const keys = new Set<string>();
  const stack: string[] = [];
  const re = /\{\{\s*([#^/]?)\s*([a-zA-Z0-9_åäöÅÄÖ]+)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const [, op, key] = m;
    if (op === "/") { stack.pop(); continue; }
    const inList = stack.some((s) => (LIST_KEYS as readonly string[]).includes(s));
    if (op === "#" || op === "^") stack.push(key);
    if (!inList) keys.add(key);
  }
  return [...keys];
}

/** Pohjassa olevat omat kentät, joita ei ole vakiokentissä. */
export function customPlaceholders(body: string): string[] {
  return templatePlaceholders(body).filter(
    (k) => !FIELD_BY_KEY[k] && !(LIST_KEYS as readonly string[]).includes(k) && !SPECIAL_KEYS.includes(k),
  );
}

export function labelFor(key: string): string {
  if (FIELD_BY_KEY[key]) return FIELD_BY_KEY[key].label;
  if (LIST_LABELS[key]) return LIST_LABELS[key];
  const p = PARTY_FIELDS.find((f) => f.key === key);
  if (p) return p.label;
  return key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function displayValue(key: string, v: unknown): string {
  const t = FIELD_BY_KEY[key]?.type;
  if (t === "eur") return formatEur(v);
  if (t === "date") return formatDate(v);
  if (t === "number") {
    const n = parseNumber(v);
    return n === null ? String(v) : new Intl.NumberFormat("fi-FI").format(n);
  }
  return String(v);
}

function signatureBlock(data: ContractData): string {
  const block = (role: string, list?: Party[]) =>
    (list && list.length ? list : [{}])
      .map(
        (p) => `<div class="ck-sign"><div class="ck-sign-line"></div><div class="ck-sign-role">${role}</div>
          <div class="ck-sign-name">${p.nimi ? esc(p.nimi) : "Nimenselvennys"}</div></div>`,
      )
      .join("");
  return `<div class="ck-signs">${block("Myyjä", data.myyjat)}${block("Ostaja", data.ostajat)}</div>`;
}

export function renderTemplate(body: string, rawData: ContractData, kind: ContractKind): RenderResult {
  const data = withComputed(rawData, kind);
  const missing = new Set<string>();
  const tokens: string[] = [];
  const token = (html: string) => `\u0000${tokens.push(html) - 1}\u0000`;
  // Lohkotason osat (allekirjoitukset, sivunvaihto) merkitään eri merkillä, jotta ne eivät päädy kappaleen sisään.
  const blockToken = (html: string) => `\u0001${tokens.push(html) - 1}\u0001`;
  const missingToken = (label: string) => token(`<span class="ck-missing" title="${esc(label)}">${esc(label)}</span>`);

  const resolve = (key: string, scopes: Record<string, unknown>[]) => {
    for (const s of scopes) if (key in s && filled(s[key])) return s[key];
    return undefined;
  };

  const expand = (text: string, scopes: Record<string, unknown>[], listName?: string): string => {
    // Lohkot ({{#x}} … {{/x}} ja {{^x}} … {{/x}}), käsitellään sisältä ulospäin
    const sectionRe = /\{\{\s*([#^])\s*([a-zA-Z0-9_åäöÅÄÖ]+)\s*\}\}([\s\S]*?)\{\{\s*\/\s*\2\s*\}\}/;
    let guard = 0;
    let m: RegExpExecArray | null;
    while ((m = sectionRe.exec(text)) && guard++ < 500) {
      const [whole, op, key, inner] = m;
      const value = resolve(key, scopes);
      let out = "";
      if ((LIST_KEYS as readonly string[]).includes(key) && op === "#") {
        const list = (Array.isArray(data[key]) ? (data[key] as Party[]) : []);
        const items = list.length ? list : [{}];
        out = items
          .map((item, i) => expand(inner, [{ ...item, nro: String(i + 1) }, ...scopes], key))
          .join("");
      } else if (op === "#") out = filled(value) ? expand(inner, scopes, listName) : "";
      else out = filled(value) ? "" : expand(inner, scopes, listName);
      text = text.slice(0, m.index) + out + text.slice(m.index + whole.length);
    }
    // Yksittäiset kentät
    return text.replace(/\{\{\s*([a-zA-Z0-9_åäöÅÄÖ]+)\s*\}\}/g, (_, key: string) => {
      if (key === "allekirjoitukset") return blockToken(signatureBlock(data));
      if (key === "sivunvaihto") return blockToken('<div class="ck-pagebreak"></div>');
      const v = resolve(key, scopes);
      const isParty = !!listName && PARTY_FIELDS.some((f) => f.key === key);
      const label = isParty ? `${LIST_LABELS[listName!]}: ${labelFor(key).toLowerCase()}` : labelFor(key);
      if (!filled(v)) {
        missing.add(label);
        return missingToken(label);
      }
      return token(esc(displayValue(key, v)).replace(/\n/g, "<br>"));
    });
  };

  const expanded = expand(body.replace(/\r\n/g, "\n"), [data]);
  const inline = (s: string) =>
    esc(s).replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>").replace(/[\u0000\u0001](\d+)[\u0000\u0001]/g, (_, i) => tokens[Number(i)]);

  const blocks = expanded.split(/\n\s*\n/).map((b) => b.replace(/^\n+|\n+$/g, "")).filter((b) => b.trim());
  const html = blocks
    .map((b) => {
      const lines = b.split("\n");
      if (/^#\s/.test(b) && lines.length === 1) return `<h1>${inline(b.replace(/^#\s+/, ""))}</h1>`;
      if (/^##\s/.test(b) && lines.length === 1) return `<h2>${inline(b.replace(/^##\s+/, ""))}</h2>`;
      if (lines.every((l) => /^\s*-\s/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*-\s+/, ""))}</li>`).join("")}</ul>`;
      // Otsikko + sisältö samassa lohkossa
      const out: string[] = [];
      let para: string[] = [];
      let list: string[] = [];
      const flushP = () => { if (para.length) out.push(`<p>${para.map(inline).join("<br>")}</p>`); para = []; };
      const flushL = () => { if (list.length) out.push(`<ul>${list.map((l) => `<li>${inline(l)}</li>`).join("")}</ul>`); list = []; };
      for (const l of lines) {
        if (/^##\s/.test(l)) { flushP(); flushL(); out.push(`<h2>${inline(l.replace(/^##\s+/, ""))}</h2>`); }
        else if (/^#\s/.test(l)) { flushP(); flushL(); out.push(`<h1>${inline(l.replace(/^#\s+/, ""))}</h1>`); }
        else if (/^\s*-\s/.test(l)) { flushP(); list.push(l.replace(/^\s*-\s+/, "")); }
        else if (/^\u0001\d+\u0001$/.test(l.trim())) { flushP(); flushL(); out.push(inline(l.trim())); }
        else { flushL(); para.push(l); }
      }
      flushP(); flushL();
      return out.join("");
    })
    .join("\n");

  return { html, missing: [...missing], placeholders: templatePlaceholders(body) };
}

/** Esimerkkitiedot pohjan esikatseluun pohjaeditorissa. */
export const SAMPLE_DATA: ContractData = {
  myyjat: [{ nimi: "Maija Myyjä", hetu: "010170-123A", osoite: "Esimerkkikatu 1 A 2, 00100 Helsinki", puhelin: "040 123 4567", email: "maija@example.com" }],
  ostajat: [{ nimi: "Olli Ostaja", hetu: "020285-456B", osoite: "Testitie 5, 00200 Helsinki", puhelin: "050 765 4321" }],
  kohde_osoite: "Esimerkkikatu 1 A 2", postinumero: "00100", kaupunki: "Helsinki", huoneistotyyppi: "2h+k+s", pinta_ala: "54,5",
  yhtio_nimi: "Asunto Oy Esimerkki", yhtio_ytunnus: "1234567-8", huoneisto_nro: "A 2", osakkeet_numerot: "1001–1545", osakkeiden_lukumaara: "545",
  omistuksen_kirjaus: "Osakkeet on merkitty Maanmittauslaitoksen ylläpitämään osakehuoneistorekisteriin.",
  kiinteistotunnus: "091-001-0001-0001", kiinteiston_nimi: "Esimerkki", kiinteiston_pinta_ala: "1 200 m²", rakennukset: "Omakotitalo (rv. 1985, 120 m²) ja autotalli",
  velaton_hinta: "250000", velkaosuus: "20000", velkaosuus_pvm: "2026-12-01", kasiraha: "5000", kasiraha_pvm: "2026-12-01",
  maksupaiva: "2027-01-15", myyjan_tili: "FI00 1234 5600 0007 85", varainsiirtovero_prosentti: "1,5",
  hallinta_pvm: "2027-01-15", hallinta_klo: "12.00", hoitovastike: "250", rahoitusvastike: "120",
  kauppapaikka: "Helsinki", kauppapaiva: "2027-01-15", kappaleet: "kolme (3)", valittaja_nimi: "Asuntokauppa.com",
};

// ---------------------------------------------------------------------------
// Oletuspohjat. HUOM: esimerkkipohjia, jotka on tarkistettava juristilla ennen käyttöä.
// ---------------------------------------------------------------------------

const PARTIES = `## 1. Osapuolet

**Myyjä**

{{#myyjat}}
{{nimi}}, {{hetu}}
{{osoite}}{{#puhelin}}, puh. {{puhelin}}{{/puhelin}}{{#email}}, {{email}}{{/email}}{{#osuus}}
Omistusosuus: {{osuus}}{{/osuus}}

{{/myyjat}}
**Ostaja**

{{#ostajat}}
{{nimi}}, {{hetu}}
{{osoite}}{{#puhelin}}, puh. {{puhelin}}{{/puhelin}}{{#email}}, {{email}}{{/email}}{{#osuus}}
Omistusosuus: {{osuus}}{{/osuus}}

{{/ostajat}}
Jos myyjiä tai ostajia on useampia, he vastaavat tämän kauppakirjan mukaisista velvoitteista yhteisvastuullisesti.`;

const BROKER = `{{#valittaja_nimi}}
## Välittäjä

Kaupan on välittänyt {{valittaja_nimi}}{{#valittaja_lisatiedot}}, {{valittaja_lisatiedot}}{{/valittaja_lisatiedot}}.
{{/valittaja_nimi}}`;

export const DEFAULT_TEMPLATES: { key: string; name: string; kind: ContractKind; body: string }[] = [
  {
    key: "asunto_osake_v1",
    name: "Asunto-osakkeen kauppakirja (oletuspohja)",
    kind: "asunto_osake",
    body: `# KAUPPAKIRJA

## Asunto-osakkeiden kauppa

${PARTIES}

## 2. Kaupan kohde

Kaupan kohteena ovat seuraavat osakkeet, jotka oikeuttavat hallitsemaan alla mainittua huoneistoa:

- Taloyhtiö: {{yhtio_nimi}} (Y-tunnus {{yhtio_ytunnus}})
- Osakkeet: nro {{osakkeet_numerot}}, yhteensä {{osakkeiden_lukumaara}} kpl
- Huoneisto: {{huoneisto_nro}}, {{huoneistotyyppi}}, noin {{pinta_ala}} m²
- Osoite: {{kohde_osoite}}, {{postinumero}} {{kaupunki}}

{{omistuksen_kirjaus}}

Kauppaan kuuluvat huoneiston kiinteät kalusteet ja varusteet.{{#irtaimisto}} Lisäksi kauppaan kuuluu seuraava irtaimisto: {{irtaimisto}}{{/irtaimisto}}

## 3. Kauppahinta ja sen maksaminen

- Velaton hinta: {{velaton_hinta}}
- Osakkeisiin kohdistuva osuus taloyhtiön lainasta: {{velkaosuus}}{{#velkaosuus_pvm}} ({{velkaosuus_pvm}} tilanteen mukaan){{/velkaosuus_pvm}}
- **Kauppahinta: {{kauppahinta}}**

{{#kasiraha}}Ostaja on maksanut käsirahana {{kasiraha}}{{#kasiraha_pvm}} {{kasiraha_pvm}}{{/kasiraha_pvm}}, ja se luetaan osaksi kauppahintaa. Loppukauppahinta {{loppukauppahinta}} maksetaan{{/kasiraha}}{{^kasiraha}}Kauppahinta maksetaan{{/kasiraha}} {{maksupaiva}} myyjän tilille {{myyjan_tili}}.

{{#maksuehdot}}{{maksuehdot}}

{{/maksuehdot}}
Jos kauppahinnan maksu viivästyy, ostaja maksaa viivästyneelle määrälle korkolain mukaista viivästyskorkoa.

## 4. Omistus- ja hallintaoikeuden siirtyminen

Omistusoikeus osakkeisiin siirtyy ostajalle, kun koko kauppahinta on maksettu.

Huoneiston hallinta ja avaimet luovutetaan ostajalle {{hallinta_pvm}}{{#hallinta_klo}} klo {{hallinta_klo}}{{/hallinta_klo}} edellyttäen, että koko kauppahinta on maksettu. Myyjä luovuttaa huoneiston siivottuna ja tyhjänä lukuun ottamatta kauppaan kuuluvaa irtaimistoa.

Kun osakkeet ovat osakehuoneistorekisterissä, ostaja hakee omistuksensa kirjaamista Maanmittauslaitokselta. Myyjä sitoutuu myötävaikuttamaan kirjaamiseen.

## 5. Vastikkeet ja muut maksut

Myyjä vastaa taloyhtiön perimistä vastikkeista ja muista huoneistoon kohdistuvista maksuista, jotka erääntyvät maksettaviksi ennen hallinnan luovutusta, ja ostaja niistä, jotka erääntyvät hallinnan luovutuksen jälkeen. Hoitovastike on tällä hetkellä {{hoitovastike}} kuukaudessa{{#rahoitusvastike}} ja rahoitusvastike {{rahoitusvastike}} kuukaudessa{{/rahoitusvastike}}.

{{#korjaukset}}Taloyhtiössä päätetyt tai tiedossa olevat korjaukset: {{korjaukset}}

{{/korjaukset}}
## 6. Kohteen kunto ja virhevastuu

Ostaja on ennen kaupantekoa tutustunut huoneistoon ja sen kuntoon sekä isännöitsijäntodistukseen, yhtiöjärjestykseen, taloyhtiön tilinpäätökseen ja talousarvioon, kunnossapitotarveselvitykseen ja muihin kohdassa 10 lueteltuihin asiakirjoihin.

{{#tiedossa_olevat_viat}}Myyjä on ilmoittanut ostajalle seuraavista huoneiston vioista ja puutteista: {{tiedossa_olevat_viat}}{{/tiedossa_olevat_viat}}{{^tiedossa_olevat_viat}}Myyjä vakuuttaa, ettei hänen tiedossaan ole huoneistossa vikoja tai puutteita, joista hän ei olisi kertonut ostajalle.{{/tiedossa_olevat_viat}}

Kohteen virheestä ja osapuolten vastuusta on voimassa, mitä asuntokauppalain (843/1994) 6 luvussa säädetään.

## 7. Varainsiirtovero ja kulut

Ostaja maksaa kauppaan liittyvän varainsiirtoveron ({{varainsiirtovero_prosentti}} % velattomasta hinnasta) ja tekee veroilmoituksen säädetyssä määräajassa. Kumpikin osapuoli vastaa muutoin omista kuluistaan.

## 8. Erityiset ehdot

{{#erityisehdot}}{{erityisehdot}}{{/erityisehdot}}{{^erityisehdot}}Ei erityisiä ehtoja.{{/erityisehdot}}

## 9. Erimielisyydet

Tästä kaupasta johtuvat erimielisyydet pyritään ratkaisemaan ensisijaisesti neuvottelemalla. Kuluttajana ostaja voi viedä asian kuluttajariitalautakunnan käsiteltäväksi. Muussa tapauksessa erimielisyydet ratkaistaan huoneiston sijaintipaikkakunnan käräjäoikeudessa.

## 10. Liitteet

{{#liitteet}}{{liitteet}}{{/liitteet}}{{^liitteet}}Isännöitsijäntodistus liitteineen, yhtiöjärjestys.{{/liitteet}}

Tätä kauppakirjaa on tehty {{kappaleet}} samasanaista kappaletta, yksi kummallekin osapuolelle{{#valittaja_nimi}} ja yksi välittäjälle{{/valittaja_nimi}}.

${BROKER}

## Allekirjoitukset

{{kauppapaikka}}, {{kauppapaiva}}

{{allekirjoitukset}}
`,
  },
  {
    key: "kiinteisto_v1",
    name: "Kiinteistön kauppakirja (oletuspohja)",
    kind: "kiinteisto",
    body: `# KAUPPAKIRJA

## Kiinteistön kauppa

${PARTIES}

## 2. Kaupan kohde

Kaupan kohteena on kiinteistö:

- Kiinteistötunnus: {{kiinteistotunnus}}
- Kiinteistön nimi: {{kiinteiston_nimi}}
- Kunta: {{kaupunki}}
- Pinta-ala: {{kiinteiston_pinta_ala}}
- Osoite: {{kohde_osoite}}, {{postinumero}} {{kaupunki}}

Kauppaan kuuluvat kiinteistöllä olevat rakennukset: {{rakennukset}}

Kauppaan kuuluvat lisäksi rakennusten ja kiinteistön kiinteät laitteet ja varusteet.{{#irtaimisto}} Kauppaan kuuluu myös seuraava irtaimisto: {{irtaimisto}}{{/irtaimisto}}

## 3. Kauppahinta ja sen maksaminen

**Kauppahinta on {{kauppahinta}}.**

{{#kasiraha}}Ostaja on maksanut käsirahana {{kasiraha}}{{#kasiraha_pvm}} {{kasiraha_pvm}}{{/kasiraha_pvm}}, ja se luetaan osaksi kauppahintaa. Loppukauppahinta {{loppukauppahinta}} maksetaan{{/kasiraha}}{{^kasiraha}}Kauppahinta maksetaan{{/kasiraha}} {{maksupaiva}} myyjän tilille {{myyjan_tili}}.

{{#maksuehdot}}{{maksuehdot}}

{{/maksuehdot}}
Jos kauppahinnan maksu viivästyy, ostaja maksaa viivästyneelle määrälle korkolain mukaista viivästyskorkoa.

## 4. Omistus- ja hallintaoikeuden siirtyminen

Omistusoikeus kiinteistöön siirtyy ostajalle, kun koko kauppahinta on maksettu. Kiinteistön hallinta ja avaimet luovutetaan ostajalle {{hallinta_pvm}}{{#hallinta_klo}} klo {{hallinta_klo}}{{/hallinta_klo}} edellyttäen, että koko kauppahinta on maksettu.

## 5. Rasitukset, kiinnitykset ja panttikirjat

{{#rasitteet}}Kiinteistöön kohdistuvat seuraavat rasitteet ja käyttöoikeudet: {{rasitteet}}{{/rasitteet}}{{^rasitteet}}Myyjä vakuuttaa, ettei kiinteistöön kohdistu rasitteita, vuokra- tai muita käyttöoikeuksia, joista ostajalle ei ole kerrottu.{{/rasitteet}}

{{#kiinnitykset}}Kiinteistöön vahvistetut kiinnitykset ja panttikirjat: {{kiinnitykset}}{{/kiinnitykset}}{{^kiinnitykset}}Kiinteistöön ei ole vahvistettu kiinnityksiä.{{/kiinnitykset}}

Myyjä vastaa siitä, että kiinteistö on kaupanteon jälkeen vapaa myyjän veloista ja muista sitoumuksista, ja luovuttaa kiinteistön panttikirjat ostajalle viimeistään, kun koko kauppahinta on maksettu.

## 6. Verot ja maksut

Myyjä vastaa kiinteistöön kohdistuvista veroista ja maksuista hallinnan luovutukseen asti ja ostaja siitä lähtien. {{#kiinteistovero_jako}}{{kiinteistovero_jako}}{{/kiinteistovero_jako}}{{^kiinteistovero_jako}}Kuluvan vuoden kiinteistövero jaetaan osapuolten kesken omistusajan suhteessa.{{/kiinteistovero_jako}}

## 7. Kohteen kunto ja virhevastuu

Ostaja on ennen kaupantekoa tarkastanut kiinteistön ja sen rakennukset sekä tutustunut kohdassa 11 lueteltuihin asiakirjoihin.

{{#tiedossa_olevat_viat}}Myyjä on ilmoittanut ostajalle seuraavista vioista ja puutteista: {{tiedossa_olevat_viat}}{{/tiedossa_olevat_viat}}{{^tiedossa_olevat_viat}}Myyjä vakuuttaa, ettei hänen tiedossaan ole kiinteistössä tai sen rakennuksissa vikoja tai puutteita, joista hän ei olisi kertonut ostajalle.{{/tiedossa_olevat_viat}}

{{#korjaukset}}Tehdyt tai tiedossa olevat korjaukset: {{korjaukset}}

{{/korjaukset}}
Kiinteistön virheestä ja osapuolten vastuusta on voimassa, mitä maakaaren (540/1995) 2 luvussa säädetään.

## 8. Varainsiirtovero, lainhuuto ja kulut

Ostaja maksaa kauppaan liittyvän varainsiirtoveron ({{varainsiirtovero_prosentti}} % kauppahinnasta) ja hakee lainhuudon kuuden kuukauden kuluessa kaupanteosta. Ostaja vastaa lainhuuto- ja kiinnityskuluista, myyjä kaupanvahvistuksen kuluista, ellei toisin sovita. Kumpikin osapuoli vastaa muutoin omista kuluistaan.

## 9. Erityiset ehdot

{{#erityisehdot}}{{erityisehdot}}{{/erityisehdot}}{{^erityisehdot}}Ei erityisiä ehtoja.{{/erityisehdot}}

## 10. Erimielisyydet

Tästä kaupasta johtuvat erimielisyydet pyritään ratkaisemaan ensisijaisesti neuvottelemalla. Kuluttajana ostaja voi viedä asian kuluttajariitalautakunnan käsiteltäväksi. Muussa tapauksessa erimielisyydet ratkaistaan kiinteistön sijaintipaikkakunnan käräjäoikeudessa.

## 11. Liitteet

{{#liitteet}}{{liitteet}}{{/liitteet}}{{^liitteet}}Lainhuutotodistus, rasitustodistus, kiinteistörekisteriote ja kartta.{{/liitteet}}

Tätä kauppakirjaa on tehty {{kappaleet}} samasanaista kappaletta, yksi kummallekin osapuolelle{{#valittaja_nimi}} ja yksi välittäjälle{{/valittaja_nimi}}.

${BROKER}

## Allekirjoitukset

{{kauppapaikka}}, {{kauppapaiva}}

{{allekirjoitukset}}

## Kaupanvahvistajan todistus

Kaupanvahvistajana todistan, että myyjä ja ostaja ovat allekirjoittaneet tämän kauppakirjan ollessaan samanaikaisesti saapuvilla, että he ovat henkilöllisyytensä osoittaneet ja että kauppakirja on tehty maakaaren 2 luvun 1 §:n mukaisesti.

Paikka ja aika ______________________________

{{#kaupanvahvistaja}}{{kaupanvahvistaja}}, kaupanvahvistaja{{/kaupanvahvistaja}}{{^kaupanvahvistaja}}______________________________ kaupanvahvistaja{{/kaupanvahvistaja}}
`,
  },
];
