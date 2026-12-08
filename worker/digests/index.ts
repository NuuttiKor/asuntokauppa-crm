// Sähköpostikoosteet: tiimin aamukooste ja myyjän viikkoraportti (polku /api/digests).
//
// Ajastus ilman cron-triggeriä (cron kaatoi aiemmin Cloudflaren julkaisun, älä lisää sitä wrangler.jsonc:hen):
// jokainen Workerille tuleva pyyntö (myös sivuston 10 minuutin kohdesynkka ja kävijätapahtumat) tarkistaa
// enintään 4 minuutin välein, onko jokin kooste erääntynyt, ja lähettää sen taustalla (waitUntil).
// digest_log-taulun yksilöivä indeksi varaa jokaisen koosteen kerran, joten rinnakkaiset pyynnöt eivät lähetä tuplia.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../../shared/constants";
import {
  DEFAULT_DIGEST_SETTINGS, isEmail,
  type DigestLogRow, type DigestOverview, type DigestPreview, type DigestSettings, type PropertyDigest, type SellerRecipient,
} from "../../shared/digests";
import { WEEKDAY_LABELS } from "../../shared/digests";
import { buildMorning, buildSeller, helsinki, isoWeek, CRM_URL_DEFAULT } from "./content";
import { mailStatus, sendMail, type MailEnv } from "./mail";

export type DigestEnv = MailEnv & { CRM_URL?: string };
type Vars = { user: User };
type C = Context<{ Bindings: DigestEnv; Variables: Vars }>;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const fail = (status: number, msg: string): never => { throw new HttpError(status, msg); };
const canManage = (u: User) => !!u.is_admin || u.role === "johto";
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Asetukset
// ---------------------------------------------------------------------------

export async function loadSettings(db: D1Database): Promise<DigestSettings> {
  const row = await db.prepare("SELECT value FROM integration_state WHERE key = 'digest.settings'").first<{ value: string | null }>();
  let saved: Partial<DigestSettings> = {};
  try { saved = row?.value ? JSON.parse(row.value) : {}; } catch { /* oletukset */ }
  return { ...DEFAULT_DIGEST_SETTINGS, ...saved };
}

async function saveSettings(db: D1Database, s: DigestSettings) {
  await db.prepare(
    `INSERT INTO integration_state (key, value, updated_at) VALUES ('digest.settings', ?1, ?2)
     ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2`,
  ).bind(JSON.stringify(s), nowIso()).run();
}

