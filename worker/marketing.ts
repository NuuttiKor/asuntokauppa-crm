// Markkinoinnin tilannekuva: kanavat, tarkistuslista, sähköpostilista, kalenteri ja kooste.
// Oma moduuli, joka liitetään pääsovellukseen polkuihin /api/marketing ja /api/ingest/marketing.
// Jokainen muutos kirjataan tapahtumalokiin tekijän nimellä (action = "marketing").
import { Hono } from "hono";
import { ingestTokenOk } from "./security";
import type { Context, Next } from "hono";
import type { User } from "../shared/constants";
import {
  CHANNELS, CHANNEL_LABELS, CHANNEL_STATUSES, CHANNEL_STATUS_LABELS, CHECKLIST_PHASES, DEFAULT_CHECKLIST,
  EMAIL_QUEUE_LABELS, EMAIL_QUEUE_STATUSES, EMAIL_SEND_LABELS, EMAIL_SEND_STATUSES, EVENT_TYPES, EVENT_TYPE_LABELS,
  PAID_CHANNELS,
  type CalendarItem, type Channel, type ChannelRow, type ChannelStatus, type EmailQueueStatus, type EmailSend,
  type EventType, type MarketingAlert, type MarketingEvent, type MarketingOverview, type MarketingPlan,
  type PropertyMarketingSummary, type ChannelAuto,
} from "../shared/marketing";
import { autoChannels, mergeChannels, type AutoMap } from "./marketingAuto";

type Env = { DB: D1Database; INGEST_TOKEN?: string };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const fmtFi = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d}.${m}.${y}`;
};

function handleError(err: Error, c: Context) {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
}

/** Kirjaa muutoksen tapahtumalokiin. `kuvaus` on valmis suomenkielinen lause, jonka käyttöliittymä näyttää. */
async function log(
  c: C,
  entityType: string,
  entityId: number,
  kuvaus: string,
  extra?: Record<string, [unknown, unknown]>,
  userId: number | null = c.get("user")?.id ?? null,
) {
  const changes = { kuvaus: [null, kuvaus], ...(extra ?? {}) };
  await c.env.DB.prepare(
    "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)",
  )
    .bind(userId, entityType, entityId, JSON.stringify(changes))
    .run();
  // Kohteen "päivitetty"-aika seuraa myös markkinoinnin muutoksia, jolloin kohteen aikajana päivittyy.
  if (entityType === "property")
    await c.env.DB.prepare("UPDATE properties SET updated_at = ? WHERE id = ?").bind(now(), entityId).run();
}

function num(v: unknown, field: string, { int = false, allowNull = true } = {}): number | null {
  if (v === null || v === undefined || v === "") {
    if (allowNull) return null;
    throw new HttpError(400, `Arvo puuttuu: ${field}`);
  }
  const n = Number(typeof v === "string" ? v.replace(/\s/g, "").replace(",", ".") : v);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `Virheellinen luku: ${field}`);
  return int ? Math.round(n) : n;
}
function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}
function date(v: unknown, field: string): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (!isDate(v)) throw new HttpError(400, `Virheellinen päivämäärä: ${field}`);
  return v as string;
}

async function propertyTitle(c: C, id: number) {
  const p = await c.env.DB.prepare("SELECT id, title, status FROM properties WHERE id = ?").bind(id).first<{ id: number; title: string; status: string }>();
  if (!p) throw new HttpError(404, "Kohdetta ei löytynyt");
  return p;
}

// ---------------------------------------------------------------------------
// Rajapinta käyttöliittymälle (kirjautuminen tarkistettu jo pääsovelluksessa)
// ---------------------------------------------------------------------------

export const marketing = new Hono<{ Bindings: Env; Variables: Vars }>();
marketing.onError(handleError);

// --- Kohteen markkinointi -------------------------------------------------

async function ensureChecklist(c: C, propertyId: number) {
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM marketing_checklist WHERE property_id = ?").bind(propertyId).first<{ n: number }>();
  if ((n?.n ?? 0) > 0) return;
  await c.env.DB.batch(
    DEFAULT_CHECKLIST.map((item, i) =>
      c.env.DB.prepare("INSERT INTO marketing_checklist (property_id, label, phase, sort_order) VALUES (?, ?, ?, ?)")
        .bind(propertyId, item.label, item.phase, i),
    ),
  );
}

/**
 * Kuittaa tarkistuslistan kohdat, jotka CRM näkee datasta (kohdesivu julki, mainos käynnissä, kohde listajonossa,
 * esittely sovittu). Kohtaa ei kuitata uudelleen, jos joku on palauttanut sen käsin tekemättömäksi.
 */
async function autoTickChecklist(db: D1Database, auto: AutoMap, onlyIds?: number[]) {
  const ids = onlyIds ?? [...auto.keys()];
  if (!ids.length) return;
  const idJson = JSON.stringify(ids);
  const [items, showings, undone] = await Promise.all([
    db.prepare("SELECT id, property_id, label FROM marketing_checklist WHERE done = 0 AND property_id IN (SELECT value FROM json_each(?))").bind(idJson)
      .all<{ id: number; property_id: number; label: string }>(),
    db.prepare("SELECT DISTINCT property_id FROM showings WHERE status <> 'peruttu' AND property_id IN (SELECT value FROM json_each(?))").bind(idJson)
      .all<{ property_id: number }>(),
    db.prepare(
      `SELECT entity_id, json_extract(changes, '$.kuvaus[1]') AS k FROM activity_log
       WHERE entity_type = 'property' AND action = 'marketing' AND json_extract(changes, '$.kuvaus[1]') LIKE 'palautti tekemättömäksi: %'
         AND entity_id IN (SELECT value FROM json_each(?))`,
    ).bind(idJson).all<{ entity_id: number; k: string }>(),
  ]);
  if (!items.results.length) return;
  const hasShowing = new Set(showings.results.map((r) => r.property_id));
  const reverted = new Set(undone.results.map((r) => `${r.entity_id}|${r.k.slice("palautti tekemättömäksi: ".length)}`));
  const used = (a: ChannelAuto | undefined, needLock = false) =>
    !!a && (!needLock || a.locked) && (a.status === "kaynnissa" || a.status === "paattynyt" || a.status === "tauolla");
  const stmts: D1PreparedStatement[] = [];
  const t = now();
  for (const it of items.results) {
    const a = auto.get(it.property_id) ?? {};
    const ok =
      it.label === "Kohdesivu julkaistu asuntokauppa.comissa" ? used(a.website)
      : it.label === "Meta-mainos käynnissä" ? used(a.meta, true)
      : it.label === "Google Ads -kampanja käynnissä" ? used(a.google_ads, true)
      : it.label === "Kohde lisätty sähköpostilistan jonoon" ? !!a.email && a.email.status !== "ei"
      : it.label === "Ensimmäinen esittely sovittu" ? hasShowing.has(it.property_id)
      : false;
    if (!ok || reverted.has(`${it.property_id}|${it.label}`)) continue;
    stmts.push(db.prepare("UPDATE marketing_checklist SET done = 1, done_by = NULL, done_at = ? WHERE id = ? AND done = 0").bind(t, it.id));
    stmts.push(db.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (NULL, 'property', ?, 'marketing', ?)")
      .bind(it.property_id, JSON.stringify({ kuvaus: [null, `kuittasi automaattisesti tehdyksi: ${it.label}`] })));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

marketing.get("/property/:id", async (c) => {
  const id = Number(c.req.param("id"));
  await propertyTitle(c, id);
  await ensureChecklist(c, id);
  const db = c.env.DB;
  const { auto, leadsTotal } = await autoChannels(db, [id]);
  await autoTickChecklist(db, auto, [id]);
  const [plan, channels, checklist, queue, events] = await Promise.all([
    db.prepare("SELECT * FROM property_marketing WHERE property_id = ?").bind(id).first<MarketingPlan>(),
    db.prepare("SELECT * FROM marketing_channels WHERE property_id = ?").bind(id).all<ChannelRow>(),
    db.prepare("SELECT * FROM marketing_checklist WHERE property_id = ? ORDER BY sort_order, id").bind(id).all(),
    db.prepare(
      `SELECT q.*, s.title AS send_title, s.planned_date AS send_date, s.status AS send_status
       FROM email_queue q LEFT JOIN email_sends s ON s.id = q.send_id WHERE q.property_id = ? ORDER BY q.id DESC`,
    ).bind(id).all(),
    db.prepare("SELECT * FROM marketing_events WHERE property_id = ? ORDER BY date DESC, time DESC").bind(id).all<MarketingEvent>(),
  ]);
  return c.json({
    plan: plan ?? { property_id: id, publish_date: null, headline: null, selling_points: null, target_group: null, budget_eur: null, notes: null, updated_by: null, updated_at: null },
    channels: mergeChannels(id, channels.results, auto.get(id)),
    auto: auto.get(id) ?? {},
    leads_total: leadsTotal.get(id) ?? 0,
    checklist: checklist.results,
    email_queue: queue.results,
    events: events.results,
  });
});

const PLAN_LABELS: Record<string, string> = {
  publish_date: "julkaisupäivän", headline: "myyntiotsikon", selling_points: "valttikortit",
  target_group: "kohderyhmän", budget_eur: "markkinointibudjetin", notes: "markkinoinnin muistiinpanot",
};

marketing.patch("/property/:id/plan", async (c) => {
  const id = Number(c.req.param("id"));
  await propertyTitle(c, id);
  const body = await c.req.json<Record<string, unknown>>();
  const patch: Record<string, unknown> = {};
  if ("publish_date" in body) patch.publish_date = date(body.publish_date, "julkaisupäivä");
  for (const f of ["headline", "selling_points", "target_group", "notes"]) if (f in body) patch[f] = text(body[f]);
  if ("budget_eur" in body) patch.budget_eur = num(body.budget_eur, "budjetti", { int: true });
  const before = (await c.env.DB.prepare("SELECT * FROM property_marketing WHERE property_id = ?").bind(id).first<Record<string, unknown>>()) ?? {};
  const changed = Object.keys(patch).filter((k) => (before[k] ?? null) !== patch[k]);
  if (changed.length) {
    const cols = Object.keys(patch);
    await c.env.DB.prepare(
      `INSERT INTO property_marketing (property_id, ${cols.join(", ")}, updated_by, updated_at)
       VALUES (?, ${cols.map(() => "?").join(", ")}, ?, ?)
       ON CONFLICT(property_id) DO UPDATE SET ${cols.map((k) => `${k} = excluded.${k}`).join(", ")},
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
      .bind(id, ...cols.map((k) => patch[k]), c.get("user").id, now())
      .run();
    const parts = changed.map((k) => {
      const v = patch[k];
      if (k === "publish_date") return v ? `asetti julkaisupäiväksi ${fmtFi(String(v))}` : "poisti julkaisupäivän";
      if (k === "budget_eur") return v != null ? `asetti markkinointibudjetiksi ${v} €` : "poisti markkinointibudjetin";
      return `päivitti ${PLAN_LABELS[k]}`;
    });
    await log(c, "property", id, parts.join(", "), Object.fromEntries(changed.map((k) => [k, [before[k] ?? null, patch[k]]])));
  }
  return c.json(await c.env.DB.prepare("SELECT * FROM property_marketing WHERE property_id = ?").bind(id).first());
});

