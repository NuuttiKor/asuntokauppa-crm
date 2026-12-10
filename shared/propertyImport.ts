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
