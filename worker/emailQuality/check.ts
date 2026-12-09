// Sähköpostiosoitteen laatutarkistus ilman verkkoa (puhdas funktio, testattavissa).
//
// Tulos:
//   esto        osoite ei voi kuulua oikealle asiakkaalle: virheellinen muoto tai kertakäyttöpalvelu
//               (esim. gyqlowpmlcrdbyymjg@jbsze.com). Sivustolta tullut liidi pysäytetään.
//   epailyttava osoite näyttää koneen keksimältä tai kirjoitusvirheeltä (esim. gmial.com). Liidi tulee
//               CRM:ään, mutta siihen tulee varoitus ja se näkyy tarkistettavien listalla.
//   ok          ei huomautettavaa.
//
// Verkkotunnuksen olemassaolo (MX-tietue) tarkistetaan erikseen (dns.ts), koska se vaatii verkkokutsun.
import { DISPOSABLE_DOMAINS_RAW } from "./disposableDomains";

export type EmailVerdict = "ok" | "epailyttava" | "esto";
export type EmailCheck = { email: string; domain: string; verdict: EmailVerdict; reasons: string[]; suggestion?: string };

let disposable: Set<string> | null = null;
function disposableSet(): Set<string> {
  if (!disposable) disposable = new Set(DISPOSABLE_DOMAINS_RAW.split("\n"));
  return disposable;
}

/** Onko verkkotunnus (tai sen yläverkkotunnus) kertakäyttöpalvelu. */
export function isDisposableDomain(domain: string): boolean {
  const set = disposableSet();
  const parts = domain.toLowerCase().split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    if (set.has(parts.slice(i).join("."))) return true;
  }
  return false;
}

// Yleisimmät kirjoitusvirheet suomalaisten käyttämissä palveluissa → oikea muoto.
const TYPO_DOMAINS: Record<string, string> = {
  "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gmal.com": "gmail.com", "gamil.com": "gmail.com",
  "gnail.com": "gmail.com", "gmaill.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com",
  "gmail.cm": "gmail.com", "gmail.om": "gmail.com", "gmail.fi": "gmail.com", "gmail.cmo": "gmail.com",
  "gmeil.com": "gmail.com", "gmaik.com": "gmail.com", "gmali.com": "gmail.com", "g-mail.com": "gmail.com",
  "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmail.co": "hotmail.com",
  "hotmail.con": "hotmail.com", "hotmil.com": "hotmail.com", "hotamil.com": "hotmail.com", "hotmaill.com": "hotmail.com",
  "hotmail.f": "hotmail.fi", "hotmail.fii": "hotmail.fi", "hotmial.fi": "hotmail.fi", "hotmal.fi": "hotmail.fi",
  "outlok.com": "outlook.com", "outllok.com": "outlook.com", "outlook.co": "outlook.com", "outlook.con": "outlook.com",
  "outloo.com": "outlook.com", "otulook.com": "outlook.com", "yahoo.co": "yahoo.com", "yahoo.con": "yahoo.com",
  "yaho.com": "yahoo.com", "icloud.co": "icloud.com", "iclod.com": "icloud.com", "icluod.com": "icloud.com",
  "luukku.co": "luukku.com", "luuku.com": "luukku.com", "live.co": "live.com", "pp.inet.f": "pp.inet.fi",
};

// Paikallisosa: hyvin tiukka mutta todellisuudessa käytetty muoto (ei lainausmerkkejä, ei kommentteja).
const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._%+'-]{0,62}[a-z0-9_-])?$/;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VOWELS = new Set("aeiouyåäö");

/** Pisin peräkkäisten konsonanttien jakso (y lasketaan vokaaliksi). */
function longestConsonantRun(s: string): number {
  let best = 0, run = 0;
  for (const ch of s) {
    if (ch >= "a" && ch <= "z" && !VOWELS.has(ch)) { run++; best = Math.max(best, run); } else run = 0;
  }
  return best;
}

/** Näyttääkö osoitteen alkuosa koneen arpomalta merkkijonolta. Palauttaa syyn tai null. */
export function gibberishReason(local: string): string | null {
  const base = local.split("+")[0];
  // Tarkastellaan pisintä yhtenäistä osaa (piste, viiva ja alaviiva erottavat nimen osat).
  const parts = base.split(/[._-]+/).filter(Boolean);
  const longest = parts.reduce((a, b) => (b.length > a.length ? b : a), "");
  const letters = longest.replace(/[^a-z]/g, "");
  if (letters.length >= 8 && longestConsonantRun(letters) >= 7) return "Alkuosa näyttää satunnaiselta merkkijonolta";
  if (letters.length >= 12 && parts.length === 1) {
    const vowels = [...letters].filter((ch) => VOWELS.has(ch)).length;
    if (vowels / letters.length < 0.14) return "Alkuosa näyttää satunnaiselta merkkijonolta";
  }
  // Kirjaimet ja numerot vuorottelevat tiheään (esim. a8f3k2l9q7x1)
  if (longest.length >= 10) {
    let switches = 0;
    for (let i = 1; i < longest.length; i++) {
      const a = /\d/.test(longest[i - 1]), b = /\d/.test(longest[i]);
      if (a !== b) switches++;
    }
    if (switches >= 6) return "Alkuosa näyttää satunnaiselta tunnisteelta";
  }
  return null;
}

export function checkEmailLocal(raw: unknown): EmailCheck {
  const email = String(raw ?? "").trim().toLowerCase();
  const at = email.lastIndexOf("@");
  const local = at > 0 ? email.slice(0, at) : "";
  const domain = at > 0 ? email.slice(at + 1) : "";
  const out = (verdict: EmailVerdict, reasons: string[], suggestion?: string): EmailCheck =>
    ({ email, domain, verdict, reasons, ...(suggestion ? { suggestion } : {}) });

  if (!email || email.length > 254 || at <= 0 || email.indexOf("@") !== at) return out("esto", ["Sähköpostiosoite on virheellinen"]);
  const labels = domain.split(".");
  if (!LOCAL_RE.test(local) || local.includes("..") || labels.length < 2 || !labels.every((l) => LABEL_RE.test(l))
    || !/^[a-z]{2,24}$|^xn--[a-z0-9-]{2,59}$/.test(labels[labels.length - 1])) {
    return out("esto", ["Sähköpostiosoite on virheellinen"]);
  }
  // Kirjoitusvirhe ensin: moni virhetunnus (gmial.com) on myös kertakäyttölistalla, mutta asiakas on oikea.
  if (TYPO_DOMAINS[domain]) {
    return out("epailyttava", [`Verkkotunnus näyttää kirjoitusvirheeltä (tarkoittiko ${TYPO_DOMAINS[domain]}?)`], `${local}@${TYPO_DOMAINS[domain]}`);
  }
  if (isDisposableDomain(domain)) return out("esto", [`Kertakäyttöinen sähköpostipalvelu (${domain})`]);

  const reasons: string[] = [];
  const suggestion: string | undefined = undefined;
  const g = gibberishReason(local);
  if (g) reasons.push(g);
  return out(reasons.length ? "epailyttava" : "ok", reasons, suggestion);
}

export const TYPO_SUGGESTIONS = TYPO_DOMAINS;
