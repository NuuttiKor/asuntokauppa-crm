-- Markkinoinnin tilannekuva (vaihe 3): kohteen markkinointisuunnitelma, kanavat,
-- tarkistuslista, sähköpostilistan jono ja lähetykset sekä markkinointikalenteri.
-- Kaikki muutokset kirjataan tekijän nimellä activity_log-tauluun.

-- Kohteen markkinointisuunnitelma (yksi rivi kohdetta kohden)
CREATE TABLE property_marketing (
  property_id    INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  publish_date   TEXT,                     -- suunniteltu julkaisupäivä YYYY-MM-DD
  headline       TEXT,                     -- myyntiotsikko
  selling_points TEXT,                     -- valttikortit
  target_group   TEXT,                     -- kohderyhmä
  budget_eur     INTEGER,                  -- koko markkinointibudjetti
  notes          TEXT,
  updated_by     INTEGER REFERENCES users(id),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Markkinoinnin tila kanavittain. Luvut täytetään käsin, kunnes integraatio
-- (data_source = 'auto') päivittää ne automaattisesti.
CREATE TABLE marketing_channels (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id   INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  channel       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'suunnitteilla'
                CHECK (status IN ('ei','suunnitteilla','valmis','kaynnissa','tauolla','paattynyt')),
  start_date    TEXT,
  end_date      TEXT,
  budget_eur    INTEGER,
  spend_eur     REAL,
  impressions   INTEGER,
  clicks        INTEGER,
  leads         INTEGER,
  url           TEXT,                      -- linkki ilmoitukseen tai kampanjaan
  notes         TEXT,
  data_source   TEXT NOT NULL DEFAULT 'manual' CHECK (data_source IN ('manual','auto')),
  external_ref  TEXT,                      -- kampanjan tunniste mainosalustalla
  synced_at     TEXT,                      -- viimeisin automaattinen päivitys
  updated_by    INTEGER REFERENCES users(id),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (property_id, channel)
);
CREATE INDEX idx_mchannels_status ON marketing_channels(status);

-- Kohteen markkinoinnin tarkistuslista
CREATE TABLE marketing_checklist (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  phase       TEXT NOT NULL DEFAULT 'valmistelu' CHECK (phase IN ('valmistelu','julkaisu','myynti')),
  done        INTEGER NOT NULL DEFAULT 0,
  done_by     INTEGER REFERENCES users(id),
  done_at     TEXT,
  sort_order  REAL NOT NULL DEFAULT 0
);
CREATE INDEX idx_mchecklist_property ON marketing_checklist(property_id);

-- Sähköpostilistan lähetykset (ActiveCampaign-kampanjat)
CREATE TABLE email_sends (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  title          TEXT NOT NULL,
  planned_date   TEXT,
  status         TEXT NOT NULL DEFAULT 'luonnos' CHECK (status IN ('luonnos','ajastettu','lahetetty')),
  subject        TEXT,
  notes          TEXT,
  ac_campaign_id TEXT,                     -- ActiveCampaignin kampanjan tunniste
  recipients     INTEGER,
  opens          INTEGER,
  clicks         INTEGER,
  data_source    TEXT NOT NULL DEFAULT 'manual' CHECK (data_source IN ('manual','auto')),
  synced_at      TEXT,
  sent_at        TEXT,
  created_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Sähköpostilistalle tarjottavat kohteet: ehdokkaat ja lähetyksiin valitut
CREATE TABLE email_queue (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  send_id     INTEGER REFERENCES email_sends(id) ON DELETE SET NULL,
  status      TEXT NOT NULL DEFAULT 'ehdolla' CHECK (status IN ('ehdolla','valittu','lahetetty','hylatty')),
  note        TEXT,
  sort_order  REAL NOT NULL DEFAULT 0,
  added_by    INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_equeue_property ON email_queue(property_id);
CREATE INDEX idx_equeue_send ON email_queue(send_id);

-- Markkinointikalenteri: esittelyt, julkaisut, some-postaukset ym.
CREATE TABLE marketing_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER REFERENCES properties(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  time        TEXT,
  type        TEXT NOT NULL DEFAULT 'muu',
  title       TEXT NOT NULL,
  notes       TEXT,
  owner_id    INTEGER REFERENCES users(id),
  done        INTEGER NOT NULL DEFAULT 0,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_mevents_date ON marketing_events(date);
