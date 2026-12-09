// Kerää CRM:stä mainosalustoille lähetettävät tapahtumat ja yleisöjen jäsenet.
// Vain markkinointiluvan antaneet (contacts.marketing_ok = 1) kelpaavat lähetettäviksi.

import type { AudienceKey, SignalConfig, SignalKind, SignalPlatform } from "../../shared/adSignals";

export interface SignalContact { id: number; email: string | null; phone: string | null; ok: boolean }

export interface SignalEvent {
  key: string;
  kind: SignalKind;
  at: string;                 // ISO-aika UTC
  property_id: number | null;
  value: number | null;       // euroina
  contacts: SignalContact[];  // kaikki tapahtuman henkilöt (myös ilman lupaa, esikatselua varten)
  gclid: string | null;
  fbclid: string | null;
  fbclid_at: string | null;
}

// ---------------------------------------------------------------------------
// Normalisointi ja tiivisteet
// ---------------------------------------------------------------------------

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Sähköposti: pienet kirjaimet, ei välilyöntejä. Google: gmail-osoitteista pisteet ja +-osa pois. */
export function normEmail(email: string | null | undefined, platform: SignalPlatform): string | null {
  if (!email) return null;
  let e = email.trim().toLowerCase().replace(/\s+/g, "");
  if (!/^[^@]+@[^@]+\.[^@]+$/.test(e)) return null;
  if (platform === "google") {
    const [local, domain] = e.split("@");
    if (domain === "gmail.com" || domain === "googlemail.com") e = `${local.split("+")[0].replace(/\./g, "")}@${domain}`;
  }
  return e;
}

/** Puhelin E.164-muotoon (+358…). Google haluaa plussan, Meta pelkät numerot maatunnuksineen. */
export function normPhone(phone: string | null | undefined, platform: SignalPlatform): string | null {
  if (!phone) return null;
  let p = phone.trim().replace(/[\s\-().]/g, "");
  if (p.startsWith("00")) p = `+${p.slice(2)}`;
  else if (p.startsWith("0")) p = `+358${p.slice(1)}`;
  else if (!p.startsWith("+") && /^358\d{6,}$/.test(p)) p = `+${p}`;
  if (!/^\+\d{7,15}$/.test(p)) return null;
  return platform === "google" ? p : p.slice(1);
}

export async function hashedIds(c: SignalContact, platform: SignalPlatform) {
  const e = normEmail(c.email, platform);
  const p = normPhone(c.phone, platform);
  return { em: e ? await sha256Hex(e) : null, ph: p ? await sha256Hex(p) : null };
}

// ---------------------------------------------------------------------------
// Aika
// ---------------------------------------------------------------------------

/** Suomen aikaa oleva päivä (ja kellonaika) UTC-ISO-ajaksi. Ilman kellonaikaa käytetään puoltapäivää. */
export function helsinkiToIso(date: string, time?: string | null): string {
  const t = time && /^\d{1,2}:\d{2}/.test(time) ? time.slice(0, 5).padStart(5, "0") : "12:00";
  const guess = new Date(`${date.slice(0, 10)}T${t}:00Z`);
  if (Number.isNaN(guess.getTime())) return new Date().toISOString();
  // Suomen ja UTC:n ero kyseisenä päivänä (2 tai 3 tuntia)
  const local = new Date(guess.toLocaleString("en-US", { timeZone: "Europe/Helsinki" }));
  const utc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() - (local.getTime() - utc.getTime())).toISOString();
}

const isoOf = (s: string) => (s.length <= 10 ? helsinkiToIso(s) : new Date(s).toISOString());

// ---------------------------------------------------------------------------
// Tapahtumat
// ---------------------------------------------------------------------------

interface RawEvent { key: string; kind: SignalKind; at: string; property_id: number | null; value: number | null; contact_ids: number[] }

const INBOUND_SOURCES = ["lomake", "puhelu", "sahkoposti", "meta", "google", "chatgpt"];

