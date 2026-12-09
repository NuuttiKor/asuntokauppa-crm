-- Kohteiden julkaisu- ja tilahistoria WordPress-sivustolta (ks. worker/siteHistory.ts).
-- site_ref = lisäosan unique_id (sheets_… / linear_…), liitetään properties.site_ref-sarakkeeseen.
-- Mukana myös kohteet, joita ei (enää) ole CRM:ssä, jotta historia ei katoa.
CREATE TABLE property_site_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  site_ref    TEXT NOT NULL,
  kind        TEXT NOT NULL,      -- first_seen | source_created | product_created | reserved_paid | status | appeared | removed
  at          TEXT NOT NULL,      -- ISO-aika (UTC)
  status_from TEXT,               -- CRM:n tila (vain status)
  status_to   TEXT,
  precise     INTEGER NOT NULL DEFAULT 1,  -- 0 = joukkokirjaus, tarkoittaa "viimeistään tällöin"
  ref         TEXT,               -- esim. tilausnumero
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (site_ref, kind, at)
);
CREATE INDEX idx_site_events_ref ON property_site_events(site_ref, at);
