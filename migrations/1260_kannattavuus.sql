-- Kohteen kannattavuus ja myyntiaika (worker/profit.ts).
-- Yritys myy omia asuntojaan: jokainen myynnissä vietetty kuukausi maksaa vastikkeina ja pääoman korkona.
-- Hankintahinnat ja kulut ovat arkaluonteisia: rajapinta näyttää ne vain johdolle ja ylläpitäjälle
-- (tai kaikille, jos ylläpitäjä sallii sen asetuksista, integration_state 'profit.settings').

-- Yksi rivi kohdetta kohden
CREATE TABLE IF NOT EXISTS property_finance (
  property_id     INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  purchase_price  INTEGER,            -- velaton hankintahinta €
  purchase_date   TEXT,               -- YYYY-MM-DD, pitokulut lasketaan tästä
  transfer_tax    INTEGER,            -- varainsiirtovero €
  listed_on       TEXT,               -- myyntiin tulo käsin (muuten päätellään tilamuutoksista)
  target_price    INTEGER,            -- tavoiteltu velaton myyntihinta €
  target_days     INTEGER,            -- myyntiaikatavoite päivinä (tyhjä = yleinen asetus)
  monthly_extra   REAL,               -- muut kuukausikulut €/kk (sähkö, vakuutus, vesi…)
  monthly_income  REAL,               -- vuokratulo myyntiaikana €/kk
  interest_pct    REAL,               -- pääoman hinta %/v (tyhjä = yleinen asetus)
  notes           TEXT,
  updated_by      INTEGER REFERENCES users(id),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Kertaluonteiset kulut (remontti, siivous, stailaus, kuvaus…) tekijän nimellä
CREATE TABLE IF NOT EXISTS property_costs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  category    TEXT NOT NULL DEFAULT 'muu',
  amount      REAL NOT NULL,
  cost_date   TEXT,
  description TEXT,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_property_costs_property ON property_costs(property_id);
