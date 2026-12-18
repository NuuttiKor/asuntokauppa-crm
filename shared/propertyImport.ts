// Kohdetuonnin yhteiset säännöt (selain ja Worker). Ei ajonaikaisia importteja, jotta testi ajaa tämän Nodella.

/** Osoitteen vertailuavain: "Kukintie 2 A 1", "kukintie 2 a1" ja "Kukintie 2 A 1." ovat sama kohde. */
export function addressKey(address: unknown, city?: unknown): string | null {
  const a = String(address ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  if (!a) return null;
  const c = String(city ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return `${a}|${c}`;
}

/** Sama osoite ilman kaupunkia (kun tuotavalla rivillä ei ole kaupunkia). */
export const addressOnlyKey = (address: unknown) => addressKey(address)?.split("|")[0] ?? null;

/**
 * Käyttötapa ("Ei myynnissä" -kohteet) taulukon tekstistä: avain, nimi tai tuttu sana.
 * Palauttaa avaimen vain, jos se on käyttötapojen listalla. Tyhjä teksti -> null (myyntikohde).
 */
export function resolveHoldingUse(raw: unknown, uses: { key: string; label: string }[]): string | null | undefined {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return null;
  const exact = uses.find((u) => u.key === s || u.label.toLowerCase() === s);
  if (exact) return exact.key;
  const has = (k: string) => (uses.some((u) => u.key === k) ? k : undefined);
  if (/airbnb|lyhytvuokr/.test(s)) return has("airbnb");
  if (/vuokr/.test(s)) return has("vuokrakohde");
  if (/autopaik|autohalli|autokatos|parkki|^a[hpk]$/.test(s)) return has("autopaikka");
  if (/^muu|toimisto|kerhotila|varasto|oma käyt/.test(s)) return has("muu");
  return undefined; // tuntematon -> rivi ohitetaan virheenä
}

export interface ParsedAddress { street: string; num: string; stair: string | null; apt: string | null }

/**
 * Osoitteen osat vertailua varten: "Kalevankatu 8 as 38" ja "Kalevankatu 8 A 38" ovat sama asunto,
 * kun porraskirjain puuttuu toisesta. Palauttaa null, jos osoite ei ole muotoa katu + numero (+ rappu) (+ asunto).
 */
export function parseAddress(address: unknown): ParsedAddress | null {
  const s = String(address ?? "").toLowerCase().replace(/[.,]/g, " ")
    .replace(/\bas(unto)?\s*(?=\d)/g, " ").replace(/\s+/g, " ").trim();
  const m = s.match(/^(.+?)\s+(\d+[a-zåäö]?)(?:\s+([a-zåäö]))?(?:\s*(\d+))?$/u);
  if (!m) return null;
  return { street: m[1].replace(/[^\p{L}\p{N}]+/gu, ""), num: m[2], stair: m[3] ?? null, apt: m[4] ?? null };
}

/** Sama asunto: katu, talon numero ja asunnon numero täsmäävät; rappu saa puuttua toisesta. Kaupunki, jos molemmilla on. */
export function sameApartment(a: { address: unknown; city?: unknown }, b: { address: unknown; city?: unknown }): boolean {
  const ca = String(a.city ?? "").trim().toLowerCase();
  const cb = String(b.city ?? "").trim().toLowerCase();
  if (ca && cb && ca !== cb) return false;
  const pa = parseAddress(a.address);
  const pb = parseAddress(b.address);
  if (!pa || !pb) return false;
  if (pa.street !== pb.street || pa.num !== pb.num || pa.apt !== pb.apt) return false;
  if (!pa.apt && !pa.stair && !pb.stair) return false; // pelkkä talo: ei tiedetä, mikä asunto
  return !pa.stair || !pb.stair || pa.stair === pb.stair;
}

/**
 * Kahden kohteen osoitteiden suhde tuplien etsintään:
 * - "same": sama asunto (ks. sameApartment), voidaan yhdistää automaattisesti
 * - "maybe": sama talo, mutta toisesta puuttuu asunnon numero (esim. "Kalevankatu 8" ja "Kalevankatu 8 as 66")
 * - "different": eri asunto tai eri talo
 */
export function apartmentRelation(a: { address: unknown; city?: unknown }, b: { address: unknown; city?: unknown }): "same" | "maybe" | "different" {
  const ca = String(a.city ?? "").trim().toLowerCase();
  const cb = String(b.city ?? "").trim().toLowerCase();
  if (ca && cb && ca !== cb) return "different";
  const pa = parseAddress(a.address);
  const pb = parseAddress(b.address);
  if (!pa || !pb || pa.street !== pb.street || pa.num !== pb.num) return "different";
  if (sameApartment(a, b)) return "same";
  if (pa.apt && pb.apt) return "different";
  if (pa.stair && pb.stair && pa.stair !== pb.stair) return "different";
  return "maybe";
}
