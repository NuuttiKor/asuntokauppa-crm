// Integraatioiden reitit: tila-sivu, CSV-tuonti (tehtävät ja henkilöt) sekä ActiveCampaignin webhook.
// Liitetään pääsovellukseen rivillä app.route("/", integrationRoutes), joten polut ovat /api/... -alla
// ja kirjautumisen väliohjelmisto on jo ajettu (paitsi /api/ingest/-poluilla).

import { Hono } from "hono";
import type { Context } from "hono";
import { ISSUE_STATUSES, type User } from "../../shared/constants";
import { acConfig } from "./activecampaign";
import { normalizeEmail, normalizePhone, safeEqual } from "./util";
import { recordEmailEvent } from "../mdata/email";
import { AC_CONTACT_EVENTS, AC_IMPORT_PAGE, fetchAcTotal, acWebhookContact, applyAcPeople, fetchAcLists, fetchAcPage } from "./acImport";

type Env = {
  DB: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  DEV_USER_EMAIL?: string;
  INGEST_TOKEN?: string;
  AC_API_URL?: string;
  AC_API_KEY?: string;
  AC_LIST_ID?: string;
};
type C = Context<{ Bindings: Env; Variables: { user: User } }>;

const routes = new Hono<{ Bindings: Env; Variables: { user: User } }>();

const nowIso = () => new Date().toISOString();
const MAX_ROWS = 200;
const CONTACT_KINDS = ["ostaja", "myyja", "muu"] as const;

function fail(c: C, status: 400 | 401 | 403, error: string) {
  return c.json({ error }, status);
}

function cleanSource(s: unknown, fallback: string) {
  const v = String(s ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30);
  return v || fallback;
}

const str = (v: unknown, max = 5000) => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

// ---------------------------------------------------------------------------
// Tila-sivu: vain totuusarvoja ja lukuja, ei koskaan salaisuuksien arvoja.
// ---------------------------------------------------------------------------

routes.get("/integrations/status", async (c) => {
  const db = c.env.DB;
  const since24h = new Date(Date.now() - 24 * 3600e3).toISOString();
  const since7d = new Date(Date.now() - 7 * 24 * 3600e3).toISOString();

  const [events, lastEvent, siteLeads, calls7d, state, propSrc, issueSrc, contactSrc, acCount, lastImport] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM visitor_events WHERE created_at >= ?").bind(since24h).first<{ n: number }>(),
    db.prepare("SELECT MAX(created_at) AS t FROM visitor_events").first<{ t: string | null }>(),
    db.prepare("SELECT COUNT(*) AS n FROM leads WHERE created_by IS NULL AND created_at >= ?").bind(since7d).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM calls WHERE created_at >= ?").bind(since7d).first<{ n: number }>(),
    db.prepare("SELECT key, value, updated_at FROM integration_state WHERE key IN ('ac.last_sync','ac.last_error','wp.properties_sync','wp.properties_history','wp.notify','wp.site_url')")
      .all<{ key: string; value: string | null; updated_at: string }>(),
    db.prepare("SELECT source, COUNT(*) AS n FROM properties GROUP BY source").all<{ source: string | null; n: number }>(),
    db.prepare("SELECT source, COUNT(*) AS n FROM issues GROUP BY source").all<{ source: string | null; n: number }>(),
    db.prepare("SELECT source, COUNT(*) AS n FROM contacts GROUP BY source").all<{ source: string | null; n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE ac_contact_id IS NOT NULL").first<{ n: number }>(),
    db.prepare("SELECT MAX(created_at) AS t FROM activity_log WHERE action = 'imported'").first<{ t: string | null }>(),
  ]);

  const st = Object.fromEntries(state.results.map((r) => [r.key, r]));
  const bySource = (rows: { source: string | null; n: number }[]) =>
    Object.fromEntries(rows.map((r) => [r.source ?? "tuntematon", r.n]));

  const ac = acConfig(c.env as unknown as { DB: D1Database });
  return c.json({
    wordpress: {
      ingest_token_set: !!c.env.INGEST_TOKEN,
      events_24h: events?.n ?? 0,
      last_event_at: lastEvent?.t ?? null,
      leads_7d: siteLeads?.n ?? 0,
      calls_7d: calls7d?.n ?? 0,
      properties_sync: st["wp.properties_sync"] ? { at: st["wp.properties_sync"].updated_at, result: st["wp.properties_sync"].value } : null,
      properties_history: st["wp.properties_history"] ? { at: st["wp.properties_history"].updated_at, result: st["wp.properties_history"].value } : null,
      notify: st["wp.notify"] ? { at: st["wp.notify"].updated_at, result: st["wp.notify"].value } : null,
    },
    activecampaign: {
      configured: !!ac,
      api_url_set: !!c.env.AC_API_URL,
      api_key_set: !!c.env.AC_API_KEY,
      list_set: !!ac?.listId,
      synced_contacts: acCount?.n ?? 0,
      last_sync: st["ac.last_sync"] ? { at: st["ac.last_sync"].updated_at, what: st["ac.last_sync"].value } : null,
      last_error: st["ac.last_error"] ? { at: st["ac.last_error"].updated_at, message: st["ac.last_error"].value } : null,
    },
    imports: {
      properties: bySource(propSrc.results),
      issues: bySource(issueSrc.results),
      contacts: bySource(contactSrc.results),
      last_import_at: lastImport?.t ?? null,
    },
    access: {
      team_domain_set: !!c.env.ACCESS_TEAM_DOMAIN,
      aud_set: !!c.env.ACCESS_AUD,
      dev_mode: !!c.env.DEV_USER_EMAIL,
    },
  });
});

