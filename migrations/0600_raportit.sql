-- Raportit (ketju "Rakenna liidien ja kohteiden raportointi"): kuukausitavoitteet ja raporttien vaatimat hakemistot.
-- Raportit lukevat muuten olemassa olevaa dataa; tämä migraatio ei muuta aiempia tauluja.

-- Kuukausitavoitteet johdolle: liidit, näytöt, kaupat ja myyty arvo
CREATE TABLE report_targets (
  month      TEXT NOT NULL,                 -- YYYY-MM
  metric     TEXT NOT NULL CHECK (metric IN ('leads','showings','deals','sold_value')),
  target     REAL NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (month, metric)
);

-- Aikavälihaut
CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at);
CREATE INDEX IF NOT EXISTS idx_calls_created ON calls(created_at);
CREATE INDEX IF NOT EXISTS idx_visitors_first_seen ON visitors(first_seen);
CREATE INDEX IF NOT EXISTS idx_activity_entity_action ON activity_log(entity_type, action, created_at);
