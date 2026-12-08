// Google Ads Data Manager API: offline-konversiot (myös tehostetut konversiot liideille) ja Customer Match -asiakaslistat.
// Ei Google Adsin kehittäjätunnusta: pääsy samalla palvelutilillä kuin Drive (GOOGLE_SERVICE_ACCOUNT_JSON),
// kun palvelutilin sähköposti on lisätty Google Ads -tilin käyttäjäksi ja Data Manager API on otettu käyttöön.
// Dokumentaatio: https://developers.google.com/data-manager/api

import { serviceAccount, type DriveEnv } from "../drive";
import { AUDIENCE_PLATFORM_NAMES, type AudienceKey, type SignalConfig } from "../../shared/adSignals";
import { hashedIds, type SignalContact, type SignalEvent } from "./collect";

const BASE = "https://datamanager.googleapis.com/v1";
const SCOPE = "https://www.googleapis.com/auth/datamanager";

const b64url = (data: ArrayBuffer | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

let cached: { email: string; token: string; exp: number } | null = null;

async function accessToken(env: DriveEnv): Promise<string> {
  const sa = serviceAccount(env);
  if (!sa) throw new Error("Googlen palvelutilin avain puuttuu (GOOGLE_SERVICE_ACCOUNT_JSON).");
  if (cached && cached.email === sa.client_email && cached.exp > Date.now() + 60_000) return cached.token;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const iat = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: tokenUri, iat, exp: iat + 3600 }))}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64url(sig)}` }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json<{ access_token?: string; expires_in?: number; error?: string; error_description?: string }>().catch(() => ({} as { access_token?: string; expires_in?: number; error?: string; error_description?: string }));
  if (!res.ok || !data.access_token) throw new Error(`Google ei hyväksynyt palvelutilin avainta (${data.error_description ?? data.error ?? res.status}).`);
  cached = { email: sa.client_email, token: data.access_token, exp: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return data.access_token;
}

async function call<T>(env: DriveEnv, path: string, body: unknown): Promise<T> {
  const token = await accessToken(env);
  const res = await fetch(`${BASE}/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { error?: { message?: string; status?: string } };
      if (j.error?.message) msg = `${j.error.message}${j.error.status ? ` (${j.error.status})` : ""}`;
    } catch { /* ei JSONia */ }
    if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) msg = `Data Manager API ei ole käytössä Google Cloud -projektissa. Ota se käyttöön (ohje alla). Googlen viesti: ${msg}`;
    else if (res.status === 403 || /PERMISSION_DENIED/i.test(msg)) msg = `Palvelutilillä ei ole oikeutta Google Ads -tiliin. Lisää palvelutilin sähköposti Google Adsin käyttäjäksi. Googlen viesti: ${msg}`;
    throw new Error(`Google HTTP ${res.status}: ${msg}`.slice(0, 600));
  }
  return (text ? JSON.parse(text) : {}) as T;
}

const digits = (s: string) => s.replace(/\D/g, "");

function destination(cfg: SignalConfig["google"], productDestinationId: string) {
  const account = { accountType: "GOOGLE_ADS", accountId: digits(cfg.customer_id) };
  const login = digits(cfg.login_customer_id);
  return {
    operatingAccount: account,
    ...(login ? { loginAccount: { accountType: "GOOGLE_ADS", accountId: login } } : {}),
    productDestinationId: digits(productDestinationId),
  };
}

const GRANTED = { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" };

async function identifiers(contacts: SignalContact[]) {
  const out: { emailAddress?: string; phoneNumber?: string }[] = [];
  for (const c of contacts) {
    const h = await hashedIds(c, "google");
    if (h.em) out.push({ emailAddress: h.em });
    if (h.ph) out.push({ phoneNumber: h.ph });
  }
  return out.slice(0, 10);
}

/** Lähettää saman konversiotoiminnon tapahtumat (enintään 2000 kerralla). */
export async function sendGoogleEvents(env: DriveEnv, cfg: SignalConfig["google"], actionId: string, events: SignalEvent[], validateOnly = false) {
  if (!events.length) return;
  const body = {
    destinations: [destination(cfg, actionId)],
    encoding: "HEX",
    consent: GRANTED,
    validateOnly,
    events: await Promise.all(events.map(async (e) => {
      const ids = await identifiers(e.contacts.filter((c) => c.ok));
      return {
        transactionId: e.key,
        eventTimestamp: e.at,
        eventSource: "OTHER",
        ...(e.gclid ? { adIdentifiers: { gclid: e.gclid } } : {}),
        ...(ids.length ? { userData: { userIdentifiers: ids } } : {}),
        ...(e.value ? { conversionValue: e.value, currency: "EUR" } : {}),
        consent: GRANTED,
      };
    })),
  };
  await call(env, "events:ingest", body);
}

/** Luo Customer Match -asiakaslistan ja palauttaa sen tunnuksen. */
export async function createGoogleList(env: DriveEnv, cfg: SignalConfig["google"], key: AudienceKey): Promise<string> {
  const account = digits(cfg.customer_id);
  const login = digits(cfg.login_customer_id);
  const token = await accessToken(env);
  const res = await fetch(`${BASE}/accountTypes/GOOGLE_ADS/accounts/${account}/userLists`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json",
      ...(login ? { "login-account": `accountTypes/GOOGLE_ADS/accounts/${login}` } : {}),
    },
    body: JSON.stringify({
      displayName: AUDIENCE_PLATFORM_NAMES[key],
      description: "Asuntokauppa CRM päivittää listan automaattisesti. Vain markkinointiluvan antaneet.",
      membershipDuration: `${540 * 86400}s`,
      ingestedUserListInfo: { uploadKeyTypes: ["CONTACT_ID"], contactIdInfo: { dataSourceType: "DATA_SOURCE_TYPE_FIRST_PARTY" } },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Asiakaslistan luonti Google Adsiin epäonnistui (HTTP ${res.status}): ${text.slice(0, 300)}`);
  const j = JSON.parse(text) as { id?: string; name?: string };
  const id = j.id ?? j.name?.split("/").pop();
  if (!id) throw new Error("Google ei palauttanut asiakaslistan tunnusta.");
  return String(id);
}

export interface Member { em: string | null; ph: string | null }

function members(list: Member[]) {
  return list
    .map((m) => ({
      userData: { userIdentifiers: [...(m.em ? [{ emailAddress: m.em }] : []), ...(m.ph ? [{ phoneNumber: m.ph }] : [])] },
    }))
    .filter((m) => m.userData.userIdentifiers.length);
}

export async function addGoogleMembers(env: DriveEnv, cfg: SignalConfig["google"], listId: string, list: Member[]) {
  for (let i = 0; i < list.length; i += 10_000) {
    const chunk = members(list.slice(i, i + 10_000));
    if (!chunk.length) continue;
    await call(env, "audienceMembers:ingest", {
      destinations: [destination(cfg, listId)],
      encoding: "HEX",
      consent: GRANTED,
      termsOfService: { customerMatchTermsOfServiceStatus: "ACCEPTED" },
      audienceMembers: chunk,
    });
  }
}

export async function removeGoogleMembers(env: DriveEnv, cfg: SignalConfig["google"], listId: string, list: Member[]) {
  for (let i = 0; i < list.length; i += 10_000) {
    const chunk = members(list.slice(i, i + 10_000));
    if (!chunk.length) continue;
    await call(env, "audienceMembers:remove", { destinations: [destination(cfg, listId)], encoding: "HEX", audienceMembers: chunk });
  }
}

export const googleSaEmail = (env: DriveEnv) => serviceAccount(env)?.client_email ?? null;
