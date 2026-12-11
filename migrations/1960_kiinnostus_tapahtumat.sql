-- Sivustokäyntien kiinnostuksen merkit erilleen yhteydenottolomakkeista (Nuutti 2026-12-11):
-- vuokrasopimuspohjan lataus ei ole yhteydenottopyyntö, vaan "Latasi vuokrasopimuspohjan".
-- Aiemmin jokainen sivuston lomake kirjattiin kävijätapahtumaksi 'form_submit', jolloin lämpöpisteet
-- sanoivat "Jättänyt yhteydenottopyynnön" ja aikajana "Lähetti yhteydenottolomakkeen".
-- Nyt kiinnostuslomakkeet (sama sääntö kuin shared/leads.ts formIntent) ovat tyyppiä 'interest_form'.

-- 1) Tapahtumat, joissa lomakkeen tunniste on tallessa
UPDATE visitor_events SET type = 'interest_form'
WHERE type = 'form_submit' AND json_extract(data, '$.form') IS NOT NULL AND (
  json_extract(data, '$.form') LIKE 'lataus\_%' ESCAPE '\' OR json_extract(data, '$.form') LIKE 'laskuri\_%' ESCAPE '\'
  OR json_extract(data, '$.form') LIKE 'uutiskirje%' OR json_extract(data, '$.form') LIKE 'exit\_intent%' ESCAPE '\'
  OR json_extract(data, '$.form') LIKE 'diilit%' OR json_extract(data, '$.form') LIKE 'hakuvahti%'
  OR json_extract(data, '$.form') IN ('suosikki', 'black_friday', 'after_work')
);

-- 2) Tapahtumat ilman tunnistetta: saman henkilön samalla hetkellä syntynyt liidi kertoo, mikä lomake oli
UPDATE visitor_events SET type = 'interest_form', data = json_set(COALESCE(data, '{}'), '$.form', (
  SELECT l.form FROM leads l JOIN visitors v ON v.contact_id = l.contact_id
  WHERE v.id = visitor_events.visitor_id AND l.created_at = visitor_events.created_at AND l.intent = 'kiinnostus' AND l.form IS NOT NULL LIMIT 1
))
WHERE type = 'form_submit' AND json_extract(data, '$.form') IS NULL AND EXISTS (
  SELECT 1 FROM leads l JOIN visitors v ON v.contact_id = l.contact_id
  WHERE v.id = visitor_events.visitor_id AND l.created_at = visitor_events.created_at AND l.intent = 'kiinnostus' AND l.form IS NOT NULL
);
