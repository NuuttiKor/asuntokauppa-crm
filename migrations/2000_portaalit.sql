-- Kohteiden julkaisu Etuoveen, Oikotielle ja Vuokraoveen (ks. shared/portals.ts, worker/portals/).
-- Portaalit hakevat täysaineiston CRM:stä (/api/ingest/portals/<syöte>/<tunniste>.xml), joten ajastusta ei tarvita.

-- Portaalien tarvitsemat lisätiedot, joita sivustolla ei ole (rakennusvuosi, lämmitys, energialuokka...), JSON
ALTER TABLE properties ADD COLUMN portal_data TEXT NOT NULL DEFAULT '{}';

-- Mihin portaaleihin kohde on valittu. Myynti: etuovi, oikotie. Vuokra: vuokraovi, oikotie_vuokra.
CREATE TABLE IF NOT EXISTS property_portals (
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  portal TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  first_enabled_at TEXT,
  created_by INTEGER,
  updated_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (property_id, portal)
);
CREATE INDEX IF NOT EXISTS idx_property_portals_portal ON property_portals(portal, enabled);

-- Portaalien hakukerrat (näkyy Asetukset → Portaalit). Vanhimmat karsitaan, säilytetään noin 500.
CREATE TABLE IF NOT EXISTS portal_fetches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feed TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  items INTEGER NOT NULL DEFAULT 0,
  user_agent TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_portal_fetches_feed ON portal_fetches(feed, at);