async function log(db: D1Database, userId: number | null, entityType: string, entityId: number, kuvaus: string) {
  await db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(userId, entityType, entityId, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

const crmUrl = (env: DigestEnv, origin?: string | null) =>
  (env.CRM_URL?.trim() || (origin && /^https:\/\//.test(origin) ? origin : "") || CRM_URL_DEFAULT).replace(/\/+$/, "");

// ---------------------------------------------------------------------------
// Lähetys
// ---------------------------------------------------------------------------

type ClaimInput = { kind: "aamu" | "myyja"; period: string | null; target: string; userId?: number | null; propertyId?: number | null; sentBy: number | null };

/** Varaa lokirivin. Automaattisella lähetyksellä (period) palauttaa null, jos sama kooste on jo varattu. */
async function claim(db: D1Database, c: ClaimInput): Promise<number | null> {
  const row = await db.prepare(
    `INSERT OR IGNORE INTO digest_log (kind, period, target, user_id, property_id, status, sent_by) VALUES (?, ?, ?, ?, ?, 'kesken', ?) RETURNING id`,
  ).bind(c.kind, c.period, c.target, c.userId ?? null, c.propertyId ?? null, c.sentBy).first<{ id: number }>();
  return row?.id ?? null;
}

async function finish(db: D1Database, id: number, status: "lahetetty" | "virhe" | "ohitettu", fields: { subject?: string; recipients?: string[]; error?: string | null }) {
  await db.prepare("UPDATE digest_log SET status = ?, subject = COALESCE(?, subject), recipients = COALESCE(?, recipients), error = ? WHERE id = ?")
    .bind(status, fields.subject ?? null, fields.recipients ? JSON.stringify(fields.recipients) : null, fields.error ?? null, id).run();
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Aamukooste yhdelle käyttäjälle. Palauttaa lokirivin tilan. */
export async function sendMorning(env: DigestEnv, settings: DigestSettings, user: User, opts: { sentBy: number | null; period: string | null; origin?: string | null }) {
  const id = await claim(env.DB, { kind: "aamu", period: opts.period, target: `user:${user.id}`, userId: user.id, sentBy: opts.sentBy });
  if (id == null) return null;
  try {
    const mail = await buildMorning(env.DB, user, crmUrl(env, opts.origin));
    if (mail.empty && opts.period) {
      await finish(env.DB, id, "ohitettu", { subject: mail.subject, recipients: [user.email], error: "Ei sisältöä tälle päivälle" });
      return "ohitettu";
    }
    await sendMail(env, settings.sender, { fromName: "Asuntokauppa.com CRM", to: [user.email], subject: mail.subject, html: mail.html, text: mail.text });
    await finish(env.DB, id, "lahetetty", { subject: mail.subject, recipients: [user.email] });
    return "lahetetty";
  } catch (e) {
    await finish(env.DB, id, "virhe", { recipients: [user.email], error: errText(e) });
    if (!opts.period) throw e;
    return "virhe";
  }
}

type PropertyDigestRow = { property_id: number; enabled: number; recipients: string; message: string | null; message_at: string | null; cc_owner: number; updated_by: number | null; updated_at: string | null };

const parseRecipients = (raw: string | null | undefined): SellerRecipient[] => {
  try {
    const arr = JSON.parse(raw ?? "[]");
    return Array.isArray(arr) ? arr.filter((r) => r && typeof r.email === "string" && isEmail(r.email)) : [];
  } catch {
    return [];
  }
};

/** Myyjän viikkoraportti. test = lähetä vain pyytäjälle itselleen esikatseluksi. */
export async function sendSeller(env: DigestEnv, settings: DigestSettings, propertyId: number, opts: { sentBy: User | null; period: string | null; test?: boolean; origin?: string | null }) {
  const cfg = await env.DB.prepare("SELECT * FROM digest_property WHERE property_id = ?").bind(propertyId).first<PropertyDigestRow>();
  const recipients = parseRecipients(cfg?.recipients).map((r) => r.email);
  const to = opts.test && opts.sentBy ? [opts.sentBy.email] : recipients;
  if (!to.length) fail(400, "Lisää ensin myyjän sähköpostiosoite.");
  const id = await claim(env.DB, { kind: "myyja", period: opts.test ? null : opts.period, target: `property:${propertyId}`, propertyId, sentBy: opts.sentBy?.id ?? null });
  if (id == null) return null;
  try {
    const mail = await buildSeller(env.DB, propertyId, cfg?.message ?? null);
    const cc = !opts.test && cfg?.cc_owner !== 0 && mail.owner.email ? [mail.owner.email] : [];
    const subject = opts.test ? `[Esikatselu] ${mail.subject}` : mail.subject;
    await sendMail(env, settings.sender, {
      from: mail.owner.email, fromName: mail.owner.name ? `${mail.owner.name}, Asuntokauppa.com` : "Asuntokauppa.com",
      to, cc, replyTo: mail.owner.email, subject, html: mail.html, text: mail.text,
    });
    await finish(env.DB, id, "lahetetty", { subject, recipients: [...to, ...cc] });
    if (!opts.test) {
      await log(env.DB, opts.sentBy?.id ?? null, "property", propertyId,
        opts.sentBy ? `lähetti myyjälle viikkoraportin (${to.join(", ")})` : `Myyjän viikkoraportti lähetettiin automaattisesti (${to.join(", ")})`);
      // Markkinoinnin tarkistuslistan kohta kuitataan tehdyksi, jos se on vielä auki.
      await env.DB.prepare(
        `UPDATE marketing_checklist SET done = 1, done_by = ?, done_at = ? WHERE property_id = ? AND done = 0 AND label = 'Viikkoraportti myyjälle lähetetty'`,
      ).bind(opts.sentBy?.id ?? null, nowIso(), propertyId).run();
    }
    return "lahetetty";
  } catch (e) {
    await finish(env.DB, id, "virhe", { recipients: to, error: errText(e) });
    if (!opts.period || opts.test) throw e;
    return "virhe";
  }
}

// ---------------------------------------------------------------------------
// Ajastus
// ---------------------------------------------------------------------------

const CHECK_EVERY_MS = 4 * 60 * 1000;
const PER_RUN = 8;
let nextCheck = 0;

/** Kutsutaan jokaisen pyynnön alussa. Ei hidasta pyyntöä: varsinainen työ tehdään taustalla. */
export function maybeRunDigests(env: DigestEnv, ctx: { waitUntil(p: Promise<unknown>): void }, origin?: string | null) {
  const t = Date.now();
  if (t < nextCheck) return;
  nextCheck = t + CHECK_EVERY_MS;
  ctx.waitUntil(runDueDigests(env, new Date(), origin).catch((e) => console.error("Koosteiden ajastus epäonnistui", e)));
}

export async function runDueDigests(env: DigestEnv, now = new Date(), origin?: string | null) {
  const settings = await loadSettings(env.DB);
  if (!settings.auto || !mailStatus(env, settings.sender).ready) return;
  const h = helsinki(now);
  let budget = PER_RUN;

  // Aamukooste: arkipäivisin (tai joka päivä) asetetusta tunnista viiden tunnin ajan.
  if (h.hour >= settings.morning_hour && h.hour < settings.morning_hour + 5 && (settings.morning_weekend || h.weekday <= 5)) {
    const { results: users } = await env.DB.prepare(
      `SELECT u.* FROM users u LEFT JOIN digest_user d ON d.user_id = u.id
       WHERE u.active = 1 AND COALESCE(d.morning, 1) = 1
         AND NOT EXISTS (SELECT 1 FROM digest_log l WHERE l.kind = 'aamu' AND l.period = ? AND l.target = 'user:' || u.id)`,
    ).bind(h.date).all<User>();
    for (const u of users) {
      if (budget <= 0) break;
      if ((await sendMorning(env, settings, u, { sentBy: null, period: h.date, origin })) != null) budget--;
    }
  }

  // Myyjän viikkoraportti: valittuna viikonpäivänä asetetusta tunnista klo 20 asti.
  if (h.weekday === settings.seller_weekday && h.hour >= settings.seller_hour && h.hour < 20) {
    const week = isoWeek(h.date);
    const { results: props } = await env.DB.prepare(
      `SELECT d.property_id FROM digest_property d JOIN properties p ON p.id = d.property_id
       WHERE d.enabled = 1 AND p.status IN ('markkinoinnissa','varattu') AND d.recipients <> '[]'
         AND NOT EXISTS (SELECT 1 FROM digest_log l WHERE l.kind = 'myyja' AND l.period = ? AND l.target = 'property:' || d.property_id)`,
    ).bind(week).all<{ property_id: number }>();
    for (const p of props) {
      if (budget <= 0) break;
      try {
        if ((await sendSeller(env, settings, p.property_id, { sentBy: null, period: week, origin })) != null) budget--;
      } catch (e) {
        console.error("Myyjäraportin lähetys epäonnistui", p.property_id, e);
      }
    }
  }
}

/** Selkokielinen arvio seuraavasta myyjäraportin lähetyksestä. */
function nextSellerSend(s: DigestSettings): string {
  return `${WEEKDAY_LABELS[s.seller_weekday]} klo ${s.seller_hour}`;
}

// ---------------------------------------------------------------------------
// Rajapinta
// ---------------------------------------------------------------------------

export const digests = new Hono<{ Bindings: DigestEnv; Variables: Vars }>();

digests.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: err instanceof Error ? err.message : "Koosteen käsittely epäonnistui" }, 500);
});

const origin = (c: C) => new URL(c.req.url).origin;

function parseLog(r: Record<string, unknown>): DigestLogRow {
  let rec: string[] = [];
  try { rec = r.recipients ? JSON.parse(String(r.recipients)) : []; } catch { /* tyhjä */ }
  return { ...(r as unknown as DigestLogRow), recipients: rec };
}

digests.get("/", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const settings = await loadSettings(db);
  const [users, props, logRows, mine] = await Promise.all([
    db.prepare(`SELECT u.id, u.name, u.email, u.active, COALESCE(d.morning, 1) AS morning FROM users u LEFT JOIN digest_user d ON d.user_id = u.id ORDER BY u.active DESC, u.name`)
      .all<{ id: number; name: string; email: string; active: number; morning: number }>(),
    db.prepare(`SELECT d.property_id, p.title, p.status, p.owner_id, d.enabled, d.recipients FROM digest_property d JOIN properties p ON p.id = d.property_id ORDER BY d.enabled DESC, p.title`)
      .all<{ property_id: number; title: string; status: string; owner_id: number | null; enabled: number; recipients: string }>(),
    db.prepare(`SELECT l.*, p.title AS property_title, u.name AS user_name FROM digest_log l
                LEFT JOIN properties p ON p.id = l.property_id LEFT JOIN users u ON u.id = l.user_id
                ${canManage(me) ? "" : "WHERE l.user_id = ?1 OR l.sent_by = ?1 OR l.property_id IS NOT NULL"}
                ORDER BY l.id DESC LIMIT 60`).bind(...(canManage(me) ? [] : [me.id])).all<Record<string, unknown>>(),
    db.prepare("SELECT morning FROM digest_user WHERE user_id = ?").bind(me.id).first<{ morning: number }>(),
  ]);
  const out: DigestOverview = {
    settings,
    mail: mailStatus(c.env, settings.sender),
    can_manage: canManage(me),
    me: { morning: (mine?.morning ?? 1) === 1 },
    users: users.results.map((u) => ({ ...u, morning: u.morning === 1 })),
    properties: props.results.map((p) => ({ ...p, enabled: p.enabled === 1, recipients: parseRecipients(p.recipients).length })),
    log: logRows.results.map(parseLog),
  };
  return c.json(out);
});

