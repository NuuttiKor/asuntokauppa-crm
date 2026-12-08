-- Hakuvahti v2: Myytävät kohteet -sivun monivaiheinen hakuvahti.
-- Kävijä kertoo hintahaitarin, koon, toivotut ominaisuudet ja omat huomionsa. Myyjä ottaa yhteyttä
-- henkilökohtaisesti, kun sopiva kohde tulee myyntiin (auto_email = 0: automaattisia kohdeviestejä ei lähetetä).
ALTER TABLE saved_searches ADD COLUMN price_min INTEGER;
ALTER TABLE saved_searches ADD COLUMN size_max REAL;
ALTER TABLE saved_searches ADD COLUMN extras TEXT NOT NULL DEFAULT '[]';
ALTER TABLE saved_searches ADD COLUMN notes TEXT;
ALTER TABLE saved_searches ADD COLUMN timeline TEXT;
ALTER TABLE saved_searches ADD COLUMN financing TEXT;
ALTER TABLE saved_searches ADD COLUMN purpose TEXT;
ALTER TABLE saved_searches ADD COLUMN auto_email INTEGER NOT NULL DEFAULT 1;
ALTER TABLE saved_searches ADD COLUMN lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL;
