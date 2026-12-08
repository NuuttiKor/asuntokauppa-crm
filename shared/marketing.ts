// Markkinoinnin tilannekuva: kanavat, tarkistuslista, sähköpostilista ja kalenteri.
// Yhteinen tiedosto rajapinnalle ja käyttöliittymälle.

export const CHANNELS = ["website", "etuovi", "oikotie", "meta", "google_ads", "chatgpt_ads", "email", "some"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABELS: Record<Channel, string> = {
  website: "Verkkosivu",
  etuovi: "Etuovi",
  oikotie: "Oikotie",
  meta: "Meta",
  google_ads: "Google Ads",
  chatgpt_ads: "ChatGPT Ads",
  email: "Sähköpostilista",
  some: "Orgaaninen some",
};
export const CHANNEL_SHORT: Record<Channel, string> = {
  website: "Web",
  etuovi: "Etuovi",
  oikotie: "Oikotie",
  meta: "Meta",
  google_ads: "Google",
  chatgpt_ads: "ChatGPT",
  email: "Sposti",
  some: "Some",
};
/** Maksulliset mainoskanavat, joilla on budjetti ja kulut. */
export const PAID_CHANNELS: Channel[] = ["meta", "google_ads", "chatgpt_ads", "etuovi", "oikotie"];

export const CHANNEL_STATUSES = ["ei", "suunnitteilla", "valmis", "kaynnissa", "tauolla", "paattynyt"] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];
export const CHANNEL_STATUS_LABELS: Record<ChannelStatus, string> = {
  ei: "Ei käytössä",
  suunnitteilla: "Suunnitteilla",
  valmis: "Valmis julkaistavaksi",
  kaynnissa: "Käynnissä",
  tauolla: "Tauolla",
  paattynyt: "Päättynyt",
};

export interface ChannelRow {
  id: number;
  property_id: number;
  channel: Channel;
  status: ChannelStatus;
  start_date: string | null;
  end_date: string | null;
  budget_eur: number | null;
  spend_eur: number | null;
  impressions: number | null;
  clicks: number | null;
  leads: number | null;
  url: string | null;
  notes: string | null;
  data_source: "manual" | "auto";
  external_ref: string | null;
  synced_at: string | null;
  updated_by: number | null;
  updated_at: string;
  /** Tila lasketaan CRM:n omasta datasta (sivusto, mainostilit, sähköpostilista), eikä sitä valita käsin. */
  auto_locked?: boolean;
}

/**
 * Kanavan automaattisesti päätelty tilanne. CRM tietää itse:
 * - Verkkosivu: kohteen tila ja julkaisu sivustolla, katselut WP-lisäosasta
 * - Meta, Google Ads, ChatGPT Ads: kulut, klikit ja tila mainostileiltä (kun kampanja on kytketty kohteeseen)
 * - Sähköpostilista: lähetykset CRM:n listajonosta ja uutiskirjeklikit ActiveCampaignista
 * - Kaikki kanavat: yhteydenotot liidien lähteestä (utm, mainosklikki, viittaava sivu)
 * Etuovi, Oikotie ja orgaaninen some merkitään edelleen käsin.
 */
export interface ChannelAuto {
  /** Tila päätelty datasta. Kun locked on true, käsin valittua tilaa ei käytetä. */
  status: ChannelStatus;
  locked: boolean;
  start_date: string | null;
  end_date: string | null;
  /** Kohdesivun katselut (Verkkosivu). */
  views: number | null;
  views_7d: number | null;
  /** Uutiskirjeen linkkiklikit tähän kohteeseen (Sähköpostilista). */
  clicks: number | null;
  /** CRM:n liidit, joiden lähde on tämä kanava. */
  leads: number;
  /** Lyhyt selitys, mistä tila tulee. */
  note: string;
}

