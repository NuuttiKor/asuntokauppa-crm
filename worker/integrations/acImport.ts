// ActiveCampaign → CRM: yhteystietojen tuonti ja ajan tasalla pito.
//
// - Tuonti tehdään sivu kerrallaan (100 henkilöä), selain kutsuu POST /api/integrations/activecampaign/import
//   uudelleen seuraavalla kursorilla, kunnes kaikki on käyty läpi. Näin yksikään pyyntö ei kestä pitkään.
// - Henkilö yhdistetään olemassa olevaan AC-tunnisteella, sitten sähköpostilla ja viimeisenä puhelinnumerolla
//   (puhelimella vain, jos toiselta puuttuu sähköposti: kahdella eri sähköpostilla on kaksi eri ihmistä).
// - Olemassa olevan henkilön tietoja ei ylikirjoiteta: vain tyhjät kentät täydennetään. Markkinointilupa
//   seuraa AC:n listatilaa (aktiivinen tilaaja jollakin listalla = lupa, kaikilta peruttu = ei lupaa).
// - Tuonti EI kutsu onContactSaved-koukkua, joten tuotuja ei lähetetä takaisin AC:hen (ei silmukkaa).
// - Jokainen luonti ja muutos kirjataan activity_log-tauluun tuonnin tekijän nimellä (webhookista: järjestelmä).

import { acConfig, type AcEnv } from "./activecampaign";
import { normalizeEmail, normalizePhone } from "./util";

export const AC_IMPORT_PAGE = 100;
export const AC_IMPORT_SOURCE = "activecampaign";
// CRM:n itse AC:hen lisäämät tunnisteet; niitä ei näytetä henkilön AC-tunnisteina.
const OWN_TAG = /^(asuntokauppa-crm$|crm-)/;

export interface AcListInfo { id: string; name: string; status: number }
export interface AcPerson {
  acId: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  tags: string[];
  lists: AcListInfo[];
  /** true = aktiivinen tilaaja jollakin listalla, false = listoilla mutta ei aktiivinen, null = ei listoilla */
  marketing: boolean | null;
}

interface RawContact { id: string | number; email?: string | null; phone?: string | null; firstName?: string | null; lastName?: string | null }
interface RawPage {
  contacts?: RawContact[];
  contactLists?: { contact?: string | number; list?: string | number; status?: string | number }[];
  contactTags?: { contact?: string | number; tag?: string | number }[];
  tags?: { id: string | number; tag: string }[];
  lists?: { id: string | number; name: string }[];
  meta?: { total?: string | number };
}

const s = (v: unknown) => (v == null ? "" : String(v).trim());

/** Muuntaa AC:n /contacts-vastauksen (include=contactLists.list,contactTags.tag) henkilöiksi. */
export function parseAcPage(page: RawPage): { people: AcPerson[]; total: number; lastId: string | null } {
  const tagName = new Map((page.tags ?? []).map((t) => [s(t.id), s(t.tag)]));
  const listName = new Map((page.lists ?? []).map((l) => [s(l.id), s(l.name)]));
  const tagsBy = new Map<string, string[]>();
  for (const ct of page.contactTags ?? []) {
    const name = tagName.get(s(ct.tag));
    if (!name || OWN_TAG.test(name.toLowerCase())) continue;
    const k = s(ct.contact);
    tagsBy.set(k, [...(tagsBy.get(k) ?? []), name]);
  }
  const listsBy = new Map<string, AcListInfo[]>();
  for (const cl of page.contactLists ?? []) {
    const k = s(cl.contact);
    const id = s(cl.list);
    if (!k || !id) continue;
    listsBy.set(k, [...(listsBy.get(k) ?? []), { id, name: listName.get(id) || `Lista ${id}`, status: Number(cl.status) || 0 }]);
  }
  const contacts = page.contacts ?? [];
  const people = contacts.map((c): AcPerson => {
    const acId = s(c.id);
    const lists = listsBy.get(acId) ?? [];
    const name = [s(c.firstName), s(c.lastName)].filter(Boolean).join(" ") || null;
    return {
      acId,
      email: normalizeEmail(c.email),
      phone: normalizePhone(c.phone),
      name: name ? name.slice(0, 200) : null,
      tags: [...new Set(tagsBy.get(acId) ?? [])].sort((a, b) => a.localeCompare(b, "fi")),
      lists: lists.sort((a, b) => a.name.localeCompare(b.name, "fi")),
      marketing: lists.length === 0 ? null : lists.some((l) => l.status === 1),
    };
  });
  return {
    people,
    total: Number(page.meta?.total ?? contacts.length) || 0,
    lastId: contacts.length ? s(contacts[contacts.length - 1].id) : null,
  };
}

