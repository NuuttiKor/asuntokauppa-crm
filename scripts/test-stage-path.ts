// Ajo: npx tsx scripts/test-stage-path.ts
// Varmistaa, että takaisin siirretty liidi ei näy raporteissa näyttöön tai tarjoukseen edenneenä.
import { stageSpans, reachedAt, maxReached, STAGE_IDX, type LeadRow, type StageChange } from "../worker/reports";

const ok = (c: unknown, m: string) => { if (!c) { console.error("VIRHE:", m); process.exit(1); } console.log("ok:", m); };
const lead = (stage: string): LeadRow => ({
  id: 1, contact_id: null, property_id: null, stage: stage as LeadRow["stage"], source: "lomake", utm: null, intent: "yhteydenotto", form: null,
  owner_id: null, lost_reason: null, next_action_date: null, created_by: null, created_at: "2026-12-08T08:00:00Z", updated_at: "", closed_at: null,
});
let t = 0;
const moves = (...pairs: [string, string][]): StageChange[] =>
  pairs.map(([f, to]) => ({ lead_id: 1, user_id: 1, at: `2026-12-08T09:${String(t++).padStart(2, "0")}:00Z`, from: f as StageChange["from"], to: to as StageChange["to"] }));
const N = STAGE_IDX.naytto, T = STAGE_IDX.tarjous, K = STAGE_IDX.kauppa;

// Nuutin tapaus: uusi → yhteydessä → näyttö → tarjous → takaisin yhteydessä
let c = moves(["uusi", "yhteydessa"], ["yhteydessa", "naytto"], ["naytto", "tarjous"], ["tarjous", "yhteydessa"]);
ok(maxReached(lead("yhteydessa"), c) === STAGE_IDX.yhteydessa, "takaisin siirretty: korkein vaihe on yhteydessä");
ok(reachedAt(lead("yhteydessa"), c, N) === null, "takaisin siirretty: ei näyttöä");
ok(reachedAt(lead("yhteydessa"), c, T) === null, "takaisin siirretty: ei tarjousta");

// Takaisin aivan alkuun
c = moves(["uusi", "naytto"], ["naytto", "uusi"]);
ok(maxReached(lead("uusi"), c) === 0, "näytöstä takaisin uudeksi: korkein vaihe uusi");
ok(stageSpans(lead("uusi"), c).length === 1, "polulla vain yksi vaihe");

// Oikea eteneminen säilyy
c = moves(["uusi", "yhteydessa"], ["yhteydessa", "naytto"], ["naytto", "tarjous"]);
ok(maxReached(lead("tarjous"), c) === T, "oikea eteneminen: tarjous");
ok(reachedAt(lead("tarjous"), c, N) === c[1].at, "näytön aika on siirron hetki");

// Näytön jälkeen menetetty: näyttö säilyy
c = moves(["uusi", "naytto"], ["naytto", "menetetty"]);
ok(maxReached(lead("menetetty"), c) === N, "menetetty ei pyyhi pidettyä näyttöä");

// Peruttu ja sitten uudelleen edennyt: näyttö lasketaan uudesta hetkestä
c = moves(["uusi", "naytto"], ["naytto", "uusi"], ["uusi", "naytto"]);
ok(reachedAt(lead("naytto"), c, N) === c[2].at, "uudelleen edennyt: näytön aika on viimeisin eteneminen");
ok(stageSpans(lead("naytto"), c).length === 2, "polulla uusi + näyttö");

// Kauppa peruttu takaisin tarjoukseen
c = moves(["tarjous", "kauppa"], ["kauppa", "tarjous"]);
ok(maxReached(lead("tarjous"), c) === T && maxReached(lead("tarjous"), c) < K, "peruttu kauppa ei näy kauppana");

// Liidi luotu suoraan näyttövaiheeseen ja siirretty takaisin
c = moves(["naytto", "yhteydessa"]);
ok(reachedAt(lead("yhteydessa"), c, N) === null, "suoraan näyttöön luotu ja takaisin siirretty: ei näyttöä");
ok(stageSpans(lead("yhteydessa"), c)[0].from === "2026-12-08T08:00:00Z", "polku alkaa luontihetkestä");

// Ei siirtoja
ok(maxReached(lead("uusi"), []) === 0, "ei siirtoja: uusi");
console.log("Kaikki testit läpi.");