/** Kanavat, joiden tilan CRM päättelee aina itse. Mainoskanavat lukittuvat, kun mainostililtä tulee kohteelle dataa. */
export const ALWAYS_AUTO_CHANNELS: Channel[] = ["website", "email"];
/** Kanavat, joiden tila merkitään käsin (portaalien luvut tulevat myöhemmin). */
export const MANUAL_CHANNELS: Channel[] = ["etuovi", "oikotie", "some"];

export interface MarketingPlan {
  property_id: number;
  publish_date: string | null;
  headline: string | null;
  selling_points: string | null;
  target_group: string | null;
  budget_eur: number | null;
  notes: string | null;
  updated_by: number | null;
  updated_at: string | null;
}

export interface ChecklistItem {
  id: number;
  property_id: number;
  label: string;
  phase: ChecklistPhase;
  done: number;
  done_by: number | null;
  done_at: string | null;
  sort_order: number;
}

export const CHECKLIST_PHASES = ["valmistelu", "julkaisu", "myynti"] as const;
export type ChecklistPhase = (typeof CHECKLIST_PHASES)[number];
export const CHECKLIST_PHASE_LABELS: Record<ChecklistPhase, string> = {
  valmistelu: "Valmistelu",
  julkaisu: "Julkaisu",
  myynti: "Myynnin aikana",
};

/** Oletustarkistuslista, joka luodaan kohteelle ensimmäisellä avauksella. Tiimi voi lisätä omia kohtia. */
export const DEFAULT_CHECKLIST: { label: string; phase: ChecklistPhase }[] = [
  { phase: "valmistelu", label: "Toimeksiantosopimus allekirjoitettu" },
  { phase: "valmistelu", label: "Isännöitsijäntodistus ja muut asiakirjat Driveen" },
  { phase: "valmistelu", label: "Valokuvaus tehty ja kuvat Drivessä" },
  { phase: "valmistelu", label: "Pohjapiirros" },
  { phase: "valmistelu", label: "Esittelyteksti ja myyntiotsikko kirjoitettu" },
  { phase: "valmistelu", label: "Hinta ja markkinointibudjetti sovittu myyjän kanssa" },
  { phase: "julkaisu", label: "Kohdesivu julkaistu asuntokauppa.comissa" },
  { phase: "julkaisu", label: "Ilmoitus Etuovessa ja Oikotiellä" },
  { phase: "julkaisu", label: "Meta-mainos käynnissä" },
  { phase: "julkaisu", label: "Google Ads -kampanja käynnissä" },
  { phase: "julkaisu", label: "Kohde lisätty sähköpostilistan jonoon" },
  { phase: "julkaisu", label: "Ensimmäinen esittely sovittu" },
  { phase: "myynti", label: "Viikkoraportti myyjälle lähetetty" },
  { phase: "myynti", label: "Hinnan ja markkinoinnin tarkistus 30 päivän kohdalla" },
  { phase: "myynti", label: "Mainokset pysäytetty kaupan jälkeen" },
];

export const EMAIL_QUEUE_STATUSES = ["ehdolla", "valittu", "lahetetty", "hylatty"] as const;
export type EmailQueueStatus = (typeof EMAIL_QUEUE_STATUSES)[number];
export const EMAIL_QUEUE_LABELS: Record<EmailQueueStatus, string> = {
  ehdolla: "Ehdolla",
  valittu: "Valittu lähetykseen",
  lahetetty: "Lähetetty",
  hylatty: "Ei tällä kertaa",
};

export const EMAIL_SEND_STATUSES = ["luonnos", "ajastettu", "lahetetty"] as const;
export type EmailSendStatus = (typeof EMAIL_SEND_STATUSES)[number];
export const EMAIL_SEND_LABELS: Record<EmailSendStatus, string> = {
  luonnos: "Luonnos",
  ajastettu: "Ajastettu",
  lahetetty: "Lähetetty",
};

export interface EmailQueueItem {
  id: number;
  property_id: number;
  send_id: number | null;
  status: EmailQueueStatus;
  note: string | null;
  sort_order: number;
  added_by: number | null;
  created_at: string;
}

