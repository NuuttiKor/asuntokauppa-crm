-- Kohde, joka on kadonnut sivuston kohdelistasta (esim. poistettu myynnistä Linearissa tai rivi poistettu taulukosta).
-- Aika, jolloin synkka huomasi kohteen puuttuvan; tyhjä = kohde on sivustolla. Ks. worker/propertySync.ts
ALTER TABLE properties ADD COLUMN site_missing_at TEXT;
