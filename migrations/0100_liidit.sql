-- Vaihe 2: yhteystiedot, liidit, puhelinklikkaukset sekä kävijät ja niiden tapahtumat.

-- Kommentit kelpaavat nyt mille tahansa kohteelle (liidit, yhteystiedot, jne.).
CREATE TABLE comments_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id   INTEGER NOT NULL,
  body        TEXT NOT NULL,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO comments_new (id, entity_type, entity_id, body, user_id, created_at)
  SELECT id, entity_type, entity_id, body, user_id, created_at FROM comments;
DROP TABLE comments;
ALTER TABLE comments_new RENAME TO comments;
CREATE INDEX idx_comments_entity ON comments(entity_type, entity_id);

-- Henkilöt (ostajat, myyjät, kiinnostuneet)
CREATE TABLE contacts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT,
  email         TEXT COLLATE NOCASE,
  phone         TEXT,                         -- normalisoitu muotoon +358...
  kind          TEXT NOT NULL DEFAULT 'ostaja' CHECK (kind IN ('ostaja','myyja','muu')),
  notes         TEXT,
  owner_id      INTEGER REFERENCES users(id),
  marketing_ok  INTEGER NOT NULL DEFAULT 0,   -- suostumus markkinointiviesteihin
  ac_contact_id TEXT,                         -- ActiveCampaignin tunniste
  source        TEXT,
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_contacts_email ON contacts(email);
CREATE INDEX idx_contacts_phone ON contacts(phone);

-- Liidit = yksi kiinnostus (henkilö + mahdollinen kohde) myyntiputkessa
CREATE TABLE leads (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id       INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  property_id      INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  stage            TEXT NOT NULL DEFAULT 'uusi'
                   CHECK (stage IN ('uusi','yhteydessa','naytto','tarjous','kauppa','menetetty')),
  source           TEXT NOT NULL DEFAULT 'manuaalinen', -- lomake, puhelu, sahkoposti, chatgpt, meta, google, manuaalinen
  title            TEXT,
  message          TEXT,
  owner_id         INTEGER REFERENCES users(id),
  lost_reason      TEXT,
  next_action      TEXT,
  next_action_date TEXT,
  utm              TEXT,                          -- JSON: utm_source, utm_medium, utm_campaign, gclid, fbclid
  created_by       INTEGER REFERENCES users(id),  -- NULL = tuli automaattisesti sivustolta
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at        TEXT
);
CREATE INDEX idx_leads_stage ON leads(stage);
CREATE INDEX idx_leads_contact ON leads(contact_id);
CREATE INDEX idx_leads_property ON leads(property_id);

-- Sivuston kävijät (anonyymi tunniste evästeessä; liitetään henkilöön, kun hän jättää yhteystiedot)
CREATE TABLE visitors (
  id          TEXT PRIMARY KEY,                 -- satunnainen tunniste WP:n evästeestä
  contact_id  INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  sessions    INTEGER NOT NULL DEFAULT 1,
  pageviews   INTEGER NOT NULL DEFAULT 0,
  first_utm   TEXT,                             -- JSON, ensimmäisen käynnin lähde
  last_session_id TEXT
);
CREATE INDEX idx_visitors_contact ON visitors(contact_id);

-- Kävijän tapahtumat
CREATE TABLE visitor_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_id  TEXT NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,                    -- pageview, property_view, phone_click, email_click, form_submit
  property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  url         TEXT,
  session_id  TEXT,
  data        TEXT,                             -- JSON
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_vevents_visitor ON visitor_events(visitor_id, created_at);
CREATE INDEX idx_vevents_property ON visitor_events(property_id, created_at);

-- Puhelinklikkaukset: soittoaikeet sivustolta, jotka myyjä kuittaa ja liittää henkilöön
CREATE TABLE calls (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_id  TEXT REFERENCES visitors(id) ON DELETE SET NULL,
  property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  phone_clicked TEXT,                           -- mihin numeroon klikattiin
  url         TEXT,
  status      TEXT NOT NULL DEFAULT 'uusi' CHECK (status IN ('uusi','kasitelty','ohitettu')),
  lead_id     INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  handled_by  INTEGER REFERENCES users(id),
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  handled_at  TEXT
);
CREATE INDEX idx_calls_status ON calls(status, created_at);

-- Integraatioiden asetukset ja tila (ei salaisuuksia; ne ovat Workerin Secreteissä)
CREATE TABLE integration_state (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