export interface EmailSend {
  id: number;
  title: string;
  planned_date: string | null;
  status: EmailSendStatus;
  subject: string | null;
  notes: string | null;
  ac_campaign_id: string | null;
  recipients: number | null;
  opens: number | null;
  clicks: number | null;
  data_source: "manual" | "auto";
  synced_at: string | null;
  sent_at: string | null;
  created_by: number | null;
  created_at: string;
}

export const EVENT_TYPES = ["julkaisu", "esittely", "mainos", "sahkoposti", "some", "kuvaus", "muu"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_TYPE_LABELS: Record<EventType, string> = {
  julkaisu: "Julkaisu",
  esittely: "Esittely",
  mainos: "Mainos",
  sahkoposti: "Sähköposti",
  some: "Some-julkaisu",
  kuvaus: "Valokuvaus",
  muu: "Muu",
};

export interface MarketingEvent {
  id: number;
  property_id: number | null;
  date: string;
  time: string | null;
  type: EventType;
  title: string;
  notes: string | null;
  owner_id: number | null;
  done: number;
  created_by: number | null;
  created_at: string;
}

/** Kalenterin rivi: omat tapahtumat + johdetut päivät (julkaisut, kanavien alku ja loppu, lähetykset). */
export interface CalendarItem {
  key: string;
  date: string;
  time: string | null;
  type: EventType;
  title: string;
  property_id: number | null;
  event_id: number | null;
  send_id: number | null;
  owner_id: number | null;
  done: boolean;
  derived: boolean;
}

/** Yhden kohteen markkinoinnin tiivistelmä listanäkymiin. */
export interface PropertyMarketingSummary {
  property_id: number;
  publish_date: string | null;
  budget_eur: number | null;
  spend_eur: number;
  leads: number;
  clicks: number;
  checklist_done: number;
  checklist_total: number;
  channels: Partial<Record<Channel, ChannelStatus>>;
  email_status: EmailQueueStatus | null;
  next_event: { date: string; title: string; type: EventType } | null;
  /** Milloin kohde siirtyi markkinointiin (tapahtumalokista). */
  marketing_since: string | null;
  /** Milloin kohde merkittiin myydyksi (tapahtumalokista). */
  sold_at: string | null;
  views_7d: number;
  views_prev_7d: number;
}

export type AlertLevel = "danger" | "warn" | "info";
export interface MarketingAlert {
  level: AlertLevel;
  property_id: number | null;
  text: string;
  roles: ("johto" | "markkinointi" | "myynti")[];
}

export interface MarketingOverview {
  summaries: PropertyMarketingSummary[];
  alerts: MarketingAlert[];
  upcoming: CalendarItem[];
  next_send: (EmailSend & { property_ids: number[] }) | null;
  candidates: number;
  totals: {
    spend_eur: number;
    budget_eur: number;
    leads: number;
    clicks: number;
    sold_30d: number;
    sold_value_30d: number;
    reserved_value: number;
    marketing_value: number;
    avg_days_to_sale: number | null;
    views_7d: number;
    views_prev_7d: number;
  };
}

/** Automaattisten kanavien tilat selkokielellä (esim. verkkosivulla "Käynnissä" = "Sivustolla"). */
const AUTO_STATUS_LABELS: Partial<Record<Channel, Partial<Record<ChannelStatus, string>>>> = {
  website: { ei: "Ei sivustolla", suunnitteilla: "Ei vielä sivustolla", valmis: "Tulossa sivustolle", kaynnissa: "Sivustolla", paattynyt: "Myynti päättynyt" },
  email: { ei: "Ei tarjottu", suunnitteilla: "Ehdolla listalle", valmis: "Valittu lähetykseen", kaynnissa: "Lähetetty", paattynyt: "Lähetetty aiemmin" },
};
export function channelStatusLabel(channel: Channel, status: ChannelStatus, locked = false): string {
  return (locked && AUTO_STATUS_LABELS[channel]?.[status]) || CHANNEL_STATUS_LABELS[status];
}
