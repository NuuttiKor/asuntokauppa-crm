// CSV-sarakkeiden kohdistus CRM:n kenttiin ja arvojen muunnokset (Google Sheets, Linear).
// Ei ajonaikaisia importteja, jotta testiskripti voi ajaa tämän suoraan Nodella.

export type Target = "properties" | "issues" | "contacts";

export interface FieldDef {
  key: string;
  label: string;
  guesses: string[]; // otsikot tärkeysjärjestyksessä (vertailu ilman isoja kirjaimia, välejä ja välimerkkejä)
  hint?: string;
}

export const TARGET_LABELS: Record<Target, string> = {
  properties: "Kohteet",
  issues: "Tehtävät (Linear)",
  contacts: "Henkilöt",
};

export const TARGET_SOURCE: Record<Target, string> = {
  properties: "sheets",
  issues: "linear",
  contacts: "sheets",
};

export const FIELDS: Record<Target, FieldDef[]> = {
  properties: [
    // Kohde-ID ensin, ettei "Kohteen nimi" -arvaus nappaa sitä.
    { key: "source_ref", label: "Tunniste (ID)", guesses: ["kohde-id", "kohdeid", "id", "tunniste", "kohdenumero", "ref", "reference"], hint: "Esim. Kohde-ID. Estää tuplat" },
    { key: "title", label: "Nimi", guesses: ["kohde", "kohteen nimi", "nimi", "otsikko", "title", "name", "property"], hint: "Jos tyhjä, käytetään osoitetta" },
    { key: "address", label: "Osoite", guesses: ["osoite", "katuosoite", "address", "street address", "street"] },
    { key: "postal_code", label: "Postinumero", guesses: ["postinumero", "postinro", "postal code", "zip", "zip code", "postcode"] },
    { key: "city", label: "Kaupunki", guesses: ["kaupunki", "paikkakunta", "kunta", "city", "town", "municipality"] },
    { key: "property_type", label: "Tyyppi", guesses: ["talotyyppi", "kohdetyyppi", "tyyppi", "type", "property type"] },
    { key: "rooms", label: "Huoneet", guesses: ["huoneet", "huoneistoselitelmä", "kokoonpano", "huoneluku", "rooms"] },
    { key: "size_m2", label: "Pinta-ala (m²)", guesses: ["m²", "m2", "pinta-ala", "asuinpinta-ala", "koko", "size", "area", "living area"] },
    { key: "price", label: "Velaton hinta (€)", guesses: ["velaton hinta", "debt free price", "hinta", "myyntihinta", "price"] },
    { key: "status", label: "Tila", guesses: ["tila", "status", "vaihe", "state"] },
    { key: "drive_url", label: "Drive-kansio", guesses: ["drive", "google drive", "drive-kansio", "kansio", "folder"] },
    { key: "site_url", label: "Kohdesivu", guesses: ["linkki", "url", "kohdesivu", "link", "website", "sivu"] },
    { key: "description", label: "Kuvaus", guesses: ["kuvaus", "lisätiedot", "description", "notes", "muistiinpanot"] },
    { key: "housing_company", label: "Taloyhtiö", guesses: ["taloyhtiö", "yhtiö", "asunto oy", "housing company"] },
    { key: "district", label: "Kaupunginosa", guesses: ["kaupunginosa", "district", "neighbourhood"] },
    { key: "holding_use", label: "Ei myynnissä: käyttötapa", guesses: ["käyttötapa", "ei myynnissä", "käyttö"], hint: "Esim. Vuokrakohde, Autopaikka, Muu. Tyhjä = myyntikohde" },
  ],
  issues: [
    { key: "source_ref", label: "Linear ID", guesses: ["id", "identifier", "tunniste"], hint: "Esim. AKC-12. Estää tuplat" },
    { key: "title", label: "Otsikko", guesses: ["title", "otsikko", "tehtävä", "nimi"] },
    { key: "description", label: "Kuvaus", guesses: ["description", "kuvaus"] },
    { key: "status", label: "Tila", guesses: ["status", "tila", "state"] },
    { key: "priority", label: "Prioriteetti", guesses: ["priority", "prioriteetti"] },
    { key: "assignee", label: "Vastuuhenkilö", guesses: ["assignee", "vastuuhenkilö", "tekijä", "owner"], hint: "Sähköposti tai nimi" },
    { key: "labels", label: "Tunnisteet", guesses: ["labels", "tunnisteet", "tags"] },
    { key: "due_date", label: "Eräpäivä", guesses: ["due date", "eräpäivä", "deadline", "due"] },
    { key: "project", label: "Projekti", guesses: ["project", "projekti", "kohde"] },
  ],
  contacts: [
    { key: "name", label: "Nimi", guesses: ["nimi", "koko nimi", "name", "full name"] },
    { key: "first_name", label: "Etunimi", guesses: ["etunimi", "first name", "firstname"] },
    { key: "last_name", label: "Sukunimi", guesses: ["sukunimi", "last name", "lastname", "surname"] },
    { key: "email", label: "Sähköposti", guesses: ["sähköposti", "sähköpostiosoite", "email", "e-mail", "sposti"] },
    { key: "phone", label: "Puhelin", guesses: ["puhelin", "puhelinnumero", "matkapuhelin", "phone", "mobile", "puh"] },
    { key: "kind", label: "Tyyppi", guesses: ["tyyppi", "rooli", "asiakastyyppi", "kind", "type", "role"], hint: "Ostaja / Myyjä / Muu" },
    { key: "marketing_ok", label: "Markkinointilupa", guesses: ["markkinointilupa", "suostumus", "uutiskirje", "marketing", "newsletter", "consent"] },
    { key: "notes", label: "Muistiinpanot", guesses: ["muistiinpanot", "lisätiedot", "kommentti", "notes", "comment"] },
  ],
};

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}²]+/gu, "");

