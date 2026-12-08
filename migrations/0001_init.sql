-- Käyttäjät. Luodaan automaattisesti ensimmäisellä kirjautumisella (Cloudflare Access).
CREATE TABLE users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT 'myynti' CHECK (role IN ('johto','markkinointi','myynti')),
  is_admin    INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Kohteet
CREATE TABLE properties (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT NOT NULL,              -- esim. "Kerrostalokaksio, Kallio"
  address       TEXT,
  postal_code   TEXT,
  city          TEXT,
  property_type TEXT,                       -- kerrostalo, rivitalo, omakotitalo, tontti...
  rooms         TEXT,                       -- esim. "2h+k+s"
  size_m2       REAL,
  price         INTEGER,                    -- velaton hinta euroina
  status        TEXT NOT NULL DEFAULT 'tuleva'
                CHECK (status IN ('tuleva','markkinoinnissa','varattu','myyty','arkisto')),
  owner_id      INTEGER REFERENCES users(id), -- vastuuhenkilö
  drive_url     TEXT,                       -- Google Drive -kansio (kuvat ja dokumentit)
  site_url      TEXT,                       -- kohdesivu asuntokauppa.comissa
  site_ref      TEXT UNIQUE,                -- tunniste, jolla WP-lisäosa ilmoittaa katselut
  description   TEXT,
  source        TEXT,                       -- mistä tuotu: sheets, linear, crm
  source_ref    TEXT,
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_properties_status ON properties(status);

-- Kohdesivun katselukerrat päivittäin (WP-lisäosa lähettää)
CREATE TABLE property_views (
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  day         TEXT NOT NULL,                -- YYYY-MM-DD
  views       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (property_id, day)
);

-- Tehtävät (Linear-tyyliset issuet)
CREATE TABLE issues (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT NOT NULL,
  description  TEXT,
  status       TEXT NOT NULL DEFAULT 'todo'
               CHECK (status IN ('backlog','todo','in_progress','in_review','done','canceled')),
  priority     INTEGER NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 4), -- 0 ei prioriteettia, 1 kiireellinen ... 4 matala
  assignee_id  INTEGER REFERENCES users(id),
  property_id  INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  labels       TEXT NOT NULL DEFAULT '[]',  -- JSON-taulukko
  due_date     TEXT,
  sort_order   REAL NOT NULL DEFAULT 0,
  source       TEXT,
  source_ref   TEXT,
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT
);
CREATE INDEX idx_issues_status ON issues(status);
CREATE INDEX idx_issues_assignee ON issues(assignee_id);
CREATE INDEX idx_issues_property ON issues(property_id);

-- Kommentit tehtäviin ja kohteisiin
CREATE TABLE comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('issue','property')),
  entity_id   INTEGER NOT NULL,
  body        TEXT NOT NULL,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_comments_entity ON comments(entity_type, entity_id);

-- Tapahtumaloki: jokainen muutos tekijän nimellä
CREATE TABLE activity_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id),  -- NULL = järjestelmä (esim. WP-integraatio)
  entity_type TEXT NOT NULL,
  entity_id   INTEGER NOT NULL,
  action      TEXT NOT NULL,                 -- created, updated, commented, deleted
  changes     TEXT,                          -- JSON: { kenttä: [vanha, uusi] }
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_activity_entity ON activity_log(entity_type, entity_id);
CREATE INDEX idx_activity_created ON activity_log(created_at);
