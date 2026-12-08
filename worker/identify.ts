// Kävijän tunnistus uutiskirjeen linkistä.
//
// ActiveCampaignin kirjeen linkkiin lisätään ?akc=%SUBSCRIBERID% (AC korvaa sen vastaanottajan
// AC-tunnisteella). WordPress-lisäosa (4.44.0+) poimii arvon osoitteesta, poistaa sen osoiteriviltä
// ja lähettää sen tapahtuman mukana kentässä ac_id, jos kävijä on antanut tilastosuostumuksen.
// Täällä selaimen kävijätunniste (aku_vid) liitetään henkilöön, jolloin selaimen aiemmat ja
// tulevat käynnit lasketaan henkilön lämpöpisteisiin.
//
// Varovaisuus: kävijää, joka on jo liitetty johonkin henkilöön, ei siirretä toiselle (jaettu kone,
// edelleen lähetetty kirje). Henkilö, jota ei vielä ole CRM:ssä, haetaan AC:stä vain kun rajapinta
// on kytketty.

import { acConfig, type AcEnv } from "./integrations/activecampaign";
import { applyAcPeople, fetchAcContact } from "./integrations/acImport";

export const AC_ID_RE = /^[0-9]{1,12}$/;

export function cleanAcId(v: unknown): string | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) v = String(v);
  if (typeof v !== "string") return null;
  const s = v.trim();
  return AC_ID_RE.test(s) && s !== "0" ? s : null;
}

async function contactForAcId(env: AcEnv, acId: string): Promise<number | null> {
  const db = env.DB;
  const found = await db.prepare("SELECT id FROM contacts WHERE ac_contact_id = ? ORDER BY id LIMIT 1").bind(acId).first<{ id: number }>();
  if (found) return found.id;
  const cfg = acConfig(env);
  if (!cfg) return null;
  try {
    const person = await fetchAcContact(cfg, acId);
    if (!person) return null;
    await applyAcPeople(db, [person], null, "ActiveCampaign (uutiskirjeen linkki)");
  } catch (e) {
    console.error("AC-henkilön haku tunnistusta varten epäonnistui", e);
    return null;
  }
  const again = await db.prepare("SELECT id FROM contacts WHERE ac_contact_id = ? ORDER BY id LIMIT 1").bind(acId).first<{ id: number }>();
  return again?.id ?? null;
}

/**
 * Liittää kävijät henkilöihin AC-tunnisteen perusteella. pairs: kävijätunniste → AC-tunniste.
 * Palauttaa liitettyjen kävijöiden määrän.
 */
export async function identifyVisitors(env: AcEnv, pairs: Map<string, string>): Promise<number> {
  const db = env.DB;
  let linked = 0;
  const cache = new Map<string, number | null>();
  for (const [visitorId, acId] of pairs) {
    if (!cache.has(acId)) cache.set(acId, await contactForAcId(env, acId));
    const contactId = cache.get(acId);
    if (!contactId) continue;
    const r = await db.prepare("UPDATE visitors SET contact_id = ? WHERE id = ? AND contact_id IS NULL").bind(contactId, visitorId).run();
    if (!r.meta.changes) continue;
    linked++;
    const n = await db.prepare("SELECT COUNT(*) AS n FROM visitor_events WHERE visitor_id = ?").bind(visitorId).first<{ n: number }>();
    const kuvaus = `tunnisti kävijän uutiskirjeen linkistä (${n?.n ?? 0} sivustotapahtumaa liitetty henkilöön)`;
    await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'contact', ?, 'marketing', ?)")
      .bind(contactId, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
    await db.prepare("UPDATE contacts SET updated_at = ? WHERE id = ?").bind(new Date().toISOString(), contactId).run();
  }
  return linked;
}