// ---------------------------------------------------------------------------
// Tuonti: tehtävät (Linear CSV) ja henkilöt. Vain ylläpitäjä.
// Selain jäsentää CSV:n ja lähettää valmiiksi muunnetut rivit pienissä erissä.
// ---------------------------------------------------------------------------

interface IssueImportRow {
  title?: unknown;
  description?: unknown;
  status?: unknown;
  priority?: unknown;
  assignee_email?: unknown;
  assignee_name?: unknown;
  labels?: unknown;
  due_date?: unknown;
  source_ref?: unknown;
  project?: unknown;
}

routes.post("/import/issues", async (c) => {
  const me = c.get("user");
  if (!me.is_admin) return fail(c, 403, "Vain ylläpitäjä voi tuoda tietoja");
  const body = await c.req.json<{ source?: string; link_properties?: boolean; rows?: IssueImportRow[] }>().catch(() => null);
  if (!body || !Array.isArray(body.rows)) return fail(c, 400, "Rivit puuttuvat");
  if (body.rows.length > MAX_ROWS) return fail(c, 400, `Enintään ${MAX_ROWS} riviä kerralla`);
  const source = cleanSource(body.source, "linear");
  const db = c.env.DB;

  const refs = body.rows.map((r) => str(r.source_ref, 200)).filter((r): r is string => !!r);
  const existing = new Set<string>();
  if (refs.length) {
    const { results } = await db
      .prepare(`SELECT source_ref FROM issues WHERE source = ? AND source_ref IN (${refs.map(() => "?").join(",")})`)
      .bind(source, ...refs)
      .all<{ source_ref: string }>();
    for (const r of results) existing.add(r.source_ref);
  }
  const { results: users } = await db.prepare("SELECT id, email, name FROM users").all<{ id: number; email: string; name: string }>();
  const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u.id]));
  const byName = new Map(users.map((u) => [u.name.toLowerCase(), u.id]));
  let props: { id: number; key: string }[] = [];
  if (body.link_properties) {
    const { results } = await db.prepare("SELECT id, title, address FROM properties").all<{ id: number; title: string; address: string | null }>();
    props = results.flatMap((p) => [
      { id: p.id, key: p.title.trim().toLowerCase() },
      ...(p.address ? [{ id: p.id, key: p.address.trim().toLowerCase() }] : []),
    ]);
  }
  const findProperty = (names: string[]) => {
    for (const n of names) {
      const hit = props.find((p) => p.key === n.trim().toLowerCase());
      if (hit) return hit.id;
    }
    return null;
  };

  const stmts: D1PreparedStatement[] = [];
  let created = 0, skipped = 0, duplicates = 0, linked = 0;
  for (const r of body.rows) {
    const title = str(r.title, 500);
    if (!title) { skipped++; continue; }
    const ref = str(r.source_ref, 200);
    if (ref && existing.has(ref)) { duplicates++; continue; }
    if (ref) existing.add(ref); // sama rivi kahdesti samassa erässä
    const status = ISSUE_STATUSES.includes(r.status as never) ? (r.status as string) : "todo";
    const p = Number(r.priority);
    const priority = Number.isInteger(p) && p >= 0 && p <= 4 ? p : 0;
    const labels = Array.isArray(r.labels) ? r.labels.map((l) => String(l).trim()).filter(Boolean).slice(0, 20) : [];
    const due = str(r.due_date, 10);
    const dueDate = due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null;
    const email = str(r.assignee_email, 200)?.toLowerCase();
    const name = str(r.assignee_name, 200)?.toLowerCase();
    const assignee = (email && byEmail.get(email)) || (name && byName.get(name)) || null;
    const project = str(r.project, 200);
    const propertyId = body.link_properties ? findProperty([...labels, ...(project ? [project] : [])]) : null;
    if (propertyId) linked++;
    const done = status === "done" || status === "canceled";
    stmts.push(
      db.prepare(
        `INSERT INTO issues (title, description, status, priority, assignee_id, property_id, labels, due_date,
           source, source_ref, created_by, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(title, str(r.description, 20000), status, priority, assignee, propertyId, JSON.stringify(labels), dueDate,
        source, ref, me.id, done ? nowIso() : null),
      db.prepare(
        "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'issue', last_insert_rowid(), 'imported', ?)",
      ).bind(me.id, JSON.stringify({ source: [null, source] })),
    );
    created++;
  }
  if (stmts.length) await db.batch(stmts);
  return c.json({ created, skipped, duplicates, linked });
});

interface ContactImportRow {
  name?: unknown;
  email?: unknown;
  phone?: unknown;
  kind?: unknown;
  notes?: unknown;
  marketing_ok?: unknown;
}

routes.post("/import/contacts", async (c) => {
  const me = c.get("user");
  if (!me.is_admin) return fail(c, 403, "Vain ylläpitäjä voi tuoda tietoja");
  const body = await c.req.json<{ source?: string; rows?: ContactImportRow[] }>().catch(() => null);
  if (!body || !Array.isArray(body.rows)) return fail(c, 400, "Rivit puuttuvat");
  if (body.rows.length > MAX_ROWS) return fail(c, 400, `Enintään ${MAX_ROWS} riviä kerralla`);
  const source = cleanSource(body.source, "sheets");
  const db = c.env.DB;

  const rows = body.rows.map((r) => ({
    name: str(r.name, 200),
    email: normalizeEmail(r.email),
    phone: normalizePhone(r.phone),
    kind: CONTACT_KINDS.includes(r.kind as never) ? (r.kind as string) : "ostaja",
    notes: str(r.notes, 5000),
    marketing_ok: r.marketing_ok === true || r.marketing_ok === 1 ? 1 : 0,
  }));
  const emails = [...new Set(rows.map((r) => r.email).filter((x): x is string => !!x))];
  const phones = [...new Set(rows.map((r) => r.phone).filter((x): x is string => !!x))];
  const seenEmail = new Set<string>();
  const seenPhone = new Set<string>();
  if (emails.length) {
    const { results } = await db.prepare(`SELECT email FROM contacts WHERE email IN (${emails.map(() => "?").join(",")})`)
      .bind(...emails).all<{ email: string }>();
    for (const r of results) seenEmail.add(r.email.toLowerCase());
  }
  if (phones.length) {
    const { results } = await db.prepare(`SELECT phone FROM contacts WHERE phone IN (${phones.map(() => "?").join(",")})`)
      .bind(...phones).all<{ phone: string }>();
    for (const r of results) seenPhone.add(r.phone);
  }

  const stmts: D1PreparedStatement[] = [];
  let created = 0, skipped = 0, duplicates = 0;
  for (const r of rows) {
    if (!r.name && !r.email && !r.phone) { skipped++; continue; }
    if ((r.email && seenEmail.has(r.email)) || (r.phone && seenPhone.has(r.phone))) { duplicates++; continue; }
    if (r.email) seenEmail.add(r.email);
    if (r.phone) seenPhone.add(r.phone);
    stmts.push(
      db.prepare(
        `INSERT INTO contacts (name, email, phone, kind, notes, marketing_ok, source, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(r.name, r.email, r.phone, r.kind, r.notes, r.marketing_ok, source, me.id),
      db.prepare(
        "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'contact', last_insert_rowid(), 'imported', ?)",
      ).bind(me.id, JSON.stringify({ source: [null, source] })),
    );
    created++;
  }
  if (stmts.length) await db.batch(stmts);
  return c.json({ created, skipped, duplicates });
});

