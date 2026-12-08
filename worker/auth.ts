// Cloudflare Access -tunnistautuminen.
// Access hoitaa kirjautumisen (esim. Google-tili) ja lisää jokaiseen pyyntöön
// allekirjoitetun JWT:n. Tarkistamme allekirjoituksen, jotta käyttäjän nimeä ei voi väärentää.

interface Jwk extends JsonWebKey {
  kid: string;
}

let jwksCache: { domain: string; keys: Jwk[]; fetchedAt: number } | null = null;

async function getKeys(teamDomain: string, force = false): Promise<Jwk[]> {
  const now = Date.now();
  if (!force && jwksCache && jwksCache.domain === teamDomain && now - jwksCache.fetchedAt < 60 * 60 * 1000) {
    return jwksCache.keys;
  }
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs ${res.status}`);
  const body = (await res.json()) as { keys: Jwk[] };
  jwksCache = { domain: teamDomain, keys: body.keys, fetchedAt: now };
  return body.keys;
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function verifyAccessJwt(token: string, teamDomainRaw: string, aud: string): Promise<string> {
  const teamDomain = teamDomainRaw.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Virheellinen tunniste");
  const [h, p, s] = parts;
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h))) as { kid: string; alg: string };
  if (header.alg !== "RS256") throw new Error("Tuntematon algoritmi");
  let jwk = (await getKeys(teamDomain)).find((k) => k.kid === header.kid);
  // Access vaihtaa avaimia ajoittain: haetaan uudet, jos tunnistetta ei löydy välimuistista.
  if (!jwk) jwk = (await getKeys(teamDomain, true)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Avainta ei löytynyt");
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlDecode(s),
    new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) throw new Error("Allekirjoitus ei täsmää");
  const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p))) as {
    aud: string | string[];
    exp: number;
    nbf?: number;
    iss: string;
    email?: string;
  };
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  // ACCESS_AUD voi sisältää useita pilkulla erotettuja tageja (esim. tuotanto ja esikatselu).
  const allowed = aud.split(",").map((s) => s.trim()).filter(Boolean);
  // Pakollinen: ilman AUD-tarkistusta kelpaisi minkä tahansa saman Zero Trust -tiimin sovelluksen tunniste.
  if (!allowed.length) throw new Error("ACCESS_AUD puuttuu Workerin asetuksista");
  if (!auds.some((a) => allowed.includes(a))) throw new Error("ACCESS_AUD ei vastaa Access-sovelluksen AUD-tagia");
  const nowSec = Date.now() / 1000;
  if (typeof payload.exp !== "number" || payload.exp < nowSec) throw new Error("Tunniste vanhentunut");
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 60) throw new Error("Tunniste ei ole vielä voimassa");
  if (payload.iss !== `https://${teamDomain}`) throw new Error("ACCESS_TEAM_DOMAIN ei vastaa tunnisteen myöntäjää");
  if (!payload.email) throw new Error("Sähköposti puuttuu");
  return payload.email.toLowerCase();
}

export function nameFromEmail(email: string): string {
  const local = email.split("@")[0];
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