const CHANNEL_FIELD_LABELS: Record<string, string> = {
  status: "tila", start_date: "alkupäivä", end_date: "loppupäivä", budget_eur: "budjetti", spend_eur: "kulut",
  impressions: "näytöt", clicks: "klikit", leads: "yhteydenotot", url: "linkki", notes: "muistiinpanot",
};

function channelPatch(body: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  if ("status" in body) {
    if (!CHANNEL_STATUSES.includes(body.status as ChannelStatus)) throw new HttpError(400, "Tuntematon kanavan tila");
    patch.status = body.status;
  }
  if ("start_date" in body) patch.start_date = date(body.start_date, "alkupäivä");
  if ("end_date" in body) patch.end_date = date(body.end_date, "loppupäivä");
  if ("budget_eur" in body) patch.budget_eur = num(body.budget_eur, "budjetti", { int: true });
  if ("spend_eur" in body) patch.spend_eur = num(body.spend_eur, "kulut");
  for (const f of ["impressions", "clicks", "leads"]) if (f in body) patch[f] = num(body[f], CHANNEL_FIELD_LABELS[f], { int: true });
  if ("url" in body) patch.url = text(body.url);
  if ("notes" in body) patch.notes = text(body.notes);
  if ("external_ref" in body) patch.external_ref = text(body.external_ref);
  return patch;
}

async function upsertChannel(c: C, propertyId: number, channel: Channel, patch: Record<string, unknown>, opts: { auto?: boolean } = {}) {
  const db = c.env.DB;
  const before = (await db.prepare("SELECT * FROM marketing_channels WHERE property_id = ? AND channel = ?").bind(propertyId, channel).first<Record<string, unknown>>()) ?? null;
  const changed = Object.keys(patch).filter((k) => (before?.[k] ?? null) !== patch[k]);
  if (!changed.length && before) return { before, changed };
  const full: Record<string, unknown> = { ...patch, updated_at: now() };
  if (opts.auto) { full.data_source = "auto"; full.synced_at = now(); }
  else full.updated_by = c.get("user").id;
  if (!before && !("status" in full)) full.status = "suunnitteilla";
  const cols = Object.keys(full);
  await db.prepare(
    `INSERT INTO marketing_channels (property_id, channel, ${cols.join(", ")})
     VALUES (?, ?, ${cols.map(() => "?").join(", ")})
     ON CONFLICT(property_id, channel) DO UPDATE SET ${cols.map((k) => `${k} = excluded.${k}`).join(", ")}`,
  )
    .bind(propertyId, channel, ...cols.map((k) => full[k]))
    .run();
  return { before, changed };
}

