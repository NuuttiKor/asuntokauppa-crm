// Fiksujen ehdotusten testit. Aja: npx esbuild scripts/test-smart.mts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module
import assert from "node:assert/strict";
import {
  benchmarkFrom, buildPortfolio, buyingRhythm, detectAwakening, awakeningText, diagnoseHealth, isPriceComplaint, rankBestCalls, HEALTH_FALLBACK,
  type ActivityPoint, type HealthMetrics,
} from "../shared/smart.ts";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const site = (days: number, property_id: number | null = 1): ActivityPoint => ({ t: ago(days), kind: "site", property_id });
let n = 0;
const test = (name: string, f: () => void) => { f(); n++; console.log(`ok ${n} – ${name}`); };

// ---------------------------------------------------------------------------
// Heräsi taas
// ---------------------------------------------------------------------------

test("palaa 40 päivän tauon jälkeen", () => {
  const a = detectAwakening([site(45, 2), site(40, 2), site(1, 3), site(0.5, 4)], null, NOW)!;
  assert.ok(a);
  assert.equal(a.quiet_basis, "kaynti");
  assert.ok(a.quiet_days >= 38 && a.quiet_days <= 40, String(a.quiet_days));
  assert.deepEqual(a.property_ids, [4, 3]);
  assert.equal(a.views, 2);
});

test("koko ajan aktiivinen ei ole herännyt", () => {
  assert.equal(detectAwakening([site(30), site(20), site(10), site(5), site(1)], null, NOW), null);
});

test("ei tuoretta käyntiä: ei herännyt", () => {
  assert.equal(detectAwakening([site(60), site(10)], null, NOW), null);
});

test("ei aiempaa käyntiä eikä suhdetta: uusi kävijä, ei herännyt", () => {
  assert.equal(detectAwakening([site(1)], null, NOW), null);
});

test("ostanut vuosi sitten, nyt ensimmäinen käynti: herännyt suhteen perusteella", () => {
  const a = detectAwakening([site(1, 7)], ago(365), NOW)!;
  assert.equal(a.quiet_basis, "suhde");
  assert.ok(a.quiet_days >= 360);
  assert.match(awakeningText(a, NOW.toISOString()), /^Palasi eilen 1 v hiljaisuuden jälkeen ja katsoi kohdetta/);
});

test("tuore suhde (soitettu 5 pv sitten): ei herännyt", () => {
  assert.equal(detectAwakening([site(1)], ago(5), NOW), null);
});

test("uutiskirjeen klikkaus riittää paluuksi", () => {
  const a = detectAwakening([{ t: ago(0.2), kind: "mail_click", property_id: null }], ago(100), NOW)!;
  assert.equal(a.mail_clicks, 1);
  assert.match(awakeningText(a, NOW.toISOString()), /klikkasi uutiskirjeen linkkiä/);
});

// ---------------------------------------------------------------------------
// Ostorytmi ja salkku
// ---------------------------------------------------------------------------

const buy = (date: string | null, tags: string[] = ["Sijoitusasunnoksi"]) => ({ date, tags });

test("kolme ostoa noin 8 kk välein, edellisestä 7 kk: ostovalmis", () => {
  const r = buyingRhythm([buy("2025-02-01"), buy("2025-10-01"), buy("2026-05-15")], "2026-12-14");
  assert.equal(r.level, "nyt");
  assert.equal(r.occasions, 3);
  assert.ok(r.interval_days! > 220 && r.interval_days! < 260, String(r.interval_days));
  assert.match(r.text, /Todennäköisesti valmis ostamaan taas/);
});

test("samaan aikaan ostetut asunnot ovat yksi ostokerta", () => {
  const r = buyingRhythm([buy("2026-03-01"), buy("2026-03-10"), buy("2026-03-20")], "2026-12-14");
  assert.equal(r.occasions, 1);
  assert.equal(r.level, "pian"); // 9 kk < 0,75 × 365
});

test("kerran ostanut sijoittaja vuosi sitten: ostovalmis", () => {
  const r = buyingRhythm([buy("2025-11-01")], "2026-12-14");
  assert.equal(r.level, "nyt");
  assert.match(r.text, /Moni sijoittaja ostaa seuraavan/);
});

test("äskettäin ostanut: ei vielä", () => {
  assert.equal(buyingRhythm([buy("2026-10-01")], "2026-12-14").level, "ei_viela");
});

