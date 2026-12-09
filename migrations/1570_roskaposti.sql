-- Feikki- ja bottiosoitteiden esto (2026-12-09)

-- Verkkotunnusten DNS-tarkistuksen välimuisti (ok, nomx, nxdomain, disposable)
CREATE TABLE IF NOT EXISTS email_domains (
  domain      TEXT PRIMARY KEY,
  status      TEXT NOT NULL,
  checked_at  TEXT NOT NULL
);

-- Käyttäjän ratkaisu osoitteesta: 'ok' = oikea asiakas (ei enää estetä eikä varoiteta), 'roskaposti' = estetään aina
CREATE TABLE IF NOT EXISTS email_overrides (
  email       TEXT PRIMARY KEY,
  verdict     TEXT NOT NULL CHECK (verdict IN ('ok','roskaposti')),
  decided_by  INTEGER REFERENCES users(id),
  decided_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Sivustolta tulleet lähetykset, joita ei päästetty liideiksi. Ei poisteta automaattisesti,
-- jotta väärin estetyn voi palauttaa liidiksi.
CREATE TABLE IF NOT EXISTS blocked_submissions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  email        TEXT,
  name         TEXT,
  phone        TEXT,
  form         TEXT,
  page_url     TEXT,
  reasons      TEXT NOT NULL,            -- JSON-taulukko selkokielisiä syitä
  payload      TEXT NOT NULL,            -- alkuperäinen lähetys (JSON), palautusta varten
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  restored_lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  restored_by  INTEGER REFERENCES users(id),
  restored_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_blocked_created ON blocked_submissions(created_at);
