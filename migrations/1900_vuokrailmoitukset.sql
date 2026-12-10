-- Vuokrailmoitukset ja vuokralaiset (ks. worker/rentals.ts, shared/rentals.ts).
-- Vuokralaiset pidetään omassa taulussaan, jotta ne eivät sekoitu ostajaliideihin, myynnin raportteihin,
-- ostajaehdotuksiin, mainosyleisöihin eivätkä ActiveCampaigniin.

-- Yksi vuokrailmoitus kohdetta kohden. Kun asunto vapautuu uudelleen, sama ilmoitus palautetaan hakuun.
CREATE TABLE rental_listings (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id      INTEGER NOT NULL UNIQUE REFERENCES properties(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'luonnos' CHECK (status IN ('luonnos','haussa','vuokrattu','arkisto')),
  headline         TEXT,              -- ilmoituksen otsikko
  description      TEXT,              -- vuokrailmoituksen teksti (eri kuin myyntiteksti)
  rent             REAL,              -- vuokra €/kk
  deposit          REAL,              -- vakuus €
  available_from   TEXT,              -- YYYY-MM-DD
  available_note   TEXT,              -- esim. "heti" tai "sopimuksen mukaan"
  lease_type       TEXT NOT NULL DEFAULT 'toistaiseksi' CHECK (lease_type IN ('toistaiseksi','maaraaikainen')),
  lease_end        TEXT,              -- määräaikaisen päättymispäivä
  water_fee        TEXT,              -- esim. "20 €/hlö/kk" tai "sisältyy vuokraan"
  electricity      TEXT,              -- esim. "oma sopimus"
  internet         TEXT,
  sauna            TEXT,
  parking          TEXT,
  furnished        INTEGER NOT NULL DEFAULT 0,
  pets             TEXT,              -- sallittu / ei / sopimuksen mukaan
  smoking          TEXT,
  other_fees       TEXT,
  viewing_info     TEXT,              -- näyttöohje
  contact_user_id  INTEGER REFERENCES users(id),
  portals          TEXT NOT NULL DEFAULT '{}', -- JSON tulevaa portaalijulkaisua varten (vuokraovi, oikotie, vuokranet)
  published_at     TEXT,
  rented_at        TEXT,
  created_by       INTEGER REFERENCES users(id),
  updated_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_rental_listings_status ON rental_listings(status);

-- Vuokralaisehdokkaat: käsin kirjatut, sivustolta ja myöhemmin portaaleista tulevat.
CREATE TABLE rental_applicants (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id    INTEGER REFERENCES rental_listings(id) ON DELETE SET NULL,
  property_id   INTEGER REFERENCES properties(id) ON DELETE SET NULL,
  contact_id    INTEGER REFERENCES contacts(id) ON DELETE SET NULL, -- vain jos sama henkilö on jo CRM:ssä
  name          TEXT,
  email         TEXT COLLATE NOCASE,
  phone         TEXT,
  message       TEXT,
  source        TEXT NOT NULL DEFAULT 'manuaalinen',
  stage         TEXT NOT NULL DEFAULT 'uusi'
                CHECK (stage IN ('uusi','yhteydessa','naytto','hakemus','hyvaksytty','vuokrattu','hylatty')),
  move_in       TEXT,               -- toivottu muuttopäivä tai vapaa teksti
  household     TEXT,               -- esim. "2 aikuista, ei lemmikkejä"
  notes         TEXT,
  owner_id      INTEGER REFERENCES users(id),
  external_ref  TEXT,               -- portaalin tai sivuston tunniste (tuplien esto)
  created_by    INTEGER REFERENCES users(id), -- NULL = tuli automaattisesti
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_rental_applicants_listing ON rental_applicants(listing_id);
CREATE INDEX idx_rental_applicants_stage ON rental_applicants(stage);
CREATE INDEX idx_rental_applicants_email ON rental_applicants(email);
CREATE UNIQUE INDEX idx_rental_applicants_ext ON rental_applicants(source, external_ref) WHERE external_ref IS NOT NULL;
