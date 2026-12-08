-- CRM:n tapahtumat mainosalustoille (konversiot) ja mainosyleisöt (Google Ads, Meta).
-- Asetukset ovat integration_state-avaimessa sig.config. Salaisuudet ovat Workerin Secreteissä.

-- Lähetetyt ja epäonnistuneet tapahtumat. Sama tapahtuma lähetetään kullekin alustalle vain kerran.
-- Henkilötietoja ei tallenneta tähän: vain tapahtuman tunniste, laji ja kohde.
CREATE TABLE IF NOT EXISTS ad_signal_log (
  platform    TEXT NOT NULL,                 -- google, meta
  event_key   TEXT NOT NULL,                 -- esim. lead:12, naytto:5, tarjous:3, kauppa:7
  kind        TEXT NOT NULL,                 -- yhteydenotto, naytto, tarjous, kauppa
  property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  event_at    TEXT,
  status      TEXT NOT NULL CHECK (status IN ('sent','error')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  detail      TEXT,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (platform, event_key)
);
CREATE INDEX IF NOT EXISTS idx_adsignal_updated ON ad_signal_log(updated_at);

-- Mainosyleisöjen jäsenet alustoittain. Tiivisteet talletetaan, jotta henkilö voidaan poistaa yleisöstä
-- (esim. markkinointilupa peruttu) myös silloin, kun hänen tietonsa on sittemmin muutettu tai poistettu.
CREATE TABLE IF NOT EXISTS ad_audience_members (
  platform   TEXT NOT NULL,
  audience   TEXT NOT NULL,                  -- ostajat, sijoittajat
  contact_id INTEGER NOT NULL,
  em         TEXT,                           -- SHA-256 normalisoidusta sähköpostista
  ph         TEXT,                           -- SHA-256 normalisoidusta puhelinnumerosta
  added_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (platform, audience, contact_id)
);
