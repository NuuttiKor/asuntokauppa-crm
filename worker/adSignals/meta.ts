// Meta: Conversions API (CRM:n tapahtumat tietojoukkoon) ja asiakaslistayleisöt (Custom Audiences).
// Tunnus: META_CAPI_TOKEN (Secret, valinnainen) tai sama META_ACCESS_TOKEN kuin mainoslukujen haussa.
// Yleisöt vaativat tunnukselle oikeuden ads_management ja mainostilin META_AD_ACCOUNT_ID.
// Dokumentaatio: https://developers.facebook.com/docs/marketing-api/conversions-api ja .../audiences/guides/custom-audiences

import { AUDIENCE_PLATFORM_NAMES, META_EVENT_NAMES, type AudienceKey, type SignalConfig } from "../../shared/adSignals";
import { hashedIds, sha256Hex, type SignalEvent } from "./collect";
import type { Member } from "./google";

export interface MetaEnv {
  META_ACCESS_TOKEN?: string;
  META_CAPI_TOKEN?: string;
  META_AD_ACCOUNT_ID?: string;
  META_API_VERSION?: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
export const metaToken = (env: MetaEnv) => str(env.META_CAPI_TOKEN) || str(env.META_ACCESS_TOKEN);
const version = (env: MetaEnv) => (/^v\d+\.\d+$/.test(str(env.META_API_VERSION)) ? str(env.META_API_VERSION) : "v26.0");
const adAccount = (env: MetaEnv) => {
  const n = str(env.META_AD_ACCOUNT_ID).replace(/^act_/i, "").replace(/\D/g, "");
  return n ? `act_${n}` : "";
};

async function graph<T>(env: MetaEnv, method: "GET" | "POST" | "DELETE", path: string, params: Record<string, unknown>): Promise<T> {
  const token = metaToken(env);
  if (!token) throw new Error("Metan pääsytunnus puuttuu (META_CAPI_TOKEN tai META_ACCESS_TOKEN).");
  const url = new URL(`https://graph.facebook.com/${version(env)}/${path}`);
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    const s = typeof v === "string" ? v : JSON.stringify(v);
    if (method === "GET") url.searchParams.set(k, s); else form.set(k, s);
  }
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(method === "GET" ? {} : { "content-type": "application/x-www-form-urlencoded" }) },
    body: method === "GET" ? undefined : form,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string } };
      if (j.error?.message) msg = `${j.error.error_user_msg ?? j.error.message}${j.error.code ? ` (koodi ${j.error.code}${j.error.error_subcode ? `/${j.error.error_subcode}` : ""})` : ""}`;
      if (j.error?.error_subcode === 1870090) msg = `Asiakasyleisöjen käyttöehdot on hyväksyttävä ensin (ohje alla). ${msg}`;
    } catch { /* ei JSONia */ }
    throw new Error(`Meta HTTP ${res.status}: ${msg}`.split(token).join("***").slice(0, 600));
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** Lähettää tapahtumat tietojoukkoon (enintään 1000 kerralla). */
export async function sendMetaEvents(env: MetaEnv, cfg: SignalConfig["meta"], events: SignalEvent[], testCode?: string) {
  for (let i = 0; i < events.length; i += 500) {
    const chunk = events.slice(i, i + 500);
    const data = await Promise.all(chunk.map(async (e) => {
      const people = e.contacts.filter((c) => c.ok);
      const em: string[] = [];
      const ph: string[] = [];
      for (const c of people) {
        const h = await hashedIds(c, "meta");
        if (h.em) em.push(h.em);
        if (h.ph) ph.push(h.ph);
      }
      const ext = await Promise.all(people.map((c) => sha256Hex(`asuntokauppa-crm-${c.id}`)));
      const userData: Record<string, unknown> = { external_id: ext, country: [await sha256Hex("fi")] };
      if (em.length) userData.em = em;
      if (ph.length) userData.ph = ph;
      if (e.fbclid) userData.fbc = `fb.1.${new Date(e.fbclid_at ?? e.at).getTime()}.${e.fbclid}`;
      return {
        event_name: META_EVENT_NAMES[e.kind],
        event_time: Math.floor(new Date(e.at).getTime() / 1000),
        event_id: `crm-${e.key}`,
        action_source: "system_generated",
        user_data: userData,
        custom_data: {
          ...(e.value ? { value: e.value, currency: "EUR" } : {}),
          ...(e.property_id ? { content_ids: [String(e.property_id)], content_type: "home_listing" } : {}),
          crm_event: e.kind,
        },
      };
    }));
    await graph(env, "POST", `${str(cfg.dataset_id).replace(/\D/g, "")}/events`, { data, test_event_code: testCode || undefined });
  }
}

/** Tarkistaa tunnuksen ja tietojoukon (ei lähetä mitään). */
export async function checkMeta(env: MetaEnv, cfg: SignalConfig["meta"]) {
  const out: string[] = [];
  if (cfg.dataset_id) {
    const d = await graph<{ name?: string; id: string }>(env, "GET", str(cfg.dataset_id).replace(/\D/g, ""), { fields: "name" });
    out.push(`Tietojoukko löytyi: ${d.name ?? d.id}`);
  }
  if (cfg.audiences) {
    const acc = adAccount(env);
    if (!acc) throw new Error("Mainostilin tunnus puuttuu (META_AD_ACCOUNT_ID).");
    await graph(env, "GET", `${acc}/customaudiences`, { fields: "id,name", limit: 1 });
    out.push("Mainostilin yleisöt luettavissa");
  }
  return out.join(". ") || "Tunnus toimii";
}

export async function createMetaAudience(env: MetaEnv, key: AudienceKey): Promise<string> {
  const acc = adAccount(env);
  if (!acc) throw new Error("Mainostilin tunnus puuttuu (META_AD_ACCOUNT_ID).");
  const r = await graph<{ id: string }>(env, "POST", `${acc}/customaudiences`, {
    name: AUDIENCE_PLATFORM_NAMES[key],
    subtype: "CUSTOM",
    description: "Asuntokauppa CRM päivittää yleisön automaattisesti. Vain markkinointiluvan antaneet.",
    customer_file_source: "USER_PROVIDED_ONLY",
  });
  return r.id;
}

function payload(list: Member[]) {
  return { schema: ["EMAIL", "PHONE"], data: list.filter((m) => m.em || m.ph).map((m) => [m.em ?? "", m.ph ?? ""]) };
}

export async function addMetaMembers(env: MetaEnv, audienceId: string, list: Member[]) {
  for (let i = 0; i < list.length; i += 10_000) {
    const p = payload(list.slice(i, i + 10_000));
    if (p.data.length) await graph(env, "POST", `${audienceId}/users`, { payload: p });
  }
}

export async function removeMetaMembers(env: MetaEnv, audienceId: string, list: Member[]) {
  for (let i = 0; i < list.length; i += 10_000) {
    const p = payload(list.slice(i, i + 10_000));
    if (p.data.length) await graph(env, "DELETE", `${audienceId}/users`, { payload: p });
  }
}

export const metaAccountSet = (env: MetaEnv) => !!adAccount(env);
