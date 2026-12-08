-- Hakuvahti ja suosikit asuntokauppa.comista (WP-lisäosa 4.46.0 → /api/ingest/alerts/*)

-- Kävijän tilaama hakuvahti. Vahvistetaan sähköpostin linkillä (double opt-in) ennen kuin viestejä lähtee.
CREATE TABLE saved_searches (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id     INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  token          TEXT NOT NULL UNIQUE,
  status         TEXT NOT NULL DEFAULT 'vahvistamatta'
                 CHECK (status IN ('vahvistamatta','voimassa','tauolla','peruttu')),
  frequency      TEXT NOT NULL DEFAULT 'heti' CHECK (frequency IN ('heti','viikko')),
  areas          TEXT NOT NULL DEFAULT '[]',
  property_types TEXT NOT NULL DEFAULT '[]',
  rooms_min      INTEGER,
  rooms_max      INTEGER,
  size_min       REAL,
  price_max      INTEGER,
  newsletter     INTEGER NOT NULL DEFAULT 0,
  source         TEXT NOT NULL DEFAULT 'sivusto',
  page_url       TEXT,
  visitor_id     TEXT,
  consent_text   TEXT,
  created_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  confirmed_at   TEXT,
  cancelled_at   TEXT,
  last_sent_at   TEXT,
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_saved_searches_contact ON saved_searches(contact_id);
CREATE INDEX idx_saved_searches_status ON saved_searches(status);

-- Mitkä kohteet on lähetetty millekin hakuvahdille (ei koskaan samaa kahdesti) ja klikattiinko
CREATE TABLE saved_search_sends (
  search_id   INTEGER NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  sent_at     TEXT NOT NULL,
  clicked_at  TEXT,
  PRIMARY KEY (search_id, property_id)
);
CREATE INDEX idx_saved_search_sends_property ON saved_search_sends(property_id);
CREATE INDEX idx_saved_search_sends_sent ON saved_search_sends(sent_at);

-- Milloin kohde tuli ensimmäisen kerran myyntiin sivustolle. Hakuvahti lähettää vain tätä uudemmat.
CREATE TABLE property_listed (
  property_id INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  listed_at   TEXT NOT NULL
);
-- Nykyiset kohteet eivät ole "uusia"
INSERT INTO property_listed (property_id, listed_at)
  SELECT id, '2000-01-01T00:00:00.000Z' FROM properties WHERE status IN ('markkinoinnissa','varattu','myyty','arkisto');

-- Suosikit: kävijätunnisteella (tilastosuostumus) tai suoraan henkilöön (hakuvahdin tilaus)
CREATE TABLE favorites (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  visitor_id  TEXT,
  contact_id  INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  removed_at  TEXT
);
CREATE UNIQUE INDEX idx_favorites_visitor ON favorites(visitor_id, property_id) WHERE visitor_id IS NOT NULL;
CREATE UNIQUE INDEX idx_favorites_contact ON favorites(contact_id, property_id) WHERE contact_id IS NOT NULL;
CREATE INDEX idx_favorites_property ON favorites(property_id);