test("omaan käyttöön ostanut ei ole ostovalmis sijoittaja", () => {
  assert.equal(buyingRhythm([buy("2025-01-01", ["Omaan käyttöön"])], "2026-12-14").level, "oma_kaytto");
});

test("ostopäivä puuttuu: rytmi tuntematon", () => {
  const r = buyingRhythm([buy(null)], "2026-12-14");
  assert.equal(r.level, "tuntematon");
  assert.match(r.text, /Lisää kauppapäivä/);
});

test("salkku: määrä, summa, alueet ja sijoittaja", () => {
  const pf = buildPortfolio(5, [
    { deal_id: 1, property_id: 1, date: "2025-01-01", summary: "A", area: "Kallio, Helsinki", price: 100000, tags: [], status: "toteutunut" },
    { deal_id: 2, property_id: 2, date: "2026-01-01", summary: "B", area: "Kallio, Helsinki", price: 120000, tags: [], status: "toteutunut" },
    { deal_id: 3, property_id: null, date: null, summary: "C", area: "Tampere", price: null, tags: [], status: "sovittu" },
  ], "2026-12-14");
  assert.equal(pf.count, 3);
  assert.equal(pf.total_eur, 220000);
  assert.deepEqual(pf.areas, ["Kallio, Helsinki", "Tampere"]);
  assert.equal(pf.investor, true);
  assert.equal(pf.purchases[0].deal_id, 2);
});

// ---------------------------------------------------------------------------
// Päivän parhaat soitot
// ---------------------------------------------------------------------------

const ct = (id: number) => ({ id, name: `H${id}`, email: null, phone: "+358401", owner_id: null, marketing_ok: 1 });

test("sama henkilö useasta syystä yhdeksi riviksi ja kärkeen", () => {
  const r = rankBestCalls([
    { contact: ct(1), signals: [{ kind: "aiempi_ostaja", weight: 60, why: "Osti vastaavan", offer: "Tarjoa X", property_id: 9, property_title: "X", suggestion_id: 3 }] },
    { contact: ct(2), signals: [{ kind: "lampea", weight: 65, why: "Kuuma kävijä" }] },
    { contact: ct(1), signals: [{ kind: "heranyt", weight: 62, why: "Palasi eilen" }] },
  ], 10);
  assert.equal(r.length, 2);
  assert.equal(r[0].contact.id, 1);
  assert.equal(r[0].kind, "heranyt");
  assert.equal(r[0].why, "Palasi eilen");
  assert.equal(r[0].offer, "Tarjoa X");
  assert.equal(r[0].property_id, 9);
  assert.equal(r[0].suggestion_id, 3);
  assert.deepEqual(r[0].more, ["Osti vastaavan"]);
  assert.ok(r[0].score > 65);
});

test("saman tyypin toistot eivät kasvata pisteitä", () => {
  const r = rankBestCalls([{ contact: ct(1), signals: [
    { kind: "hakutoive", weight: 50, why: "A" }, { kind: "hakutoive", weight: 50, why: "B" }, { kind: "hakutoive", weight: 50, why: "C" },
  ] }], 5);
  assert.equal(r[0].score, 50);
});

test("raja rajaa listan", () => {
  const r = rankBestCalls([1, 2, 3, 4].map((i) => ({ contact: ct(i), signals: [{ kind: "lampea" as const, weight: 40 + i, why: "x" }] })), 2);
  assert.deepEqual(r.map((x) => x.contact.id), [4, 3]);
});

// ---------------------------------------------------------------------------
// Terveystarkastus
// ---------------------------------------------------------------------------

const base: HealthMetrics = {
  status: "markkinoinnissa", days_on_market: 50, target_days: 60, alert_days: 90, weeks_measured: 4, views: 200, views_per_week: 50,
  favorites: 3, contacts: 5, interest: 1, uncontacted: 0, showings_held: 1, attendees: 2, attendees_hot: 1, price_complaints: 0,
  offers: 0, best_offer: null, price: 150000, ad_spend: 100, has_image: true, has_sales_text: true, on_site: true, open_suggestions: 0,
};
const bench = { basis: "myydyt" as const, n: 5, views_per_week: 45, contacts_per_100: 2, ad_spend: 150, days_to_sale: 40 };

test("kaikki kunnossa", () => {
  const r = diagnoseHealth(base, bench);
  assert.equal(r.verdict, "kunnossa");
  assert.ok(r.findings.every((f) => f.level === "hyva"));
});

