// Raportit ja analytiikka: yhteiset tyypit ja kanavan päättely rajapinnalle ja käyttöliittymälle.
// Raportit lukevat olemassa olevaa dataa (liidit, puhelut, kävijät, katselut, markkinointikanavat,
// tapahtumaloki). Ainoa oma taulu on kuukausitavoitteet (migrations/0600_raportit.sql).

import type { InterestType, LeadIntent, LeadStage } from "./leads";
import type { PropertyStatus } from "./constants";

// ---------------------------------------------------------------------------
// Markkinointikanavat, joista liidi tai kävijä tuli
// ---------------------------------------------------------------------------

export const REPORT_CHANNELS = [
  "meta", "google_ads", "chatgpt_ads", "ai", "haku", "sahkoposti", "some", "portaalit", "suositus", "muu", "suora", "kasin",
] as const;
export type ReportChannel = (typeof REPORT_CHANNELS)[number];

export const REPORT_CHANNEL_LABELS: Record<ReportChannel, string> = {
  meta: "Meta-mainokset",
  google_ads: "Google Ads",
  chatgpt_ads: "ChatGPT Ads",
  ai: "Tekoälyhaut",
  haku: "Orgaaninen haku",
  sahkoposti: "Sähköpostilista",
  some: "Orgaaninen some",
  portaalit: "Etuovi ja Oikotie",
  suositus: "Suositus",
  muu: "Muut kampanjat",
  suora: "Suora tai tuntematon",
  kasin: "Lisätty käsin",
};

export const REPORT_CHANNEL_HELP: Record<ReportChannel, string> = {
  meta: "Facebookin tai Instagramin mainoksesta (fbclid tai utm_source facebook/instagram/meta maksullisena)",
  google_ads: "Google-mainoksesta (gclid tai utm_source google + utm_medium cpc)",
  chatgpt_ads: "ChatGPT-mainoksesta (utm_source chatgpt + maksullinen utm_medium)",
  ai: "ChatGPT:n, Perplexityn, Geminin tai Copilotin vastauksesta ilman mainosta",
  haku: "Googlen tai Bingin tavallisesta hakutuloksesta",
  sahkoposti: "ActiveCampaignin uutiskirjeestä (utm_medium email)",
  some: "Somejulkaisusta ilman mainosta",
  portaalit: "Etuovesta tai Oikotieltä",
  suositus: "Suosittelijalta (merkitty liidiin käsin)",
  muu: "Muusta kampanjasta, jolla on utm-tunniste",
  suora: "Sivustolle suoraan tai lähde ei tiedossa",
  kasin: "Liidi lisättiin CRM:ään käsin ilman lähdetietoa",
};

/** Maksulliset kanavat, joille lasketaan hinta per liidi. Vastaa markkinoinnin kanavia (shared/marketing.ts). */
export const PAID_REPORT_CHANNELS: ReportChannel[] = ["meta", "google_ads", "chatgpt_ads", "portaalit"];

/** Markkinoinnin kanava (marketing_channels.channel) → raportin kanava, kun lasketaan kuluja. */
export const MARKETING_TO_REPORT: Record<string, ReportChannel> = {
  meta: "meta", google_ads: "google_ads", chatgpt_ads: "chatgpt_ads", etuovi: "portaalit", oikotie: "portaalit",
  email: "sahkoposti", some: "some", website: "suora",
};

const PAID_MEDIUMS = /^(cpc|ppc|paid|paid[_-]?social|paidsocial|ads?|display|cpm|sponsored|social[_-]?paid|retargeting)$/;
const has = (s: string, ...needles: string[]) => needles.some((n) => s.includes(n));

