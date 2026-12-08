// Sähköpostikoosteet: tiimin aamukooste ja myyjän viikkoraportti. Yhteiset tyypit palvelimelle ja käyttöliittymälle.

export type MailProvider = "gmail" | "resend" | null;

export interface DigestSettings {
  auto: boolean;              // automaattinen lähetys päällä
  sender: string | null;      // Gmail: lähettäjän @ap-kodit.fi-osoite (palvelutili lähettää tämän nimissä)
  morning_hour: number;       // aamukooste tästä tunnista alkaen (Suomen aikaa), arkipäivisin
  morning_weekend: boolean;   // myös lauantaina ja sunnuntaina
  seller_weekday: number;     // myyjäraportin viikonpäivä, 1 = maanantai ... 7 = sunnuntai
  seller_hour: number;
}

export const DEFAULT_DIGEST_SETTINGS: DigestSettings = {
  auto: false, sender: null, morning_hour: 7, morning_weekend: false, seller_weekday: 1, seller_hour: 9,
};

export const WEEKDAY_LABELS = ["", "maanantaina", "tiistaina", "keskiviikkona", "torstaina", "perjantaina", "lauantaina", "sunnuntaina"];

export interface MailStatus {
  provider: MailProvider;
  ready: boolean;             // voidaanko lähettää
  problem: string | null;     // selkokielinen syy, jos ei voida
  service_account: string | null;
  service_account_client_id: string | null;
}

export interface DigestOverview {
  settings: DigestSettings;
  mail: MailStatus;
  can_manage: boolean;
  me: { morning: boolean };
  users: { id: number; name: string; email: string; morning: boolean; active: number }[];
  properties: { property_id: number; title: string; status: string; enabled: boolean; recipients: number; owner_id: number | null }[];
  log: DigestLogRow[];
}

export interface DigestLogRow {
  id: number;
  kind: "aamu" | "myyja";
  period: string | null;
  target: string;
  user_id: number | null;
  property_id: number | null;
  recipients: string[];
  subject: string | null;
  status: "kesken" | "lahetetty" | "virhe" | "ohitettu";
  error: string | null;
  sent_by: number | null;
  created_at: string;
  property_title?: string | null;
  user_name?: string | null;
}

export interface SellerRecipient {
  email: string;
  name?: string | null;
  contact_id?: number | null;
}

export interface PropertyDigest {
  property_id: number;
  enabled: boolean;
  recipients: SellerRecipient[];
  message: string | null;
  message_at: string | null;
  cc_owner: boolean;
  updated_by: number | null;
  updated_at: string | null;
  last: DigestLogRow | null;
  next_send: string | null;   // selkokielinen arvio seuraavasta lähetyksestä
  mail_ready: boolean;
  auto: boolean;
  sellers: { id: number; name: string | null; email: string }[]; // ehdotukset: myyjiksi merkityt henkilöt, joilla on sähköposti
}

export interface DigestPreview {
  subject: string;
  html: string;
  to: string[];
  empty?: boolean;
}

export const isEmail = (s: string) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/.test(s.trim());
