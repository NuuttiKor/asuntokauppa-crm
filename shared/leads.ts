// Vaiheen 2 yhteiset tyypit: yhteystiedot, liidit, puhelut, kävijät.

export const LEAD_STAGES = ["uusi", "yhteydessa", "naytto", "tarjous", "kauppa", "menetetty"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const LEAD_STAGE_LABELS: Record<LeadStage, string> = {
  uusi: "Uusi",
  yhteydessa: "Yhteydessä",
  naytto: "Näyttö",
  tarjous: "Tarjous",
  kauppa: "Kauppa",
  menetetty: "Menetetty",
};

export const LEAD_SOURCES = ["lomake", "puhelu", "sahkoposti", "chatgpt", "meta", "google", "suositus", "manuaalinen"] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  lomake: "Sivuston lomake",
  puhelu: "Puhelu",
  sahkoposti: "Sähköposti",
  chatgpt: "ChatGPT",
  meta: "Meta",
  google: "Google",
  suositus: "Suositus",
  manuaalinen: "Lisätty käsin",
};

/**
 * Liidin luonne (Nuutti 2026-12-09): yhteydenotto ≠ kiinnostuksen merkki.
 * - yhteydenotto: ostaja otti itse yhteyttä (tietopyyntö, yhteydenottolomake, puhelu, sähköposti, näyttö, tarjous)
 * - kiinnostus:   ostaja näytti kiinnostusta (asiakirjan lataus, laskuri, uutiskirjeen tilaus, hakuvahti, suosikki)
 * - tarjottu:     myyjä otti itse yhteyttä (aiempi ostaja, sopii hakutoiveisiin, soittolista)
 * Raporteissa "yhteydenotot" lasketaan vain ensimmäisestä, kiinnostuksen merkit omana lukunaan.
 */
export const LEAD_INTENTS = ["yhteydenotto", "kiinnostus", "tarjottu"] as const;
export type LeadIntent = (typeof LEAD_INTENTS)[number];
export const LEAD_INTENT_LABELS: Record<LeadIntent, string> = {
  yhteydenotto: "Yhteydenotto",
  kiinnostus: "Kiinnostuksen merkki",
  tarjottu: "Itse tarjottu",
};
export const LEAD_INTENT_HELP: Record<LeadIntent, string> = {
  yhteydenotto: "Ostaja otti itse yhteyttä: tietopyyntö, yhteydenottolomake, puhelu, sähköposti, näyttö tai tarjous.",
  kiinnostus: "Ostaja näytti kiinnostusta ottamatta suoraan yhteyttä: latasi asiakirjan, käytti laskuria, tilasi uutiskirjeen, jätti hakuvahdin tai tallensi suosikin.",
  tarjottu: "Myyjä otti itse yhteyttä: aiempi ostaja, sopii hakutoiveisiin tai soittolista.",
};

/** Sivuston lomakkeen tunniste → luettava nimi (WordPress-lisäosan AKU_Liidit-lomakkeet). */
export const FORM_LABELS: Record<string, string> = {
  kohde_tietopyynto: "Kohdesivun tietopyyntö",
  yhteydenotto: "Yhteydenottopyyntö",
  yhteydenotto_lomake: "Yhteydenottolomake",
  varaus: "Varaus",
  meta_lead_ads: "Metan liidilomake",
  lataus_asiakirjapohjat: "Latasi asiakirjapohjat",
  lataus_vuokrasopimuspohja: "Latasi vuokrasopimuspohjan",
  laskuri_vuokratuotto: "Käytti vuokratuottolaskuria",
  laskuri_ostovoima: "Käytti ostovoimalaskuria",
  laskuri_budjetti: "Käytti budjettilaskuria",
  laskuri_indeksikorotus: "Käytti vuokrankorotuslaskuria",
  uutiskirje_sijoittajadiilit: "Tilasi Sijoittajadiilit-uutiskirjeen",
  exit_intent_sijoittajadiilit: "Tilasi uutiskirjeen poistumisikkunasta",
  diilit: "Tilasi Sijoittajadiilit-uutiskirjeen",
  diilit_kohde: "Tilasi Sijoittajadiilit-uutiskirjeen kohdesivulla",
  black_friday: "Black Friday -kampanja",
  after_work: "Ilmoittautui After Workiin",
  hakuvahti: "Jätti hakuvahdin",
  hakuvahti_klikki: "Avasi kohteen hakuvahtiviestistä",
  hakuvahti_sopii: "Kohde sopii hakuvahtiin",
  suosikki: "Tallensi kohteen suosikiksi",
  oma_salkku: "Kysyi kohteesta Omassa salkussa",
};

/** Kiinnostuksen merkin ryhmä (Raportit → Lähteet). */
export const INTEREST_TYPES = ["lataus", "laskuri", "uutiskirje", "hakuvahti", "suosikki", "tapahtuma", "muu"] as const;
export type InterestType = (typeof INTEREST_TYPES)[number];
export const INTEREST_TYPE_LABELS: Record<InterestType, string> = {
  lataus: "Asiakirjan lataus",
  laskuri: "Laskurin käyttö",
  uutiskirje: "Uutiskirjeen tilaus",
  hakuvahti: "Hakuvahti",
  suosikki: "Suosikki",
  tapahtuma: "Kampanja tai tapahtuma",
  muu: "Muu kiinnostuksen merkki",
};

