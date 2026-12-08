-- Sähköpostikoosteet: tiimin aamukooste ja myyjän viikkoraportti. Moduuli: worker/digests/.
-- Yleiset asetukset (automaattilähetys päällä, lähettäjä, kellonajat) ovat integration_state-taulussa avaimilla digest.*.

-- Myyjän viikkoraportti kohteittain. Oletuksena pois päältä: mitään ei lähde asiakkaalle,
-- ennen kuin joku kytkee raportin kohteen sivulta ja lisää vastaanottajan.
CREATE TABLE digest_property (
  property_id INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  enabled     INTEGER NOT NULL DEFAULT 0,
  recipients  TEXT NOT NULL DEFAULT '[]',      -- JSON: [{"email": "...", "name": "...", "contact_id": 1}]
  message     TEXT,                            -- vastuuhenkilön viesti myyjälle, tulee raportin alkuun
  message_at  TEXT,
  cc_owner    INTEGER NOT NULL DEFAULT 1,      -- kopio vastuuhenkilölle
  updated_by  INTEGER REFERENCES users(id),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Käyttäjän oma valinta: haluaako aamukoosteen
CREATE TABLE digest_user (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  morning    INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Lähetysloki. Automaattisilla lähetyksillä on jakso (päivä tai viikko), ja yksilöivä indeksi
-- varmistaa, ettei samaa koostetta lähetetä kahdesti, vaikka useampi pyyntö yrittäisi yhtä aikaa.
CREATE TABLE digest_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL CHECK (kind IN ('aamu','myyja')),
  period      TEXT,                            -- 2026-12-09 tai 2026-W50; NULL = käsin lähetetty
  target      TEXT NOT NULL,                   -- user:<id> tai property:<id>
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  recipients  TEXT,                            -- JSON-taulukko osoitteista
  subject     TEXT,
  status      TEXT NOT NULL DEFAULT 'kesken' CHECK (status IN ('kesken','lahetetty','virhe','ohitettu')),
  error       TEXT,
  sent_by     INTEGER REFERENCES users(id),    -- NULL = automaattinen
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX ux_digest_log_period ON digest_log(kind, period, target) WHERE period IS NOT NULL;
CREATE INDEX idx_digest_log_created ON digest_log(created_at);