/** Arvaa jokaiselle kentälle sarakkeen. Palauttaa kenttä → sarakeindeksi (-1 = ei käytössä). */
export function guessMapping(target: Target, headers: string[]): Record<string, number> {
  const hs = headers.map(norm);
  const used = new Set<number>();
  const out: Record<string, number> = {};
  for (const f of FIELDS[target]) out[f.key] = -1;
  // 1. kierros: täsmälleen sama otsikko, 2. kierros: otsikko sisältää arvauksen (vain pidemmät arvaukset).
  for (const pass of [0, 1]) {
    for (const f of FIELDS[target]) {
      if (out[f.key] !== -1) continue;
      for (const g of f.guesses.map(norm)) {
        const idx = hs.findIndex((h, i) => !used.has(i) && (pass === 0 ? h === g : g.length >= 4 && h.includes(g)));
        if (idx !== -1) { out[f.key] = idx; used.add(idx); break; }
      }
    }
  }
  return out;
}

// --- Arvojen muunnokset ----------------------------------------------------

/** "245 000 €" → 245000, "62,5 m²" → 62.5, "1,234.50" → 1234.5 */
export function parseNumber(raw: string): number | null {
  let s = raw.replace(/\s| |€|eur|m²|m2/gi, "").replace(/[^0-9,.-]/g, "");
  if (!s || !/\d/.test(s)) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    const dec = lastComma > lastDot ? "," : ".";
    const thou = dec === "," ? "." : ",";
    s = s.split(thou).join("").replace(dec, ".");
  } else if (lastComma !== -1) {
    const parts = s.split(",");
    s = parts.length === 2 && parts[1].length !== 3 ? parts.join(".") : parts.join("");
  } else if (lastDot !== -1) {
    const parts = s.split(".");
    if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3 && parts[0].length <= 3)) s = parts.join("");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** "2026-03-05", "5.3.2026", "2026-03-05T10:00:00Z" → "2026-03-05" */
export function parseDate(raw: string): string | null {
  const s = raw.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); // Linear/US: kk/pp/vvvv
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return null;
}

export function mapPropertyStatus(raw: string): string {
  const s = raw.toLowerCase().trim();
  if (!s) return "tuleva";
  if (/(ei myynnissä|pois myynnistä)/.test(s)) return "arkisto";
  if (/(myynnissä|markkinoin|for sale|active|julkaistu|myytävänä)/.test(s)) return "markkinoinnissa";
  if (/(varattu|reserved|pending|tarjous)/.test(s)) return "varattu";
  if (/(myyty|sold|kauppa tehty)/.test(s)) return "myyty";
  if (/(arkisto|archiv|poistettu|peruttu)/.test(s)) return "arkisto";
  return "tuleva";
}

export function mapIssueStatus(raw: string): string {
  const s = raw.toLowerCase().trim();
  if (/(cancel|duplicate|peruttu|hylätty)/.test(s)) return "canceled";
  if (/(done|complete|valmis|tehty)/.test(s)) return "done";
  if (/(review|tarkist)/.test(s)) return "in_review";
  if (/(progress|työn alla|started|doing|käynnissä)/.test(s)) return "in_progress";
  if (/(backlog|triage|jono|icebox)/.test(s)) return "backlog";
  return "todo";
}

