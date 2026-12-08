-- Kaupan käyttötarkoitus ja useampi ostaja (Myynti-ketju)
-- tags: JSON-lista, esim. ["Sijoitusasunnoksi"]. Näkyy ostajien aikajanalla, henkilön sivulla ja ActiveCampaignissa.
ALTER TABLE deals ADD COLUMN tags TEXT;

-- Kaupan ostajat. deals.buyer_contact_id pysyy ensimmäisenä ostajana yhteensopivuuden vuoksi.
CREATE TABLE IF NOT EXISTS deal_buyers (
  deal_id    INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (deal_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_deal_buyers_contact ON deal_buyers(contact_id);

INSERT OR IGNORE INTO deal_buyers (deal_id, contact_id, position)
  SELECT id, buyer_contact_id, 0 FROM deals WHERE buyer_contact_id IS NOT NULL;
