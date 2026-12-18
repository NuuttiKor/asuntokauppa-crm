// Ajo: node --experimental-strip-types scripts/test-portal.ts
import { firstName, holdingYield, matchReason, parseEur, portfolioSummary } from "../shared/portal.ts";

const ok = (c: unknown, m: string) => { if (!c) { console.error("VIRHE:", m); process.exit(1); } console.log("ok:", m); };

ok(holdingYield({ rent_eur: 690, charge_eur: 178, debt_free_price: 117900, price: 100000, rented: 1 }).gross === 7, "bruttotuotto velattomasta hinnasta");
ok(holdingYield({ rent_eur: 690, charge_eur: 178, debt_free_price: 117900, price: null, rented: 1 }).net === 5.2, "nettotuotto vähentää vastikkeen");
ok(holdingYield({ rent_eur: 500, charge_eur: null, debt_free_price: null, price: 100000, rented: null }).gross === 6, "kauppahinta, jos velaton puuttuu");
ok(holdingYield({ rent_eur: 500, charge_eur: null, debt_free_price: 100000, price: null, rented: 0 }).gross === null, "tyhjillään ei tuottoa");
ok(holdingYield({ rent_eur: null, charge_eur: 90, debt_free_price: 100000, price: null, rented: 1 }).gross === null, "ilman vuokraa ei tuottoa");

const s = portfolioSummary([
  { closing_date: "2025-03-01", debt_free_price: 117900, price: null, rent_eur: 690, rented: 1 },
  { closing_date: "2024-09-01", debt_free_price: 109000, price: null, rent_eur: 500, rented: null },
  { closing_date: "2023-05-01", debt_free_price: 14100, price: null, rent_eur: null, rented: null },
]);
ok(s.count === 3 && s.total_debt_free === 241000, "yhteensä velattomina");
ok(s.rent_total === 1190 && s.rent_known === 2, "vuokrat vain kerrotuista");
ok(s.gross_yield_pct === 6.3, `tuotto vain vuokratuista (${s.gross_yield_pct})`);
ok(s.first_purchase === "2023-05-01", "ensimmäinen osto");
ok(portfolioSummary([]).gross_yield_pct === null, "tyhjä salkku");

ok(parseEur("690") === 690 && parseEur("690,50") === 690.5 && parseEur("1 190 €") === 1190, "euromäärät");
ok(parseEur("") === null && parseEur(null) === null, "tyhjä on null");
ok(parseEur("abc") === undefined && parseEur("-5") === undefined && parseEur(1e9) === undefined, "virheet");

ok(firstName("Matti Meikäläinen") === "Matti" && firstName("Virtanen, Liisa") === "Liisa" && firstName(" ") === null, "etunimi");

ok(matchReason([], true, true) === "Samassa talossa kuin asuntosi", "sama talo");
ok(matchReason(["Alue: Jyväskylä", "Hinta 118 t€ sopii budjettiin"], false, true) === "Jyväskylä · hintahaarukassasi", "alue ja hinta");
ok(matchReason([], false, true) === "Samalla paikkakunnalla kuin asuntosi", "sama kaupunki");
console.log("Kaikki Oma salkku -testit läpi");
