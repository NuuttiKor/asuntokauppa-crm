-- Fiksut ehdotukset (worker/smart.ts): Päivän parhaat soitot, Heräsi taas, ostorytmi ja terveystarkastus
-- lasketaan pyyntöjen yhteydessä olemassa olevasta datasta. Tallennetaan vain myyjän siirrot:
-- "soita myöhemmin" ja "ei nyt" piilottavat henkilön parhaista soitoista määräpäivään asti.
CREATE TABLE smart_snooze (
  contact_id  INTEGER PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  until       TEXT NOT NULL,              -- YYYY-MM-DD: näytetään taas tästä päivästä alkaen
  reason      TEXT,                       -- myohemmin | ei_vastannut | ei_kiinnostunut | ohita | viesti | kiinnostunut
  kind        TEXT,                       -- mikä ehdotus oli kyseessä (heranyt, ostovalmis, ...)
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_visitors_contact_seen ON visitors(contact_id, last_seen);
CREATE INDEX IF NOT EXISTS idx_email_events_created ON email_events(created_at);
