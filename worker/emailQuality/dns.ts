// Verkkotunnuksen sähköpostikelpoisuus DNS:stä (Cloudflaren DNS-over-HTTPS, 1.1.1.1).
// Tulos tallennetaan email_domains-tauluun viikoksi, joten sama verkkotunnus kysytään harvoin.
//
//   ok        verkkotunnuksella on MX-tietue (tai A-tietue, jolloin posti toimitetaan siihen)
//   nomx      verkkotunnus on olemassa, mutta ei vastaanota sähköpostia (ei MX/A tai "null MX")
//   nxdomain  verkkotunnusta ei ole olemassa
//   disposable MX-palvelin kuuluu kertakäyttöpalvelulle
//   unknown   DNS ei vastannut ajoissa → ei estetä (oikeaa liidiä ei hukata katkon takia)
import { isDisposableDomain } from "./check";

export type DomainStatus = "ok" | "nomx" | "nxdomain" | "disposable" | "unknown";

const DOH = "https://cloudflare-dns.com/dns-query";
const CACHE_DAYS = 7;
const BIG_PROVIDERS = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.fi", "outlook.com", "live.com", "msn.com", "icloud.com",
  "me.com", "yahoo.com", "luukku.com", "pp.inet.fi", "kolumbus.fi", "welho.com", "elisanet.fi", "netti.fi",
  "suomi24.fi", "saunalahti.fi", "dnainternet.net", "protonmail.com", "proton.me", "gmx.com", "aol.com",
]);

type DohAnswer = { type: number; data: string };
type DohResponse = { Status: number; Answer?: DohAnswer[] };

async function doh(name: string, type: "MX" | "A" | "AAAA", timeoutMs: number): Promise<DohResponse | null> {
  try {
    const res = await fetch(`${DOH}?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as DohResponse;
  } catch {
    return null;
  }
}

/** Kysyy DNS:ltä suoraan (ilman välimuistia). */
export async function lookupDomain(domain: string, timeoutMs = 2500): Promise<DomainStatus> {
  if (BIG_PROVIDERS.has(domain)) return "ok";
  const mx = await doh(domain, "MX", timeoutMs);
  if (!mx) return "unknown";
  if (mx.Status === 3) return "nxdomain";
  if (mx.Status !== 0) return "unknown";
  const hosts = (mx.Answer ?? []).filter((a) => a.type === 15)
    .map((a) => a.data.trim().split(/\s+/).pop()!.replace(/\.$/, "").toLowerCase());
  if (hosts.length) {
    if (hosts.every((h) => h === "" || h === ".")) return "nomx"; // RFC 7505 null MX: ei vastaanota postia
    if (hosts.some((h) => h && isDisposableDomain(h))) return "disposable";
    return "ok";
  }
  // Ei MX-tietuetta: posti toimitetaan A/AAAA-osoitteeseen, jos sellainen on.
  const a = await doh(domain, "A", timeoutMs);
  if (!a) return "unknown";
  if ((a.Answer ?? []).some((x) => x.type === 1)) return "ok";
  const aaaa = await doh(domain, "AAAA", timeoutMs);
  if (!aaaa) return "unknown";
  return (aaaa.Answer ?? []).some((x) => x.type === 28) ? "ok" : "nomx";
}

/** Välimuistin kautta. Tuntematonta tulosta ei tallenneta. */
export async function domainStatus(db: D1Database, domain: string, timeoutMs = 2500): Promise<DomainStatus> {
  const since = new Date(Date.now() - CACHE_DAYS * 86_400_000).toISOString();
  const row = await db.prepare("SELECT status FROM email_domains WHERE domain = ? AND checked_at >= ?")
    .bind(domain, since).first<{ status: DomainStatus }>();
  if (row) return row.status;
  const status = await lookupDomain(domain, timeoutMs);
  if (status !== "unknown") {
    await db.prepare(
      `INSERT INTO email_domains (domain, status, checked_at) VALUES (?, ?, ?)
       ON CONFLICT(domain) DO UPDATE SET status = excluded.status, checked_at = excluded.checked_at`,
    ).bind(domain, status, new Date().toISOString()).run();
  }
  return status;
}

export const DOMAIN_STATUS_REASON: Record<Exclude<DomainStatus, "ok" | "unknown">, string> = {
  nxdomain: "Verkkotunnusta ei ole olemassa",
  nomx: "Verkkotunnus ei vastaanota sähköpostia",
  disposable: "Sähköposti kulkee kertakäyttöpalvelun kautta",
};
