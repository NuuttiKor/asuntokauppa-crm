-- Kohteiden kaksisuuntainen synkka WordPress-sivuston kanssa (ks. worker/propertySync.ts)
ALTER TABLE properties ADD COLUMN district TEXT;          -- kaupunginosa
ALTER TABLE properties ADD COLUMN room_count TEXT;        -- huoneita (esim. "2")
ALTER TABLE properties ADD COLUMN sale_price INTEGER;     -- myyntihinta €
ALTER TABLE properties ADD COLUMN company_loan INTEGER;   -- yhtiölainaosuus €
ALTER TABLE properties ADD COLUMN maintenance_fee REAL;   -- hoitovastike €/kk
ALTER TABLE properties ADD COLUMN financing_fee REAL;     -- rahoitusvastike €/kk
ALTER TABLE properties ADD COLUMN rent REAL;              -- vuokra €/kk
ALTER TABLE properties ADD COLUMN floor TEXT;             -- kerros
ALTER TABLE properties ADD COLUMN housing_company TEXT;   -- taloyhtiö
ALTER TABLE properties ADD COLUMN plot TEXT;              -- tontti (oma / vuokra)
ALTER TABLE properties ADD COLUMN image_url TEXT;         -- kansikuva
-- 1 = näkyy verkkosivuilla. Sivustolta tuodut kohteet ovat valmiiksi näkyvissä.
ALTER TABLE properties ADD COLUMN web_published INTEGER NOT NULL DEFAULT 0;
-- JSON-taulukko kentistä, joita on muokattu CRM:ssä: niissä CRM:n arvo voittaa Sheetsin/Linearin arvon.
ALTER TABLE properties ADD COLUMN crm_fields TEXT NOT NULL DEFAULT '[]';
ALTER TABLE properties ADD COLUMN site_synced_at TEXT;    -- viimeisin tieto sivustolta
CREATE INDEX IF NOT EXISTS idx_properties_source ON properties(source, source_ref);