// Kaikkien kohteiden kanavat (Kanavat-taulukko)
marketing.get("/channels", async (c) => {
  const [{ results }, { auto }] = await Promise.all([
    c.env.DB.prepare(
      "SELECT ch.* FROM marketing_channels ch JOIN properties p ON p.id = ch.property_id WHERE p.status != 'arkisto'",
    ).all<ChannelRow>(),
    autoChannels(c.env.DB),
  ]);
  const by = new Map<number, ChannelRow[]>();
  for (const r of results) by.set(r.property_id, [...(by.get(r.property_id) ?? []), r]);
  return c.json([...auto.keys()].flatMap((pid) => mergeChannels(pid, by.get(pid) ?? [], auto.get(pid))));
});

marketing.patch("/property/:id/channels/:channel", async (c) => {
  const id = Number(c.req.param("id"));
  const channel = c.req.param("channel") as Channel;
  if (!CHANNELS.includes(channel)) throw new HttpError(400, "Tuntematon kanava");
  await propertyTitle(c, id);
  const patch = channelPatch(await c.req.json<Record<string, unknown>>());
  if ("status" in patch || "start_date" in patch || "end_date" in patch) {
    const { auto } = await autoChannels(c.env.DB, [id]);
    if (auto.get(id)?.[channel]?.locked)
      throw new HttpError(400, `Kanavan ${CHANNEL_LABELS[channel]} tila ja päivät päivittyvät automaattisesti, joten niitä ei voi muuttaa käsin.`);
  }
  const { before, changed } = await upsertChannel(c, id, channel, patch);
  if (changed.length) {
    const parts = changed.map((k) => {
      const v = patch[k];
      if (k === "status") return `merkitsi kanavan ${CHANNEL_LABELS[channel]} tilaksi ${CHANNEL_STATUS_LABELS[v as ChannelStatus]}`;
      if (v === null) return `tyhjensi kanavan ${CHANNEL_LABELS[channel]} ${CHANNEL_FIELD_LABELS[k] ?? k}`;
      if (k === "start_date" || k === "end_date") return `asetti kanavan ${CHANNEL_LABELS[channel]} ${CHANNEL_FIELD_LABELS[k]}ksi ${fmtFi(String(v))}`;
      if (k === "notes" || k === "url") return `päivitti kanavan ${CHANNEL_LABELS[channel]} ${CHANNEL_FIELD_LABELS[k]}`;
      return `päivitti kanavan ${CHANNEL_LABELS[channel]} ${CHANNEL_FIELD_LABELS[k] ?? k}: ${v}`;
    });
    await log(c, "property", id, parts.join(", "), Object.fromEntries(changed.map((k) => [`${channel}.${k}`, [before?.[k] ?? null, patch[k]]])));
  }
  return c.json(await c.env.DB.prepare("SELECT * FROM marketing_channels WHERE property_id = ? AND channel = ?").bind(id, channel).first());
});

// --- Tarkistuslista ---------------------------------------------------------

marketing.post("/property/:id/checklist", async (c) => {
  const id = Number(c.req.param("id"));
  await propertyTitle(c, id);
  const body = await c.req.json<{ label?: string; phase?: string }>();
  const label = text(body.label);
  if (!label) throw new HttpError(400, "Kohta puuttuu");
  const phase = CHECKLIST_PHASES.includes(body.phase as never) ? body.phase : "valmistelu";
  const max = await c.env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM marketing_checklist WHERE property_id = ?").bind(id).first<{ m: number }>();
  const row = await c.env.DB.prepare(
    "INSERT INTO marketing_checklist (property_id, label, phase, sort_order) VALUES (?, ?, ?, ?) RETURNING *",
  ).bind(id, label, phase, (max?.m ?? 0) + 1).first();
  await log(c, "property", id, `lisäsi tarkistuslistaan kohdan "${label}"`);
  return c.json(row, 201);
});

marketing.patch("/checklist/:itemId", async (c) => {
  const itemId = Number(c.req.param("itemId"));
  const item = await c.env.DB.prepare("SELECT * FROM marketing_checklist WHERE id = ?").bind(itemId).first<{ id: number; property_id: number; label: string; done: number }>();
  if (!item) throw new HttpError(404, "Kohtaa ei löytynyt");
  const body = await c.req.json<{ done?: boolean; label?: string }>();
  if ("label" in body) {
    const label = text(body.label);
    if (!label) throw new HttpError(400, "Kohta puuttuu");
    if (label !== item.label) {
      await c.env.DB.prepare("UPDATE marketing_checklist SET label = ? WHERE id = ?").bind(label, itemId).run();
      await log(c, "property", item.property_id, `nimesi tarkistuslistan kohdan "${item.label}" muotoon "${label}"`);
    }
  }
  if ("done" in body && Boolean(body.done) !== Boolean(item.done)) {
    const done = body.done ? 1 : 0;
    await c.env.DB.prepare("UPDATE marketing_checklist SET done = ?, done_by = ?, done_at = ? WHERE id = ?")
      .bind(done, done ? c.get("user").id : null, done ? now() : null, itemId).run();
    await log(c, "property", item.property_id, done ? `kuittasi tehdyksi: ${item.label}` : `palautti tekemättömäksi: ${item.label}`);
  }
  return c.json(await c.env.DB.prepare("SELECT * FROM marketing_checklist WHERE id = ?").bind(itemId).first());
});

marketing.delete("/checklist/:itemId", async (c) => {
  const itemId = Number(c.req.param("itemId"));
  const item = await c.env.DB.prepare("SELECT * FROM marketing_checklist WHERE id = ?").bind(itemId).first<{ property_id: number; label: string }>();
  if (!item) throw new HttpError(404, "Kohtaa ei löytynyt");
  await c.env.DB.prepare("DELETE FROM marketing_checklist WHERE id = ?").bind(itemId).run();
  await log(c, "property", item.property_id, `poisti tarkistuslistasta kohdan "${item.label}"`);
  return c.json({ ok: true });
});

// --- Sähköpostilista --------------------------------------------------------

marketing.get("/email", async (c) => {
  const db = c.env.DB;
  const [sends, queue] = await Promise.all([
    db.prepare(
      `SELECT * FROM email_sends
       ORDER BY CASE status WHEN 'lahetetty' THEN 1 ELSE 0 END, COALESCE(planned_date, '9999') , id DESC LIMIT 100`,
    ).all<EmailSend>(),
    db.prepare("SELECT * FROM email_queue WHERE status != 'hylatty' OR created_at >= date('now','-60 days') ORDER BY sort_order, id").all(),
  ]);
  return c.json({ sends: sends.results, queue: queue.results });
});