digests.patch("/settings", async (c) => {
  const me = c.get("user");
  if (!canManage(me)) fail(403, "Vain johto tai ylläpitäjä voi muuttaa koosteiden asetuksia");
  const body = await c.req.json<Partial<DigestSettings>>();
  const cur = await loadSettings(c.env.DB);
  const hour = (v: unknown, d: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 22 ? (v as number) : d);
  const sender = body.sender === undefined ? cur.sender : body.sender ? String(body.sender).trim().toLowerCase() : null;
  if (sender && !isEmail(sender)) fail(400, "Lähettäjän osoite ei ole kelvollinen");
  const next: DigestSettings = {
    auto: body.auto === undefined ? cur.auto : !!body.auto,
    sender,
    morning_hour: hour(body.morning_hour, cur.morning_hour),
    morning_weekend: body.morning_weekend === undefined ? cur.morning_weekend : !!body.morning_weekend,
    seller_weekday: Number.isInteger(body.seller_weekday) && body.seller_weekday! >= 1 && body.seller_weekday! <= 7 ? body.seller_weekday! : cur.seller_weekday,
    seller_hour: hour(body.seller_hour, cur.seller_hour),
  };
  await saveSettings(c.env.DB, next);
  const what: string[] = [];
  if (next.auto !== cur.auto) what.push(next.auto ? "kytki automaattiset koosteet päälle" : "kytki automaattiset koosteet pois");
  if (next.sender !== cur.sender) what.push(`vaihtoi koosteiden lähettäjäksi ${next.sender ?? "ei valittu"}`);
  if (next.morning_hour !== cur.morning_hour || next.morning_weekend !== cur.morning_weekend) what.push(`ajastti aamukoosteen klo ${next.morning_hour}${next.morning_weekend ? " joka päivä" : " arkisin"}`);
  if (next.seller_weekday !== cur.seller_weekday || next.seller_hour !== cur.seller_hour) what.push(`ajastti myyjäraportit ${nextSellerSend(next)}`);
  if (what.length) await log(c.env.DB, me.id, "user", me.id, what.join(", "));
  return c.json(next);
});

