-- Oma salkku: asiakkaan (sijoittajan) oma näkymä asuntokauppa.comissa. Ks. worker/portal.ts.
-- Pääsy vain kutsulla: myyjä avaa sen henkilön sivulta. Yksi rivi henkilöä kohden.
CREATE TABLE IF NOT EXISTS portal_access (
  contact_id     INTEGER PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'kutsuttu' CHECK (status IN ('kutsuttu','aktiivinen','suljettu')),
  invited_by     INTEGER REFERENCES users(id),
  invited_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  first_login_at TEXT,
  last_login_at  TEXT,
  last_seen_at   TEXT,
  login_count    INTEGER NOT NULL DEFAULT 0,
  closed_by      INTEGER REFERENCES users(id),
  closed_at      TEXT
);

-- Kertakäyttöiset kirjautumislinkit. Vain SHA-256-tiiviste tallennetaan, ei itse tunnistetta.
CREATE TABLE IF NOT EXISTS portal_login_tokens (
  token_hash TEXT PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_portal_login_contact ON portal_login_tokens(contact_id, created_at);

-- Kirjautuneet istunnot (sivuston eväste). Vain tiiviste tallennetaan.
CREATE TABLE IF NOT EXISTS portal_sessions (
  token_hash   TEXT PRIMARY KEY,
  contact_id   INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_portal_sessions_contact ON portal_sessions(contact_id);

-- Asiakkaan itse antamat tiedot ostamastaan asunnosta (vuokra, vastike, aikeet).
CREATE TABLE IF NOT EXISTS portal_holdings (
  deal_id    INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  rented     INTEGER,                -- 1 vuokrattu, 0 tyhjillään, NULL ei kerrottu
  rent_eur   REAL,                   -- vuokra €/kk
  charge_eur REAL,                   -- hoito- ja rahoitusvastike yhteensä €/kk
  plan       TEXT CHECK (plan IN ('pidan','myyn','en_tieda')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (deal_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_portal_holdings_contact ON portal_holdings(contact_id);