function hostOf(url: string | null | undefined): string {
  if (!url) return "";
  const m = /^[a-z]+:\/\/([^/?#]+)/i.exec(url.trim());
  return (m ? m[1] : url).toLowerCase().replace(/^www\./, "");
}

/**
 * Päättelee markkinointikanavan liidin lähteestä, kampanjatunnisteista (utm, gclid, fbclid) ja viittaavasta sivusta.
 * Järjestys: mainosklikin tunniste > utm-tunnisteet > viittaava sivu > liidin käsin valittu lähde.
 */
export function classifyChannel(
  utm: Record<string, string> | null | undefined,
  referrer?: string | null,
  leadSource?: string | null,
  ownHost = "asuntokauppa.com",
): ReportChannel {
  const u = utm ?? {};
  const src = (u.utm_source ?? "").toLowerCase().trim();
  const med = (u.utm_medium ?? "").toLowerCase().trim();
  const paid = PAID_MEDIUMS.test(med);

  if (u.gclid || u.gbraid || u.wbraid) return "google_ads";
  if (src) {
    if (has(src, "chatgpt", "openai")) return paid ? "chatgpt_ads" : "ai";
    if (has(src, "perplexity", "gemini", "copilot", "claude")) return "ai";
    if (has(src, "facebook", "instagram", "meta") || src === "fb" || src === "ig") return paid || u.fbclid ? "meta" : "some";
    if (has(src, "google", "bing", "yahoo", "duckduckgo", "ecosia")) return paid ? "google_ads" : "haku";
    if (has(src, "etuovi", "oikotie")) return "portaalit";
    if (has(src, "activecampaign", "newsletter", "uutiskirje", "email", "sahkoposti")) return "sahkoposti";
    if (has(src, "linkedin", "tiktok", "youtube", "x.com", "twitter")) return paid ? "muu" : "some";
  }
  if (has(med, "email", "e-mail", "newsletter", "sahkoposti")) return "sahkoposti";
  if (u.fbclid) return "meta";
  if (src || med || u.utm_campaign) return paid ? "muu" : med === "organic" ? "haku" : "muu";

  const host = hostOf(referrer);
  if (host && !host.endsWith(ownHost)) {
    if (has(host, "chatgpt.com", "openai.com", "perplexity", "gemini.google", "copilot")) return "ai";
    if (/(^|\.)google\.|bing\.com|duckduckgo|yahoo\.|ecosia/.test(host)) return "haku";
    if (has(host, "facebook.com", "instagram.com", "fb.com", "linkedin.com", "tiktok.com", "t.co", "youtube.com")) return "some";
    if (has(host, "etuovi", "oikotie")) return "portaalit";
    if (has(host, "mail.", "outlook.", "activehosted", "acemlna")) return "sahkoposti";
  }

  switch (leadSource) {
    case "meta": return "meta";
    case "google": return "google_ads";
    case "chatgpt": return "chatgpt_ads";
    case "sahkoposti": return "sahkoposti";
    case "suositus": return "suositus";
    case "manuaalinen": return "kasin";
    default: return "suora";
  }
}

// ---------------------------------------------------------------------------
// Ajanjakso
// ---------------------------------------------------------------------------

export const PERIOD_PRESETS = [
  { key: "7", label: "7 pv" },
  { key: "30", label: "30 pv" },
  { key: "90", label: "90 pv" },
  { key: "kk", label: "Tämä kuukausi" },
  { key: "ekk", label: "Edellinen kk" },
  { key: "vuosi", label: "Tämä vuosi" },
  { key: "365", label: "12 kk" },
] as const;
export type PeriodKey = (typeof PERIOD_PRESETS)[number]["key"] | "oma";

export interface Period {
  from: string; // YYYY-MM-DD (Suomen aikaa)
  to: string;   // YYYY-MM-DD, mukaan lukien
  days: number;
  prev_from: string;
  prev_to: string;
  bucket: "day" | "week" | "month";
}

// ---------------------------------------------------------------------------
// Yleiskuva (/api/reports/overview)
// ---------------------------------------------------------------------------

export interface Kpi {
  value: number | null;
  prev: number | null;
}

export interface SeriesPoint {
  start: string;      // jakson alku YYYY-MM-DD
  label: string;      // esim. "12.11." tai "vk 46" tai "marras"
  leads: number;      // yhteydenotot liideinä
  interest: number;   // kiinnostuksen merkit (lataus, hakuvahti…)
  calls: number;
  views: number;
  showings: number;
  deals: number;
}

export interface ChannelStat {
  channel: ReportChannel;
  visitors: number;
  leads: number;      // ostajan omat yhteydenotot (liidit), ei kiinnostuksen merkkejä
  interest: number;   // kiinnostuksen merkit: asiakirjan lataus, laskuri, uutiskirje, hakuvahti, suosikki
  calls: number;
  qualified: number;  // edennyt vähintään näyttöön (yhteydenotot + kiinnostuksen merkit)
  offers: number;
  deals: number;
  lost: number;
  open: number;
  spend: number | null;
  cpl: number | null;            // kulut / (liidit + puhelut)
  cost_per_deal: number | null;
  lead_rate: number | null;      // (liidit + puhelut) / kävijät
}

export interface CampaignStat {
  key: string;
  channel: ReportChannel;
  source: string;
  medium: string;
  campaign: string;
  content: string;
  leads: number;
  interest: number;
  qualified: number;
  deals: number;
  last_at: string;
}

export interface FunnelStep {
  stage: LeadStage;
  reached: number;
  pct_total: number | null;
  pct_prev: number | null;
  avg_days: number | null;   // keskimääräinen aika vaiheessa (päättyneet vaiheet)
  now_in: number;            // liidejä tällä hetkellä tässä vaiheessa
}

export interface OwnerStat {
  user_id: number | null;
  leads: number;
  open: number;
  stale: number;              // avoin eikä päivitetty 7 päivään
  overdue: number;            // seuraava toimenpide myöhässä
  showings: number;
  deals: number;
  calls_handled: number;
  median_response_hours: number | null;
  actions: number;            // kirjauksia tapahtumalokissa jaksolla
}

export interface QualityIssue {
  key: string;
  count: number;
  text: string;
  to?: string;
}

export interface Insight {
  level: "good" | "info" | "warn";
  text: string;
  to?: string;
}

export interface ReportTarget {
  month: string;   // YYYY-MM
  metric: TargetMetric;
  target: number;
  updated_by: number | null;
  updated_at: string;
}

export const TARGET_METRICS = ["leads", "showings", "deals", "sold_value"] as const;
export type TargetMetric = (typeof TARGET_METRICS)[number];
export const TARGET_LABELS: Record<TargetMetric, string> = {
  leads: "Yhteydenotot",
  showings: "Näytöt",
  deals: "Kaupat",
  sold_value: "Myyty arvo €",
};

export interface TargetProgress {
  month: string;
  metric: TargetMetric;
  target: number | null;
  actual: number;
  expected_by_now: number | null; // tavoitteen osuus kuluneista päivistä
}

export interface ReportsOverview {
  period: Period;
  generated_at: string;
  kpis: {
    leads: Kpi;           // ostajien yhteydenotot liideinä
    interest: Kpi;        // kiinnostuksen merkit (eivät ole yhteydenottoja)
    calls: Kpi;
    contacts_total: Kpi;  // yhteydenotot + puhelinklikkaukset ilman liidiä
    visitors: Kpi;
    views: Kpi;
    showings: Kpi;
    offers: Kpi;
    deals: Kpi;
    sold_count: Kpi;
    sold_value: Kpi;
    spend: Kpi;
    cpl: Kpi;
    lead_to_showing: Kpi;  // % jakson liideistä, jotka ovat edenneet näyttöön
    response_hours: Kpi;   // mediaani: verkkoliidistä ensimmäiseen kirjaukseen
    open_leads: Kpi;
    stale_leads: Kpi;
    new_calls: Kpi;
  };
  series: SeriesPoint[];
  channels: ChannelStat[];
  contact_types: { source: string; leads: number }[];
  interest_types: { type: InterestType; count: number }[];
  campaigns: CampaignStat[];
  funnel: FunnelStep[];
  lost_reasons: { reason: string; count: number }[];
  owners: OwnerStat[];
  heatmap: number[][];      // [viikonpäivä 0=ma][tunti 0–23] liidit + puhelut
  top_properties: { property_id: number; title: string; leads: number; interest: number; calls: number; views: number }[];
  quality: QualityIssue[];
  insights: Insight[];
  targets: TargetProgress[];
}

// ---------------------------------------------------------------------------
// Lähteiden erittely (/api/reports/sources/details)
// ---------------------------------------------------------------------------

export interface SourceDetailLead {
  id: number;
  contact_id: number | null;
  name: string | null;
  title: string | null;
  property_id: number | null;
  property_title: string | null;
  intent: LeadIntent;
  form: string | null;
  source: string;
  stage: LeadStage;
  max_stage: number;          // pisimmälle edennyt vaihe (LEAD_STAGES-indeksi)
  channel: ReportChannel;
  campaign: string | null;    // CampaignStat.key
  created_at: string;
}

export interface SourceDetailCall {
  id: number;
  created_at: string;
  status: string;
  property_id: number | null;
  property_title: string | null;
  contact_id: number | null;
  name: string | null;
  channel: ReportChannel;
}

export interface SourceDetailVisitor {
  id: string;
  first_seen: string;
  last_seen: string;
  sessions: number;
  pageviews: number;
  properties: number;         // montako eri kohdetta katsoi
  contact_id: number | null;
  name: string | null;
  landing: string | null;     // ensimmäinen sivu
  referrer: string | null;    // viittaava sivusto
  channel: ReportChannel;
  campaign: string | null;
}

export interface SourceDetails {
  period: Period;
  leads: SourceDetailLead[];
  calls: SourceDetailCall[];
  visitors: SourceDetailVisitor[];
  visitors_total: number;
  visitors_truncated: boolean;
}

// ---------------------------------------------------------------------------
// Kohteet (/api/reports/properties ja /api/reports/properties/:id)
// ---------------------------------------------------------------------------

export interface PropertyReportRow {
  id: number;
  title: string;
  city: string | null;
  status: PropertyStatus;
  price: number | null;
  owner_id: number | null;
  created_at: string;
  status_since: string;
  days_in_status: number;
  days_on_market: number | null;   // ensimmäisestä markkinoinnissa-tilasta (tai luonnista) myyntiin tai tähän päivään
  views_total: number;
  views_period: number;
  views_7d: number;
  views_prev_7d: number;
  leads_total: number;            // ostajien yhteydenotot (ei kiinnostuksen merkkejä)
  leads_period: number;
  interest_total: number;         // kiinnostuksen merkit (lataus, hakuvahti, suosikki…)
  interest_period: number;
  calls_period: number;
  open_leads: number;
  showings: number;
  offers: number;
  deals: number;
  hot_leads: number;              // avoimet liidit näyttö- tai tarjousvaiheessa
  spend: number | null;
  last_lead_at: string | null;
  top_channel: ReportChannel | null;
  spark: number[];                // katselut viikoittain, 8 viikkoa
  flags: { level: "warn" | "info" | "good"; text: string }[];
}

export interface StatusSpan {
  status: PropertyStatus;
  from: string;
  to: string | null;
  days: number;
  by: number | null;              // kuka muutti tilan
}

export interface PropertyReport {
  property: PropertyReportRow & { address: string | null; size_m2: number | null; rooms: string | null; site_ref: string | null };
  period: Period;
  history: StatusSpan[];
  weekly: { start: string; label: string; views: number; leads: number; interest: number; calls: number; showings: number }[];
  funnel: { stage: LeadStage; reached: number }[];
  channels: { channel: ReportChannel; leads: number; interest: number; calls: number; visitors: number }[];
  marketing: { channel: string; status: string; spend: number | null; impressions: number | null; clicks: number | null; leads: number | null }[];
  leads: { id: number; name: string | null; stage: LeadStage; channel: ReportChannel; source: string; intent: LeadIntent; form: string | null; created_at: string; owner_id: number | null }[];
  events: { date: string; type: string; title: string }[]; // esittelyt ym. markkinointikalenterista
  offers_summary: { count: number; latest_at: string | null };
}
