-- Soittolistat (worker/callLists.ts): kun kohteen hinta laskee tai uusi kohde tulee, CRM kokoaa myyjälle
-- tärkeysjärjestyksessä listan ihmisistä, joille kannattaa soittaa, ja syyn jokaiselle.

-- Yksi lista = yksi tapahtuma kohteella (hinnanlasku, tuleva kohde, uusi kohde myynnissä tai käsin tehty)
CREATE TABLE call_lists (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id  INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  reason       TEXT NOT NULL CHECK (reason IN ('hinnanlasku','tuleva','uusi_myynnissa','kasin')),
  old_price    INTEGER,
  new_price    INTEGER,
  status       TEXT NOT NULL DEFAULT 'auki' CHECK (status IN ('auki','valmis','suljettu')),
  note         TEXT,
  created_by   INTEGER REFERENCES users(id),   -- NULL = CRM teki automaattisesti
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_by    INTEGER REFERENCES users(id),
  closed_at    TEXT
);
CREATE INDEX idx_call_lists_property ON call_lists(property_id, status);
CREATE INDEX idx_call_lists_status ON call_lists(status);

-- Listan henkilöt. Sama henkilö on listalla vain kerran, kaikki syyt yhdessä.
CREATE TABLE call_list_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id      INTEGER NOT NULL REFERENCES call_lists(id) ON DELETE CASCADE,
  contact_id   INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  score        INTEGER NOT NULL DEFAULT 0,
  signals      TEXT NOT NULL DEFAULT '[]',     -- JSON: [{kind, weight, text}]
  prev         TEXT,                           -- edellinen soitto samasta kohteesta, esim. "3.12. ei kiinnostunut"
  status       TEXT NOT NULL DEFAULT 'soitettava'
               CHECK (status IN ('soitettava','soita_myohemmin','kiinnostunut','ei_kiinnostunut','viesti','ei_tavoitettu','ohitettu')),
  attempts     INTEGER NOT NULL DEFAULT 0,     -- vastaamattomat soitot
  retry_date   TEXT,
  note         TEXT,
  lead_id      INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  handled_by   INTEGER REFERENCES users(id),
  handled_at   TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (list_id, contact_id)
);
CREATE INDEX idx_call_items_contact ON call_list_items(contact_id, status);

-- Viimeksi nähty hinta ja tila: tästä huomataan hinnanlasku ja uusi kohde ilman ajastusta.
CREATE TABLE property_price_seen (
  property_id  INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  price        INTEGER,
  sale_price   INTEGER,
  status       TEXT,
  seen_at      TEXT NOT NULL
);
-- Nykyiset kohteet eivät ole uusia eikä niiden hinta ole juuri laskenut
INSERT INTO property_price_seen (property_id, price, sale_price, status, seen_at)
  SELECT id, price, sale_price, status, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM properties;
