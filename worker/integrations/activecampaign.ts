// ActiveCampaign-synkronointi (API v3).
//
// Asetukset Workerin ympäristömuuttujina (Worker → Settings → Variables and Secrets):
//   AC_API_URL  esim. https://tilisi.api-us1.com   (ActiveCampaign → Settings → Developer)
//   AC_API_KEY  API-avain, tyyppi Secret
//   AC_LIST_ID  (valinnainen) lista, jolle markkinointiluvan antaneet liitetään
//
// Kaikki täällä on "parhaan yrityksen" periaatteella: funktiot eivät koskaan heitä virhettä,
// vaan kirjaavat onnistumisen tai virheen integration_state-tauluun (ac.last_sync / ac.last_error).
// Tiedostossa ei ole ajonaikaisia importteja, jotta testiskripti voi ajaa sen suoraan Nodella.

export interface AcEnv {
  DB: D1Database;
  AC_API_URL?: unknown;
  AC_API_KEY?: unknown;
  AC_LIST_ID?: unknown;
  [key: string]: unknown;
}

interface AcConfig {
  base: string;
  key: string;
  listId: string | null;
}

export const AC_BASE_TAG = "asuntokauppa-crm";

export function acConfig(env: AcEnv): AcConfig | null {
  const url = typeof env.AC_API_URL === "string" ? env.AC_API_URL.trim() : "";
  const key = typeof env.AC_API_KEY === "string" ? env.AC_API_KEY.trim() : "";
  if (!url || !key) return null;
  const list = typeof env.AC_LIST_ID === "string" ? env.AC_LIST_ID.trim() : "";
  // Hyväksytään sekä https://x.api-us1.com että https://x.api-us1.com/api/3
  const base = url.replace(/\/+$/, "").replace(/\/api\/3$/, "");
  return { base, key, listId: list || null };
}

