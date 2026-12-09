// Kohteiden synkka CRM:n ja WordPress-lisäosan (asuntokauppa-unified) välillä.
//
// Sivuston kohdelista (AKU_Data_Merger) rakentuu Google Sheetsistä ja Linear-välitysjärjestelmästä
// (Nerio API). Lisäosa lähettää 10 minuutin välein yhtenäistetyt kohteet CRM:ään, ja CRM palauttaa
//   1) muutokset (overrides): kentät, joita on muokattu CRM:ssä -> CRM:n arvo voittaa,
//   2) piilotettavat kohteet (hidden),
//   3) CRM:ssä luodut julkaistut kohteet Sheets-rivin muodossa (rows), jotka lisäosa käsittelee
//      täsmälleen kuten taulukon rivit, joten kortit, kohdesivut, sitemap ja syötteet toimivat sellaisinaan.

import type { PropertyStatus } from "./constants";

type Kind = "text" | "long" | "int" | "num";
export interface SyncField {
  column: string;  // CRM:n sarake
  key: string;     // lisäosan yhtenäistetyn kohteen avain
  sheet: string;   // Sheets-sarakkeen otsikko (ensimmäinen, jota lisäosa lukee)
  kind: Kind;
  label: string;
}

export const SYNC_FIELDS: SyncField[] = [
  { column: "address", key: "osoite", sheet: "Osoite", kind: "text", label: "Osoite" },
  { column: "city", key: "kaupunki", sheet: "Kaupunki", kind: "text", label: "Kaupunki" },
  { column: "district", key: "kaupunginosa", sheet: "Kaupunginosa", kind: "text", label: "Kaupunginosa" },
  { column: "property_type", key: "tyyppi", sheet: "Tyyppi", kind: "text", label: "Tyyppi" },
  { column: "room_count", key: "huoneita", sheet: "Huoneita", kind: "text", label: "Huoneita" },
  { column: "rooms", key: "huonejako", sheet: "Huonejako", kind: "text", label: "Huonejako" },
  { column: "size_m2", key: "pinta_ala", sheet: "m²", kind: "num", label: "Pinta-ala" },
  { column: "price", key: "velaton_hinta", sheet: "Velaton hinta €", kind: "int", label: "Velaton hinta" },
  { column: "sale_price", key: "myyntihinta", sheet: "Myyntihinta €", kind: "int", label: "Myyntihinta" },
  { column: "company_loan", key: "yhtiolaina", sheet: "Yhtiölaina €", kind: "int", label: "Yhtiölaina" },
  { column: "maintenance_fee", key: "vastike", sheet: "Vastike €/kk", kind: "num", label: "Hoitovastike" },
  { column: "financing_fee", key: "rahoitusvastike", sheet: "Rahoitusvastike €/kk", kind: "num", label: "Rahoitusvastike" },
  { column: "rent", key: "vuokra", sheet: "Vuokra €/kk", kind: "num", label: "Vuokra" },
  { column: "floor", key: "kerros", sheet: "Kerros", kind: "text", label: "Kerros" },
  { column: "housing_company", key: "taloyhtio", sheet: "Taloyhtiö", kind: "text", label: "Taloyhtiö" },
  { column: "plot", key: "tontti", sheet: "Tontti", kind: "text", label: "Tontti" },
  { column: "image_url", key: "image_url", sheet: "Kohteen kuva URL", kind: "text", label: "Kansikuva" },
  // Lisäosa 4.50.0 ->: vanhemmat versiot ohittavat nämä avaimet, joten sopimus pysyy taaksepäin yhteensopivana.
  { column: "plot_rent", key: "tontin_vuokravastike", sheet: "Tontin vuokravastike", kind: "num", label: "Tontin vuokravastike" },
  { column: "sales_text", key: "myyntiteksti", sheet: "Myyntiteksti", kind: "long", label: "Myyntiteksti" },
];

// Tila on oma tapauksensa (eri sanasto), mutta kuuluu synkattaviin kenttiin.
export const SYNC_COLUMNS = [...SYNC_FIELDS.map((f) => f.column), "status"];

// Sivuston tilateksti -> CRM:n tila
export function statusFromSite(s: unknown): PropertyStatus {
  const v = String(s ?? "").toLowerCase();
  if (/myyty|sold/.test(v)) return "myyty";
  if (/varattu|reserved/.test(v)) return "varattu";
  if (/tulossa|tuleva|coming/.test(v)) return "tuleva";
  return "markkinoinnissa";
}

// CRM:n tila -> sivuston tilateksti. null = ei näytetä sivustolla.
export function statusToSite(s: PropertyStatus): string | null {
  return ({ tuleva: null, markkinoinnissa: "Myynnissä", varattu: "Varattu", myyty: "Myyty", arkisto: null } as Record<PropertyStatus, string | null>)[s];
}

export function coerce(kind: Kind, v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (kind === "text" || kind === "long") {
    const s = String(v).trim();
    return s === "" ? null : s.slice(0, kind === "long" ? 5000 : 500);
  }
  const n = typeof v === "number" ? v : Number(String(v).replace(/[\s €]/g, "").replace(",", "."));
  if (!Number.isFinite(n) || n === 0) return null;
  return kind === "int" ? Math.round(n) : Math.round(n * 100) / 100;
}

// Lisäosan lähettämä kohde
export interface SiteListing {
  site_ref: string;      // unique_id: sheets_… / linear_…
  source?: string;       // sheets | linear
  id?: string;           // Kohde-ID / realty_unique_no
  status?: string;
  target_url?: string;
  [key: string]: unknown;
}

export interface SiteFeed {
  version: string;
  overrides: Record<string, Record<string, string | number | null>>;
  hidden: string[];
  rows: Record<string, string>[];
  // 4.51.0: CRM:ssä ladatut kuvat ja asiakirjat (unique_id -> tiedostot) ja seuraava ajastettu julkaisu,
  // jolloin lisäosa hakee kohteet uudelleen. Vanhemmat lisäosat ohittavat nämä.
  media?: Record<string, { kuvat: { url: string; thumb: string; nimi: string }[]; asiakirjat: { label: string; url: string }[] }>;
  seuraava?: string | null;
}

// CRM:ssä luodun kohteen tunniste sivustolla. Lisäosa muodostaa siitä unique_id:n 'sheets_' + Kohde-ID.
export const crmKohdeId = (id: number) => `crm-${id}`;
export const crmSiteRef = (id: number) => `sheets_crm-${id}`;

// Esikatselulinkin polku sivustolla. Lisäosa 4.50.0 tunnistaa sen ja piirtää kohteen oikealla
// kohdepohjalla (templates/sheets-listing.php) CRM:n tiedoista. Ks. worker/propertyPreview.ts.
export const PREVIEW_PATH = "/kohteet/sheets-esikatselu/";
export const PREVIEW_TTL_S = 2 * 60 * 60;
