-- Kauppakirjat: muokattavat pohjat ja niistä laaditut kauppakirjat.
-- Oletuspohjat luodaan sovelluksesta (worker/contracts.ts), koska pitkä teksti ei sovi tähän tiedostoon.
CREATE TABLE contract_templates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'asunto_osake' CHECK (kind IN ('asunto_osake','kiinteisto','muu')),
  body        TEXT NOT NULL,
  is_default  INTEGER NOT NULL DEFAULT 0,
  default_key TEXT,
  archived    INTEGER NOT NULL DEFAULT 0,
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  created_by  INTEGER REFERENCES users(id),
  updated_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE contracts (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  title             TEXT NOT NULL,
  kind              TEXT NOT NULL DEFAULT 'asunto_osake' CHECK (kind IN ('asunto_osake','kiinteisto','muu')),
  status            TEXT NOT NULL DEFAULT 'luonnos'
                    CHECK (status IN ('luonnos','tarkistettavana','valmis','allekirjoitettu','peruttu')),
  property_id       INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  template_id       INTEGER REFERENCES contract_templates(id) ON DELETE SET NULL,
  template_name     TEXT,
  template_approved INTEGER NOT NULL DEFAULT 0,
  body              TEXT NOT NULL,
  data              TEXT NOT NULL DEFAULT '{}',
  created_by        INTEGER REFERENCES users(id),
  updated_by        INTEGER REFERENCES users(id),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  signed_at         TEXT,
  printed_at        TEXT
);
CREATE INDEX idx_contracts_property ON contracts(property_id);
CREATE INDEX idx_contracts_status ON contracts(status);