/** Muuttaa vapaan tekstin tunnisteeksi: "Etelä-Helsinki" → "etelä-helsinki". */
export function tagSlug(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function splitName(name: string | null): { firstName: string; lastName: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}

const nowIso = () => new Date().toISOString();

async function setState(env: AcEnv, key: string, value: string) {
  try {
    await env.DB.prepare(
      `INSERT INTO integration_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
      .bind(key, value, nowIso())
      .run();
  } catch (e) {
    console.error("integration_state-kirjoitus epäonnistui", e);
  }
}

async function getState(env: AcEnv, key: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM integration_state WHERE key = ?").bind(key).first<{ value: string | null }>();
  return row?.value ?? null;
}

class AcError extends Error {}

async function acFetch<T>(cfg: AcConfig, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${cfg.base}/api/3${path}`, {
    method,
    headers: { "Api-Token": cfg.key, "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  if (!res.ok) {
    // Virheviestiin ei koskaan laiteta API-avainta.
    let detail = text.slice(0, 200);
    try {
      const j = JSON.parse(text) as { message?: string; errors?: { title?: string }[] };
      detail = j.errors?.map((e) => e.title).filter(Boolean).join("; ") || j.message || detail;
    } catch { /* ei JSONia */ }
    throw new AcError(`ActiveCampaign ${method} ${path}: HTTP ${res.status} ${detail}`.trim());
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** Hakee tai luo tunnisteen ja palauttaa sen id:n. Id:t välimuistitetaan integration_state-tauluun. */
async function tagId(env: AcEnv, cfg: AcConfig, name: string): Promise<string> {
  const cacheKey = `ac.tag.${name}`;
  const cached = await getState(env, cacheKey);
  if (cached) return cached;
  const found = await acFetch<{ tags?: { id: string; tag: string }[] }>(
    cfg, "GET", `/tags?search=${encodeURIComponent(name)}&limit=100`,
  );
  let id = found.tags?.find((t) => t.tag.toLowerCase() === name.toLowerCase())?.id;
  if (!id) {
    const created = await acFetch<{ tag: { id: string } }>(cfg, "POST", "/tags", {
      tag: { tag: name, tagType: "contact", description: "Asuntokauppa CRM" },
    });
    id = String(created.tag.id);
  }
  await setState(env, cacheKey, String(id));
  return String(id);
}

async function addTags(env: AcEnv, cfg: AcConfig, acContactId: string, names: string[]) {
  for (const name of [...new Set(names.filter(Boolean))]) {
    const tag = await tagId(env, cfg, name);
    // ActiveCampaign palauttaa saman liitoksen, jos tunniste on jo henkilöllä, joten tämä on turvallista toistaa.
    await acFetch(cfg, "POST", "/contactTags", { contactTag: { contact: acContactId, tag } });
  }
}

interface ContactRow {
  id: number;
  name: string | null;
  email: string | null;
  phone: string | null;
  kind: string;
  marketing_ok: number;
  ac_contact_id: string | null;
}

/** Synkronoi henkilön ActiveCampaigniin. Palauttaa AC:n tunnisteen tai null, jos ohitettiin. Heittää virheen. */
async function syncContact(env: AcEnv, cfg: AcConfig, contactId: number): Promise<string | null> {
  const c = await env.DB.prepare(
    "SELECT id, name, email, phone, kind, marketing_ok, ac_contact_id FROM contacts WHERE id = ?",
  )
    .bind(contactId)
    .first<ContactRow>();
  if (!c || !c.email) return null; // ilman sähköpostia ei synkronoida
  const { firstName, lastName } = splitName(c.name);
  const contact: Record<string, string> = { email: c.email };
  if (firstName) contact.firstName = firstName;
  if (lastName) contact.lastName = lastName;
  if (c.phone) contact.phone = c.phone;
  const res = await acFetch<{ contact: { id: string | number } }>(cfg, "POST", "/contact/sync", { contact });
  const acId = String(res.contact.id);
  if (acId !== c.ac_contact_id) {
    await env.DB.prepare("UPDATE contacts SET ac_contact_id = ? WHERE id = ?").bind(acId, c.id).run();
  }
  await addTags(env, cfg, acId, [AC_BASE_TAG, `crm-${c.kind}`]);
  if (cfg.listId && c.marketing_ok === 1) {
    await acFetch(cfg, "POST", "/contactLists", { contactList: { list: cfg.listId, contact: acId, status: 1 } });
  }
  return acId;
}

async function guarded(env: AcEnv, what: string, fn: (cfg: AcConfig) => Promise<boolean>) {
  const cfg = acConfig(env);
  if (!cfg) return; // ei asetettu: ei tehdä mitään
  try {
    const did = await fn(cfg);
    if (did) await setState(env, "ac.last_sync", what);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("ActiveCampaign-virhe:", what, msg);
    await setState(env, "ac.last_error", `${what}: ${msg}`.slice(0, 500));
  }
}

export async function acContactSaved(env: AcEnv, contactId: number): Promise<void> {
  await guarded(env, `Henkilö #${contactId}`, async (cfg) => (await syncContact(env, cfg, contactId)) !== null);
}

interface LeadRow {
  id: number;
  contact_id: number | null;
  source: string;
  city: string | null;
  ac_contact_id: string | null;
  email: string | null;
}

async function loadLead(env: AcEnv, leadId: number) {
  return env.DB.prepare(
    `SELECT l.id, l.contact_id, l.source, p.city, c.ac_contact_id, c.email
     FROM leads l
     LEFT JOIN contacts c ON c.id = l.contact_id
     LEFT JOIN properties p ON p.id = l.property_id
     WHERE l.id = ?`,
  )
    .bind(leadId)
    .first<LeadRow>();
}

/** Varmistaa, että liidin henkilö on AC:ssa, ja palauttaa AC:n tunnisteen (tai null). */
async function leadContactAcId(env: AcEnv, cfg: AcConfig, lead: LeadRow | null): Promise<string | null> {
  if (!lead?.contact_id || !lead.email) return null;
  return lead.ac_contact_id ?? (await syncContact(env, cfg, lead.contact_id));
}

export async function acLeadCreated(env: AcEnv, leadId: number): Promise<void> {
  await guarded(env, `Liidi #${leadId}`, async (cfg) => {
    const lead = await loadLead(env, leadId);
    const acId = await leadContactAcId(env, cfg, lead);
    if (!lead || !acId) return false;
    const tags = [`crm-lahde-${tagSlug(lead.source)}`];
    if (lead.city) tags.push(`crm-kaupunki-${tagSlug(lead.city)}`);
    await addTags(env, cfg, acId, tags);
    return true;
  });
}

export async function acLeadStageChanged(env: AcEnv, leadId: number, _from: string, to: string): Promise<void> {
  await guarded(env, `Liidi #${leadId} → ${to}`, async (cfg) => {
    const lead = await loadLead(env, leadId);
    const acId = await leadContactAcId(env, cfg, lead);
    if (!acId) return false;
    await addTags(env, cfg, acId, [`crm-vaihe-${tagSlug(to)}`]);
    return true;
  });
}

/** Kaupan ostajat: henkilöt AC:hen ja tunnisteet crm-ostanut + crm-osto-<käyttötarkoitus>, esim. crm-osto-sijoitusasunnoksi. */
export async function acDealBuyers(env: AcEnv, contactIds: number[], tags: string[]): Promise<void> {
  await guarded(env, `Kauppa (${contactIds.length} ostajaa)`, async (cfg) => {
    let did = false;
    for (const id of contactIds) {
      const row = await env.DB.prepare("SELECT ac_contact_id, email FROM contacts WHERE id = ?").bind(id)
        .first<{ ac_contact_id: string | null; email: string | null }>();
      if (!row?.email) continue; // ilman sähköpostia ei synkronoida
      const acId = row.ac_contact_id ?? (await syncContact(env, cfg, id));
      if (!acId) continue;
      await addTags(env, cfg, acId, ["crm-ostanut", ...tags.map((t) => `crm-osto-${tagSlug(t)}`)]);
      did = true;
    }
    return did;
  });
}

/** Lisää henkilölle tunnisteet (esim. crm-hakuvahti). Henkilö viedään AC:hen, jos hän ei vielä ole siellä. */
export async function acContactTags(env: AcEnv, contactId: number, tags: string[]): Promise<void> {
  await guarded(env, `Henkilö #${contactId} (tunnisteet)`, async (cfg) => {
    const row = await env.DB.prepare("SELECT ac_contact_id, email FROM contacts WHERE id = ?").bind(contactId)
      .first<{ ac_contact_id: string | null; email: string | null }>();
    if (!row?.email) return false;
    const acId = row.ac_contact_id ?? (await syncContact(env, cfg, contactId));
    if (!acId) return false;
    await addTags(env, cfg, acId, tags);
    return true;
  });
}