marketing.post("/email/queue", async (c) => {
  const body = await c.req.json<{ property_id?: number; note?: string; send_id?: number | null }>();
  const p = await propertyTitle(c, Number(body.property_id));
  const open = await c.env.DB.prepare("SELECT id FROM email_queue WHERE property_id = ? AND status IN ('ehdolla','valittu')").bind(p.id).first();
  if (open) throw new HttpError(409, "Kohde on jo sähköpostilistan jonossa");
  let sendId: number | null = null;
  if (body.send_id) {
    const s = await c.env.DB.prepare("SELECT id, title FROM email_sends WHERE id = ?").bind(Number(body.send_id)).first<{ id: number; title: string }>();
    if (!s) throw new HttpError(404, "Lähetystä ei löytynyt");
    sendId = s.id;
  }
  const max = await c.env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM email_queue").first<{ m: number }>();
  const row = await c.env.DB.prepare(
    "INSERT INTO email_queue (property_id, send_id, status, note, sort_order, added_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
  ).bind(p.id, sendId, sendId ? "valittu" : "ehdolla", text(body.note), (max?.m ?? 0) + 1, c.get("user").id).first();
  await log(c, "property", p.id, sendId ? "valitsi kohteen sähköpostilähetykseen" : "ehdotti kohdetta sähköpostilistalle");
  return c.json(row, 201);
});

marketing.patch("/email/queue/:qid", async (c) => {
  const qid = Number(c.req.param("qid"));
  const item = await c.env.DB.prepare("SELECT * FROM email_queue WHERE id = ?").bind(qid).first<{ id: number; property_id: number; send_id: number | null; status: EmailQueueStatus; note: string | null }>();
  if (!item) throw new HttpError(404, "Riviä ei löytynyt");
  const body = await c.req.json<{ status?: string; send_id?: number | null; note?: string | null; sort_order?: number }>();
  const patch: Record<string, unknown> = {};
  let sendTitle: string | null = null;
  if ("send_id" in body) {
    if (body.send_id) {
      const s = await c.env.DB.prepare("SELECT id, title FROM email_sends WHERE id = ?").bind(Number(body.send_id)).first<{ id: number; title: string }>();
      if (!s) throw new HttpError(404, "Lähetystä ei löytynyt");
      patch.send_id = s.id;
      sendTitle = s.title;
      if (!("status" in body)) patch.status = "valittu";
    } else {
      patch.send_id = null;
      if (!("status" in body) && item.status === "valittu") patch.status = "ehdolla";
    }
  }
  if ("status" in body) {
    if (!EMAIL_QUEUE_STATUSES.includes(body.status as EmailQueueStatus)) throw new HttpError(400, "Tuntematon tila");
    patch.status = body.status;
    if (body.status === "ehdolla" || body.status === "hylatty") patch.send_id = null;
  }
  if ("note" in body) patch.note = text(body.note);
  if ("sort_order" in body) patch.sort_order = Number(body.sort_order) || 0;
  const cols = Object.keys(patch);
  if (cols.length) {
    await c.env.DB.prepare(`UPDATE email_queue SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`)
      .bind(...cols.map((k) => patch[k]), qid).run();
    if (patch.status && patch.status !== item.status) {
      const msg = patch.status === "valittu" && sendTitle
        ? `valitsi kohteen sähköpostilähetykseen "${sendTitle}"`
        : `merkitsi sähköpostilistan tilaksi ${EMAIL_QUEUE_LABELS[patch.status as EmailQueueStatus]}`;
      await log(c, "property", item.property_id, msg);
    } else if (sendTitle && patch.send_id !== item.send_id) {
      await log(c, "property", item.property_id, `siirsi kohteen sähköpostilähetykseen "${sendTitle}"`);
    } else if ("note" in patch && patch.note !== item.note) {
      await log(c, "property", item.property_id, "päivitti sähköpostilistan muistiinpanon");
    }
  }
  return c.json(await c.env.DB.prepare("SELECT * FROM email_queue WHERE id = ?").bind(qid).first());
});

marketing.delete("/email/queue/:qid", async (c) => {
  const qid = Number(c.req.param("qid"));
  const item = await c.env.DB.prepare("SELECT * FROM email_queue WHERE id = ?").bind(qid).first<{ property_id: number }>();
  if (!item) throw new HttpError(404, "Riviä ei löytynyt");
  await c.env.DB.prepare("DELETE FROM email_queue WHERE id = ?").bind(qid).run();
  await log(c, "property", item.property_id, "poisti kohteen sähköpostilistan jonosta");
  return c.json({ ok: true });
});

function sendPatch(body: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  if ("title" in body) {
    const t = text(body.title);
    if (!t) throw new HttpError(400, "Lähetyksen nimi puuttuu");
    patch.title = t;
  }
  if ("planned_date" in body) patch.planned_date = date(body.planned_date, "lähetyspäivä");
  if ("status" in body) {
    if (!EMAIL_SEND_STATUSES.includes(body.status as never)) throw new HttpError(400, "Tuntematon tila");
    patch.status = body.status;
  }
  for (const f of ["subject", "notes", "ac_campaign_id"]) if (f in body) patch[f] = text(body[f]);
  for (const f of ["recipients", "opens", "clicks"]) if (f in body) patch[f] = num(body[f], f, { int: true });
  return patch;
}

marketing.post("/email/sends", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const patch = sendPatch({ title: body.title ?? "Uutiskirje", ...body });
  const cols = Object.keys(patch);
  const row = await c.env.DB.prepare(
    `INSERT INTO email_sends (${[...cols, "created_by"].join(", ")}) VALUES (${[...cols, ""].map(() => "?").join(", ")}) RETURNING *`,
  ).bind(...cols.map((k) => patch[k]), c.get("user").id).first<EmailSend>();
  await log(c, "email_send", row!.id, `loi sähköpostilähetyksen "${row!.title}"${row!.planned_date ? ` päivälle ${fmtFi(row!.planned_date)}` : ""}`);
  return c.json(row, 201);
});