// ---------------------------------------------------------------------------
// ActiveCampaign → CRM: yhteystietojen tuonti napista (vain ylläpitäjä).
// Selain kutsuu import-reittiä toistuvasti next_cursor-arvolla, kunnes done = true.
// ---------------------------------------------------------------------------

async function readState(db: D1Database, key: string) {
  return db.prepare("SELECT value, updated_at FROM integration_state WHERE key = ?").bind(key).first<{ value: string | null; updated_at: string }>();
}
async function writeState(db: D1Database, key: string, value: string) {
  await db.prepare(
    `INSERT INTO integration_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(key, value, nowIso()).run();
}

routes.get("/integrations/activecampaign/lists", async (c) => {
  const cfg = acConfig(c.env as never);
  const last = await readState(c.env.DB, "ac.import");
  const imported = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM contacts WHERE source = 'activecampaign'").first<{ n: number }>();
  const base = { configured: !!cfg, last_import: last?.value ? JSON.parse(last.value) : null, imported: imported?.n ?? 0 };
  if (!cfg) return c.json({ ...base, lists: [], total: null });
  try {
    const [lists, page] = await Promise.all([fetchAcLists(cfg), fetchAcTotal(cfg).catch(() => null)]);
    return c.json({ ...base, lists, total: page });
  } catch (e) {
    return c.json({ ...base, lists: [], total: null, error: (e as Error).message });
  }
});

routes.post("/integrations/activecampaign/import", async (c) => {
  const me = c.get("user");
  if (!me.is_admin) return fail(c, 403, "Vain ylläpitäjä voi tuoda tietoja");
  const cfg = acConfig(c.env as never);
  if (!cfg) return fail(c, 400, "ActiveCampaignin AC_API_URL ja AC_API_KEY puuttuvat Cloudflaresta");
  const body = await c.req.json<{ cursor?: string | null; list_id?: string | null; mode?: string; started_at?: string }>().catch(() => null);
  if (!body) return fail(c, 400, "Runkoa ei voitu lukea");
  const mode = body.mode === "changed" ? "changed" : "all";
  const listId = str(body.list_id, 20);
  const cursor = str(body.cursor, 20);
  const startedAt = str(body.started_at, 40) ?? nowIso();
  let updatedAfter: string | null = null;
  if (mode === "changed") {
    const last = await readState(c.env.DB, "ac.import");
    const prev = last?.value ? (JSON.parse(last.value) as { started_at?: string }) : null;
    if (!prev?.started_at) return fail(c, 400, "Tee ensin täysi tuonti");
    // Pieni varmuusmarginaali kellojen erojen varalle.
    updatedAfter = new Date(Date.parse(prev.started_at) - 10 * 60e3).toISOString();
  }
  let page;
  try {
    page = await fetchAcPage(cfg, { cursor, listId, updatedAfter });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
  const r = await applyAcPeople(c.env.DB, page.people, me.id, "ActiveCampaign-tuonti");
  const done = page.people.length < AC_IMPORT_PAGE || !page.lastId;
  if (done) {
    await writeState(c.env.DB, "ac.import", JSON.stringify({ started_at: startedAt, finished_at: nowIso(), by: me.name, mode, list_id: listId }));
  }
  return c.json({ ...r, processed: page.people.length, total: page.total, next_cursor: done ? null : page.lastId, done, started_at: startedAt });
});

// ---------------------------------------------------------------------------
// ActiveCampaignin webhook: POST /api/ingest/activecampaign?token=<INGEST_TOKEN>
// AC lähettää lomakemuotoisen rungon (type=unsubscribe&contact[email]=...).
// Ei Access-kirjautumista; suojattu INGEST_TOKEN-tunnisteella.
// ---------------------------------------------------------------------------

routes.post("/ingest/activecampaign", async (c) => {
  const expected = c.env.INGEST_TOKEN;
  const given = c.req.query("token") ?? "";
  if (!expected || !given || !safeEqual(given, expected)) return fail(c, 401, "Virheellinen integraatiotunniste");

  let fields: Record<string, unknown> = {};
  const ct = c.req.header("content-type") ?? "";
  try {
    if (ct.includes("application/json")) {
      const j = await c.req.json<Record<string, unknown>>();
      const contact = (j.contact ?? {}) as Record<string, unknown>;
      const campaign = (j.campaign ?? {}) as Record<string, unknown>;
      const link = (j.link ?? {}) as Record<string, unknown>;
      fields = { type: j.type, "contact[email]": contact.email, "campaign[id]": campaign.id, "campaign[name]": campaign.name,
        "link[url]": link.url, date_time: j.date_time };
    } else {
      fields = await c.req.parseBody();
    }
  } catch {
    return fail(c, 400, "Runkoa ei voitu lukea");
  }
  const type = String(fields.type ?? "");
  const email = normalizeEmail(fields["contact[email]"] ?? fields.email);
  // Uutiskirjeen avaukset ja linkkiklikit henkilön kortille ja lämpöpisteisiin (worker/mdata/email.ts)
  if (type === "open" || type === "click") return c.json(await recordEmailEvent(c.env.DB, type, fields));
  // Uusi tilaaja, muuttuneet tiedot tai tunnisteet: päivitetään henkilö CRM:ään (worker/integrations/acImport.ts)
  if (AC_CONTACT_EVENTS.has(type)) return c.json(await acWebhookContact(c.env as never, type, fields));
  if (type !== "unsubscribe") return c.json({ ok: true, ignored: type || "tuntematon" });
  if (!email) return c.json({ ok: true, matched: 0 });

  const db = c.env.DB;
  const { results } = await db.prepare("SELECT id FROM contacts WHERE email = ? AND marketing_ok = 1").bind(email).all<{ id: number }>();
  if (results.length) {
    const t = nowIso();
    await db.batch(
      results.flatMap((r) => [
        db.prepare("UPDATE contacts SET marketing_ok = 0, updated_at = ? WHERE id = ?").bind(t, r.id),
        db.prepare(
          "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'contact', ?, 'updated', ?)",
        ).bind(r.id, JSON.stringify({ marketing_ok: [1, 0], lahde: [null, "ActiveCampaign: peruutti tilauksen"] })),
      ]),
    );
  }
  return c.json({ ok: true, matched: results.length });
});

export default routes;
