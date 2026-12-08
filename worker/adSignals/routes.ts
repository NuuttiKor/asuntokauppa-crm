// Asetukset → Mainosalustat: CRM:n tapahtumat konversioina ja yleisöt Google Adsiin ja Metaan.
//   GET  /api/ad-signals/status   tila, esikatselu, yleisöjen koot ja loki (kaikille kirjautuneille, ei henkilötietoja)
//   PATCH /api/ad-signals/config   asetukset (ylläpitäjä)
//   POST /api/ad-signals/ack      tietosuojatarkistuksen vahvistus (ylläpitäjä)
//   POST /api/ad-signals/check    yhteyden kokeilu ilman lähetystä (ylläpitäjä)
//   POST /api/ad-signals/run      lähetä nyt (ylläpitäjä)
// Jokainen muutos kirjataan tapahtumalokiin tekijän nimellä.

import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../../shared/constants";
import {
  AUDIENCES, AUDIENCE_LABELS, MAX_AGE_DAYS, SIGNAL_KINDS, SIGNAL_LABELS, mergeSignalConfig,
  type AudienceSize, type SignalConfig, type SignalLogRow, type SignalPreview, type SignalRunResult, type SignalStatus,
} from "../../shared/adSignals";
import { audienceContacts, collectEvents, eligible, type SignalEvent } from "./collect";
import { googleSaEmail, sendGoogleEvents } from "./google";
import { checkMeta, metaAccountSet, metaToken } from "./meta";
import { loadConfig, runSignals, saveConfig, type SignalEnv } from "./run";

type Vars = { user: User };
type C = Context<{ Bindings: SignalEnv; Variables: Vars }>;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const adSignals = new Hono<{ Bindings: SignalEnv; Variables: Vars }>();
adSignals.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: err instanceof Error ? err.message.slice(0, 400) : "Palvelinvirhe" }, 500);
});

const requireAdmin = (c: C) => {
  if (!c.get("user").is_admin) throw new HttpError(403, "Vain ylläpitäjä voi muuttaa mainosalustojen asetuksia");
};

