// Päästä päähän -testi käynnissä olevaa kehityspalvelinta vasten (DEV_USER_EMAIL = ylläpitäjä).
// Jäsentää esimerkki-CSV:t samalla koodilla kuin selain, lähettää ne tuontirajapintoihin
// ja varmistaa, että toinen tuonti ei luo tuplia.
// Aja: node --experimental-strip-types scripts/test-import-e2e.ts http://127.0.0.1:5175
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCsv } from "../src/views/integrations/csv.ts";
import { guessMapping, mapRow, TARGET_SOURCE, type Target } from "../src/views/integrations/mapping.ts";

const base = process.argv[2] ?? "http://127.0.0.1:5175";
const ENDPOINT: Record<Target, string> = { properties: "/api/import/properties", issues: "/api/import/issues", contacts: "/api/import/contacts" };

async function importFile(target: Target, file: string) {
  const p = parseCsv(readFileSync(new URL(`./samples/${file}`, import.meta.url), "utf8"));
  const m = guessMapping(target, p.headers);
  const rows = p.rows.map((r) => mapRow(target, m, r)).filter((x) => !x.skip).map((x) => x.value);
  const body: Record<string, unknown> = { source: TARGET_SOURCE[target], rows };
  if (target === "issues") body.link_properties = true;
  const res = await fetch(base + ENDPOINT[target], { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return { rows: rows.length, ...json };
}

const r1 = await importFile("properties", "kohteet-sheets.csv");
console.log("kohteet 1.", r1);
const r2 = await importFile("properties", "kohteet-sheets.csv");
console.log("kohteet 2.", r2);
assert.equal(r2.created, 0);

const i1 = await importFile("issues", "tehtavat-linear.csv");
console.log("tehtävät 1.", i1);
const i2 = await importFile("issues", "tehtavat-linear.csv");
console.log("tehtävät 2.", i2);
assert.equal(i2.created, 0);
assert.equal(i2.duplicates, i1.created);

const c1 = await importFile("contacts", "henkilot-sheets.csv");
console.log("henkilöt 1.", c1);
const c2 = await importFile("contacts", "henkilot-sheets.csv");
console.log("henkilöt 2.", c2);
assert.equal(c2.created, 0);
console.log("\nok");
