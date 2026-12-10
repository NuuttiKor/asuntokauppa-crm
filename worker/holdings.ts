// Omat kohteet, jotka eivät ole myynnissä (vuokrakohteet, Airbnb-asunnot, autopaikat ym.), ks. shared/holdings.ts.
// Liitetään index.ts:ssä polkuun /api/holdings. Kohteen käyttötapa muutetaan tavallisella PATCH /properties/:id
// -kutsulla (holding_use), jonka säännöt ovat applyHolding()-funktiossa.
import { Hono } from "hono";
import type { User } from "../shared/constants";
import { DEFAULT_HOLDING_USES, HOLDING_KEY_RE, cleanHoldingUses, holdingLabel, type HoldingUse } from "../shared/holdings";

type Env = { DB: D1Database };
type Vars = { user: User };

const KEY = "holding.uses";

export async function getHoldingUses(db: D1Database): Promise<HoldingUse[]> {
  const r = await db.prepare("SELECT value FROM integration_state WHERE key = ?").bind(KEY).first<{ value: string }>();
  if (!r) return DEFAULT_HOLDING_USES;
  try {
    const v = cleanHoldingUses(JSON.parse(r.value));
    return typeof v === "string" ? DEFAULT_HOLDING_USES : v;
  } catch {
    return DEFAULT_HOLDING_USES;
  }
}

export class HoldingError extends Error {}

/**
 * Säännöt kohteen muokkaukseen (POST ja PATCH /properties):
 * - käyttötapa asetetaan -> tila 'arkisto' (pois kaikista myynnin näkymistä ja sivustolta), aloituspäivä talteen
 * - tila vaihdetaan muuksi kuin arkistoksi -> kohde siirtyy myyntiin, käyttötapa tyhjenee
 * Palauttaa tapahtumalokiin valmiin lauseen tai null.
 */
export async function applyHolding(
  db: D1Database,
  before: Record<string, unknown> | null,
  patch: Record<string, unknown>,
): Promise<string | null> {
  const was = (before?.holding_use as string | null | undefined) ?? null;
  if ("holding_use" in patch && patch.holding_use !== null) {
    const key = String(patch.holding_use);
    const uses = await getHoldingUses(db);
    if (!HOLDING_KEY_RE.test(key) || !uses.some((u) => u.key === key)) throw new HoldingError("Tuntematon käyttötapa");
    if (key === was) { delete patch.holding_use; return null; }
    patch.status = "arkisto";
    if (!was) patch.holding_since = new Date().toISOString();
    return was
      ? `muutti käyttötavaksi: ${holdingLabel(uses, key)}`
      : `siirsi kohteen pois myynnistä (${holdingLabel(uses, key)})`;
  }
  if ("holding_use" in patch && patch.holding_use === null) {
    if (!was) { delete patch.holding_use; return null; }
    patch.holding_since = null;
    if (!("status" in patch) || patch.status === "arkisto") patch.status = "tuleva";
    return "siirsi kohteen myyntiin";
  }
  if (was && "status" in patch && patch.status !== "arkisto") {
    patch.holding_use = null;
    patch.holding_since = null;
    return "siirsi kohteen myyntiin";
  }
  return null;
}

export const holdings = new Hono<{ Bindings: Env; Variables: Vars }>();

holdings.get("/uses", async (c) => {
  const [uses, counts] = await Promise.all([
    getHoldingUses(c.env.DB),
    c.env.DB.prepare("SELECT holding_use AS k, COUNT(*) AS n FROM properties WHERE holding_use IS NOT NULL GROUP BY holding_use").all<{ k: string; n: number }>(),
  ]);
  const n = new Map(counts.results.map((r) => [r.k, r.n]));
  // Käytössä oleva avain, jota listalla ei enää ole, näytetään silti, ettei kohde jää ilman nimeä.
  const extra = [...n.keys()].filter((k) => !uses.some((u) => u.key === k)).map((k) => ({ key: k, label: k }));
  return c.json({ uses: [...uses, ...extra].map((u) => ({ ...u, count: n.get(u.key) ?? 0 })) });
});

holdings.post("/uses", async (c) => {
  const body = await c.req.json<{ uses?: unknown }>().catch(() => ({} as { uses?: unknown }));
  const uses = cleanHoldingUses(body.uses);
  if (typeof uses === "string") return c.json({ error: uses }, 400);
  const before = await getHoldingUses(c.env.DB);
  const { results } = await c.env.DB.prepare("SELECT DISTINCT holding_use AS k FROM properties WHERE holding_use IS NOT NULL").all<{ k: string }>();
  const missing = results.map((r) => r.k).filter((k) => !uses.some((u) => u.key === k));
  if (missing.length) {
    return c.json({ error: `Käyttötapaa ${missing.map((k) => holdingLabel(before, k)).join(", ")} ei voi poistaa, koska sillä on kohteita. Vaihda kohteiden käyttötapa ensin.` }, 400);
  }
  const ts = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO integration_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(KEY, JSON.stringify(uses), ts),
    c.env.DB.prepare(
      "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'holding_uses', 0, 'marketing', ?)",
    ).bind(c.get("user").id, JSON.stringify({ kuvaus: [null, `muokkasi ei myynnissä olevien kohteiden käyttötapoja: ${uses.map((u) => u.label).join(", ")}`] })),
  ]);
  return c.json({ uses });
});
