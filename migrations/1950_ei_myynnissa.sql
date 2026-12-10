-- Omat kohteet, jotka eivät ole myynnissä (vuokrakohteet, Airbnb-asunnot, autopaikat ym.).
-- holding_use = käyttötapa (avain listasta integration_state 'holding.uses'); tyhjä = myyntikohde.
-- Tällaisen kohteen tila on aina 'arkisto', joten se ei näy myynnin luvuissa, raporteissa, soittolistoilla,
-- ostajaehdotuksissa eikä sivustolla. Ks. shared/holdings.ts ja worker/holdings.ts
ALTER TABLE properties ADD COLUMN holding_use TEXT;
ALTER TABLE properties ADD COLUMN holding_since TEXT;
CREATE INDEX idx_properties_holding ON properties(holding_use);
