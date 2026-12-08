-- Ostajaehdotukset uusille kohteille (worker/suggestions.ts):
-- aiemmat ostajat, jotka ovat ostaneet vastaavan asunnon, sekä ostajat, joiden hakutoiveisiin kohde sopii.
-- Ehdotus tallennetaan, jotta vastuuhenkilö näkee mitä on jo tarjottu tai ohitettu, eikä sama ehdotus palaa.
CREATE TABLE IF NOT EXISTS buyer_suggestions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id  INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  contact_id   INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('aiempi_ostaja','hakutoive')),
  score        INTEGER NOT NULL DEFAULT 0,
  reasons      TEXT NOT NULL DEFAULT '[]',          -- JSON-lista perusteluista
  also_profile INTEGER NOT NULL DEFAULT 0,          -- aiempi ostaja, jonka hakutoiveisiinkin kohde sopii
  deal_id      INTEGER REFERENCES deals(id) ON DELETE SET NULL, -- aiempi kauppa, johon verrattiin
  status       TEXT NOT NULL DEFAULT 'uusi' CHECK (status IN ('uusi','tarjottu','ohitettu')),
  channel      TEXT,                                -- sahkoposti, tekstiviesti, puhelu, liidi
  lead_id      INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  handled_by   INTEGER REFERENCES users(id),
  handled_at   TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (property_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_suggestions_status ON buyer_suggestions(status, property_id);
CREATE INDEX IF NOT EXISTS idx_suggestions_contact ON buyer_suggestions(contact_id);
