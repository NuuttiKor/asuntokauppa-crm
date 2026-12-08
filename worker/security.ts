// Tietoturvan yhteiset palat: integraatiotunnisteen tarkistus, tietoturvaotsakkeet,
// toisen sivuston lähettämien pyyntöjen esto (CSRF) ja henkilötietojen katselu- ja vientiloki.

import type { Context, Next } from "hono";
import { safeEqual } from "./integrations/util";

/** Bearer-tunnisteen vakioaikainen vertailu INGEST_TOKENiin. Tyhjä tai puuttuva tunniste ei kelpaa koskaan. */
export function ingestTokenOk(expected: string | undefined, authorization: string | undefined | null): boolean {
  const given = (authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  return !!expected && !!given && safeEqual(given, expected);
}

/** Onko pyyntö tehty paikallisesta kehitysympäristöstä (wrangler dev / vite)? */
export function isLocalRequest(url: string): boolean {
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/**
 * Rajapinnan vastauksiin: ei välimuistiin (henkilötietoja ei jää selaimen tai välityspalvelimen
 * välimuistiin), ei kehyksiin, ei sisältötyypin arvailua.
 */
export async function apiSecurityHeaders(c: Context, next: Next) {
  await next();
  const h = c.res.headers;
  if (!h.has("cache-control")) h.set("Cache-Control", "no-store");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Referrer-Policy", "no-referrer");
  h.set("Strict-Transport-Security", "max-age=31536000");
  h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Kirjautuminen kulkee evästeessä (CF_Authorization), joten selain liittäisi sen myös toiselta
 * sivustolta lähetettyyn lomakkeeseen. Muuttavat pyynnöt hyväksytään vain CRM:n omalta sivulta.
 */
export function sameOriginOnly(c: Context): string | null {
  if (SAFE_METHODS.has(c.req.method)) return null;
  const site = c.req.header("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return "Pyyntö tuli toiselta sivustolta";
  const origin = c.req.header("origin");
  if (origin && origin !== "null" && origin !== new URL(c.req.url).origin) return "Pyyntö tuli toiselta sivustolta";
  if (origin === "null") return "Pyyntö tuli toiselta sivustolta";
  return null;
}

// ---------------------------------------------------------------------------
// Katselu- ja vientiloki: kuka avasi henkilön, liidin, kauppakirjan tai Drive-tiedoston,
// ja kuka vei tietoja (CSV). Ei näy tapahtumavirrassa, ylläpitäjä näkee sen Tiimi-sivulla.
// ---------------------------------------------------------------------------

const AUDITED: { re: RegExp; what: string }[] = [
  { re: /^\/api\/contacts\/\d+(\/.*)?$/, what: "henkilö" },
  { re: /^\/api\/contacts$/, what: "henkilölista" },
  { re: /^\/api\/leads\/\d+$/, what: "liidi" },
  { re: /^\/api\/sales\/buyers$/, what: "ostajat" },
  { re: /^\/api\/sales\/deals$/, what: "kaupat" },
  { re: /^\/api\/sales\/profiles\/\d+$/, what: "hakutoive" },
  { re: /^\/api\/sales\/contract-prefill\/\d+$/, what: "kauppakirjan esitäyttö" },
  { re: /^\/api\/sales\/drive\/file\/[^/]+$/, what: "Drive-tiedosto" },
  { re: /^\/api\/contracts\/\d+$/, what: "kauppakirja" },
  { re: /\.csv$/, what: "CSV-vienti" },
];

export function auditTarget(path: string): string | null {
  for (const a of AUDITED) if (a.re.test(path)) return a.what;
  return null;
}

export async function writeAudit(
  db: D1Database,
  entry: { userId: number; method: string; path: string; query: string; what: string; status: number; ip: string | null },
) {
  await db
    .prepare("INSERT INTO access_log (user_id, method, path, query, what, status, ip) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(entry.userId, entry.method, entry.path, entry.query.slice(0, 300), entry.what, entry.status, entry.ip)
    .run();
}