async function rawEvents(db: D1Database, sinceIso: string, cfg: SignalConfig): Promise<RawEvent[]> {
  const sinceDate = sinceIso.slice(0, 10);
  const [leads, showings, offers, deals] = await Promise.all([
    db.prepare(
      `SELECT id, contact_id, property_id, created_at FROM leads
       WHERE contact_id IS NOT NULL AND created_at >= ?1 AND intent = 'yhteydenotto'
         AND (created_by IS NULL OR source IN (SELECT value FROM json_each(?2)))`,
    ).bind(sinceIso, JSON.stringify(INBOUND_SOURCES)).all<{ id: number; contact_id: number; property_id: number | null; created_at: string }>(),
    db.prepare(
      `SELECT a.id, a.contact_id, s.property_id, s.date, s.start_time FROM showing_attendees a
       JOIN showings s ON s.id = a.showing_id
       WHERE a.contact_id IS NOT NULL AND s.status <> 'peruttu' AND s.date >= ?1`,
    ).bind(sinceDate).all<{ id: number; contact_id: number; property_id: number; date: string; start_time: string | null }>(),
    db.prepare(
      `SELECT id, contact_id, property_id, amount, offer_date, created_at FROM offers
       WHERE contact_id IS NOT NULL AND status <> 'peruttu' AND COALESCE(offer_date, created_at) >= ?1`,
    ).bind(sinceDate).all<{ id: number; contact_id: number; property_id: number; amount: number; offer_date: string | null; created_at: string }>(),
    db.prepare(
      `SELECT d.id, d.property_id, d.price, d.closing_date, d.updated_at,
              (SELECT json_group_array(contact_id) FROM (SELECT contact_id FROM deal_buyers WHERE deal_id = d.id ORDER BY position)) AS buyers,
              d.buyer_contact_id
       FROM deals d
       WHERE d.status IN ('sovittu','toteutunut') AND d.source = 'crm'
         AND COALESCE(d.closing_date, d.updated_at) >= ?1`,
    ).bind(sinceDate).all<{ id: number; property_id: number | null; price: number | null; closing_date: string | null; updated_at: string; buyers: string | null; buyer_contact_id: number | null }>(),
  ]);

  const out: RawEvent[] = [];
  for (const l of leads.results) out.push({ key: `lead:${l.id}`, kind: "yhteydenotto", at: isoOf(l.created_at), property_id: l.property_id, value: null, contact_ids: [l.contact_id] });
  for (const s of showings.results) out.push({ key: `naytto:${s.id}`, kind: "naytto", at: helsinkiToIso(s.date, s.start_time), property_id: s.property_id, value: null, contact_ids: [s.contact_id] });
  for (const o of offers.results) out.push({ key: `tarjous:${o.id}`, kind: "tarjous", at: isoOf(o.offer_date ?? o.created_at), property_id: o.property_id, value: null, contact_ids: [o.contact_id] });
  for (const d of deals.results) {
    let ids: number[] = [];
    try { ids = (JSON.parse(d.buyers ?? "[]") as number[]).filter((x) => typeof x === "number"); } catch { ids = []; }
    if (!ids.length && d.buyer_contact_id) ids = [d.buyer_contact_id];
    if (!ids.length) continue;
    // Toteutuneen kaupan aika on kauppapäivä; sovitun kaupan aika on viimeisin muutos (eli sopiminen).
    out.push({
      key: `kauppa:${d.id}`, kind: "kauppa", at: isoOf(d.closing_date ?? d.updated_at), property_id: d.property_id,
      value: cfg.deal_value === "price" && d.price ? d.price : null, contact_ids: ids.slice(0, 5),
    });
  }
  return out;
}

const parse = <T>(s: string | null): T | null => {
  if (!s) return null;
  try { return JSON.parse(s) as T; } catch { return null; }
};

interface Click { id: string; at: string }

/** Henkilöiden mainosklikkien tunnisteet (gclid, fbclid) liideistä ja sivuston kävijäseurannasta. */
async function clickIds(db: D1Database, contactIds: number[]) {
  const g = new Map<number, Click[]>();
  const f = new Map<number, Click[]>();
  if (!contactIds.length) return { g, f };
  const ids = JSON.stringify([...new Set(contactIds)]);
  const add = (cid: number, utm: Record<string, string> | null | undefined, at: string) => {
    if (!utm) return;
    if (utm.gclid) g.set(cid, [...(g.get(cid) ?? []), { id: String(utm.gclid).slice(0, 200), at }]);
    if (utm.fbclid) f.set(cid, [...(f.get(cid) ?? []), { id: String(utm.fbclid).slice(0, 500), at }]);
  };
  const [leads, visitors, events] = await Promise.all([
    db.prepare("SELECT contact_id, utm, created_at FROM leads WHERE contact_id IN (SELECT value FROM json_each(?)) AND utm LIKE '%clid%'")
      .bind(ids).all<{ contact_id: number; utm: string; created_at: string }>(),
    db.prepare("SELECT contact_id, first_utm, first_seen FROM visitors WHERE contact_id IN (SELECT value FROM json_each(?)) AND first_utm LIKE '%clid%'")
      .bind(ids).all<{ contact_id: number; first_utm: string; first_seen: string }>(),
    db.prepare(
      `SELECT v.contact_id, e.data, e.created_at FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
       WHERE v.contact_id IN (SELECT value FROM json_each(?)) AND e.data LIKE '%clid%' ORDER BY e.created_at DESC LIMIT 2000`,
    ).bind(ids).all<{ contact_id: number; data: string; created_at: string }>(),
  ]);
  for (const r of leads.results) add(r.contact_id, parse<Record<string, string>>(r.utm), r.created_at);
  for (const r of visitors.results) add(r.contact_id, parse<Record<string, string>>(r.first_utm), r.first_seen);
  for (const r of events.results) add(r.contact_id, parse<{ utm?: Record<string, string> }>(r.data)?.utm, r.created_at);
  return { g, f };
}

