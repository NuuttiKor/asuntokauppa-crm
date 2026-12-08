// Markkinointidata: mainosalustat, Google Analytics 4, Search Console ja uutiskirjeiden avaukset.
// Yhteiset tyypit ja puhtaat apufunktiot rajapinnalle ja käyttöliittymälle (ei tietokantaa).

import type { ReportChannel } from "./reports";

export const AD_PLATFORMS = ["meta", "google_ads", "chatgpt_ads"] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];
export const AD_PLATFORM_LABELS: Record<AdPlatform, string> = {
  meta: "Meta (Facebook ja Instagram)",
  google_ads: "Google Ads",
  chatgpt_ads: "ChatGPT Ads",
};
export const AD_PLATFORM_SHORT: Record<AdPlatform, string> = { meta: "Meta", google_ads: "Google Ads", chatgpt_ads: "ChatGPT" };

const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  enabled: "käynnissä", active: "käynnissä", paused: "tauolla", removed: "poistettu", deleted: "poistettu",
  archived: "arkistoitu", campaign_paused: "tauolla", adset_paused: "tauolla", in_process: "käsittelyssä",
  with_issues: "ongelmia", pending_review: "tarkistuksessa", disapproved: "hylätty", completed: "päättynyt",
};
export const campaignStatusLabel = (s: string | null | undefined) => (s ? CAMPAIGN_STATUS_LABELS[s.toLowerCase()] ?? s.toLowerCase() : "");

export const isAdPlatform = (v: unknown): v is AdPlatform => AD_PLATFORMS.includes(v as AdPlatform);

/** GA4:n oletuskanavaryhmät suomeksi. Tuntematon ryhmä näytetään sellaisenaan. */
export const GA_CHANNEL_LABELS: Record<string, string> = {
  "Organic Search": "Orgaaninen haku",
  "Paid Search": "Maksettu haku",
  "Organic Social": "Orgaaninen some",
  "Paid Social": "Maksettu some",
  Direct: "Suora",
  Referral: "Viittaukset",
  Email: "Sähköposti",
  Display: "Display-mainonta",
  "Paid Other": "Muu maksettu",
  "Organic Video": "Video",
  "Paid Video": "Maksettu video",
  "Cross-network": "Googlen monikanava",
  "Organic Shopping": "Ostokset",
  "Paid Shopping": "Maksetut ostokset",
  Affiliates: "Kumppanit",
  SMS: "Tekstiviesti",
  "Mobile Push Notifications": "Push-ilmoitukset",
  "AI Assistants": "Tekoälyavustajat",
  Unassigned: "Ei luokiteltu",
  "(other)": "Muu",
};
export const gaChannelLabel = (s: string) => GA_CHANNEL_LABELS[s] ?? s;

// ---------------------------------------------------------------------------
// Rajapinnan vastaukset
// ---------------------------------------------------------------------------

export interface Totals {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
}

export interface CampaignRow extends Totals {
  platform: AdPlatform;
  external_id: string;
  name: string | null;
  status: string | null;
  property_id: number | null;
  property_title: string | null;
  property_locked: number;
  landing_url: string | null;
  first_date: string | null;
  last_date: string | null;
  crm_leads: number;          // CRM:n liidit, joiden kampanjatunniste osuu tähän kampanjaan
  spend_period: number;       // valitun ajanjakson kulut
}

export interface PlatformSummary extends Totals {
  platform: AdPlatform;
  crm_leads: number;
  cpl: number | null;         // hinta per CRM-liidi
  ctr: number | null;         // klikkiprosentti
  series: { date: string; spend: number; clicks: number }[];
}

export interface WebSourceRow { source: string; users: number; sessions: number; pageviews: number }
export interface SearchTermRow { term: string; clicks: number; impressions: number; position: number | null; cost_eur: number | null }

export interface MarketingDataOverview {
  from: string;
  to: string;
  platforms: PlatformSummary[];
  campaigns: CampaignRow[];
  web: { totals: { users: number; sessions: number; pageviews: number }; sources: WebSourceRow[]; has_data: boolean };
  search: { clicks: number; impressions: number; terms: SearchTermRow[]; has_data: boolean };
  email: { opens: number; clicks: number; people: number; campaigns: { ac_campaign_id: string | null; name: string | null; opens: number; clicks: number }[] };
  last_sync: Record<string, string | null>;
}

