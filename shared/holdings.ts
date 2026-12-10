// Omat kohteet, jotka eivät ole myynnissä eikä myyntiin tuloa tiedetä: vuokrakohteet, Airbnb-asunnot,
// autopaikat ym. Kohteella on käyttötapa (properties.holding_use) ja tila 'arkisto', jolloin kaikki
// myynnin näkymät ja raportit ohittavat sen. Myyntiin siirto = tila vaihdetaan (käyttötapa tyhjenee).

export interface HoldingUse {
  key: string;
  label: string;
}

export const DEFAULT_HOLDING_USES: HoldingUse[] = [
  { key: "vuokrakohde", label: "Vuokrakohde" },
  { key: "airbnb", label: "Airbnb / lyhytvuokra" },
  { key: "autopaikka", label: "Autopaikka" },
  { key: "muu", label: "Muu" },
];

export const HOLDING_LABEL = "Ei myynnissä";

export const isHolding = (p: { holding_use?: string | null }) => !!p.holding_use;

export function holdingLabel(uses: HoldingUse[], key: string | null | undefined): string {
  if (!key) return "";
  return uses.find((u) => u.key === key)?.label ?? key;
}

// Käyttötavan avain nimestä: "Airbnb / lyhytvuokra" -> "airbnb-lyhytvuokra"
export function holdingKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[äå]/g, "a").replace(/ö/g, "o")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "kayttotapa";
}

export const HOLDING_KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

// Tarkistaa ja siistii muokatun listan. Palauttaa virheen tekstinä.
export function cleanHoldingUses(input: unknown): HoldingUse[] | string {
  if (!Array.isArray(input)) return "Lista puuttuu";
  const out: HoldingUse[] = [];
  const seen = new Set<string>();
  for (const x of input.slice(0, 30)) {
    const label = String((x as HoldingUse)?.label ?? "").trim().slice(0, 40);
    if (!label) continue;
    let key = String((x as HoldingUse)?.key ?? "").trim() || holdingKey(label);
    if (!HOLDING_KEY_RE.test(key)) key = holdingKey(label);
    let k = key, i = 2;
    while (seen.has(k)) k = `${key}-${i++}`.slice(0, 40);
    seen.add(k);
    out.push({ key: k, label });
  }
  if (!out.length) return "Listassa pitää olla vähintään yksi käyttötapa";
  return out;
}