/** Viimeisin klikki ennen tapahtumaa (Google hylkää konversion, joka on ennen klikkiä tai yli 90 pv sen jälkeen). */
function latestBefore(list: Click[] | undefined, at: string, maxDays: number): Click | null {
  if (!list?.length) return null;
  const limit = new Date(new Date(at).getTime() - maxDays * 86_400_000).toISOString();
  const ok = list.filter((c) => c.at <= at && c.at >= limit).sort((a, b) => b.at.localeCompare(a.at));
  return ok[0] ?? null;
}

export async function collectEvents(db: D1Database, sinceIso: string, cfg: SignalConfig): Promise<SignalEvent[]> {
  const now = new Date().toISOString();
  const raw = (await rawEvents(db, sinceIso, cfg)).filter((e) => e.at <= now && e.at >= sinceIso);
  if (!raw.length) return [];
  const allIds = [...new Set(raw.flatMap((e) => e.contact_ids))];
  const { results: people } = await db.prepare("SELECT id, email, phone, marketing_ok FROM contacts WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(allIds)).all<{ id: number; email: string | null; phone: string | null; marketing_ok: number }>();
  const byId = new Map(people.map((p) => [p.id, { id: p.id, email: p.email, phone: p.phone, ok: p.marketing_ok === 1 }]));
  const clicks = await clickIds(db, allIds);
  return raw.map((e) => {
    const contacts = e.contact_ids.map((id) => byId.get(id)).filter((c): c is SignalContact => !!c);
    const consenting = contacts.filter((c) => c.ok);
    const gc = consenting.map((c) => latestBefore(clicks.g.get(c.id), e.at, 90)).find(Boolean) ?? null;
    const fc = consenting.map((c) => latestBefore(clicks.f.get(c.id), e.at, 90)).find(Boolean) ?? null;
    return { key: e.key, kind: e.kind, at: e.at, property_id: e.property_id, value: e.value, contacts, gclid: gc?.id ?? null, fbclid: fc?.id ?? null, fbclid_at: fc?.at ?? null };
  });
}

/** Lähetyskelpoinen: ainakin yksi luvan antanut henkilö, jolla on sähköposti, puhelin tai mainosklikin tunnus. */
export function eligible(e: SignalEvent, platform: SignalPlatform): boolean {
  const consenting = e.contacts.filter((c) => c.ok);
  if (!consenting.length) return false;
  if (consenting.some((c) => normEmail(c.email, platform) || normPhone(c.phone, platform))) return true;
  return platform === "google" ? !!e.gclid : !!e.fbclid;
}

// ---------------------------------------------------------------------------
// Yleisöt
// ---------------------------------------------------------------------------

export async function audienceContacts(db: D1Database, key: AudienceKey): Promise<SignalContact[]> {
  const sql = key === "ostajat"
    ? `SELECT DISTINCT c.id, c.email, c.phone, c.marketing_ok FROM contacts c
       JOIN deal_buyers b ON b.contact_id = c.id JOIN deals d ON d.id = b.deal_id
       WHERE d.status IN ('sovittu','toteutunut')`
    : `SELECT DISTINCT c.id, c.email, c.phone, c.marketing_ok FROM contacts c
       WHERE c.id IN (
         SELECT b.contact_id FROM deal_buyers b JOIN deals d ON d.id = b.deal_id
         WHERE d.status IN ('sovittu','toteutunut') AND d.tags LIKE '%Sijoitus%'
       )
       OR (c.ac_lists IS NOT NULL AND EXISTS (
         SELECT 1 FROM json_each(c.ac_lists) l
         WHERE lower(json_extract(l.value, '$.name')) LIKE '%sijoit%' AND CAST(json_extract(l.value, '$.status') AS INTEGER) = 1))
       OR (c.ac_tags IS NOT NULL AND lower(c.ac_tags) LIKE '%sijoit%')`;
  const { results } = await db.prepare(sql).all<{ id: number; email: string | null; phone: string | null; marketing_ok: number }>();
  return results
    .filter((r) => r.email || r.phone)
    .map((r) => ({ id: r.id, email: r.email, phone: r.phone, ok: r.marketing_ok === 1 }));
}