export interface PropertyMarketingData {
  campaigns: CampaignRow[];
  totals: Totals & { crm_leads: number; cpl: number | null };
  web: { users: number; sessions: number; pageviews: number; sources: WebSourceRow[]; has_data: boolean };
  search: { clicks: number; impressions: number; position: number | null; terms: SearchTermRow[]; has_data: boolean };
  email: { opens: number; clicks: number; people: number };
  days: number;
}

/** Yksi kosketus: mistä ja miten henkilö tuli sivustolle. */
export interface Touch {
  at: string;
  channel: ReportChannel;
  channel_label: string;
  source: string | null;        // utm_source tai viittaavan sivun osoite
  medium: string | null;
  campaign: string | null;      // kampanjan nimi, jos tunnistettiin, muuten utm_campaign
  campaign_platform: AdPlatform | null;
  ad: string | null;            // mainoksen nimi tai utm_content
  referrer: string | null;
  landing_url: string | null;
  click_id: "gclid" | "fbclid" | null;
}

export interface ViewedProperty {
  property_id: number;
  title: string;
  status: string | null;
  views: number;
  sessions: number;
  first_at: string;
  last_at: string;
  email_clicks: number;
}

export interface Origin {
  first: Touch | null;
  last: Touch | null;
  lead: Touch | null;           // liidin oma lähde (lomakkeen lähetyshetki)
  visits: { sessions: number; pageviews: number; property_views: number; days: number; first_seen: string | null; last_seen: string | null };
  properties: ViewedProperty[];
  email: {
    opens: number; clicks: number; last_at: string | null;
    campaigns: { name: string; opens: number; clicks: number; last_at: string }[];
    links: { url: string; property_id: number | null; property_title: string | null; at: string; campaign: string | null }[];
  };
}

// ---------------------------------------------------------------------------
// Apufunktiot
// ---------------------------------------------------------------------------

/** Osoitteen polku vertailuun: pienet kirjaimet, ei kyselyä, ei loppukauttaviivaa. "https://x.fi/Kohde/a/?q" → "/kohde/a" */
export function normPath(url: string | null | undefined): string | null {
  if (!url) return null;
  let s = String(url).trim();
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
  s = s.split(/[?#]/)[0];
  try { s = decodeURIComponent(s); } catch { /* jätetään sellaisenaan */ }
  s = s.toLowerCase().replace(/\/+$/, "");
  return s || "/";
}

export interface PropertyKey { id: number; title: string; address: string | null; site_url: string | null }

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Päättelee kampanjan kohteen. Järjestys: laskeutumissivu = kohdesivu, nimessä K-<id> tai #<id>,
 * nimessä kohteen otsikko tai katuosoite (vähintään 6 merkkiä). Palauttaa null, jos osumaa ei ole tai niitä on useita.
 */
export function matchCampaignProperty(name: string | null, landingUrl: string | null, props: PropertyKey[]): number | null {
  const lp = normPath(landingUrl);
  if (lp && lp !== "/") {
    const hit = props.filter((p) => normPath(p.site_url) === lp);
    if (hit.length === 1) return hit[0].id;
  }
  if (!name) return null;
  const idm = /(?:^|[^a-z0-9])(?:k-|#)(\d{1,6})(?![0-9])/i.exec(name);
  if (idm) {
    const id = Number(idm[1]);
    if (props.some((p) => p.id === id)) return id;
  }
  const n = ` ${fold(name)} `;
  const hits = new Set<number>();
  for (const p of props) {
    for (const cand of [p.title, p.address]) {
      if (!cand) continue;
      const f = fold(cand);
      if (f.length >= 6 && n.includes(` ${f} `)) hits.add(p.id);
    }
  }
  return hits.size === 1 ? [...hits][0] : null;
}

/** Sama kohde-tunnistus sivun osoitteelle (GA4, Search Console, uutiskirjeen linkki). */
export function propertyForUrl(url: string | null | undefined, byPath: Map<string, number>): number | null {
  const p = normPath(url);
  return p ? byPath.get(p) ?? null : null;
}

export const fmtEurShort = (n: number | null | undefined) =>
  n == null ? "–" : `${n.toLocaleString("fi-FI", { maximumFractionDigits: n < 100 ? 2 : 0 })} €`;