interface CfgLike { base: string; key: string }

async function acGet<T>(cfg: CfgLike, path: string): Promise<T> {
  const res = await fetch(`${cfg.base}/api/3${path}`, {
    headers: { "Api-Token": cfg.key, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 200);
    try {
      const j = JSON.parse(text) as { message?: string; errors?: { title?: string }[] };
      detail = j.errors?.map((e) => e.title).filter(Boolean).join("; ") || j.message || detail;
    } catch { /* ei JSONia */ }
    if (res.status === 401 || res.status === 403) detail = "API-avain ei kelpaa (tarkista AC_API_KEY ja AC_API_URL)";
    throw new Error(`ActiveCampaign vastasi HTTP ${res.status}: ${detail}`.trim());
  }
  return (text ? JSON.parse(text) : {}) as T;
}

const INCLUDE = "include=contactLists.list,contactTags.tag";

export async function fetchAcLists(cfg: CfgLike) {
  const r = await acGet<{ lists?: { id: string; name: string; active_subscribers?: string | number }[] }>(cfg, "/lists?limit=100");
  return (r.lists ?? []).map((l) => ({ id: String(l.id), name: l.name, active_subscribers: Number(l.active_subscribers) || 0 }));
}

export async function fetchAcPage(cfg: CfgLike, opts: { cursor?: string | null; listId?: string | null; updatedAfter?: string | null }) {
  const q = [`limit=${AC_IMPORT_PAGE}`, "orders%5Bid%5D=ASC", INCLUDE];
  if (opts.cursor) q.push(`id_greater=${encodeURIComponent(opts.cursor)}`);
  if (opts.listId) q.push(`listid=${encodeURIComponent(opts.listId)}`, "status=-1");
  if (opts.updatedAfter) q.push(`filters%5Bupdated_after%5D=${encodeURIComponent(opts.updatedAfter)}`);
  return parseAcPage(await acGet<RawPage>(cfg, `/contacts?${q.join("&")}`));
}

export async function fetchAcTotal(cfg: CfgLike): Promise<number> {
  const r = await acGet<RawPage>(cfg, "/contacts?limit=1");
  return Number(r.meta?.total ?? 0) || 0;
}

export async function fetchAcContact(cfg: CfgLike, acId: string): Promise<AcPerson | null> {
  const r = parseAcPage(await acGet<RawPage>(cfg, `/contacts?ids=${encodeURIComponent(acId)}&${INCLUDE}`));
  return r.people.find((p) => p.acId === acId) ?? null;
}

export async function fetchAcContactByEmail(cfg: CfgLike, email: string): Promise<AcPerson | null> {
  const r = parseAcPage(await acGet<RawPage>(cfg, `/contacts?email=${encodeURIComponent(email)}&${INCLUDE}`));
  return r.people.find((p) => p.email === email) ?? r.people[0] ?? null;
}

// ---------------------------------------------------------------------------
// Tallennus CRM:ään
// ---------------------------------------------------------------------------

interface Existing {
  id: number; name: string | null; email: string | null; phone: string | null;
  marketing_ok: number; ac_contact_id: string | null; ac_tags: string | null; ac_lists: string | null;
}

export interface ApplyResult { created: number; updated: number; unchanged: number; skipped: number }

const nowIso = () => new Date().toISOString();

async function loadExisting(db: D1Database, col: "ac_contact_id" | "email" | "phone", values: string[]) {
  const out: Existing[] = [];
  for (let i = 0; i < values.length; i += 90) {
    const chunk = values.slice(i, i + 90);
    if (!chunk.length) continue;
    const { results } = await db
      .prepare(`SELECT id, name, email, phone, marketing_ok, ac_contact_id, ac_tags, ac_lists FROM contacts
                WHERE ${col} IN (${chunk.map(() => "?").join(",")}) ORDER BY id`)
      .bind(...chunk)
      .all<Existing>();
    out.push(...results);
  }
  return out;
}

/**
 * Tallentaa AC-henkilöt CRM:ään. userId = tuonnin tekijä (NULL = järjestelmä, esim. webhook).
 * lahde näkyy henkilön historiassa ("ActiveCampaign-tuonti" / "ActiveCampaign").
 */
export async function applyAcPeople(db: D1Database, people: AcPerson[], userId: number | null, lahde: string): Promise<ApplyResult> {
  const res: ApplyResult = { created: 0, updated: 0, unchanged: 0, skipped: 0 };
  const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  const [byAcRows, byEmailRows, byPhoneRows] = await Promise.all([
    loadExisting(db, "ac_contact_id", uniq(people.map((p) => p.acId))),
    loadExisting(db, "email", uniq(people.map((p) => p.email))),
    loadExisting(db, "phone", uniq(people.map((p) => p.phone))),
  ]);
  const first = (rows: Existing[], key: (e: Existing) => string | null) => {
    const m = new Map<string, Existing>();
    for (const r of rows) { const k = key(r); if (k && !m.has(k)) m.set(k, r); }
    return m;
  };
  const byAc = first(byAcRows, (e) => e.ac_contact_id);
  const byEmail = first(byEmailRows, (e) => e.email?.toLowerCase() ?? null);
  const byPhone = first(byPhoneRows, (e) => e.phone);
  const newEmails = new Set<string>();
  const newPhones = new Set<string>();

  const stmts: D1PreparedStatement[] = [];
  const t = nowIso();
  for (const p of people) {
    if (!p.acId) { res.skipped++; continue; }
    const phoneHit = p.phone ? byPhone.get(p.phone) : undefined;
    const match = byAc.get(p.acId)
      ?? (p.email ? byEmail.get(p.email) : undefined)
      ?? (phoneHit && (!p.email || !phoneHit.email) ? phoneHit : undefined);
    const tagsJson = p.tags.length ? JSON.stringify(p.tags) : null;
    const listsJson = p.lists.length ? JSON.stringify(p.lists) : null;

    if (!match) {
      if (!p.email && !p.phone) { res.skipped++; continue; }
      if ((p.email && newEmails.has(p.email)) || (!p.email && p.phone && newPhones.has(p.phone))) { res.skipped++; continue; }
      if (p.email) newEmails.add(p.email);
      if (p.phone) newPhones.add(p.phone);
      stmts.push(
        db.prepare(
          `INSERT INTO contacts (name, email, phone, kind, marketing_ok, ac_contact_id, ac_tags, ac_lists, source, created_by, created_at, updated_at)
           VALUES (?, ?, ?, 'ostaja', ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(p.name, p.email, p.phone, p.marketing ? 1 : 0, p.acId, tagsJson, listsJson, AC_IMPORT_SOURCE, userId, t, t),
        db.prepare(
          "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'contact', last_insert_rowid(), 'imported', ?)",
        ).bind(userId, JSON.stringify({ source: [null, AC_IMPORT_SOURCE], lahde: [null, lahde] })),
      );
      res.created++;
      continue;
    }

    // Olemassa oleva henkilö: täydennä tyhjät kentät, päivitä AC-tiedot.
    const logged: Record<string, [unknown, unknown]> = {};
    const patch: Record<string, unknown> = {};
    if (!match.name && p.name) logged.name = [null, p.name];
    if (!match.email && p.email && !byEmail.has(p.email)) logged.email = [null, p.email];
    if (!match.phone && p.phone && !byPhone.has(p.phone)) logged.phone = [null, p.phone];
    if (p.marketing !== null && (match.marketing_ok === 1) !== p.marketing) logged.marketing_ok = [match.marketing_ok, p.marketing ? 1 : 0];
    for (const [k, v] of Object.entries(logged)) patch[k] = v[1];
    if (match.ac_contact_id !== p.acId) patch.ac_contact_id = p.acId;
    if ((match.ac_tags ?? null) !== tagsJson) patch.ac_tags = tagsJson;
    if ((match.ac_lists ?? null) !== listsJson) patch.ac_lists = listsJson;
    const keys = Object.keys(patch);
    if (!keys.length) { res.unchanged++; continue; }
    stmts.push(
      db.prepare(`UPDATE contacts SET ${keys.map((k) => `${k} = ?`).join(", ")}${Object.keys(logged).length ? ", updated_at = ?" : ""} WHERE id = ?`)
        .bind(...keys.map((k) => patch[k]), ...(Object.keys(logged).length ? [t] : []), match.id),
    );
    if (Object.keys(logged).length) {
      stmts.push(
        db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'contact', ?, 'updated', ?)")
          .bind(userId, match.id, JSON.stringify({ ...logged, lahde: [null, lahde] })),
      );
    }
    // Päivitä muistissa oleva rivi, jotta sama henkilö samassa erässä ei tuota tuplamuutoksia.
    Object.assign(match, patch);
    byAc.set(p.acId, match);
    res.updated++;
  }
  if (stmts.length) await db.batch(stmts);
  return res;
}

// ---------------------------------------------------------------------------
// Webhook: henkilö lisättiin listalle / tietoja muutettiin / tunniste lisättiin tai poistettiin AC:ssä.
// ---------------------------------------------------------------------------

export const AC_CONTACT_EVENTS = new Set(["subscribe", "update", "contact_tag_added", "contact_tag_removed"]);

export async function acWebhookContact(env: AcEnv, type: string, fields: Record<string, unknown>) {
  const acId = s(fields["contact[id]"]);
  const cfg = acConfig(env);
  let person: AcPerson | null = null;
  if (cfg && acId) {
    // Haetaan tuoreet tiedot rajapinnasta: webhookissa ei ole listojen tiloja.
    try { person = await fetchAcContact(cfg, acId); } catch (e) { console.error("AC-webhookin haku epäonnistui", e); }
  }
  if (!person) {
    const email = normalizeEmail(fields["contact[email]"] ?? fields.email);
    if (!acId || !email) return { ok: true, ignored: "ei tunnistetta" };
    const name = [s(fields["contact[first_name]"]), s(fields["contact[last_name]"])].filter(Boolean).join(" ") || null;
    const tags = s(fields["contact[tags]"]).split(",").map((x) => x.trim()).filter((x) => x && !OWN_TAG.test(x.toLowerCase()));
    person = { acId, email, phone: normalizePhone(fields["contact[phone]"]), name, tags, lists: [], marketing: type === "subscribe" ? true : null };
    // Ilman rajapintaa ei tiedetä kaikkia tunnisteita/listoja: ei tyhjennetä olemassa olevia.
    const existing = await env.DB.prepare("SELECT ac_tags, ac_lists FROM contacts WHERE ac_contact_id = ? OR email = ? LIMIT 1")
      .bind(acId, email).first<{ ac_tags: string | null; ac_lists: string | null }>();
    if (existing) {
      if (!type.startsWith("contact_tag") && !s(fields["contact[tags]"])) person.tags = existing.ac_tags ? JSON.parse(existing.ac_tags) : [];
      person.lists = existing.ac_lists ? JSON.parse(existing.ac_lists) : [];
    }
  }
  const r = await applyAcPeople(env.DB, [person], null, "ActiveCampaign");
  return { ok: true, ...r };
}
