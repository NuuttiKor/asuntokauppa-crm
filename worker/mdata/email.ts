// Uutiskirjeiden avaukset ja linkkiklikit ActiveCampaignin webhookista (sama osoite kuin peruutuksilla:
// /api/ingest/activecampaign?token=...). Tapahtumat liitetään henkilöön sähköpostin perusteella ja
// ne nostavat liidin lämpöpisteitä (worker/scoring.ts: newsletter_open, newsletter_click).

import { normalizeEmail } from "../integrations/util";
import { clip, loadPropertyKeys, nowIso, pathIndex, setState } from "./store";
import { propertyForUrl } from "../../shared/marketingData";

const field = (f: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) {
    const v = f[k];
    if (v != null && v !== "") return String(v);
  }
  return null;
};

/** Poistaa seurantaparametrit linkistä, jotta sama kohdesivu tunnistetaan. */
function cleanUrl(u: string | null) {
  if (!u) return null;
  try {
    const url = new URL(u);
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|vgo_ee|mc_|_hs)/i.test(k)) url.searchParams.delete(k);
    return url.toString().slice(0, 1000);
  } catch {
    return u.slice(0, 1000);
  }
}

export async function recordEmailEvent(db: D1Database, type: "open" | "click", f: Record<string, unknown>) {
  const email = normalizeEmail(field(f, "contact[email]", "email"));
  if (!email) return { ok: true, matched: 0 };
  const campaignId = clip(field(f, "campaign[id]", "campaign_id"), 40);
  const campaignName = clip(field(f, "campaign[name]", "campaign_name"), 200);
  const url = type === "click" ? cleanUrl(field(f, "link[url]", "url")) : null;
  const ts = (() => {
    const d = field(f, "date_time");
    const t = d ? Date.parse(d) : NaN;
    return Number.isFinite(t) && t <= Date.now() + 300_000 ? new Date(t).toISOString() : nowIso();
  })();

  // Sama avaus samasta kampanjasta tunnin sisällä on yleensä sähköpostiohjelman esilataus: ei kirjata uudelleen.
  if (type === "open") {
    const dup = await db.prepare(
      "SELECT 1 AS x FROM email_events WHERE email = ? AND type = 'open' AND COALESCE(ac_campaign_id,'') = COALESCE(?,'') AND created_at >= ? LIMIT 1",
    ).bind(email, campaignId, new Date(Date.parse(ts) - 3600_000).toISOString()).first();
    if (dup) return { ok: true, duplicate: true };
  }
  const contact = await db.prepare("SELECT id FROM contacts WHERE email = ? ORDER BY id LIMIT 1").bind(email).first<{ id: number }>();
  const propertyId = url ? propertyForUrl(url, pathIndex(await loadPropertyKeys(db))) : null;
  await db.prepare(
    "INSERT INTO email_events (contact_id, email, type, ac_campaign_id, campaign_name, url, property_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(contact?.id ?? null, email, type, campaignId, campaignName, url, propertyId, ts).run();
  await setState(db, "md.ac_events.last", type);
  return { ok: true, matched: contact ? 1 : 0 };
}

/** Liittää henkilöttömät tapahtumat henkilöön, kun henkilö on lisätty myöhemmin (ajetaan ajastuksessa). */
export async function linkOrphanEmailEvents(db: D1Database) {
  await db.prepare(
    `UPDATE email_events SET contact_id = (SELECT c.id FROM contacts c WHERE c.email = email_events.email ORDER BY c.id LIMIT 1)
     WHERE contact_id IS NULL AND email IN (SELECT email FROM contacts WHERE email IS NOT NULL)`,
  ).run();
}
