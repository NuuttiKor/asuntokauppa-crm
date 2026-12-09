// Feikki- ja bottiosoitteiden esto CRM:n vastaanotossa + tarkistusnäkymä.
//
// Sivusto → POST /api/ingest/lead: screenIngestLead() ajetaan ennen kuin henkilöä tai liidiä luodaan.
//   Estetään (ei liidiä, ei ActiveCampaignia), jos osoite on virheellinen, kertakäyttöpalvelusta,
//   verkkotunnusta ei ole tai se ei vastaanota postia, tai osoite on aiemmin merkitty roskapostiksi.
//   Jos lähetyksessä on myös toimiva puhelinnumero, liidi päästetään läpi (oikea ihminen voi jättää
//   huonon osoitteen), ja se näkyy tarkistettavana. Sivusto saa vastauksen 200 { blocked: true },
//   jotta WordPress ei jää yrittämään uudelleen.
//
// CRM (kirjautunut) → /api/email-quality/*:
//   GET  /check?email=          yhden osoitteen arvio (liidin varoituslaatikko)
//   GET  /review                epäilyttävät avoimet liidit + estetyt lähetykset + henkilöt, joiden osoite on huono
//   POST /leads/:id/spam        merkitse roskapostiksi: liidi Menetetty (syy Roskaposti), osoite estolistalle
//   POST /leads/:id/ok          osoite on kunnossa: ei enää varoitusta eikä estoa
//   POST /blocked/:id/restore   väärin estetty lähetys liidiksi
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../../shared/constants";
import type { IngestLead } from "../../shared/leads";
import { checkEmailLocal, type EmailCheck } from "./check";
import { DOMAIN_STATUS_REASON, domainStatus, type DomainStatus } from "./dns";
import { onContactTags, onLeadStageChanged, type HookEnv } from "../integrations/hooks";