test("vähän katseluja ja vähän mainontaa: lisää mainontaa", () => {
  const r = diagnoseHealth({ ...base, views: 40, views_per_week: 10, contacts: 1, ad_spend: 0 }, bench);
  assert.equal(r.verdict, "toimia");
  const f = r.findings.find((x) => x.key === "tavoittavuus")!;
  assert.equal(f.level, "ongelma");
  assert.equal(f.action?.label, "Lisää mainontaa");
});

test("paljon katseluja, ei yhteydenottoja: hinta tai myyntisivu", () => {
  const r = diagnoseHealth({ ...base, views: 400, views_per_week: 100, contacts: 1, has_sales_text: false }, bench);
  const f = r.findings.find((x) => x.key === "konversio")!;
  assert.equal(f.level, "ongelma");
  assert.match(f.text, /Puuttuu: myyntisivun esittelyteksti/);
  assert.equal(f.action?.tab, "myyntisivu");
});

test("näyttökävijät valittavat hinnasta", () => {
  const r = diagnoseHealth({ ...base, attendees: 5, price_complaints: 3, offers: 0 }, bench);
  assert.equal(r.findings.find((x) => x.key === "hintapalaute")?.level, "ongelma");
  const r2 = diagnoseHealth({ ...base, attendees: 4, price_complaints: 3, offers: 1, best_offer: 149000 }, bench);
  assert.equal(r2.findings.find((x) => x.key === "hintapalaute")?.level, "huomio");
});

test("vähäinen tavoittavuus: ei erillistä yhteydenottohuomiota", () => {
  const r = diagnoseHealth({ ...base, views: 31, views_per_week: 7.8, contacts: 0, ad_spend: 0 }, bench);
  assert.ok(r.findings.some((f) => f.key === "tavoittavuus" && f.level === "ongelma"));
  assert.ok(!r.findings.some((f) => f.key === "konversio"));
});

test("paras tarjous 10 % alle pyynnön", () => {
  const r = diagnoseHealth({ ...base, offers: 2, best_offer: 135000 }, bench);
  const f = r.findings.find((x) => x.key === "tarjousero")!;
  assert.equal(f.level, "ongelma");
  assert.match(f.title, /10 % alle pyynnön/);
});

test("vastaamattomat yhteydenotot ovat ongelma myös alussa", () => {
  const r = diagnoseHealth({ ...base, days_on_market: 5, uncontacted: 2 }, bench);
  assert.equal(r.verdict, "toimia");
  assert.equal(r.findings[0].key, "vastaamatta");
});

test("alkuvaihe: vähäiset luvut eivät vielä ole hälytys", () => {
  const r = diagnoseHealth({ ...base, days_on_market: 6, views: 10, views_per_week: 10, contacts: 0, attendees: 0, favorites: 0 }, bench);
  assert.equal(r.verdict, "seuraa");
  assert.ok(r.findings.some((f) => f.key === "alku"));
  assert.ok(!r.findings.some((f) => f.level === "ongelma"));
});

test("vertailuluvut mediaanina, ilman dataa yleinen raja", () => {
  const b = benchmarkFrom([
    { views_per_week: 10, contacts_per_100: 1, ad_spend: 0, days_to_sale: 30 },
    { views_per_week: 30, contacts_per_100: 3, ad_spend: 200, days_to_sale: 50 },
    { views_per_week: 20, contacts_per_100: null, ad_spend: 100, days_to_sale: 40 },
  ], "myydyt");
  assert.equal(b.views_per_week, 20);
  assert.equal(b.contacts_per_100, 2);
  assert.equal(b.ad_spend, 150);
  assert.equal(b.days_to_sale, 40);
  const r = diagnoseHealth({ ...base, views_per_week: 5 }, HEALTH_FALLBACK);
  assert.match(r.findings.find((f) => f.key === "tavoittavuus")!.text, /tavoite vähintään 20/);
});

test("hintapalautteen tunnistus", () => {
  assert.ok(isPriceComplaint("Liian kallis"));
  assert.ok(isPriceComplaint("hinta on korkea"));
  assert.ok(isPriceComplaint("ylihinnoiteltu"));
  assert.ok(!isPriceComplaint("Hinta sopiva"));
  assert.ok(!isPriceComplaint(null));
});

console.log(`\n${n} testiä ok`);
