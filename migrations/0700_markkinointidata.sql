-- Markkinointidata: mainosalustojen kulut ja tulokset (Meta, Google Ads, ChatGPT Ads),
-- verkkoanalytiikka (Google Analytics 4), Googlen hakusanat (Search Console, Google Ads)
-- sekä uutiskirjeiden avaukset ja klikit henkilöittäin (ActiveCampaign).
-- Kohteen kanavakohtaiset kokonaisluvut kootaan edelleen marketing_channels-tauluun (data_source = 'auto').

-- Mainoskampanjat alustoittain. Kohde päätellään laskeutumissivusta tai nimestä, ellei sitä ole valittu käsin.
CREATE TABLE ad_campaigns (
  platform        TEXT NOT NULL,                 -- meta, google_ads, chatgpt_ads
  external_id     TEXT NOT NULL,                 -- kampanjan tunniste alustalla
  name            TEXT,
  status          TEXT,
  property_id     INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  property_locked INTEGER NOT NULL DEFAULT 0,    -- 1 = käyttäjä valitsi kohteen käsin, automatiikka ei muuta
  landing_url     TEXT,
  updated_by      INTEGER REFERENCES users(id),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (platform, external_id)
);
CREATE INDEX idx_adcampaigns_property ON ad_campaigns(property_id);

-- Yksittäiset mainokset (nimet utm_content-tunnisteen selittämiseen)
CREATE TABLE ad_ads (
  platform    TEXT NOT NULL,
  external_id TEXT NOT NULL,
  campaign_id TEXT,
  name        TEXT,
  PRIMARY KEY (platform, external_id)
);

-- Päiväkohtaiset luvut kampanjoittain. Sama päivä voidaan lähettää uudelleen (korvaa).
CREATE TABLE ad_stats_daily (
  platform    TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  date        TEXT NOT NULL,                     -- YYYY-MM-DD
  spend_eur   REAL NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks      INTEGER NOT NULL DEFAULT 0,
  conversions REAL NOT NULL DEFAULT 0,           -- alustan itse ilmoittamat liidit tai konversiot
  PRIMARY KEY (platform, campaign_id, date)
);
CREATE INDEX idx_adstats_date ON ad_stats_daily(date);

-- Google Analytics 4: kävijät päivittäin ja kanavaryhmittäin. property_id 0 = koko sivusto.
CREATE TABLE web_stats_daily (
  property_id INTEGER NOT NULL,
  date        TEXT NOT NULL,
  source      TEXT NOT NULL,                     -- GA4:n kanavaryhmä, esim. Organic Search, Paid Social
  users       INTEGER NOT NULL DEFAULT 0,
  sessions    INTEGER NOT NULL DEFAULT 0,
  pageviews   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (property_id, date, source)
);
CREATE INDEX idx_webstats_date ON web_stats_daily(date);

-- Search Console: Google-haun näyttökerrat ja klikit päivittäin. property_id 0 = koko sivusto.
CREATE TABLE search_daily (
  property_id INTEGER NOT NULL,
  date        TEXT NOT NULL,
  clicks      INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  position    REAL,
  PRIMARY KEY (property_id, date)
);

-- Hakusanat: Search Console (orgaaninen haku) ja Google Ads (maksetut haut).
-- scope: 'site' = koko sivusto, 'p:<kohteen id>' = kohdesivu, 'c:<kampanjan id>' = mainoskampanja.
CREATE TABLE search_terms (
  source      TEXT NOT NULL,                     -- gsc, google_ads
  scope       TEXT NOT NULL,
  term        TEXT NOT NULL,
  clicks      INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  cost_eur    REAL,
  position    REAL,
  period_from TEXT,
  period_to   TEXT,
  PRIMARY KEY (source, scope, term)
);

-- Uutiskirjeiden avaukset ja linkkiklikit henkilöittäin (ActiveCampaignin webhook)
CREATE TABLE email_events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id     INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  email          TEXT COLLATE NOCASE,
  type           TEXT NOT NULL CHECK (type IN ('open','click')),
  ac_campaign_id TEXT,
  campaign_name  TEXT,
  url            TEXT,
  property_id    INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_emailevents_contact ON email_events(contact_id, created_at);
CREATE INDEX idx_emailevents_campaign ON email_events(ac_campaign_id);
