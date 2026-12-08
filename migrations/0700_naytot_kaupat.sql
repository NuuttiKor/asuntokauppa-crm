-- Näytöt, tarjoukset, kaupat, ostajien hakutoiveet sekä kohteen Drive-tiedostot ja asiakirjat.
-- Moduuli: worker/sales.ts ja worker/drive.ts. Muutokset kirjataan activity_log-tauluun tekijän nimellä.

-- Näytöt (yleisesittelyt ja yksityisnäytöt). Jokaisella näytöllä on rivi myös markkinoinnin
-- kalenterissa (marketing_events, tyyppi esittely), jotta kalenteri pysyy ajan tasalla.
CREATE TABLE showings (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id        INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  date               TEXT NOT NULL,
  start_time         TEXT,
  end_time           TEXT,
  kind               TEXT NOT NULL DEFAULT 'yleisesittely' CHECK (kind IN ('yleisesittely','yksityisnaytto','virtuaali')),
  status             TEXT NOT NULL DEFAULT 'suunniteltu' CHECK (status IN ('suunniteltu','pidetty','peruttu')),
  host_id            INTEGER REFERENCES users(id),
  visitor_count      INTEGER,
  notes              TEXT,
  marketing_event_id INTEGER REFERENCES marketing_events(id) ON DELETE SET NULL,
  created_by         INTEGER REFERENCES users(id),
  updated_by         INTEGER REFERENCES users(id),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_showings_property ON showings(property_id, date);
CREATE INDEX idx_showings_date ON showings(date);
CREATE INDEX idx_showings_event ON showings(marketing_event_id);

-- Näytön kävijät ja heidän palautteensa
CREATE TABLE showing_attendees (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  showing_id  INTEGER NOT NULL REFERENCES showings(id) ON DELETE CASCADE,
  contact_id  INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  lead_id     INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  name        TEXT,
  interest    TEXT NOT NULL DEFAULT 'ei_tiedossa' CHECK (interest IN ('kuuma','kiinnostunut','ehka','ei','ei_tiedossa')),
  feedback    TEXT,
  price_view  TEXT,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_attendees_showing ON showing_attendees(showing_id);
CREATE INDEX idx_attendees_contact ON showing_attendees(contact_id);
CREATE INDEX idx_attendees_lead ON showing_attendees(lead_id);

-- Tarjoukset
CREATE TABLE offers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id    INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  lead_id        INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  contact_id     INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  amount         INTEGER NOT NULL,
  offer_date     TEXT NOT NULL,
  valid_until    TEXT,
  conditions     TEXT,
  status         TEXT NOT NULL DEFAULT 'jatetty'
                 CHECK (status IN ('jatetty','vastatarjous','hyvaksytty','hylatty','peruttu','rauennut')),
  counter_amount INTEGER,
  notes          TEXT,
  created_by     INTEGER REFERENCES users(id),
  updated_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_offers_property ON offers(property_id);
CREATE INDEX idx_offers_lead ON offers(lead_id);
CREATE INDEX idx_offers_status ON offers(status);

-- Kaupat: toteutuneet ja ennustetut. Ennuste = arvio tulevasta kaupasta todennäköisyyksineen.
CREATE TABLE deals (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id       INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  lead_id           INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  buyer_contact_id  INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  offer_id          INTEGER REFERENCES offers(id) ON DELETE SET NULL,
  contract_id       INTEGER REFERENCES contracts(id) ON DELETE SET NULL,
  status            TEXT NOT NULL DEFAULT 'ennuste' CHECK (status IN ('ennuste','sovittu','toteutunut','peruttu')),
  price             INTEGER,
  debt_free_price   INTEGER,
  listing_price     INTEGER,
  listed_date       TEXT,
  closing_date      TEXT,
  expected_date     TEXT,
  probability       INTEGER NOT NULL DEFAULT 50,
  commission_eur    REAL,
  commission_pct    REAL,
  owner_id          INTEGER REFERENCES users(id),
  notes             TEXT,
  created_by        INTEGER REFERENCES users(id),
  updated_by        INTEGER REFERENCES users(id),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_deals_property ON deals(property_id);
CREATE INDEX idx_deals_status ON deals(status, closing_date);

-- Ostajan hakutoiveet (yksi profiili henkilöä kohden)
CREATE TABLE buyer_profiles (
  contact_id     INTEGER PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  active         INTEGER NOT NULL DEFAULT 1,
  areas          TEXT NOT NULL DEFAULT '[]',
  property_types TEXT NOT NULL DEFAULT '[]',
  rooms_min      INTEGER,
  rooms_max      INTEGER,
  size_min       REAL,
  size_max       REAL,
  price_min      INTEGER,
  price_max      INTEGER,
  timeline       TEXT,
  financing      TEXT,
  wishes         TEXT,
  updated_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Kohteen Drive-kansion tiedostot (välimuisti, päivitetään Googlesta)
CREATE TABLE drive_files (
  property_id   INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  file_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  mime_type     TEXT,
  size          INTEGER,
  modified_at   TEXT,
  folder        TEXT,
  web_url       TEXT,
  has_thumbnail INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (property_id, file_id)
);

-- Kohteen asiakirjojen tila: käsin kuitattu tai merkitty tarpeettomaksi
CREATE TABLE property_documents (
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  doc_key     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('ok','ei_tarvita')),
  file_id     TEXT,
  note        TEXT,
  updated_by  INTEGER REFERENCES users(id),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (property_id, doc_key)
);

-- Drive-synkan tila kohteittain
CREATE TABLE drive_sync (
  property_id INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  folder_id   TEXT,
  synced_at   TEXT,
  error       TEXT
);
