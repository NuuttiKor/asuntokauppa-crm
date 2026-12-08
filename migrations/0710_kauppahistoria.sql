-- Ostajien aikajana: kaupalle tallennetaan kohteen tiedot, jotta myös vanhat (ennen CRM:ää tehdyt)
-- kaupat ilman CRM-kohdetta voidaan rajata talotyypin, huoneluvun, alueen ja koon mukaan.
-- Kun kauppa on kytketty CRM-kohteeseen, tyhjät kentät täydentyvät kohteelta.
ALTER TABLE deals ADD COLUMN title TEXT;
ALTER TABLE deals ADD COLUMN address TEXT;
ALTER TABLE deals ADD COLUMN postal_code TEXT;
ALTER TABLE deals ADD COLUMN city TEXT;
ALTER TABLE deals ADD COLUMN district TEXT;
ALTER TABLE deals ADD COLUMN property_type TEXT;
ALTER TABLE deals ADD COLUMN room_count TEXT;
ALTER TABLE deals ADD COLUMN size_m2 REAL;
-- crm = kirjattu CRM:ssä, tuonti = tuotu taulukosta
ALTER TABLE deals ADD COLUMN source TEXT NOT NULL DEFAULT 'crm';
CREATE INDEX IF NOT EXISTS idx_deals_closing ON deals(closing_date);
