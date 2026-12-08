-- Henkilötietojen katselu- ja vientiloki (tietoturvatarkastus 2026-12-08).
-- Kuka avasi henkilön, liidin, kauppakirjan tai Drive-tiedoston, ja kuka vei CSV:n.
CREATE TABLE IF NOT EXISTS access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  query TEXT,
  what TEXT NOT NULL,
  status INTEGER NOT NULL,
  ip TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_access_log_at ON access_log (at);
CREATE INDEX IF NOT EXISTS idx_access_log_user ON access_log (user_id, at);
