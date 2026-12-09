-- Yhteydenotot ja kiinnostuksen merkit erilleen (Nuutti 2026-12-09):
-- asiakirjan lataus, laskuri, uutiskirjeen tilaus, hakuvahti tai suosikki EI ole yhteydenotto, vaan kiinnostuksen merkki.
-- Liidi syntyy edelleen (esim. hakuvahdista soitto seuraavana arkipäivänä), mutta raporteissa ne lasketaan omana lukunaan.
--   intent = 'yhteydenotto'  ostaja otti itse yhteyttä (lomake, tietopyyntö, puhelu, sähköposti, näyttö, tarjous)
--   intent = 'kiinnostus'    ostaja näytti kiinnostusta (lataus, laskuri, uutiskirje, hakuvahti, suosikki)
--   intent = 'tarjottu'      myyjä otti itse yhteyttä (aiempi ostaja, sopii hakutoiveisiin, soittolista)
--   form   = sivuston lomakkeen tunniste (esim. kohde_tietopyynto, lataus_asiakirjapohjat), jos tiedossa
ALTER TABLE leads ADD COLUMN intent TEXT NOT NULL DEFAULT 'yhteydenotto';
ALTER TABLE leads ADD COLUMN form TEXT;

-- Lomakkeen tunniste talteen: sivuston lomake kirjasi saman aikaleiman kävijätapahtumaan
UPDATE leads SET form = (
  SELECT json_extract(e.data, '$.form') FROM visitor_events e
  WHERE e.type = 'form_submit' AND e.created_at = leads.created_at AND json_extract(e.data, '$.form') IS NOT NULL LIMIT 1
) WHERE created_by IS NULL AND source = 'lomake';
-- Ilman kävijätietoa lomakkeen tunniste näkyy otsikossa "Yhteydenotto: <tunniste>"
UPDATE leads SET form = substr(title, 15)
WHERE form IS NULL AND created_by IS NULL AND source = 'lomake' AND property_id IS NULL
  AND title LIKE 'Yhteydenotto: %' AND substr(title, 15) <> 'sivusto' AND substr(title, 15) GLOB '[a-z]*' AND substr(title, 15) NOT GLOB '*[^a-z0-9_]*';
UPDATE leads SET form = 'hakuvahti' WHERE form IS NULL AND created_by IS NULL AND title LIKE 'Hakuvahti:%';
UPDATE leads SET form = 'suosikki' WHERE form IS NULL AND title LIKE 'Tallensi kohteen suosikiksi:%';
UPDATE leads SET form = 'hakuvahti_klikki' WHERE form IS NULL AND title LIKE 'Avasi kohteen hakuvahtiviestistä:%';
UPDATE leads SET form = 'hakuvahti_sopii' WHERE form IS NULL AND title LIKE 'Kohde sopii hakuvahtiin:%';

-- Kiinnostuksen merkit (sama sääntö kuin shared/leads.ts formIntent)
UPDATE leads SET intent = 'kiinnostus' WHERE form IS NOT NULL AND (
  form LIKE 'lataus\_%' ESCAPE '\' OR form LIKE 'laskuri\_%' ESCAPE '\' OR form LIKE 'uutiskirje%' OR form LIKE 'exit\_intent%' ESCAPE '\'
  OR form LIKE 'diilit%' OR form LIKE 'hakuvahti%' OR form IN ('suosikki', 'black_friday', 'after_work')
);

-- Myyjän itse aloittamat (ehdotukset, hakutoiveosumat, soittolistat)
UPDATE leads SET intent = 'tarjottu' WHERE created_by IS NOT NULL AND intent = 'yhteydenotto'
  AND (title IN ('Aiempi ostaja', 'Sopii hakutoiveisiin') OR title LIKE 'Soittolista:%');

-- Selkeämmät otsikot vanhoille kiinnostuksen merkeille, joiden otsikkona oli lomakkeen tekninen tunniste
UPDATE leads SET title = 'Latasi asiakirjapohjat' WHERE title = 'Yhteydenotto: lataus_asiakirjapohjat';
UPDATE leads SET title = 'Latasi vuokrasopimuspohjan' WHERE title = 'Yhteydenotto: lataus_vuokrasopimuspohja';

CREATE INDEX idx_leads_intent ON leads(intent, created_at);
