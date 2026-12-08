// Lähetysajo: CRM:n tapahtumat konversioina Google Adsiin ja Metaan sekä yleisöjen päivitys.
// Käynnistyy taustalla kirjautuneen käyttäjän pyynnön yhteydessä enintään 3 tunnin välein (ei cron-triggeriä,
// koska se kaatoi Cloudflaren julkaisun) tai Asetukset → Mainosalustat → "Lähetä nyt".

import {
  AUDIENCES, MAX_AGE_DAYS, SIGNAL_KINDS, mergeSignalConfig,
  type AudienceKey, type SignalConfig, type SignalPlatform, type SignalRunResult,
} from "../../shared/adSignals";
import { audienceContacts, collectEvents, eligible, hashedIds, type SignalEvent } from "./collect";
import { addGoogleMembers, createGoogleList, removeGoogleMembers, sendGoogleEvents, type Member } from "./google";
import { addMetaMembers, createMetaAudience, metaToken, removeMetaMembers, sendMetaEvents, type MetaEnv } from "./meta";

export type SignalEnv = MetaEnv & { DB: D1Database; GOOGLE_SERVICE_ACCOUNT_JSON?: string };

const CONFIG_KEY = "sig.config";
const MAX_PER_RUN = 500;
const MAX_ATTEMPTS = 3;

const nowIso = () => new Date().toISOString();
const daysAgoIso = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

export async function loadConfig(db: D1Database): Promise<SignalConfig> {
  const row = await db.prepare("SELECT value FROM integration_state WHERE key = ?").bind(CONFIG_KEY).first<{ value: string | null }>();
  let raw: unknown = null;
  try { raw = row?.value ? JSON.parse(row.value) : null; } catch { raw = null; }
  return mergeSignalConfig(raw);
}

export async function saveConfig(db: D1Database, cfg: SignalConfig) {
  await setState(db, CONFIG_KEY, JSON.stringify(cfg));
}

export async function setState(db: D1Database, key: string, value: string | null) {
  await db.prepare(
    `INSERT INTO integration_state (key, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3`,
  ).bind(key, value, nowIso()).run();
}

// ---------------------------------------------------------------------------
// Konversiot
// ---------------------------------------------------------------------------

/** Lähettämättömät, lähetyskelpoiset tapahtumat alustalle. */
export async function pendingFor(db: D1Database, platform: SignalPlatform, cfg: SignalConfig, events: SignalEvent[]) {
  const since = daysAgoIso(MAX_AGE_DAYS[platform]);
  const { results } = await db.prepare(
    "SELECT event_key FROM ad_signal_log WHERE platform = ? AND (status = 'sent' OR attempts >= ?)",
  ).bind(platform, MAX_ATTEMPTS).all<{ event_key: string }>();
  const done = new Set(results.map((r) => r.event_key));
  return events.filter((e) =>
    e.at >= since && !done.has(e.key) && eligible(e, platform) &&
    (platform === "google" ? !!cfg.google.actions[e.kind]?.trim() : cfg.meta.events[e.kind]),
  ).slice(0, MAX_PER_RUN);
}