/** Kirjaa valmiin lauseen tapahtumalokiin tekijän nimellä. */
async function log(c: C, kuvaus: string) {
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'ad_signals', 0, 'marketing', ?)")
    .bind(c.get("user").id, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

const daysAgoIso = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

adSignals.get("/status", async (c) => {
  const db = c.env.DB;
  const cfg = await loadConfig(db);
  // Esikatselu lasketaan kaikille lajeille, myös pois päältä oleville, jotta näkee mitä lähtisi.
  const all: SignalConfig = { ...cfg, google: { ...cfg.google }, meta: { ...cfg.meta } };
  const events = await collectEvents(db, daysAgoIso(MAX_AGE_DAYS.google), all);
  const [sentRows, memberRows, logRows, last, err] = await Promise.all([
    db.prepare("SELECT platform, kind, COUNT(*) AS n FROM ad_signal_log WHERE status = 'sent' GROUP BY platform, kind").all<{ platform: string; kind: string; n: number }>(),
    db.prepare("SELECT platform, audience, COUNT(*) AS n FROM ad_audience_members GROUP BY platform, audience").all<{ platform: string; audience: string; n: number }>(),
    db.prepare(
      `SELECT l.platform, l.kind, l.property_id, p.title AS property_title, l.event_at, l.status, l.detail, l.updated_at
       FROM ad_signal_log l LEFT JOIN properties p ON p.id = l.property_id ORDER BY l.updated_at DESC LIMIT 40`,
    ).all<SignalLogRow>(),
    db.prepare("SELECT value FROM integration_state WHERE key = 'sig.last'").first<{ value: string | null }>(),
    db.prepare("SELECT value, updated_at FROM integration_state WHERE key = 'sig.error'").first<{ value: string | null; updated_at: string }>(),
  ]);
  const sent = (p: string, k: string) => sentRows.results.find((r) => r.platform === p && r.kind === k)?.n ?? 0;
  const preview: SignalPreview[] = SIGNAL_KINDS.map((kind) => {
    const list = events.filter((e) => e.kind === kind);
    return {
      kind,
      total: list.length,
      eligible: list.filter((e) => eligible(e, "google") || eligible(e, "meta")).length,
      sent_google: sent("google", kind),
      sent_meta: sent("meta", kind),
    };
  });
  const audiences: AudienceSize[] = [];
  for (const key of AUDIENCES) {
    const people = await audienceContacts(db, key);
    const synced = (p: string) => memberRows.results.find((r) => r.platform === p && r.audience === key)?.n ?? 0;
    audiences.push({ key, total: people.length, with_consent: people.filter((p) => p.ok).length, synced_google: synced("google"), synced_meta: synced("meta") });
  }
  let lastRun: SignalRunResult | null = null;
  try { lastRun = last?.value ? JSON.parse(last.value) : null; } catch { lastRun = null; }
  const status: SignalStatus = {
    config: cfg,
    env: {
      google_key_set: !!c.env.GOOGLE_SERVICE_ACCOUNT_JSON,
      google_sa_email: googleSaEmail(c.env),
      meta_token_set: !!metaToken(c.env),
      meta_account_set: metaAccountSet(c.env),
    },
    preview,
    audiences,
    last_run: lastRun,
    last_error: err?.value ? { at: err.updated_at, message: err.value } : null,
    log: logRows.results,
  };
  return c.json(status);
});

const onOff = (b: boolean) => (b ? "päälle" : "pois päältä");

/** Kuvaa muutokset lokiin luettavana lauseena. */
function describeChanges(a: SignalConfig, b: SignalConfig): string[] {
  const out: string[] = [];
  if (a.enabled !== b.enabled) out.push(`kytki mainosalustoille lähetyksen ${onOff(b.enabled)}`);
  if (a.google.conversions !== b.google.conversions) out.push(`kytki Google Adsin konversiot ${onOff(b.google.conversions)}`);
  if (a.google.audiences !== b.google.audiences) out.push(`kytki Google Adsin asiakaslistat ${onOff(b.google.audiences)}`);
  if (a.meta.conversions !== b.meta.conversions) out.push(`kytki Metan konversiot ${onOff(b.meta.conversions)}`);
  if (a.meta.audiences !== b.meta.audiences) out.push(`kytki Metan yleisöt ${onOff(b.meta.audiences)}`);
  if (a.deal_value !== b.deal_value) out.push(b.deal_value === "price" ? "lähettää kaupan arvona kauppahinnan" : "lähettää kaupat ilman arvoa");
  if (a.google.cm_terms !== b.google.cm_terms) out.push(b.google.cm_terms ? "merkitsi Googlen Customer Match -ehdot hyväksytyiksi" : "poisti Customer Match -ehtojen hyväksynnän");
  for (const k of SIGNAL_KINDS) {
    if (a.google.actions[k] !== b.google.actions[k]) out.push(`asetti Google Adsin konversiotoiminnon (${SIGNAL_LABELS[k]}): ${b.google.actions[k] || "ei lähetetä"}`);
    if (a.meta.events[k] !== b.meta.events[k]) out.push(`${b.meta.events[k] ? "otti" : "poisti"} Metan tapahtuman ${SIGNAL_LABELS[k]} ${b.meta.events[k] ? "käyttöön" : "käytöstä"}`);
  }
  for (const k of AUDIENCES) {
    if (a.google.lists[k] !== b.google.lists[k]) out.push(`asetti Google Adsin listan ${AUDIENCE_LABELS[k]}: ${b.google.lists[k] || "luodaan automaattisesti"}`);
    if (a.meta.audience_ids[k] !== b.meta.audience_ids[k]) out.push(`asetti Metan yleisön ${AUDIENCE_LABELS[k]}: ${b.meta.audience_ids[k] || "luodaan automaattisesti"}`);
  }
  if (a.google.customer_id !== b.google.customer_id) out.push(`asetti Google Ads -asiakastunnuksen ${b.google.customer_id || "(tyhjä)"}`);
  if (a.google.login_customer_id !== b.google.login_customer_id) out.push(`asetti Google Adsin hallinnoijatilin ${b.google.login_customer_id || "(ei)"}`);
  if (a.meta.dataset_id !== b.meta.dataset_id) out.push(`asetti Metan tietojoukon ${b.meta.dataset_id || "(tyhjä)"}`);
  if (a.meta.test_event_code !== b.meta.test_event_code) out.push(b.meta.test_event_code ? "otti Metan testikoodin käyttöön" : "poisti Metan testikoodin");
  return out;
}

const clean = (s: unknown, max = 40) => (typeof s === "string" ? s.trim().slice(0, max) : "");
const idOnly = (s: unknown) => clean(s).replace(/[^\d-]/g, "");

adSignals.patch("/config", async (c) => {
  requireAdmin(c);
  const before = await loadConfig(c.env.DB);
  const body = mergeSignalConfig(await c.req.json().catch(() => ({})));
  // Vahvistusta ei voi asettaa tällä reitillä; se säilyy ennallaan.
  const next: SignalConfig = {
    ...body,
    privacy_ack: before.privacy_ack,
    google: {
      ...body.google,
      customer_id: idOnly(body.google.customer_id),
      login_customer_id: idOnly(body.google.login_customer_id),
      actions: Object.fromEntries(SIGNAL_KINDS.map((k) => [k, idOnly(body.google.actions[k])])) as SignalConfig["google"]["actions"],
      lists: Object.fromEntries(AUDIENCES.map((k) => [k, idOnly(body.google.lists[k])])) as SignalConfig["google"]["lists"],
      cm_terms: !!body.google.cm_terms,
    },
    meta: {
      ...body.meta,
      dataset_id: idOnly(body.meta.dataset_id),
      audience_ids: Object.fromEntries(AUDIENCES.map((k) => [k, idOnly(body.meta.audience_ids[k])])) as SignalConfig["meta"]["audience_ids"],
      test_event_code: clean(body.meta.test_event_code, 30).replace(/[^\w]/g, ""),
    },
  };
  if (next.enabled && !next.privacy_ack) throw new HttpError(400, "Vahvista ensin tietosuojan tarkistus.");
  const changes = describeChanges(before, next);
  await saveConfig(c.env.DB, next);
  if (changes.length) await log(c, changes.join(", "));
  return c.json({ ok: true, config: next });
});

adSignals.post("/ack", async (c) => {
  requireAdmin(c);
  const cfg = await loadConfig(c.env.DB);
  const { confirm } = await c.req.json<{ confirm?: boolean }>().catch(() => ({ confirm: false }));
  cfg.privacy_ack = confirm ? { by: c.get("user").name, at: new Date().toISOString() } : null;
  if (!confirm) cfg.enabled = false;
  await saveConfig(c.env.DB, cfg);
  await log(c, confirm ? "vahvisti mainosalustoille lähetyksen tietosuojatarkistuksen" : "perui mainosalustoille lähetyksen tietosuojavahvistuksen ja kytki lähetyksen pois");
  return c.json({ ok: true, config: cfg });
});

adSignals.post("/check", async (c) => {
  requireAdmin(c);
  const cfg = await loadConfig(c.env.DB);
  const out: { google?: string; meta?: string } = {};
  if (cfg.google.conversions || cfg.google.audiences || cfg.google.customer_id) {
    try {
      const kind = SIGNAL_KINDS.find((k) => cfg.google.actions[k]);
      if (!cfg.google.customer_id) throw new Error("Asiakastunnus puuttuu");
      if (!kind) throw new Error("Lisää ainakin yhden konversiotoiminnon tunnus");
      // validateOnly: Google tarkistaa pyynnön mutta ei tallenna mitään.
      const probe: SignalEvent = {
        key: `testi:${Date.now()}`, kind, at: new Date(Date.now() - 3600_000).toISOString(), property_id: null, value: null,
        contacts: [{ id: 0, email: "testi@example.com", phone: null, ok: true }], gclid: null, fbclid: null, fbclid_at: null,
      };
      await sendGoogleEvents(c.env, cfg.google, cfg.google.actions[kind], [probe], true);
      out.google = "Yhteys toimii: Google hyväksyi koepyynnön (mitään ei tallennettu).";
    } catch (e) {
      out.google = `Ei toimi: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (cfg.meta.conversions || cfg.meta.audiences || cfg.meta.dataset_id) {
    try {
      out.meta = `Yhteys toimii: ${await checkMeta(c.env, cfg.meta)}.`;
    } catch (e) {
      out.meta = `Ei toimi: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (!out.google && !out.meta) out.google = "Täytä ensin Google Adsin tai Metan tunnukset.";
  await log(c, "kokeili mainosalustojen yhteyttä");
  return c.json(out);
});

adSignals.post("/run", async (c) => {
  requireAdmin(c);
  const result = await runSignals(c.env);
  await log(c, "lähetti CRM:n tapahtumat ja yleisöt mainosalustoille");
  return c.json(result);
});
