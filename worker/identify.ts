// Kävijän tunnistus: selaimen kävijätunniste (aku_vid) liitetään henkilöön, jolloin selaimen
// aiemmat ja tulevat käynnit lasketaan henkilön lämpöpisteisiin. Tunnistustavat:
//
//  1. Uutiskirjeen linkki ?akc=%SUBSCRIBERID%  → ac_id (ActiveCampaignin henkilötunniste)
//  2. Henkilökohtainen linkki ?akh=<link_token> → link_token (CRM:n henkilökortilta lähetetty)
//  3. Mikä tahansa sivuston lomake, jossa on sähköpostikenttä → identify-tapahtuma, email
//     (myös lomakkeet, jotka lähettävät suoraan ActiveCampaigniin ohi WordPressin)
//
// WordPress-lisäosa (4.45.0+) lähettää nämä vain, jos kävijä on antanut tilastosuostumuksen.
//
// Varovaisuus: kävijää, joka on jo liitetty johonkin henkilöön, ei siirretä toiselle (jaettu kone,
// edelleen lähetetty kirje tai linkki). Henkilöä ei luoda pelkän lomakkeen sähköpostin perusteella:
// hänet haetaan CRM:stä tai ActiveCampaignista (jos rajapinta on kytketty).

import { acConfig, type AcEnv } from "./integrations/activecampaign";
import { applyAcPeople, fetchAcContact, fetchAcContactByEmail } from "./integrations/acImport";

export type IdentifyKind = "ac" | "token" | "email";
export interface IdentifyHint { kind: IdentifyKind; value: string }

export function cleanAcId(v: unknown): string | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) v = String(v);
  if (typeof v !== "string") return null;
  const s = v.trim();
  return /^[1-9][0-9]{0,11}$/.test(s) ? s : null;
}

export const LINK_TOKEN_RE = /^[A-Za-z0-9]{10,32}$/;
export function cleanLinkToken(v: unknown): string | null {
  return typeof v === "string" && LINK_TOKEN_RE.test(v.trim()) ? v.trim() : null;
}

export function cleanEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return s.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
export function newLinkToken(len = 14): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

const KUVAUS: Record<IdentifyKind, string> = {
  ac: "uutiskirjeen linkistä",
  token: "henkilökohtaisesta linkistä",
  email: "sivuston lomakkeesta",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function byColumn(db: D1Database, col: "ac_contact_id" | "link_token" | "email", value: string) {
  const r = await db.prepare(`SELECT id FROM contacts WHERE ${col} = ? ORDER BY id LIMIT 1`).bind(value).first<{ id: number }>();
  return r?.id ?? null;
}

async function contactFor(env: AcEnv, hint: IdentifyHint, opts: { acDelayMs: number }): Promise<number | null> {
  const db = env.DB;
  if (hint.kind === "token") return byColumn(db, "link_token", hint.value);
  const col = hint.kind === "ac" ? "ac_contact_id" : "email";
  const found = await byColumn(db, col, hint.value);
  if (found) return found;
  const cfg = acConfig(env);
  if (!cfg) return null;
  try {
    // Suoraan ActiveCampaigniin lähetetty lomake ehtii tallentua AC:hen hetken kuluttua.
    if (hint.kind === "email" && opts.acDelayMs) await sleep(opts.acDelayMs);
    const person = hint.kind === "ac" ? await fetchAcContact(cfg, hint.value) : await fetchAcContactByEmail(cfg, hint.value);
    if (!person) return null;
    await applyAcPeople(db, [person], null, "ActiveCampaign (sivustokäynnin tunnistus)");
  } catch (e) {
    console.error("AC-henkilön haku tunnistusta varten epäonnistui", e);
    return null;
  }
  return byColumn(db, col, hint.value);
}

/**
 * Liittää kävijät henkilöihin. hints: kävijätunniste → tunnistusvihje.
 * Palauttaa liitettyjen kävijöiden määrän.
 */
export async function identifyVisitors(env: AcEnv, hints: Map<string, IdentifyHint>, opts = { acDelayMs: 4000 }): Promise<number> {
  const db = env.DB;
  let linked = 0;
  const cache = new Map<string, number | null>();
  for (const [visitorId, hint] of hints) {
    const v = await db.prepare("SELECT contact_id FROM visitors WHERE id = ?").bind(visitorId).first<{ contact_id: number | null }>();
    if (!v || v.contact_id) continue; // jo tunnistettu (tai kävijää ei ole)
    const key = `${hint.kind}:${hint.value}`;
    if (!cache.has(key)) cache.set(key, await contactFor(env, hint, opts));
    const contactId = cache.get(key);
    if (!contactId) continue;
    const r = await db.prepare("UPDATE visitors SET contact_id = ? WHERE id = ? AND contact_id IS NULL").bind(contactId, visitorId).run();
    if (!r.meta.changes) continue;
    linked++;
    const n = await db.prepare("SELECT COUNT(*) AS n FROM visitor_events WHERE visitor_id = ?").bind(visitorId).first<{ n: number }>();
    const kuvaus = `tunnisti kävijän ${KUVAUS[hint.kind]} (${n?.n ?? 0} sivustotapahtumaa liitetty henkilöön)`;
    await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'contact', ?, 'marketing', ?)")
      .bind(contactId, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
    await db.prepare("UPDATE contacts SET updated_at = ? WHERE id = ?").bind(new Date().toISOString(), contactId).run();
  }
  return linked;
}
