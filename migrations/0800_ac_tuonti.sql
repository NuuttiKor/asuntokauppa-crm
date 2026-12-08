-- ActiveCampaign → CRM -tuonti: henkilön AC-tunnisteet ja listat (JSON) näytetään henkilön kortilla.
ALTER TABLE contacts ADD COLUMN ac_tags TEXT;   -- JSON: ["Sijoittaja", ...]
ALTER TABLE contacts ADD COLUMN ac_lists TEXT;  -- JSON: [{"id":"3","name":"Sijoittajadiilit","status":1}]
CREATE INDEX IF NOT EXISTS idx_contacts_ac ON contacts(ac_contact_id);