export function interestType(form: string | null | undefined): InterestType {
  const f = form ?? "";
  if (f.startsWith("lataus_")) return "lataus";
  if (f.startsWith("laskuri_")) return "laskuri";
  if (f.startsWith("uutiskirje") || f.startsWith("exit_intent") || f.startsWith("diilit")) return "uutiskirje";
  if (f.startsWith("hakuvahti")) return "hakuvahti";
  if (f === "suosikki") return "suosikki";
  if (f === "black_friday" || f === "after_work") return "tapahtuma";
  return "muu";
}

/**
 * Sivuston lomakkeen perusteella: onko kyse yhteydenotosta vai kiinnostuksen merkistä.
 * Tuntematon lomake on yhteydenotto (varmempi oletus kuin piilottaa oikea yhteydenotto).
 * Sama sääntö on tietokannan päivityksessä migrations/1510_kiinnostus.sql.
 */
export function formIntent(form: string | null | undefined): LeadIntent {
  const f = form ?? "";
  if (!f) return "yhteydenotto";
  return /^(lataus_|laskuri_|uutiskirje|exit_intent|diilit|hakuvahti)/.test(f) || ["suosikki", "black_friday", "after_work"].includes(f)
    ? "kiinnostus" : "yhteydenotto";
}

export const formLabel = (form: string | null | undefined) =>
  form ? FORM_LABELS[form] ?? form.replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase()) : null;

export const CONTACT_KINDS = ["ostaja", "myyja", "muu"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export const CONTACT_KIND_LABELS: Record<ContactKind, string> = { ostaja: "Ostaja", myyja: "Myyjä", muu: "Muu" };

export interface Contact {
  id: number;
  name: string | null;
  email: string | null;
  phone: string | null;
  kind: ContactKind;
  notes: string | null;
  owner_id: number | null;
  marketing_ok: number;
  ac_contact_id: string | null;
  ac_tags?: string | null;   // JSON-taulukko ActiveCampaignin tunnisteista (tuonti)
  ac_lists?: string | null;  // JSON: [{ id, name, status }] ActiveCampaignin listat (1 = aktiivinen)
  source: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

export type Warmth = "kuuma" | "lampea" | "viilea" | "kylma";

export interface LeadScore {
  score: number;          // 0–100
  warmth: Warmth;
  reasons: string[];      // ihmisluettavat perustelut, esim. "Katsonut kohdetta 4 kertaa"
}

/** Henkilölistan lämpö (laskettu 30 päivän sivustokäynneistä ja uutiskirjetapahtumista). */
export interface ContactHeat {
  score: number;
  warmth: Warmth;
  reason: string | null;        // tärkein syy, esim. "Katsonut kohteita 5 kertaa"
  last_active: string | null;   // viimeisin käynti tai uutiskirjetapahtuma
}

export interface Lead {
  id: number;
  contact_id: number | null;
  property_id: number | null;
  stage: LeadStage;
  source: string;
  intent?: LeadIntent;
  form?: string | null;
  title: string | null;
  message: string | null;
  owner_id: number | null;
  lost_reason: string | null;
  next_action: string | null;
  next_action_date: string | null;
  utm: Record<string, string> | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  // laskettu
  contact_name?: string | null;
  contact_email?: string | null;
  contact_phone?: string | null;
  score?: LeadScore;
}

export interface Call {
  id: number;
  visitor_id: string | null;
  property_id: number | null;
  phone_clicked: string | null;
  url: string | null;
  status: "uusi" | "kasitelty" | "ohitettu";
  lead_id: number | null;
  handled_by: number | null;
  notes: string | null;
  created_at: string;
  handled_at: string | null;
}

export interface VisitorEvent {
  id: number;
  visitor_id: string;
  type: string;
  property_id: number | null;
  url: string | null;
  session_id: string | null;
  data: Record<string, unknown> | null;
  created_at: string;
}

/**
 * WordPress → CRM -rajapinnan sopimus (Authorization: Bearer INGEST_TOKEN).
 *
 * POST /api/ingest/events  { events: IngestEvent[] }   (enintään 50 kerralla)
 * POST /api/ingest/lead    IngestLead
 * POST /api/ingest/view    { site_ref?, site_url?, views? }   (vanha, säilyy)
 */
export interface IngestEvent {
  visitor_id: string;            // 8–64 merkkiä [A-Za-z0-9_-]
  session_id?: string;
  type: "pageview" | "property_view" | "phone_click" | "email_click" | "form_submit" | "identify";
  // CRM kirjaa itse lisäksi "interest_form" (asiakirjan lataus, laskuri, uutiskirje ym.), kun /lead saa kiinnostuslomakkeen.
  url?: string;
  site_ref?: string;             // kohteen tunniste sivustolla (properties.site_ref)
  site_url?: string;             // tai kohdesivun osoite (properties.site_url)
  phone?: string;                // phone_click: klikattu numero
  referrer?: string;
  utm?: Record<string, string>;  // utm_source, utm_medium, utm_campaign, utm_content, gclid, fbclid
  ts?: string;                   // ISO-aika; oletus vastaanottohetki
  ac_id?: string;                // ActiveCampaignin henkilötunniste uutiskirjeen linkistä (?akc=%SUBSCRIBERID%)
  link_token?: string;           // henkilökohtaisen linkin tunniste (?akh=…), contacts.link_token
  email?: string;                // identify: sivuston lomakkeeseen kirjoitettu sähköposti (vain tunnistukseen)
}

export interface IngestLead {
  visitor_id?: string;
  name?: string;
  email?: string;
  phone?: string;
  message?: string;
  site_ref?: string;
  site_url?: string;
  source?: string;               // oletus "lomake"
  form?: string;                 // lomakkeen nimi
  marketing_ok?: boolean;
  utm?: Record<string, string>;
  page_url?: string;
}
