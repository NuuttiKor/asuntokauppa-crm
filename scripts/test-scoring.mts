// Pisteytyksen testit. Aja: npx esbuild scripts/test-scoring.mts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module
import assert from "node:assert/strict";
import { computeLeadScore, warmthFor, type ScoreEvent } from "../worker/scoring.ts";

const NOW = new Date("2026-12-08T12:00:00.000Z");
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString();
const ev = (type: string, daysAgo: number, property_id: number | null = null, session_id: string | null = null): ScoreEvent =>
  ({ type, property_id, session_id, created_at: ago(daysAgo) });

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

test("ei tapahtumia → 0, kylmä", () => {
  const s = computeLeadScore([], { now: NOW });
  assert.equal(s.score, 0);
  assert.equal(s.warmth, "kylma");
  assert.equal(s.reasons.length, 1);
});

test("yli 30 pv vanhat tapahtumat ohitetaan", () => {
  const s = computeLeadScore([ev("form_submit", 31), ev("phone_click", 40)], { now: NOW });
  assert.equal(s.score, 0);
});

test("lämpörajat", () => {
  assert.equal(warmthFor(100), "kuuma");
  assert.equal(warmthFor(70), "kuuma");
  assert.equal(warmthFor(69), "lampea");
  assert.equal(warmthFor(40), "lampea");
  assert.equal(warmthFor(39), "viilea");
  assert.equal(warmthFor(15), "viilea");
  assert.equal(warmthFor(14), "kylma");
});

test("yksittäinen vanha katselu on kylmä", () => {
  const s = computeLeadScore([ev("property_view", 10, 1, "a")], { now: NOW });
  assert.equal(s.warmth, "kylma");
});

test("tänään jätetty lomake ilman muuta → viileä", () => {
  const s = computeLeadScore([ev("form_submit", 0, 1, "a")], { now: NOW });
  assert.equal(s.warmth, "viilea", JSON.stringify(s));
  assert.ok(s.reasons.includes("Jättänyt yhteydenottopyynnön"));
});

test("aktiivinen kävijä: toistuvat katselut, monta päivää, puhelinklikkaus → kuuma", () => {
  const events = [
    ev("property_view", 6, 7, "s1"), ev("pageview", 6, null, "s1"),
    ev("property_view", 3, 7, "s2"), ev("property_view", 3, 8, "s2"),
    ev("property_view", 1, 7, "s3"),
    ev("property_view", 0, 7, "s4"), ev("phone_click", 0, 7, "s4"), ev("form_submit", 0, 7, "s4"),
  ];
  const s = computeLeadScore(events, { now: NOW, propertyId: 7 });
  assert.equal(s.warmth, "kuuma", JSON.stringify(s));
  assert.ok(s.score <= 100);
  assert.ok(s.reasons.some((r) => r.startsWith("Katsonut tämän liidin kohdetta 4 kertaa")), s.reasons.join(" | "));
  assert.ok(s.reasons.some((r) => r.startsWith("Käynyt sivustolla 4 eri päivänä")));
  assert.ok(s.reasons.some((r) => r.startsWith("Klikannut puhelinnumeroa")));
});

test("liidin oma kohde nostaa pisteitä", () => {
  const events = [ev("property_view", 1, 7, "a"), ev("property_view", 2, 7, "b")];
  const own = computeLeadScore(events, { now: NOW, propertyId: 7 });
  const other = computeLeadScore(events, { now: NOW, propertyId: 9 });
  assert.ok(own.score > other.score, `${own.score} > ${other.score}`);
});

test("toistokatselu samaan kohteeseen painaa enemmän kuin hajakatselut", () => {
  const same = computeLeadScore([ev("property_view", 1, 7, "a"), ev("property_view", 1, 7, "a"), ev("property_view", 1, 7, "a")], { now: NOW });
  const spread = computeLeadScore([ev("property_view", 1, 7, "a"), ev("property_view", 1, 8, "a"), ev("property_view", 1, 9, "a")], { now: NOW });
  assert.ok(same.score > spread.score, `${same.score} > ${spread.score}`);
});

test("aikavaimennus: sama toiminta 3 viikkoa sitten on kylmempää kuin eilen", () => {
  const mk = (d: number) => [ev("property_view", d, 7, "a"), ev("phone_click", d, 7, "a"), ev("form_submit", d, 7, "a")];
  const fresh = computeLeadScore(mk(1), { now: NOW });
  const old = computeLeadScore(mk(21), { now: NOW });
  assert.ok(fresh.score > old.score * 2, `${fresh.score} vs ${old.score}`);
  assert.ok(old.reasons.some((r) => r.includes("21 pv sitten")), old.reasons.join(" | "));
});

