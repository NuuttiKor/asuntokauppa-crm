-- Kohteen julkaisun ajastus, CRM:ssä ladatut tiedostot ja taloyhtiösivut (lisäosa 4.51.0)
ALTER TABLE properties ADD COLUMN publish_at TEXT;   -- ajastettu julkaisu (ISO, UTC); tyhjä = heti kun web_published = 1

-- Tiedostot tallentuvat sivuston mediakirjastoon; CRM muistaa liitteen tunnisteen ja osoitteen.
CREATE TABLE IF NOT EXISTS property_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,              -- 'kuva' | 'asiakirja'
  wp_id INTEGER,                   -- WordPressin liitteen ID
  url TEXT NOT NULL,
  thumb TEXT,
  name TEXT,                       -- alkuperäinen tiedostonimi
  label TEXT,                      -- asiakirjan nimi sivulla (esim. Isännöitsijäntodistus)
  mime TEXT,
  size INTEGER,
  sort INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_property_files_property ON property_files(property_id, kind, sort);

-- Taloyhtiösivut (/taloyhtiot/<slug>/). data = taloyhtiölisäosan _akt-rakenne sellaisenaan.
CREATE TABLE IF NOT EXISTS housing_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  images TEXT NOT NULL DEFAULT '{}', -- liite-ID -> { url, thumb, name } käyttöliittymää varten
  status TEXT NOT NULL DEFAULT 'luonnos', -- 'luonnos' | 'ajastettu' | 'julkaistu'
  publish_at TEXT,
  wp_post_id INTEGER,
  wp_status TEXT,
  wp_url TEXT,
  wp_modified TEXT,                -- sivuston post_modified_gmt viimeisimmässä viennissä/haussa
  dirty INTEGER NOT NULL DEFAULT 1,  -- CRM:ssä muutoksia, joita ei ole viety sivulle
  pushed_at TEXT,
  created_by INTEGER,
  updated_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_housing_pages_wp ON housing_pages(wp_post_id) WHERE wp_post_id IS NOT NULL;