// Oma aamukoosteen tilaus; johto voi muuttaa muidenkin
digests.patch("/users/:id", async (c) => {
  const me = c.get("user");
  const id = Number(c.req.param("id"));
  if (id !== me.id && !canManage(me)) fail(403, "Voit muuttaa vain omaa tilaustasi");
  const { morning } = await c.req.json<{ morning: boolean }>();
  await c.env.DB.prepare(
    `INSERT INTO digest_user (user_id, morning, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET morning = ?2, updated_at = ?3`,
  ).bind(id, morning ? 1 : 0, nowIso()).run();
  await log(c.env.DB, me.id, "user", id, morning ? "tilasi aamukoosteen" : "perui aamukoosteen");
  return c.json({ ok: true });
});

digests.get("/morning/preview", async (c) => {
  const me = c.get("user");
  const uid = Number(c.req.query("user_id") ?? me.id);
  if (uid !== me.id && !canManage(me)) fail(403, "Voit katsoa vain oman koosteesi");
  const user = uid === me.id ? me : await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(uid).first<User>();
  if (!user) fail(404, "Käyttäjää ei löytynyt");
  const mail = await buildMorning(c.env.DB, user!, crmUrl(c.env, origin(c)));
  const out: DigestPreview = { subject: mail.subject, html: mail.html, to: [user!.email], empty: mail.empty };
  return c.json(out);
});

