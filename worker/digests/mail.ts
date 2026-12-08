// Sähköpostin lähetys koosteille. Kaksi vaihtoehtoa, joista käytetään ensimmäistä asetettua:
//  1) Resend: Workerin Secret RESEND_API_KEY ja muuttuja RESEND_FROM (esim. "Asuntokauppa.com <raportit@asuntokauppa.com>").
//  2) Google Workspace (Gmail): sama palvelutili kuin Drivessa (GOOGLE_SERVICE_ACCOUNT_JSON). Ylläpitäjä antaa
//     Google Adminissa palvelutilille toimialueen laajuisen luvan (domain-wide delegation) laajuudella gmail.send,
//     ja CRM lähettää viestit valitun @ap-kodit.fi-käyttäjän nimissä. Viestit näkyvät lähettäjän Lähetetyt-kansiossa.
import type { MailStatus } from "../../shared/digests";

export type MailEnv = {
  DB: D1Database;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
};

export interface OutgoingMail {
  from: string;            // lähettäjän osoite (Gmail: tämän käyttäjän nimissä)
  fromName: string;
  to: string[];
  cc?: string[];
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
}

type ServiceAccount = { client_email: string; private_key: string; client_id?: string; token_uri?: string };

function serviceAccount(env: MailEnv): ServiceAccount | null {
  const raw = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  try {
    const sa = JSON.parse(raw) as ServiceAccount;
    return sa.client_email && sa.private_key ? sa : null;
  } catch {
    return null;
  }
}

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";

export function mailStatus(env: MailEnv, sender: string | null): MailStatus {
  const sa = serviceAccount(env);
  const base = { service_account: sa?.client_email ?? null, service_account_client_id: sa?.client_id ?? null };
  if (env.RESEND_API_KEY?.trim()) {
    if (!env.RESEND_FROM?.trim()) return { ...base, provider: "resend", ready: false, problem: "Lisää Workerin muuttuja RESEND_FROM (lähettäjän osoite)." };
    return { ...base, provider: "resend", ready: true, problem: null };
  }
  if (sa) {
    if (!sender) return { ...base, provider: "gmail", ready: false, problem: "Valitse koosteiden lähettäjän osoite (kohta 3)." };
    return { ...base, provider: "gmail", ready: true, problem: null };
  }
  return { ...base, provider: null, ready: false, problem: "Sähköpostin lähetystä ei ole vielä kytketty." };
}

// ---------------------------------------------------------------------------
// Apufunktiot
// ---------------------------------------------------------------------------

const enc = new TextEncoder();

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const b64url = (data: ArrayBuffer | Uint8Array | string) =>
  b64(typeof data === "string" ? enc.encode(data) : new Uint8Array(data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Otsakkeen teksti RFC 2047 -muodossa, jos siinä on muita kuin ASCII-merkkejä. */
function headerText(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(enc.encode(s))}?=`;
}
const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const addr = (name: string, email: string) => {
  const n = clean(name).replace(/["\\]/g, "'");
  return `${/^[\x20-\x7e]*$/.test(n) ? `"${n}"` : headerText(n)} <${clean(email)}>`;
};

/** Base64 rivitettynä 76 merkin riveiksi (MIME). */
const wrap76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n");

export function buildMime(m: OutgoingMail): string {
  const boundary = `b_${crypto.randomUUID().replace(/-/g, "")}`;
  const headers = [
    `From: ${addr(m.fromName, m.from)}`,
    `To: ${m.to.map(clean).join(", ")}`,
    ...(m.cc?.length ? [`Cc: ${m.cc.map(clean).join(", ")}`] : []),
    ...(m.replyTo ? [`Reply-To: ${clean(m.replyTo)}`] : []),
    `Subject: ${headerText(clean(m.subject))}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(enc.encode(body)))}`;
  return `${headers.join("\r\n")}\r\n\r\n${part("text/plain", m.text)}\r\n${part("text/html", m.html)}\r\n--${boundary}--\r\n`;
}

// ---------------------------------------------------------------------------
// Gmail (Google Workspace, palvelutili + domain-wide delegation)
// ---------------------------------------------------------------------------

const tokenCache = new Map<string, { token: string; exp: number }>();

async function gmailToken(sa: ServiceAccount, subject: string): Promise<string> {
  const key = `${sa.client_email}|${subject.toLowerCase()}`;
  const hit = tokenCache.get(key);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const iat = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({
    iss: sa.client_email, sub: subject, scope: GMAIL_SCOPE, aud: tokenUri, iat, exp: iat + 3600,
  }))}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, enc.encode(unsigned));
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64url(sig)}` }),
  });
  const data = await res.json<{ access_token?: string; expires_in?: number; error?: string; error_description?: string }>()
    .catch(() => ({} as { access_token?: string; expires_in?: number; error?: string; error_description?: string }));
  if (!res.ok || !data.access_token) {
    if (data.error === "unauthorized_client") {
      throw new Error("Google ei ole vielä antanut palvelutilille lupaa lähettää postia. Lisää lupa Google Adminissa (ohje Koosteet-sivulla).");
    }
    if (data.error === "invalid_grant" && /invalid email|not found|user/i.test(data.error_description ?? "")) {
      throw new Error(`Lähettäjää ${subject} ei löydy Google Workspacesta. Valitse lähettäjäksi organisaation osoite.`);
    }
    throw new Error(`Google ei hyväksynyt lähetystä (${data.error_description ?? data.error ?? res.status}).`);
  }
  tokenCache.set(key, { token: data.access_token, exp: Date.now() + (data.expires_in ?? 3600) * 1000 });
  return data.access_token;
}