type Env = { DB: D1Database; INGEST_TOKEN?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

export const SPAM_REASON = "Roskaposti (feikkiosoite)";

const nowIso = () => new Date().toISOString();
const clip = (v: unknown, n: number) => (v == null || v === "" ? null : String(v).trim().slice(0, n) || null);
const validPhone = (v: unknown) => typeof v === "string" && v.replace(/\D/g, "").length >= 7;

class QError extends Error {
  constructor(public status: 400 | 403 | 404 | 409, message: string) { super(message); }
}

function background(c: C, task: () => Promise<void>) {
  const p = task().catch((e) => console.error("Taustatehtävä epäonnistui", e));
  try { c.executionCtx.waitUntil(p); } catch { /* ei suoritusympäristöä */ }
}

/** Osoitteen kokonaisarvio: paikallinen tarkistus + DNS + käyttäjän aiempi ratkaisu. */
export async function assessEmail(db: D1Database, email: string, opts: { dns?: boolean; timeoutMs?: number } = {}):
  Promise<EmailCheck & { override: "ok" | "roskaposti" | null; domain_status: DomainStatus | null }> {
  const base = checkEmailLocal(email);
  const ov = base.email
    ? await db.prepare("SELECT verdict FROM email_overrides WHERE email = ?").bind(base.email).first<{ verdict: "ok" | "roskaposti" }>()
    : null;
  const override = ov?.verdict ?? null;
  let status: DomainStatus | null = null;
  const res = { ...base, reasons: [...base.reasons] };
  if (base.verdict !== "esto" && opts.dns !== false) {
    status = await domainStatus(db, base.domain, opts.timeoutMs);
    if (status !== "ok" && status !== "unknown") {
      res.verdict = "esto";
      res.reasons.unshift(DOMAIN_STATUS_REASON[status]);
    }
  }
  if (override === "roskaposti") {
    res.verdict = "esto";
    if (!res.reasons.length) res.reasons.push("Merkitty aiemmin roskapostiksi");
  } else if (override === "ok") {
    res.verdict = "ok";
  }
  return { ...res, override, domain_status: status };
}

/**
 * Ajetaan /api/ingest/lead -reitin alussa. Palauttaa vastauksen, jos lähetys estettiin, muuten null.
 * Ei koskaan kaada vastaanottoa: tarkistuksen virhe päästää lähetyksen läpi.
 */
export async function screenIngestLead(db: D1Database, b: IngestLead): Promise<{ ok: true; blocked: true; reasons: string[] } | null> {
  try {
    if (typeof b?.email !== "string" || !b.email.trim()) return null;
    const a = await assessEmail(db, b.email, { timeoutMs: 1500 });
    if (a.verdict !== "esto") return null;
    if (validPhone(b.phone) && a.override !== "roskaposti") return null; // puhelinnumero → ihminen tavoitettavissa
    await db.prepare(
      `INSERT INTO blocked_submissions (email, name, phone, form, page_url, reasons, payload) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(clip(b.email, 254), clip(b.name, 120), clip(b.phone, 40), clip(b.form, 100), clip(b.page_url, 1000),
      JSON.stringify(a.reasons), JSON.stringify(b).slice(0, 60_000)).run();
    return { ok: true, blocked: true, reasons: a.reasons };
  } catch (e) {
    console.error("Sähköpostin tarkistus epäonnistui, lähetys päästetään läpi", e);
    return null;
  }
}

export const emailQuality = new Hono<{ Bindings: Env; Variables: Vars }>();

emailQuality.onError((err, c) => {
  if (err instanceof QError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

const idParam = (c: C) => {
  const n = Number(c.req.param("id"));
  if (!Number.isInteger(n) || n <= 0) throw new QError(400, "Virheellinen tunniste");
  return n;
};

emailQuality.get("/check", async (c) => {
  const email = c.req.query("email") ?? "";
  if (!email) throw new QError(400, "Sähköposti puuttuu");
  return c.json(await assessEmail(c.env.DB, email, { timeoutMs: 2000 }));
});

type ReviewLead = {
  id: number; title: string | null; stage: string; source: string; created_at: string;
  contact_id: number | null; contact_name: string | null; contact_email: string; contact_phone: string | null;
  verdict: "epailyttava" | "esto"; reasons: string[]; suggestion?: string;
};

emailQuality.get("/review", async (c) => {
  const db = c.env.DB;
  // Avoimet liidit, joilla on sähköposti ja joita ei ole jo ratkaistu.
  const { results: leads } = await db.prepare(
    `SELECT l.id, l.title, l.stage, l.source, l.created_at, l.contact_id,
            ct.name AS contact_name, ct.email AS contact_email, ct.phone AS contact_phone
     FROM leads l JOIN contacts ct ON ct.id = l.contact_id
     WHERE l.stage NOT IN ('kauppa','menetetty') AND ct.email IS NOT NULL AND ct.email <> ''
       AND NOT EXISTS (SELECT 1 FROM email_overrides o WHERE o.email = LOWER(ct.email))
     ORDER BY l.created_at DESC LIMIT 1000`,
  ).all<Omit<ReviewLead, "verdict" | "reasons" | "suggestion">>();

  // DNS kysytään enintään 40 uudelle verkkotunnukselle kerralla (loput seuraavalla avauksella).
  const local = leads.map((l) => ({ l, chk: checkEmailLocal(l.contact_email) }));
  const domains = [...new Set(local.filter((x) => x.chk.verdict !== "esto").map((x) => x.chk.domain))];
  const status = new Map<string, DomainStatus>();
  const { results: cached } = await db.prepare(
    "SELECT domain, status FROM email_domains WHERE domain IN (SELECT value FROM json_each(?)) AND checked_at >= ?",
  ).bind(JSON.stringify(domains), new Date(Date.now() - 7 * 86_400_000).toISOString()).all<{ domain: string; status: DomainStatus }>();
  for (const r of cached) status.set(r.domain, r.status);
  const missing = domains.filter((d) => !status.has(d)).slice(0, 40);
  const looked = await Promise.all(missing.map(async (d) => [d, await domainStatus(db, d, 2000)] as const));
  for (const [d, s] of looked) status.set(d, s);

  const items: ReviewLead[] = [];
  for (const { l, chk } of local) {
    let verdict = chk.verdict;
    const reasons = [...chk.reasons];
    const s = status.get(chk.domain);
    if (verdict !== "esto" && s && s !== "ok" && s !== "unknown") { verdict = "esto"; reasons.unshift(DOMAIN_STATUS_REASON[s]); }
    if (verdict === "ok") continue;
    items.push({ ...l, verdict, reasons, ...(chk.suggestion ? { suggestion: chk.suggestion } : {}) });
  }
  items.sort((a, b) => (a.verdict === b.verdict ? b.created_at.localeCompare(a.created_at) : a.verdict === "esto" ? -1 : 1));

  const { results: blocked } = await db.prepare(
    `SELECT id, email, name, phone, form, page_url, reasons, created_at, restored_lead_id, restored_at, restored_by
     FROM blocked_submissions ORDER BY created_at DESC LIMIT 200`,
  ).all<Record<string, unknown> & { reasons: string }>();
  const blockedCount = await db.prepare("SELECT COUNT(*) AS n, SUM(created_at >= ?) AS week FROM blocked_submissions")
    .bind(new Date(Date.now() - 7 * 86_400_000).toISOString()).first<{ n: number; week: number | null }>();

  // Henkilöt (esim. ActiveCampaignista tuodut), joiden osoite on virheellinen tai kertakäyttöinen. Vain paikallinen tarkistus.
  const { results: contacts } = await db.prepare(
    `SELECT id, name, email FROM contacts WHERE email IS NOT NULL AND email <> ''
       AND NOT EXISTS (SELECT 1 FROM email_overrides o WHERE o.email = LOWER(contacts.email) AND o.verdict = 'ok')`,
  ).all<{ id: number; name: string | null; email: string }>();
  const badContacts = contacts
    .map((ct) => ({ ...ct, chk: checkEmailLocal(ct.email) }))
    .filter((x) => x.chk.verdict === "esto")
    .map((x) => ({ id: x.id, name: x.name, email: x.email, reasons: x.chk.reasons }));

  return c.json({
    leads: items,
    dns_pending: domains.length - status.size,
    blocked: blocked.map((b) => ({ ...b, reasons: JSON.parse(b.reasons) as string[] })),
    blocked_total: blockedCount?.n ?? 0,
    blocked_week: blockedCount?.week ?? 0,
    contacts: badContacts.slice(0, 200),
    contacts_total: badContacts.length,
  });
});

/** Kevyt laskuri Liidit-sivun ilmoitukselle: epäilyttävät avoimet liidit (vain paikallinen tarkistus + välimuistin DNS). */
emailQuality.get("/count", async (c) => {
  const db = c.env.DB;
  const { results } = await db.prepare(
    `SELECT ct.email, d.status FROM leads l JOIN contacts ct ON ct.id = l.contact_id
     LEFT JOIN email_domains d ON d.domain = LOWER(SUBSTR(ct.email, INSTR(ct.email, '@') + 1))
     WHERE l.stage NOT IN ('kauppa','menetetty') AND ct.email IS NOT NULL AND ct.email <> ''
       AND NOT EXISTS (SELECT 1 FROM email_overrides o WHERE o.email = LOWER(ct.email))`,
  ).all<{ email: string; status: DomainStatus | null }>();
  const n = results.filter((r) => checkEmailLocal(r.email).verdict !== "ok" || (r.status && r.status !== "ok")).length;
  return c.json({ suspicious: n });
});

async function setOverride(db: D1Database, email: string, verdict: "ok" | "roskaposti", userId: number) {
  await db.prepare(
    `INSERT INTO email_overrides (email, verdict, decided_by, decided_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET verdict = excluded.verdict, decided_by = excluded.decided_by, decided_at = excluded.decided_at`,
  ).bind(email.trim().toLowerCase(), verdict, userId, nowIso()).run();
}

async function leadWithEmail(db: D1Database, id: number) {
  const row = await db.prepare(
    "SELECT l.id, l.stage, l.lost_reason, l.contact_id, ct.email FROM leads l LEFT JOIN contacts ct ON ct.id = l.contact_id WHERE l.id = ?",
  ).bind(id).first<{ id: number; stage: string; lost_reason: string | null; contact_id: number | null; email: string | null }>();
  if (!row) throw new QError(404, "Liidiä ei löytynyt");
  return row;
}

async function log(db: D1Database, userId: number, entityType: string, entityId: number, action: string, changes: Record<string, [unknown, unknown]>) {
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, ?, ?)")
    .bind(userId, entityType, entityId, action, JSON.stringify(changes)).run();
}

emailQuality.post("/leads/:id/spam", async (c) => {
  const db = c.env.DB;
  const me = c.get("user").id;
  const lead = await leadWithEmail(db, idParam(c));
  const ts = nowIso();
  if (lead.stage !== "menetetty" || lead.lost_reason !== SPAM_REASON) {
    await db.prepare("UPDATE leads SET stage = 'menetetty', lost_reason = ?, closed_at = ?, updated_at = ? WHERE id = ?")
      .bind(SPAM_REASON, ts, ts, lead.id).run();
    await log(db, me, "lead", lead.id, "updated", { stage: [lead.stage, "menetetty"], lost_reason: [lead.lost_reason, SPAM_REASON] });
    if (lead.stage !== "menetetty") background(c, () => onLeadStageChanged(c.env as unknown as HookEnv, lead.id, lead.stage, "menetetty"));
  }
  if (lead.email) await setOverride(db, lead.email, "roskaposti", me);
  if (lead.contact_id) {
    // Ei markkinointia roskaosoitteeseen; ActiveCampaigniin tunniste, jolla osoitteen voi poistaa listalta.
    await db.prepare("UPDATE contacts SET marketing_ok = 0, updated_at = ? WHERE id = ? AND marketing_ok <> 0").bind(ts, lead.contact_id).run();
    const cid = lead.contact_id;
    background(c, () => onContactTags(c.env as unknown as HookEnv, cid, ["crm-roskaposti"]));
  }
  return c.json({ ok: true });
});

emailQuality.post("/leads/:id/ok", async (c) => {
  const lead = await leadWithEmail(c.env.DB, idParam(c));
  if (!lead.email) throw new QError(400, "Liidillä ei ole sähköpostia");
  await setOverride(c.env.DB, lead.email, "ok", c.get("user").id);
  await log(c.env.DB, c.get("user").id, "lead", lead.id, "updated", { kuvaus: [null, "merkitsi sähköpostiosoitteen kunnossa olevaksi"] });
  return c.json({ ok: true });
});

// Väärin estetty lähetys liidiksi: osoite merkitään kunnossa olevaksi ja lähetys ajetaan uudelleen
// samaa vastaanottoreittiä pitkin, jolloin henkilö, kävijähistoria ja ActiveCampaign hoituvat kuten ennenkin.
emailQuality.post("/blocked/:id/restore", async (c) => {
  const db = c.env.DB;
  const me = c.get("user").id;
  const row = await db.prepare("SELECT * FROM blocked_submissions WHERE id = ?").bind(idParam(c))
    .first<{ id: number; email: string | null; payload: string; restored_lead_id: number | null }>();
  if (!row) throw new QError(404, "Lähetystä ei löytynyt");
  if (row.restored_lead_id) throw new QError(409, "Lähetys on jo palautettu liidiksi");
  if (!c.env.INGEST_TOKEN) throw new QError(400, "INGEST_TOKEN puuttuu Workerin asetuksista");
  if (row.email) await setOverride(db, row.email, "ok", me);
  const { leadRoutes } = await import("../leads");
  const res = await leadRoutes.request("/ingest/lead", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${c.env.INGEST_TOKEN}` },
    body: row.payload,
  }, c.env, c.executionCtx);
  const data = (await res.json().catch(() => ({}))) as { lead_id?: number; error?: string };
  if (!res.ok || !data.lead_id) throw new QError(400, data.error ?? "Liidin luonti epäonnistui");
  await db.prepare("UPDATE blocked_submissions SET restored_lead_id = ?, restored_by = ?, restored_at = ? WHERE id = ?")
    .bind(data.lead_id, me, nowIso(), row.id).run();
  await log(db, me, "lead", data.lead_id, "updated", { kuvaus: [null, "palautti estetyn lähetyksen liidiksi"] });
  return c.json({ ok: true, lead_id: data.lead_id });
});