// Lähetä oma aamukooste heti (testi)
digests.post("/morning/send", async (c) => {
  const me = c.get("user");
  const settings = await loadSettings(c.env.DB);
  const status = await sendMorning(c.env, settings, me, { sentBy: me.id, period: null, origin: origin(c) });
  return c.json({ ok: true, status, to: me.email });
});

// ---------------------------------------------------------------------------
// Kohteen myyjäraportti
// ---------------------------------------------------------------------------

async function propertyDigest(c: C, id: number): Promise<PropertyDigest> {
  const db = c.env.DB;
  const exists = await db.prepare("SELECT id FROM properties WHERE id = ?").bind(id).first();
  if (!exists) fail(404, "Kohdetta ei löytynyt");
  const settings = await loadSettings(db);
  const [cfg, last, sellers] = await Promise.all([
    db.prepare("SELECT * FROM digest_property WHERE property_id = ?").bind(id).first<PropertyDigestRow>(),
    db.prepare("SELECT * FROM digest_log WHERE kind = 'myyja' AND property_id = ? ORDER BY id DESC LIMIT 1").bind(id).first<Record<string, unknown>>(),
    // Ehdotukset: myyjiksi merkityt henkilöt, jotka liittyvät kohteeseen liidin, tarjouksen tai kaupan kautta, tai kaikki myyjät
    db.prepare(
      `SELECT id, name, email FROM contacts WHERE kind = 'myyja' AND email IS NOT NULL AND email <> ''
       ORDER BY (id IN (SELECT contact_id FROM leads WHERE property_id = ?1)) DESC, updated_at DESC LIMIT 30`,
    ).bind(id).all<{ id: number; name: string | null; email: string }>(),
  ]);
  return {
    property_id: id,
    enabled: cfg?.enabled === 1,
    recipients: parseRecipients(cfg?.recipients),
    message: cfg?.message ?? null,
    message_at: cfg?.message_at ?? null,
    cc_owner: (cfg?.cc_owner ?? 1) === 1,
    updated_by: cfg?.updated_by ?? null,
    updated_at: cfg?.updated_at ?? null,
    last: last ? parseLog(last) : null,
    next_send: nextSellerSend(settings),
    mail_ready: mailStatus(c.env, settings.sender).ready,
    auto: settings.auto,
    sellers: sellers.results,
  };
}