async function mark(db: D1Database, platform: SignalPlatform, events: SignalEvent[], status: "sent" | "error", detail: string | null) {
  const stmts = events.map((e) => db.prepare(
    `INSERT INTO ad_signal_log (platform, event_key, kind, property_id, event_at, status, attempts, detail, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8)
     ON CONFLICT(platform, event_key) DO UPDATE SET status = ?6, attempts = ad_signal_log.attempts + 1, detail = ?7, updated_at = ?8`,
  ).bind(platform, e.key, e.kind, e.property_id, e.at, status, detail, nowIso()));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

async function runGoogleConversions(env: SignalEnv, cfg: SignalConfig, events: SignalEvent[]) {
  const pending = await pendingFor(env.DB, "google", cfg, events);
  let sent = 0, errors = 0;
  let message: string | undefined;
  for (const kind of SIGNAL_KINDS) {
    const group = pending.filter((e) => e.kind === kind);
    if (!group.length) continue;
    try {
      await sendGoogleEvents(env, cfg.google, cfg.google.actions[kind], group);
      await mark(env.DB, "google", group, "sent", null);
      sent += group.length;
    } catch (e) {
      message = errText(e);
      await mark(env.DB, "google", group, "error", message);
      errors += group.length;
    }
  }
  return { sent, errors, message };
}

async function runMetaConversions(env: SignalEnv, cfg: SignalConfig, events: SignalEvent[]) {
  const pending = await pendingFor(env.DB, "meta", cfg, events);
  if (!pending.length) return { sent: 0, errors: 0 };
  try {
    await sendMetaEvents(env, cfg.meta, pending, cfg.meta.test_event_code || undefined);
    // Testikoodilla lähetetyt näkyvät vain Events Managerin testinäkymässä. Niitä ei merkitä lähetetyiksi,
    // jotta ne lähtevät oikeina, kun testikoodi poistetaan.
    if (cfg.meta.test_event_code) return { sent: 0, errors: 0, message: `${pending.length} tapahtumaa lähetettiin testinä. Poista testikoodi, niin ne lähtevät oikeina.` };
    await mark(env.DB, "meta", pending, "sent", null);
    return { sent: pending.length, errors: 0 };
  } catch (e) {
    const message = errText(e);
    await mark(env.DB, "meta", pending, "error", message);
    return { sent: 0, errors: pending.length, message };
  }
}

// ---------------------------------------------------------------------------
// Yleisöt
// ---------------------------------------------------------------------------

interface Stored { contact_id: number; em: string | null; ph: string | null; added_at: string }

async function syncAudience(env: SignalEnv, platform: SignalPlatform, key: AudienceKey, cfg: SignalConfig): Promise<{ added: number; removed: number; created?: string }> {
  const db = env.DB;
  let id = platform === "google" ? cfg.google.lists[key]?.trim() : cfg.meta.audience_ids[key]?.trim();
  let created: string | undefined;
  if (!id) {
    id = platform === "google" ? await createGoogleList(env, cfg.google, key) : await createMetaAudience(env, key);
    created = id;
  }

  const people = (await audienceContacts(db, key)).filter((c) => c.ok);
  const desired = new Map<number, Member>();
  for (const c of people) {
    const h = await hashedIds(c, platform);
    if (h.em || h.ph) desired.set(c.id, h);
  }
  const { results: stored } = await db.prepare(
    "SELECT contact_id, em, ph, added_at FROM ad_audience_members WHERE platform = ? AND audience = ?",
  ).bind(platform, key).all<Stored>();
  const have = new Map(stored.map((s) => [s.contact_id, s]));
  // Googlen asiakaslistan jäsenyys vanhenee (540 pv), joten yli vuoden vanhat lisätään uudelleen.
  const refreshBefore = daysAgoIso(365);

  const add: [number, Member][] = [];
  const remove: Member[] = [];
  const removeIds: number[] = [];
  for (const [cid, m] of desired) {
    const s = have.get(cid);
    if (!s) { add.push([cid, m]); continue; }
    if (s.em !== m.em || s.ph !== m.ph) {
      remove.push({ em: s.em !== m.em ? s.em : null, ph: s.ph !== m.ph ? s.ph : null });
      add.push([cid, m]);
    } else if (platform === "google" && s.added_at < refreshBefore) add.push([cid, m]);
  }
  for (const s of stored) {
    if (!desired.has(s.contact_id)) { remove.push({ em: s.em, ph: s.ph }); removeIds.push(s.contact_id); }
  }

  const realRemove = remove.filter((m) => m.em || m.ph);
  if (realRemove.length) {
    if (platform === "google") await removeGoogleMembers(env, cfg.google, id, realRemove);
    else await removeMetaMembers(env, id, realRemove);
  }
  if (add.length) {
    if (platform === "google") await addGoogleMembers(env, cfg.google, id, add.map(([, m]) => m));
    else await addMetaMembers(env, id, add.map(([, m]) => m));
  }

  const now = nowIso();
  const stmts = [
    ...removeIds.map((cid) => db.prepare("DELETE FROM ad_audience_members WHERE platform = ? AND audience = ? AND contact_id = ?").bind(platform, key, cid)),
    ...add.map(([cid, m]) => db.prepare(
      `INSERT INTO ad_audience_members (platform, audience, contact_id, em, ph, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(platform, audience, contact_id) DO UPDATE SET em = ?4, ph = ?5, added_at = ?6`,
    ).bind(platform, key, cid, m.em, m.ph, now)),
  ];
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return { added: add.length, removed: removeIds.length, created };
}

async function runAudiences(env: SignalEnv, platform: SignalPlatform, cfg: SignalConfig) {
  let added = 0, removed = 0;
  let message: string | undefined;
  for (const key of AUDIENCES) {
    try {
      const r = await syncAudience(env, platform, key, cfg);
      added += r.added;
      removed += r.removed;
      if (r.created) {
        // Tallenna luodun listan tunnus heti, ettei seuraava ajo luo toista.
        const fresh = await loadConfig(env.DB);
        if (platform === "google") fresh.google.lists[key] = r.created; else fresh.meta.audience_ids[key] = r.created;
        await saveConfig(env.DB, fresh);
        if (platform === "google") cfg.google.lists[key] = r.created; else cfg.meta.audience_ids[key] = r.created;
      }
    } catch (e) {
      message = `${key === "ostajat" ? "Aiemmat ostajat" : "Sijoittajat"}: ${errText(e)}`;
    }
  }
  return { added, removed, message };
}

// ---------------------------------------------------------------------------
// Koko ajo
// ---------------------------------------------------------------------------

/** Tietokanta on päivitetty jo pyynnön alussa (worker/index.ts), joten tätä ei tarvitse tehdä täällä. */
export async function runSignals(env: SignalEnv): Promise<SignalRunResult> {
  const cfg = await loadConfig(env.DB);
  const result: SignalRunResult = { at: nowIso() };
  if (!cfg.enabled || !cfg.privacy_ack) {
    result.skipped = "Lähetys on pois päältä";
    return result;
  }
  const googleOn = cfg.google.conversions || cfg.google.audiences;
  const metaOn = cfg.meta.conversions || cfg.meta.audiences;
  const events = (cfg.google.conversions || cfg.meta.conversions)
    ? await collectEvents(env.DB, daysAgoIso(Math.max(MAX_AGE_DAYS.google, MAX_AGE_DAYS.meta)), cfg)
    : [];

  const messages: string[] = [];
  if (googleOn) {
    const r = { sent: 0, errors: 0, audience_added: 0, audience_removed: 0, message: undefined as string | undefined };
    if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) r.message = "Googlen palvelutilin avain puuttuu (GOOGLE_SERVICE_ACCOUNT_JSON).";
    else if (!cfg.google.customer_id.replace(/\D/g, "")) r.message = "Google Ads -asiakastunnus puuttuu.";
    else {
      if (cfg.google.conversions) Object.assign(r, await runGoogleConversions(env, cfg, events));
      if (cfg.google.audiences) {
        if (!cfg.google.cm_terms) r.message = "Hyväksy Customer Match -ehdot Google Adsissa ja ruksi kohta asetuksissa.";
        else {
          const a = await runAudiences(env, "google", cfg);
          r.audience_added = a.added;
          r.audience_removed = a.removed;
          r.message = r.message ?? a.message;
        }
      }
    }
    result.google = r;
    if (r.message) messages.push(`Google Ads: ${r.message}`);
  }
  if (metaOn) {
    const r = { sent: 0, errors: 0, audience_added: 0, audience_removed: 0, message: undefined as string | undefined };
    if (!metaToken(env)) r.message = "Metan pääsytunnus puuttuu.";
    else {
      if (cfg.meta.conversions) {
        if (!cfg.meta.dataset_id.replace(/\D/g, "")) r.message = "Tietojoukon (pikselin) tunnus puuttuu.";
        else Object.assign(r, await runMetaConversions(env, cfg, events));
      }
      if (cfg.meta.audiences) {
        const a = await runAudiences(env, "meta", cfg);
        r.audience_added = a.added;
        r.audience_removed = a.removed;
        r.message = r.message ?? a.message;
      }
    }
    result.meta = r;
    if (r.message) messages.push(`Meta: ${r.message}`);
  }

  await setState(env.DB, "sig.last", JSON.stringify(result));
  // Virhe jää näkyviin, kunnes jokin lähetys onnistuu (tyhjä ajo ei kuittaa vanhaa virhettä).
  const succeeded = [result.google, result.meta].some((r) => r && (r.sent > 0 || r.audience_added > 0 || r.audience_removed > 0));
  if (messages.length) await setState(env.DB, "sig.error", messages.join(" | ").slice(0, 900));
  else if (succeeded) await env.DB.prepare("DELETE FROM integration_state WHERE key = 'sig.error'").run();
  return result;
}

const BG_INTERVAL_MS = 3 * 60 * 60 * 1000;

/** Varaa vuoron yhdellä ehdollisella kirjoituksella (kuten mainoslukujen haku), joten rinnakkaiset pyynnöt eivät aja kahdesti. */
export async function maybeSignalsSync(env: SignalEnv, ctx: { waitUntil(p: Promise<unknown>): void }) {
  try {
    const now = new Date();
    const cutoff = new Date(now.getTime() - BG_INTERVAL_MS).toISOString();
    const res = await env.DB.prepare(
      `INSERT INTO integration_state (key, value, updated_at) VALUES ('sig.bg', 'running', ?1)
       ON CONFLICT(key) DO UPDATE SET value = 'running', updated_at = ?1 WHERE integration_state.updated_at < ?2`,
    ).bind(now.toISOString(), cutoff).run();
    if (!res.meta?.changes) return;
    ctx.waitUntil(runSignals(env).catch(async (e) => {
      console.error("Mainosalustojen lähetys epäonnistui", e);
      await setState(env.DB, "sig.error", errText(e)).catch(() => undefined);
    }));
  } catch (e) {
    console.error("Mainosalustojen lähetyksen varaus epäonnistui", e);
  }
}