test("pisteet pysyvät välillä 0–100 suurellakin määrällä tapahtumia", () => {
  const many: ScoreEvent[] = [];
  for (let d = 0; d < 30; d++) for (let i = 0; i < 5; i++) many.push(ev(i % 2 ? "property_view" : "phone_click", d, 7, `s${d}`));
  many.push(ev("form_submit", 0, 7, "x"), ev("email_click", 0, 7, "x"));
  const s = computeLeadScore(many, { now: NOW, propertyId: 7 });
  assert.equal(s.score, 100);
  assert.equal(s.warmth, "kuuma");
});

test("perustelut järjestyksessä suurimmasta pienimpään ja suomeksi", () => {
  const s = computeLeadScore([ev("form_submit", 0, 1, "a"), ev("property_view", 0, 1, "a")], { now: NOW });
  assert.equal(s.reasons[0], "Jättänyt yhteydenottopyynnön");
});

test("viikon sisäiset käynnit lasketaan istunnoista", () => {
  const s = computeLeadScore([ev("pageview", 1, null, "a"), ev("pageview", 2, null, "b"), ev("pageview", 3, null, "c")], { now: NOW });
  assert.ok(s.reasons.includes("3 käyntiä viimeisen viikon aikana"), s.reasons.join(" | "));
});

test("tulevaisuuden aikaleima ei riko laskentaa", () => {
  const s = computeLeadScore([{ type: "phone_click", property_id: 1, session_id: "a", created_at: "2027-01-01T00:00:00Z" }], { now: NOW });
  assert.ok(s.score >= 15 && s.score <= 100);
});

test("uutiskirjeen avaukset ja klikit nostavat pisteitä ilman sivustokäyntejä", () => {
  const s = computeLeadScore([ev("newsletter_open", 1), ev("newsletter_open", 3), ev("newsletter_click", 1, 7)], { now: NOW, propertyId: 7 });
  assert.ok(s.score >= 10 && s.score <= 30, String(s.score));
  assert.ok(s.reasons.includes("Avannut uutiskirjeen 2 kertaa"), s.reasons.join(" | "));
  assert.ok(s.reasons.includes("Klikannut uutiskirjeen linkkiä kerran"), s.reasons.join(" | "));
  assert.ok(s.reasons.includes("Klikannut tämän kohteen linkkiä uutiskirjeessä"), s.reasons.join(" | "));
  assert.ok(s.reasons.includes("Ei sivustokäyntejä viimeisen 30 päivän aikana"));
});

test("uutiskirje ei vääristä sivustokäyntien päivä- ja istuntolaskuja", () => {
  const s = computeLeadScore([ev("pageview", 1, null, "a"), ev("newsletter_open", 2), ev("newsletter_open", 3)], { now: NOW });
  assert.ok(!s.reasons.some((r) => r.includes("eri päivänä")), s.reasons.join(" | "));
});

test("vuokrasopimuspohjan lataus ei ole yhteydenottopyyntö", () => {
  const dl: ScoreEvent = { ...ev("interest_form", 0, null, "a"), form: "lataus_vuokrasopimuspohja" };
  const s = computeLeadScore([dl, ev("pageview", 0, null, "a")], { now: NOW });
  assert.ok(s.reasons.includes("Latasi vuokrasopimuspohjan"), s.reasons.join(" | "));
  assert.ok(!s.reasons.some((r) => r.includes("yhteydenotto")), s.reasons.join(" | "));
  const contact = computeLeadScore([ev("form_submit", 0, null, "a"), ev("pageview", 0, null, "a")], { now: NOW });
  assert.ok(s.score < contact.score, `${s.score} < ${contact.score}`);
});

test("kiinnostuksen merkit yhteensä enintään 12 pistettä", () => {
  const forms = ["lataus_vuokrasopimuspohja", "lataus_asiakirjapohjat", "laskuri_vuokratuotto", "uutiskirje_sijoittajadiilit"];
  const evs = forms.map((form) => ({ ...ev("interest_form", 0, null, "a"), form }));
  const base = computeLeadScore([ev("pageview", 0, null, "a")], { now: NOW });
  const s = computeLeadScore([...evs, ev("pageview", 0, null, "a")], { now: NOW });
  assert.ok(s.score - base.score <= 12, `${s.score} - ${base.score}`);
  assert.ok(s.reasons.includes("Latasi asiakirjapohjat"), s.reasons.join(" | "));
});

console.log(`\n${passed} testiä ok`);