export function mapPriority(raw: string): number {
  const s = raw.toLowerCase().trim();
  if (/^[0-4]$/.test(s)) return Number(s);
  if (/(urgent|kiireellinen|kiire)/.test(s)) return 1;
  if (/(high|korkea)/.test(s)) return 2;
  if (/(medium|normaali|keski)/.test(s)) return 3;
  if (/(low|matala)/.test(s)) return 4;
  return 0;
}

export function mapContactKind(raw: string, fallback: string): string {
  const s = raw.toLowerCase().trim();
  if (/(myyj|seller|vendor|toimeksiantaja)/.test(s)) return "myyja";
  if (/(ostaj|buyer|kiinnostun|asiakas)/.test(s)) return "ostaja";
  if (/(muu|other)/.test(s)) return "muu";
  return fallback;
}

export function parseYes(raw: string): boolean {
  return /^(kyllä|kylla|k|yes|y|true|1|x|✓|ok|on)$/i.test(raw.trim());
}

export function splitLabels(raw: string): string[] {
  return raw.split(/[,;|]/).map((s) => s.trim()).filter(Boolean);
}

export interface MappedRow {
  value: Record<string, unknown>; // lähetetään palvelimelle
  skip: string | null;            // syy, miksi rivi ohitetaan
  dup?: string;                   // kohde on jo CRM:ssä (näytetään esikatselussa, ei lähetetä)
}

export interface MapOptions {
  defaultKind?: string;
  rowIndex?: number;
}

/** Muuntaa yhden CSV-rivin CRM:n muotoon. */
export function mapRow(target: Target, mapping: Record<string, number>, cells: string[], opts: MapOptions = {}): MappedRow {
  const get = (k: string) => (mapping[k] != null && mapping[k] >= 0 ? (cells[mapping[k]] ?? "").trim() : "");
  const v: Record<string, unknown> = {};
  if (target === "properties") {
    for (const k of ["address", "postal_code", "city", "property_type", "rooms", "drive_url", "site_url", "description", "source_ref",
      "housing_company", "district", "holding_use"]) {
      const x = get(k);
      if (x) v[k] = x;
    }
    const size = get("size_m2") ? parseNumber(get("size_m2")) : null;
    if (size != null) v.size_m2 = size;
    const price = get("price") ? parseNumber(get("price")) : null;
    if (price != null) v.price = Math.round(price);
    // Käyttötapa vie kohteen Ei myynnissä -välilehdelle (palvelin asettaa tilaksi arkiston).
    v.status = v.holding_use ? "arkisto" : mapPropertyStatus(get("status"));
    v.title = get("title") || [v.address, v.city].filter(Boolean).join(", ");
    // Ilman ID-saraketta tunnisteeksi osoite + kaupunki, jotta uudelleentuonti ei luo tuplia.
    if (!v.source_ref && v.address) v.source_ref = `osoite:${String(v.address).toLowerCase()}|${String(v.city ?? "").toLowerCase()}`;
    return { value: v, skip: v.title ? null : "Nimi ja osoite puuttuvat" };
  }
  if (target === "issues") {
    v.title = get("title");
    if (get("description")) v.description = get("description");
    v.status = mapIssueStatus(get("status"));
    v.priority = mapPriority(get("priority"));
    const a = get("assignee");
    if (a.includes("@")) v.assignee_email = a.toLowerCase();
    else if (a) v.assignee_name = a;
    v.labels = splitLabels(get("labels"));
    const due = get("due_date") ? parseDate(get("due_date")) : null;
    if (due) v.due_date = due;
    if (get("source_ref")) v.source_ref = get("source_ref");
    if (get("project")) v.project = get("project");
    return { value: v, skip: v.title ? null : "Otsikko puuttuu" };
  }
  const name = get("name") || [get("first_name"), get("last_name")].filter(Boolean).join(" ");
  if (name) v.name = name;
  if (get("email")) v.email = get("email").toLowerCase();
  if (get("phone")) v.phone = get("phone");
  v.kind = mapContactKind(get("kind"), opts.defaultKind ?? "ostaja");
  if (get("notes")) v.notes = get("notes");
  v.marketing_ok = parseYes(get("marketing_ok"));
  return { value: v, skip: v.name || v.email || v.phone ? null : "Nimi, sähköposti ja puhelin puuttuvat" };
}
