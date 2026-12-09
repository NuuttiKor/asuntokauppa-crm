// Mainosalustoille lähetettävät CRM-tapahtumat (konversiot) ja mainosyleisöt.
// Yhteinen tyyppimäärittely palvelimelle (worker/adSignals) ja käyttöliittymälle (src/views/adsignals).
//
// Periaatteet:
// - Mitään ei lähde, ennen kuin ylläpitäjä on kytkenyt lähetyksen päälle (pääkytkin + alustan kytkin).
// - Mukaan otetaan vain henkilöt, joilla on markkinointilupa (contacts.marketing_ok = 1).
// - Sähköposti ja puhelinnumero lähtevät vain tiivistettyinä (SHA-256). Nimiä tai osoitteita ei lähetetä.

export const SIGNAL_KINDS = ["yhteydenotto", "naytto", "tarjous", "kauppa"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export const SIGNAL_LABELS: Record<SignalKind, string> = {
  yhteydenotto: "Yhteydenotto",
  naytto: "Näytöllä käynti",
  tarjous: "Tarjous",
  kauppa: "Kauppa",
};

export const SIGNAL_HELP: Record<SignalKind, string> = {
  yhteydenotto: "Ostajan oma yhteydenotto sivuston lomakkeesta, puhelusta, sähköpostista tai mainoksesta. Kiinnostuksen merkit (asiakirjan lataus, hakuvahti, uutiskirje, suosikki) ja itse lisätyt eivät ole mukana.",
  naytto: "Henkilö kirjattiin näytön kävijäksi, ja näytön päivä on mennyt.",
  tarjous: "Henkilö jätti tarjouksen (ei peruttuja).",
  kauppa: "Kauppa sovittiin tai toteutui. Arvo on kauppahinta, jos niin on valittu.",
};

/** Metan vakiotapahtumat, joihin mainokset voi optimoida ilman omia muunnoksia. */
export const META_EVENT_NAMES: Record<SignalKind, string> = {
  yhteydenotto: "Contact",
  naytto: "Schedule",
  tarjous: "SubmitApplication",
  kauppa: "Purchase",
};

export const AUDIENCES = ["ostajat", "sijoittajat"] as const;
export type AudienceKey = (typeof AUDIENCES)[number];
export const AUDIENCE_LABELS: Record<AudienceKey, string> = {
  ostajat: "Aiemmat ostajat",
  sijoittajat: "Sijoittajat",
};
export const AUDIENCE_HELP: Record<AudienceKey, string> = {
  ostajat: "Henkilöt, jotka ovat ostaneet teiltä asunnon (sovittu tai toteutunut kauppa, myös tuodut vanhat kaupat).",
  sijoittajat: "Kauppa tägillä Sijoitusasunnoksi tai ActiveCampaignin Sijoittajadiilit-lista tai sijoittaja-tunniste.",
};
/** Mainosalustalla näkyvä yleisön nimi */
export const AUDIENCE_PLATFORM_NAMES: Record<AudienceKey, string> = {
  ostajat: "CRM: Aiemmat ostajat",
  sijoittajat: "CRM: Sijoittajat",
};

export type SignalPlatform = "google" | "meta";
export const SIGNAL_PLATFORM_LABELS: Record<SignalPlatform, string> = { google: "Google Ads", meta: "Meta" };

/** Kuinka vanhoja tapahtumia alustat ottavat vastaan (päivinä). Meta: enintään 7 vrk. */
export const MAX_AGE_DAYS: Record<SignalPlatform, number> = { google: 60, meta: 6 };

export interface SignalConfig {
  /** Pääkytkin. Pois päältä = mitään ei lähetetä mihinkään. */
  enabled: boolean;
  /** Kuka vahvisti tietosuojatarkistuksen ja milloin (vaaditaan ennen päälle kytkemistä). */
  privacy_ack: { by: string; at: string } | null;
  /** Kaupan arvo: kauppahinta tai ei arvoa */
  deal_value: "price" | "none";
  google: {
    conversions: boolean;
    audiences: boolean;
    customer_id: string;          // Google Ads -asiakastunnus, esim. 123-456-7890
    login_customer_id: string;    // hallinnoijatili, jos käyttöoikeus tulee sen kautta (valinnainen)
    actions: Record<SignalKind, string>;   // konversiotoiminnon tunnus (Conversion type ID / ctId), tyhjä = ei lähetetä
    lists: Record<AudienceKey, string>;    // asiakaslistan tunnus; CRM luo listan itse, jos tyhjä
    cm_terms: boolean;            // Customer Match -ehdot hyväksytty Google Adsissa
  };
  meta: {
    conversions: boolean;
    audiences: boolean;
    dataset_id: string;           // Events Managerin tietojoukon (pikselin) tunnus
    events: Record<SignalKind, boolean>;
    audience_ids: Record<AudienceKey, string>;  // CRM luo yleisön itse, jos tyhjä
    test_event_code: string;      // Events Managerin testikoodi (valinnainen, vain kokeiluun)
  };
}

export const DEFAULT_SIGNAL_CONFIG: SignalConfig = {
  enabled: false,
  privacy_ack: null,
  deal_value: "price",
  google: {
    conversions: false,
    audiences: false,
    customer_id: "",
    login_customer_id: "",
    actions: { yhteydenotto: "", naytto: "", tarjous: "", kauppa: "" },
    lists: { ostajat: "", sijoittajat: "" },
    cm_terms: false,
  },
  meta: {
    conversions: false,
    audiences: false,
    dataset_id: "",
    events: { yhteydenotto: true, naytto: true, tarjous: true, kauppa: true },
    audience_ids: { ostajat: "", sijoittajat: "" },
    test_event_code: "",
  },
};

/** Yhdistää tallennetun asetuksen oletuksiin (uudet kentät saavat oletusarvon). */
export function mergeSignalConfig(raw: unknown): SignalConfig {
  const d = DEFAULT_SIGNAL_CONFIG;
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<SignalConfig>;
  const g = (r.google ?? {}) as Partial<SignalConfig["google"]>;
  const m = (r.meta ?? {}) as Partial<SignalConfig["meta"]>;
  return {
    enabled: !!r.enabled,
    privacy_ack: r.privacy_ack && typeof r.privacy_ack === "object" ? r.privacy_ack : null,
    deal_value: r.deal_value === "none" ? "none" : "price",
    google: {
      ...d.google, ...g,
      actions: { ...d.google.actions, ...(g.actions ?? {}) },
      lists: { ...d.google.lists, ...(g.lists ?? {}) },
    },
    meta: {
      ...d.meta, ...m,
      events: { ...d.meta.events, ...(m.events ?? {}) },
      audience_ids: { ...d.meta.audience_ids, ...(m.audience_ids ?? {}) },
    },
  };
}

export interface SignalPreview {
  kind: SignalKind;
  /** Tapahtumia aikaikkunassa (Google 60 pv) */
  total: number;
  /** Joista markkinointiluvan antaneita ja tunnistettavia (sähköposti, puhelin tai mainosklikin tunnus) */
  eligible: number;
  /** Lähetetty jo Googlelle / Metalle */
  sent_google: number;
  sent_meta: number;
}

export interface AudienceSize {
  key: AudienceKey;
  total: number;        // kaikki henkilöt, joilla sähköposti tai puhelin
  with_consent: number; // joista markkinointilupa → nämä lähetetään
  synced_google: number;
  synced_meta: number;
}

export interface SignalLogRow {
  platform: SignalPlatform;
  kind: string;
  property_id: number | null;
  property_title: string | null;
  event_at: string | null;
  status: "sent" | "error";
  detail: string | null;
  updated_at: string;
}

export interface SignalRunResult {
  at: string;
  google?: { sent: number; errors: number; audience_added: number; audience_removed: number; message?: string };
  meta?: { sent: number; errors: number; audience_added: number; audience_removed: number; message?: string };
  skipped?: string;
}

export interface SignalStatus {
  config: SignalConfig;
  env: {
    google_key_set: boolean;      // GOOGLE_SERVICE_ACCOUNT_JSON
    google_sa_email: string | null;
    meta_token_set: boolean;      // META_CAPI_TOKEN tai META_ACCESS_TOKEN
    meta_account_set: boolean;    // META_AD_ACCOUNT_ID (yleisöjä varten)
  };
  preview: SignalPreview[];
  audiences: AudienceSize[];
  last_run: SignalRunResult | null;
  last_error: { at: string; message: string } | null;
  log: SignalLogRow[];
}