async function sendGmail(sa: ServiceAccount, m: OutgoingMail): Promise<void> {
  const token = await gmailToken(sa, m.from);
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: b64url(buildMime(m)) }),
  });
  if (res.ok) return;
  const t = await res.text();
  if (/has not been used|is disabled|SERVICE_DISABLED/i.test(t)) {
    throw new Error("Gmail API ei ole päällä Google Cloud -projektissa asuntokauppa-crm. Ota se käyttöön (ohje Koosteet-sivulla).");
  }
  throw new Error(`Gmail vastasi virheellä ${res.status}: ${t.slice(0, 200)}`);
}

// ---------------------------------------------------------------------------
// Resend
// ---------------------------------------------------------------------------

async function sendResend(env: MailEnv, m: OutgoingMail): Promise<void> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY!.trim()}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.RESEND_FROM!.trim(), to: m.to, cc: m.cc?.length ? m.cc : undefined,
      reply_to: m.replyTo ?? undefined, subject: m.subject, html: m.html, text: m.text,
    }),
  });
  if (!res.ok) throw new Error(`Resend vastasi virheellä ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/** Lähettää viestin. Heittää selkokielisen virheen, jos lähetys ei onnistu. */
export async function sendMail(env: MailEnv, sender: string | null, m: Omit<OutgoingMail, "from"> & { from?: string | null }): Promise<void> {
  const status = mailStatus(env, sender);
  if (!status.ready) throw new Error(status.problem ?? "Sähköpostin lähetystä ei ole kytketty.");
  const to = [...new Set(m.to.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  if (!to.length) throw new Error("Ei vastaanottajia.");
  const cc = [...new Set((m.cc ?? []).map((x) => x.trim().toLowerCase()).filter((x) => x && !to.includes(x)))];
  if (status.provider === "resend") return sendResend(env, { ...m, from: env.RESEND_FROM!, to, cc });
  // Gmail: lähetetään pyydetyn henkilön nimissä, jos hän on samassa organisaatiossa kuin oletuslähettäjä.
  const domain = (e: string) => e.split("@")[1]?.toLowerCase();
  const from = m.from && domain(m.from) === domain(sender!) ? m.from : sender!;
  try {
    await sendGmail(serviceAccount(env)!, { ...m, from, to, cc });
  } catch (e) {
    // Jos henkilön nimissä lähettäminen ei onnistu (esim. tili ei ole Workspacessa), yritetään oletuslähettäjällä.
    if (from !== sender) await sendGmail(serviceAccount(env)!, { ...m, from: sender!, to, cc, replyTo: m.replyTo ?? from });
    else throw e;
  }
}