const pid = (c: C) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) fail(400, "Virheellinen kohde");
  return id;
};

digests.get("/property/:id", async (c) => c.json(await propertyDigest(c, pid(c))));

digests.patch("/property/:id", async (c) => {
  const id = pid(c);
  const me = c.get("user");
  const db = c.env.DB;
  const before = await propertyDigest(c, id);
  const body = await c.req.json<{ enabled?: boolean; recipients?: SellerRecipient[]; message?: string | null; cc_owner?: boolean }>();
  const recipients = body.recipients === undefined ? before.recipients : (body.recipients ?? [])
    .map((r) => ({ email: String(r.email ?? "").trim().toLowerCase(), name: r.name ? String(r.name).trim().slice(0, 120) : null, contact_id: r.contact_id ? Number(r.contact_id) : null }))
    .filter((r, i, arr) => arr.findIndex((x) => x.email === r.email) === i);
  const bad = recipients.find((r) => !isEmail(r.email));
  if (bad) fail(400, `Osoite ${bad.email} ei ole kelvollinen`);
  if (recipients.length > 5) fail(400, "Enintään viisi vastaanottajaa");
  const enabled = body.enabled === undefined ? before.enabled : !!body.enabled;
  if (enabled && !recipients.length) fail(400, "Lisää ensin myyjän sähköpostiosoite.");
  const message = body.message === undefined ? before.message : (body.message ?? "").trim().slice(0, 3000) || null;
  const messageAt = message !== before.message ? nowIso() : before.message_at;
  const ccOwner = body.cc_owner === undefined ? before.cc_owner : !!body.cc_owner;
  await db.prepare(
    `INSERT INTO digest_property (property_id, enabled, recipients, message, message_at, cc_owner, updated_by, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(property_id) DO UPDATE SET enabled = ?2, recipients = ?3, message = ?4, message_at = ?5, cc_owner = ?6, updated_by = ?7, updated_at = ?8`,
  ).bind(id, enabled ? 1 : 0, JSON.stringify(recipients), message, messageAt, ccOwner ? 1 : 0, me.id, nowIso()).run();

  const what: string[] = [];
  if (enabled !== before.enabled) what.push(enabled ? "kytki myyjän viikkoraportin päälle" : "kytki myyjän viikkoraportin pois");
  const emails = (l: SellerRecipient[]) => l.map((r) => r.email).sort().join(", ");
  if (emails(recipients) !== emails(before.recipients)) what.push(`asetti myyjäraportin vastaanottajiksi ${emails(recipients) || "ei ketään"}`);
  if (message !== before.message) what.push("päivitti myyjäraportin viestin");
  if (ccOwner !== before.cc_owner) what.push(ccOwner ? "lisäsi vastuuhenkilön kopioksi myyjäraporttiin" : "poisti vastuuhenkilön kopion myyjäraportista");
  if (what.length) await log(db, me.id, "property", id, what.join(", "));
  return c.json(await propertyDigest(c, id));
});

digests.get("/property/:id/preview", async (c) => {
  const id = pid(c);
  const cfg = await c.env.DB.prepare("SELECT * FROM digest_property WHERE property_id = ?").bind(id).first<PropertyDigestRow>();
  const message = c.req.query("message") ?? cfg?.message ?? null;
  const mail = await buildSeller(c.env.DB, id, message);
  const out: DigestPreview = { subject: mail.subject, html: mail.html, to: parseRecipients(cfg?.recipients).map((r) => r.email) };
  return c.json(out);
});

// Lähetä nyt. { test: true } lähettää vain itselle esikatseluksi.
digests.post("/property/:id/send", async (c) => {
  const id = pid(c);
  const me = c.get("user");
  const { test } = await c.req.json<{ test?: boolean }>().catch(() => ({ test: false }));
  const settings = await loadSettings(c.env.DB);
  await sendSeller(c.env, settings, id, { sentBy: me, period: null, test: !!test, origin: origin(c) });
  return c.json(await propertyDigest(c, id));
});