marketing.patch("/email/sends/:sid", async (c) => {
  const sid = Number(c.req.param("sid"));
  const before = await c.env.DB.prepare("SELECT * FROM email_sends WHERE id = ?").bind(sid).first<EmailSend & Record<string, unknown>>();
  if (!before) throw new HttpError(404, "Lähetystä ei löytynyt");
  const patch = sendPatch(await c.req.json<Record<string, unknown>>());
  const changed = Object.keys(patch).filter((k) => (before[k] ?? null) !== patch[k]);
  if (changed.length) {
    if (patch.status === "lahetetty" && before.status !== "lahetetty") patch.sent_at = now();
    if ("status" in patch && patch.status !== "lahetetty") patch.sent_at = null;
    const cols = Object.keys(patch);
    const stmts = [
      c.env.DB.prepare(`UPDATE email_sends SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...cols.map((k) => patch[k]), sid),
    ];
    if (patch.status === "lahetetty") stmts.push(c.env.DB.prepare("UPDATE email_queue SET status = 'lahetetty' WHERE send_id = ? AND status = 'valittu'").bind(sid));
    else if ("status" in patch && before.status === "lahetetty") stmts.push(c.env.DB.prepare("UPDATE email_queue SET status = 'valittu' WHERE send_id = ? AND status = 'lahetetty'").bind(sid));
    await c.env.DB.batch(stmts);
    const title = String(patch.title ?? before.title);
    const parts = changed.map((k) => {
      if (k === "status") return `merkitsi lähetyksen tilaksi ${EMAIL_SEND_LABELS[patch.status as keyof typeof EMAIL_SEND_LABELS]}`;
      if (k === "planned_date") return patch.planned_date ? `siirsi lähetyksen päivälle ${fmtFi(String(patch.planned_date))}` : "poisti lähetyspäivän";
      if (k === "title") return "nimesi lähetyksen";
      return `päivitti lähetyksen tietoja`;
    });
    await log(c, "email_send", sid, `${[...new Set(parts)].join(", ")} (${title})`, Object.fromEntries(changed.map((k) => [k, [before[k] ?? null, patch[k]]])));
    if (patch.status === "lahetetty") {
      const { results } = await c.env.DB.prepare("SELECT property_id FROM email_queue WHERE send_id = ?").bind(sid).all<{ property_id: number }>();
      for (const r of results) await log(c, "property", r.property_id, `lähetti kohteen sähköpostilistalle (${title})`);
    }
  }
  return c.json(await c.env.DB.prepare("SELECT * FROM email_sends WHERE id = ?").bind(sid).first());
});

marketing.delete("/email/sends/:sid", async (c) => {
  const sid = Number(c.req.param("sid"));
  const s = await c.env.DB.prepare("SELECT * FROM email_sends WHERE id = ?").bind(sid).first<EmailSend>();
  if (!s) throw new HttpError(404, "Lähetystä ei löytynyt");
  if (s.status === "lahetetty") throw new HttpError(400, "Lähetettyä lähetystä ei voi poistaa");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE email_queue SET status = 'ehdolla', send_id = NULL WHERE send_id = ?").bind(sid),
    c.env.DB.prepare("DELETE FROM email_sends WHERE id = ?").bind(sid),
  ]);
  await log(c, "email_send", sid, `poisti sähköpostilähetyksen "${s.title}", kohteet palasivat ehdokkaiksi`);
  return c.json({ ok: true });
});

// --- Kalenteri --------------------------------------------------------------

async function calendarItems(db: D1Database, from: string, to: string): Promise<CalendarItem[]> {
  const [events, plans, channels, sends] = await Promise.all([
    db.prepare("SELECT * FROM marketing_events WHERE date BETWEEN ? AND ?").bind(from, to).all<MarketingEvent>(),
    db.prepare(
      `SELECT m.property_id, m.publish_date, p.title, p.status, p.owner_id FROM property_marketing m
       JOIN properties p ON p.id = m.property_id WHERE m.publish_date BETWEEN ? AND ? AND p.status != 'arkisto'`,
    ).bind(from, to).all<{ property_id: number; publish_date: string; title: string; status: string; owner_id: number | null }>(),
    db.prepare(
      `SELECT ch.*, p.title, p.owner_id FROM marketing_channels ch JOIN properties p ON p.id = ch.property_id
       WHERE ch.status != 'ei' AND ((ch.start_date BETWEEN ?1 AND ?2) OR (ch.end_date BETWEEN ?1 AND ?2))`,
    ).bind(from, to).all<ChannelRow & { title: string; owner_id: number | null }>(),
    db.prepare("SELECT * FROM email_sends WHERE planned_date BETWEEN ? AND ?").bind(from, to).all<EmailSend>(),
  ]);
  const items: CalendarItem[] = [];
  for (const e of events.results)
    items.push({ key: `e${e.id}`, date: e.date, time: e.time, type: e.type, title: e.title, property_id: e.property_id, event_id: e.id, send_id: null, owner_id: e.owner_id, done: !!e.done, derived: false });
  for (const p of plans.results)
    items.push({ key: `p${p.property_id}`, date: p.publish_date, time: null, type: "julkaisu", title: `Julkaisu: ${p.title}`, property_id: p.property_id, event_id: null, send_id: null, owner_id: p.owner_id, done: p.status !== "tuleva", derived: true });
  const t = today();
  for (const ch of channels.results) {
    if (ch.start_date && ch.start_date >= from && ch.start_date <= to)
      items.push({ key: `cs${ch.id}`, date: ch.start_date, time: null, type: ch.channel === "email" ? "sahkoposti" : "mainos", title: `${CHANNEL_LABELS[ch.channel]} alkaa: ${ch.title}`, property_id: ch.property_id, event_id: null, send_id: null, owner_id: ch.owner_id, done: ch.start_date <= t && ch.status !== "suunnitteilla" && ch.status !== "valmis", derived: true });
    if (ch.end_date && ch.end_date >= from && ch.end_date <= to)
      items.push({ key: `ce${ch.id}`, date: ch.end_date, time: null, type: ch.channel === "email" ? "sahkoposti" : "mainos", title: `${CHANNEL_LABELS[ch.channel]} päättyy: ${ch.title}`, property_id: ch.property_id, event_id: null, send_id: null, owner_id: ch.owner_id, done: ch.status === "paattynyt", derived: true });
  }
  for (const s of sends.results)
    items.push({ key: `s${s.id}`, date: s.planned_date!, time: null, type: "sahkoposti", title: `Sähköpostilähetys: ${s.title}`, property_id: null, event_id: null, send_id: s.id, owner_id: s.created_by, done: s.status === "lahetetty", derived: true });
  return items.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "99").localeCompare(b.time ?? "99") || a.title.localeCompare(b.title));
}

marketing.get("/calendar", async (c) => {
  const from = isDate(c.req.query("from")) ? c.req.query("from")! : addDays(today(), -7);
  const to = isDate(c.req.query("to")) ? c.req.query("to")! : addDays(from, 62);
  return c.json(await calendarItems(c.env.DB, from, to));
});

function eventPatch(body: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  if ("date" in body) {
    const d = date(body.date, "päivä");
    if (!d) throw new HttpError(400, "Päivä puuttuu");
    patch.date = d;
  }
  if ("time" in body) {
    const t = text(body.time);
    if (t && !/^\d{1,2}[:.]\d{2}$/.test(t)) throw new HttpError(400, "Virheellinen kellonaika");
    patch.time = t ? t.replace(".", ":").padStart(5, "0") : null;
  }
  if ("type" in body) {
    if (!EVENT_TYPES.includes(body.type as EventType)) throw new HttpError(400, "Tuntematon tapahtumatyyppi");
    patch.type = body.type;
  }
  if ("title" in body) {
    const t = text(body.title);
    if (!t) throw new HttpError(400, "Otsikko puuttuu");
    patch.title = t;
  }
  if ("notes" in body) patch.notes = text(body.notes);
  if ("property_id" in body) patch.property_id = body.property_id ? Number(body.property_id) : null;
  if ("owner_id" in body) patch.owner_id = body.owner_id ? Number(body.owner_id) : null;
  if ("done" in body) patch.done = body.done ? 1 : 0;
  return patch;
}

const eventEntity = (e: { property_id: number | null; id: number }) =>
  e.property_id ? (["property", e.property_id] as const) : (["marketing_event", e.id] as const);

marketing.post("/events", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const patch = eventPatch({ type: "muu", ...body });
  if (!patch.date || !patch.title) throw new HttpError(400, "Päivä ja otsikko vaaditaan");
  if (patch.property_id) await propertyTitle(c, Number(patch.property_id));
  const cols = Object.keys(patch);
  const row = await c.env.DB.prepare(
    `INSERT INTO marketing_events (${[...cols, "created_by"].join(", ")}) VALUES (${[...cols, ""].map(() => "?").join(", ")}) RETURNING *`,
  ).bind(...cols.map((k) => patch[k]), c.get("user").id).first<MarketingEvent>();
  const [type, id] = eventEntity(row!);
  await log(c, type, id, `lisäsi kalenteriin: ${EVENT_TYPE_LABELS[row!.type]} ${fmtFi(row!.date)}${row!.time ? ` klo ${row!.time}` : ""} – ${row!.title}`);
  return c.json(row, 201);
});

marketing.get("/events/:eid", async (c) => {
  const e = await c.env.DB.prepare("SELECT * FROM marketing_events WHERE id = ?").bind(Number(c.req.param("eid"))).first();
  if (!e) throw new HttpError(404, "Tapahtumaa ei löytynyt");
  return c.json(e);
});

marketing.patch("/events/:eid", async (c) => {
  const eid = Number(c.req.param("eid"));
  const before = await c.env.DB.prepare("SELECT * FROM marketing_events WHERE id = ?").bind(eid).first<MarketingEvent & Record<string, unknown>>();
  if (!before) throw new HttpError(404, "Tapahtumaa ei löytynyt");
  const patch = eventPatch(await c.req.json<Record<string, unknown>>());
  const changed = Object.keys(patch).filter((k) => (before[k] ?? null) !== patch[k]);
  if (changed.length) {
    await c.env.DB.prepare(`UPDATE marketing_events SET ${changed.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`)
      .bind(...changed.map((k) => patch[k]), eid).run();
    const after = { ...before, ...patch } as MarketingEvent;
    const [type, id] = eventEntity(after);
    const msg = changed.length === 1 && changed[0] === "done"
      ? (patch.done ? `kuittasi tehdyksi: ${after.title}` : `palautti tekemättömäksi: ${after.title}`)
      : changed.includes("date")
        ? `siirsi kalenterissa tapahtuman "${after.title}" päivälle ${fmtFi(after.date)}`
        : `päivitti kalenterin tapahtumaa "${after.title}"`;
    await log(c, type, id, msg, Object.fromEntries(changed.map((k) => [k, [before[k] ?? null, patch[k]]])));
  }
  return c.json(await c.env.DB.prepare("SELECT * FROM marketing_events WHERE id = ?").bind(eid).first());
});

marketing.delete("/events/:eid", async (c) => {
  const eid = Number(c.req.param("eid"));
  const e = await c.env.DB.prepare("SELECT * FROM marketing_events WHERE id = ?").bind(eid).first<MarketingEvent>();
  if (!e) throw new HttpError(404, "Tapahtumaa ei löytynyt");
  await c.env.DB.prepare("DELETE FROM marketing_events WHERE id = ?").bind(eid).run();
  const [type, id] = eventEntity(e);
  await log(c, type, id, `poisti kalenterista: ${e.title} (${fmtFi(e.date)})`);
  return c.json({ ok: true });
});

// --- Kooste ja huomiot --------------------------------------------------------

type PropRow = {
  id: number; title: string; status: string; price: number | null; owner_id: number | null; site_ref: string | null;
  views_7d: number; views_prev_7d: number; marketing_since: string | null; sold_at: string | null;
};

marketing.get("/overview", async (c) => {
  const db = c.env.DB;
  const t = today();
  const autoData = await autoChannels(db);
  await autoTickChecklist(db, autoData.auto);
  const [props, plans, channels, checklist, queue, nextSend, eventsSoon] = await Promise.all([
    db.prepare(
      `SELECT p.id, p.title, p.status, p.price, p.owner_id, p.site_ref,
         COALESCE((SELECT SUM(views) FROM property_views v WHERE v.property_id = p.id AND v.day >= date('now','-6 days')), 0) AS views_7d,
         COALESCE((SELECT SUM(views) FROM property_views v WHERE v.property_id = p.id AND v.day BETWEEN date('now','-13 days') AND date('now','-7 days')), 0) AS views_prev_7d,
         (SELECT MAX(a.created_at) FROM activity_log a WHERE a.entity_type = 'property' AND a.entity_id = p.id
            AND a.action = 'updated' AND json_extract(a.changes, '$.status[1]') = 'markkinoinnissa') AS marketing_since,
         (SELECT MAX(a.created_at) FROM activity_log a WHERE a.entity_type = 'property' AND a.entity_id = p.id
            AND a.action = 'updated' AND json_extract(a.changes, '$.status[1]') = 'myyty') AS sold_at
       FROM properties p WHERE p.status != 'arkisto'`,
    ).all<PropRow>(),
    db.prepare("SELECT * FROM property_marketing").all<MarketingPlan>(),
    db.prepare("SELECT * FROM marketing_channels").all<ChannelRow>(),
    db.prepare("SELECT property_id, phase, SUM(done) AS done, COUNT(*) AS total FROM marketing_checklist GROUP BY property_id, phase").all<{ property_id: number; phase: string; done: number; total: number }>(),
    db.prepare("SELECT property_id, status, send_id FROM email_queue WHERE status != 'hylatty' ORDER BY id").all<{ property_id: number; status: EmailQueueStatus; send_id: number | null }>(),
    db.prepare("SELECT * FROM email_sends WHERE status != 'lahetetty' ORDER BY COALESCE(planned_date, '9999'), id LIMIT 1").first<EmailSend>(),
    db.prepare("SELECT * FROM marketing_events WHERE date >= ? AND done = 0 ORDER BY date, time").bind(t).all<MarketingEvent>(),
  ]);

  const planBy = new Map(plans.results.map((p) => [p.property_id, p]));
  // Kanavat sellaisina kuin ne näkyvät käyttäjälle: verkkosivu, sähköposti ja mainostilit päätellään datasta.
  const storedBy = new Map<number, ChannelRow[]>();
  for (const ch of channels.results) storedBy.set(ch.property_id, [...(storedBy.get(ch.property_id) ?? []), ch]);
  const chBy = new Map<number, ChannelRow[]>();
  for (const p of props.results) chBy.set(p.id, mergeChannels(p.id, storedBy.get(p.id) ?? [], autoData.auto.get(p.id)));
  const clBy = new Map<number, { done: number; total: number; prepDone: number; prepTotal: number }>();
  for (const r of checklist.results) {
    const cur = clBy.get(r.property_id) ?? { done: 0, total: 0, prepDone: 0, prepTotal: 0 };
    cur.done += r.done; cur.total += r.total;
    if (r.phase === "valmistelu") { cur.prepDone += r.done; cur.prepTotal += r.total; }
    clBy.set(r.property_id, cur);
  }
  const emailBy = new Map<number, EmailQueueStatus>();
  for (const q of queue.results) emailBy.set(q.property_id, q.status);
  const nextEventBy = new Map<number, MarketingEvent>();
  for (const e of eventsSoon.results) if (e.property_id && !nextEventBy.has(e.property_id)) nextEventBy.set(e.property_id, e);

  // Näytetään myydyt vain 90 päivän ajan
  const cutoff90 = addDays(t, -90);
  const visible = props.results.filter((p) => p.status !== "myyty" || !p.sold_at || p.sold_at.slice(0, 10) >= cutoff90);

  const summaries: PropertyMarketingSummary[] = visible.map((p) => {
    const chs = chBy.get(p.id) ?? [];
    const plan = planBy.get(p.id);
    const cl = clBy.get(p.id);
    const ev = nextEventBy.get(p.id);
    const chBudget = chs.reduce((s, ch) => s + (ch.budget_eur ?? 0), 0);
    return {
      property_id: p.id,
      publish_date: plan?.publish_date ?? null,
      budget_eur: plan?.budget_eur ?? (chBudget || null),
      spend_eur: chs.reduce((s, ch) => s + (ch.spend_eur ?? 0), 0),
      leads: autoData.leadsTotal.get(p.id) ?? 0,
      clicks: chs.reduce((s, ch) => s + (ch.clicks ?? 0), 0),
      checklist_done: cl?.done ?? 0,
      checklist_total: cl?.total ?? 0,
      channels: Object.fromEntries(chs.filter((ch) => ch.status !== "ei").map((ch) => [ch.channel, ch.status])),
      email_status: emailBy.get(p.id) ?? null,
      next_event: ev ? { date: ev.date, title: ev.title, type: ev.type } : null,
      marketing_since: p.marketing_since,
      sold_at: p.sold_at,
      views_7d: p.views_7d,
      views_prev_7d: p.views_prev_7d,
    } as PropertyMarketingSummary;
  });

  // Huomiot
  const alerts: MarketingAlert[] = [];
  const daysSince = (iso: string) => Math.floor((Date.parse(t) - Date.parse(iso.slice(0, 10))) / 86400000);
  for (const p of props.results) {
    const chs = chBy.get(p.id) ?? [];
    const plan = planBy.get(p.id);
    const cl = clBy.get(p.id);
    const running = chs.filter((ch) => ch.status === "kaynnissa");
    const paidRunning = running.filter((ch) => PAID_CHANNELS.includes(ch.channel));
    if ((p.status === "myyty" || p.status === "varattu") && paidRunning.length) {
      alerts.push({
        level: p.status === "myyty" ? "danger" : "warn", property_id: p.id, roles: ["johto", "markkinointi"],
        text: `${p.title}: kohde on ${p.status === "myyty" ? "myyty" : "varattu"}, mutta ${paidRunning.map((ch) => CHANNEL_LABELS[ch.channel]).join(", ")} on yhä käynnissä. Pysäytä mainonta, jos se ei ole tarpeen.`,
      });
    }
    // CRM tietää itse, onko kohde sivustolla, joten varoitetaan vain, kun se oikeasti puuttuu sieltä.
    if (p.status === "markkinoinnissa" && chs.find((ch) => ch.channel === "website")?.status === "ei") {
      alerts.push({ level: "warn", property_id: p.id, roles: ["markkinointi", "johto"], text: `${p.title}: kohde on markkinoinnissa, mutta se ei näy asuntokauppa.comissa.` });
    }
    if (p.status === "tuleva" && plan?.publish_date) {
      const d = daysSince(plan.publish_date);
      if (d > 0) alerts.push({ level: "warn", property_id: p.id, roles: ["markkinointi", "myynti"], text: `${p.title}: suunniteltu julkaisupäivä ${fmtFi(plan.publish_date)} on ohitettu, mutta kohde on yhä tuleva.` });
      else if (d >= -7 && cl && cl.prepDone < cl.prepTotal)
        alerts.push({ level: "warn", property_id: p.id, roles: ["markkinointi", "myynti"], text: `${p.title}: julkaisu ${fmtFi(plan.publish_date)}, valmistelusta tekemättä ${cl.prepTotal - cl.prepDone} kohtaa.` });
    }
    if (p.status === "tuleva" && !plan?.publish_date) {
      alerts.push({ level: "info", property_id: p.id, roles: ["markkinointi"], text: `${p.title}: tulevalle kohteelle ei ole asetettu julkaisupäivää.` });
    }
    for (const ch of running) {
      if (ch.end_date && ch.end_date < t && !ch.auto_locked)
        alerts.push({ level: "warn", property_id: p.id, roles: ["markkinointi"], text: `${p.title}: ${CHANNEL_LABELS[ch.channel]} piti päättyä ${fmtFi(ch.end_date)}, mutta se on yhä merkitty käynnissä olevaksi.` });
      if (ch.budget_eur && ch.spend_eur && ch.spend_eur > ch.budget_eur)
        alerts.push({ level: "danger", property_id: p.id, roles: ["markkinointi", "johto"], text: `${p.title}: ${CHANNEL_LABELS[ch.channel]} on ylittänyt budjetin (${Math.round(ch.spend_eur)} € / ${ch.budget_eur} €).` });
    }
    const totalSpend = chs.reduce((s, ch) => s + (ch.spend_eur ?? 0), 0);
    if (plan?.budget_eur && totalSpend > plan.budget_eur)
      alerts.push({ level: "danger", property_id: p.id, roles: ["johto", "markkinointi"], text: `${p.title}: markkinoinnin kulut ${Math.round(totalSpend)} € ylittävät budjetin ${plan.budget_eur} €.` });
    if (p.status === "markkinoinnissa" && p.marketing_since && daysSince(p.marketing_since) >= 60)
      alerts.push({ level: "info", property_id: p.id, roles: ["johto", "myynti"], text: `${p.title}: ollut markkinoinnissa ${daysSince(p.marketing_since)} päivää. Harkitse hinnan tai markkinoinnin tarkistusta.` });
    if (p.status === "markkinoinnissa" && p.views_prev_7d >= 20 && p.views_7d < p.views_prev_7d * 0.5)
      alerts.push({ level: "info", property_id: p.id, roles: ["markkinointi", "myynti"], text: `${p.title}: katselut laskivat ${p.views_prev_7d} → ${p.views_7d} viikossa.` });
    if ((p.status === "tuleva" || p.status === "markkinoinnissa") && !p.owner_id)
      alerts.push({ level: "info", property_id: p.id, roles: ["johto"], text: `${p.title}: kohteella ei ole vastuuhenkilöä.` });
  }
  const nextSendItems = nextSend
    ? (await db.prepare("SELECT property_id FROM email_queue WHERE send_id = ? ORDER BY sort_order, id").bind(nextSend.id).all<{ property_id: number }>()).results.map((r) => r.property_id)
    : [];
  if (nextSend?.planned_date && daysSince(nextSend.planned_date) >= -3 && nextSendItems.length === 0)
    alerts.push({ level: "warn", property_id: null, roles: ["markkinointi"], text: `Sähköpostilähetys "${nextSend.title}" (${fmtFi(nextSend.planned_date)}) on tulossa, mutta siihen ei ole valittu yhtään kohdetta.` });
  if (nextSend?.planned_date && daysSince(nextSend.planned_date) > 0)
    alerts.push({ level: "warn", property_id: null, roles: ["markkinointi"], text: `Sähköpostilähetyksen "${nextSend.title}" päivä ${fmtFi(nextSend.planned_date)} on ohitettu. Merkitse se lähetetyksi tai siirrä.` });
  const candidates = queue.results.filter((q) => q.status === "ehdolla").length;
  if (candidates > 0 && !nextSend)
    alerts.push({ level: "info", property_id: null, roles: ["markkinointi"], text: `Sähköpostilistalle on ${candidates} ehdokasta, mutta tulevaa lähetystä ei ole suunniteltu.` });
  const order = { danger: 0, warn: 1, info: 2 };
  alerts.sort((a, b) => order[a.level] - order[b.level]);

  // Luvut
  const sold30 = props.results.filter((p) => p.status === "myyty" && p.sold_at && p.sold_at.slice(0, 10) >= addDays(t, -30));
  const saleDurations = props.results
    .filter((p) => p.status === "myyty" && p.sold_at && p.marketing_since && p.sold_at.slice(0, 10) >= addDays(t, -180))
    .map((p) => (Date.parse(p.sold_at!) - Date.parse(p.marketing_since!)) / 86400000)
    .filter((d) => d >= 0);
  const sumPrice = (s: string) => props.results.filter((p) => p.status === s).reduce((a, p) => a + (p.price ?? 0), 0);
  const activeIds = new Set(visible.map((p) => p.id));
  const activeChannels = [...chBy.entries()].filter(([pid]) => activeIds.has(pid)).flatMap(([, rows]) => rows);
  const overview: MarketingOverview = {
    summaries,
    alerts,
    upcoming: await calendarItems(db, t, addDays(t, 14)),
    next_send: nextSend ? { ...nextSend, property_ids: nextSendItems } : null,
    candidates,
    totals: {
      spend_eur: activeChannels.reduce((s, ch) => s + (ch.spend_eur ?? 0), 0),
      budget_eur: summaries.reduce((s, x) => s + (x.budget_eur ?? 0), 0),
      leads: [...activeIds].reduce((s, pid) => s + (autoData.leadsTotal.get(pid) ?? 0), 0),
      clicks: activeChannels.reduce((s, ch) => s + (ch.clicks ?? 0), 0),
      sold_30d: sold30.length,
      sold_value_30d: sold30.reduce((a, p) => a + (p.price ?? 0), 0),
      reserved_value: sumPrice("varattu"),
      marketing_value: sumPrice("markkinoinnissa"),
      avg_days_to_sale: saleDurations.length ? Math.round(saleDurations.reduce((a, b) => a + b, 0) / saleDurations.length) : null,
      views_7d: props.results.reduce((a, p) => a + p.views_7d, 0),
      views_prev_7d: props.results.reduce((a, p) => a + p.views_prev_7d, 0),
    },
  };
  return c.json(overview);
});

// ---------------------------------------------------------------------------
// Automaattinen data (mainosalustat, ActiveCampaign). Suojattu INGEST_TOKENilla,
// kuten WordPressin katselut. Kirjaukset tehdään tapahtumalokiin nimellä "Järjestelmä".
// ---------------------------------------------------------------------------

export const marketingIngest = new Hono<{ Bindings: Env; Variables: Vars }>();
marketingIngest.onError(handleError);

async function requireIngestToken(c: C, next: Next) {
  if (!ingestTokenOk(c.env.INGEST_TOKEN, c.req.header("authorization"))) throw new HttpError(401, "Virheellinen integraatiotunniste");
  await next();
}
marketingIngest.use("*", requireIngestToken);

async function findProperty(c: C, body: { property_id?: number; site_ref?: string; site_url?: string }) {
  const p = await c.env.DB.prepare(
    "SELECT id FROM properties WHERE id = ?1 OR (site_ref = ?2 AND ?2 IS NOT NULL) OR (site_url = ?3 AND ?3 IS NOT NULL) LIMIT 1",
  ).bind(Number(body.property_id ?? 0), body.site_ref ?? null, body.site_url ?? null).first<{ id: number }>();
  if (!p) throw new HttpError(404, "Kohdetta ei löytynyt");
  return p.id;
}

// Kanavan luvut: { property_id | site_ref | site_url, channel, status?, spend_eur?, impressions?, clicks?, leads?,
//                  budget_eur?, start_date?, end_date?, url?, external_ref? }
// Luvut ovat kampanjan kokonaismääriä (ei päivän lisäyksiä), joten saman tiedon voi lähettää uudelleen turvallisesti.
marketingIngest.post("/channel", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const channel = body.channel as Channel;
  if (!CHANNELS.includes(channel)) throw new HttpError(400, "Tuntematon kanava");
  const id = await findProperty(c, body);
  const patch = channelPatch(body);
  delete patch.notes;
  const { before, changed } = await upsertChannel(c, id, channel, patch, { auto: true });
  if (changed.includes("status") || !before)
    await log(c, "property", id, `päivitti kanavan ${CHANNEL_LABELS[channel]} automaattisesti${patch.status ? ` (${CHANNEL_STATUS_LABELS[patch.status as ChannelStatus]})` : ""}`, undefined, null);
  return c.json({ ok: true, property_id: id });
});

// Sähköpostilähetyksen luvut ActiveCampaignista: { ac_campaign_id, recipients?, opens?, clicks?, status?, sent_at? }
marketingIngest.post("/email-send", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const ref = text(body.ac_campaign_id);
  if (!ref) throw new HttpError(400, "ac_campaign_id puuttuu");
  const s = await c.env.DB.prepare("SELECT * FROM email_sends WHERE ac_campaign_id = ?").bind(ref).first<EmailSend>();
  if (!s) throw new HttpError(404, "Lähetystä ei löytynyt. Liitä ActiveCampaignin kampanjan tunniste lähetykseen CRM:ssä.");
  const patch = sendPatch(body);
  delete patch.title; delete patch.notes;
  if (patch.status === "lahetetty" && s.status !== "lahetetty") patch.sent_at = isDate(String(body.sent_at ?? "").slice(0, 10)) ? String(body.sent_at) : now();
  const cols = Object.keys(patch);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE email_sends SET ${[...cols.map((k) => `${k} = ?`), "data_source = 'auto'", "synced_at = ?"].join(", ")} WHERE id = ?`)
      .bind(...cols.map((k) => patch[k]), now(), s.id),
    ...(patch.status === "lahetetty" ? [c.env.DB.prepare("UPDATE email_queue SET status = 'lahetetty' WHERE send_id = ? AND status = 'valittu'").bind(s.id)] : []),
  ]);
  if (patch.status && patch.status !== s.status)
    await log(c, "email_send", s.id, `merkitsi lähetyksen tilaksi ${EMAIL_SEND_LABELS[patch.status as keyof typeof EMAIL_SEND_LABELS]} (${s.title})`, undefined, null);
  return c.json({ ok: true, send_id: s.id });
});
