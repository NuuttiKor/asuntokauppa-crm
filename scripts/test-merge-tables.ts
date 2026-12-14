// Varmistaa, että tuplakohteiden yhdistäminen (worker/propertyMerge.ts) siirtää jokaisen taulun, jossa on property_id.
// Uusi taulu, jossa on property_id, pitää lisätä MOVE_TABLES- tai UNIQUE_TABLES-listaan tai SUM_TABLES-listaan.
// Aja: node --experimental-strip-types scripts/test-merge-tables.ts
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../migrations/", import.meta.url);
const tables = new Set<string>();
for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
  const sql = readFileSync(new URL(f, dir), "utf8").replace(/--.*$/gm, "");
  for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\(([\s\S]*?)\n\);/g)) {
    if (/^\s*property_id\s/m.test(m[2])) tables.add(m[1].replace(/_new$/, ""));
  }
}
const src = readFileSync(new URL("../worker/propertyMerge.ts", import.meta.url), "utf8");
const covered = new Set([...src.matchAll(/"(\w+)"/g)].map((m) => m[1]));
const missing = [...tables].filter((t) => !covered.has(t) && t !== "property_not_duplicates");
assert.deepEqual(missing, [], `Yhdistäminen ei käsittele tauluja: ${missing.join(", ")}`);
console.log(`ok   ${tables.size} taulua, joissa property_id, ovat mukana yhdistämisessä`);
