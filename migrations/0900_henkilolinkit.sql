-- Henkilökohtaiset linkit: myyjä lähettää henkilölle linkin (?akh=<link_token>), ja klikkaus
-- liittää selaimen sivustokäynnit henkilöön. Tunniste on satunnainen eikä paljasta henkilöä.
ALTER TABLE contacts ADD COLUMN link_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_link_token ON contacts(link_token);
