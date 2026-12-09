-- Kohteen myyntisivun kentät, jotta koko sivu voidaan täyttää CRM:ssä (ks. shared/propertySync.ts)
ALTER TABLE properties ADD COLUMN sales_text TEXT;   -- myyntisivun esittelyteksti (julkinen, eri kuin sisäinen kuvaus)
ALTER TABLE properties ADD COLUMN plot_rent REAL;    -- tontin vuokravastike €/kk
