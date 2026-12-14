// CSV-jäsentimen ja sarakekohdistuksen testit.
// Aja: node --experimental-strip-types scripts/test-csv.ts
import assert from "node:assert/strict";
import { parseCsv, detectDelimiter } from "../src/views/integrations/csv.ts";
import { guessMapping, mapRow, parseNumber, parseDate, mapIssueStatus, mapPriority, FIELDS } from "../src/views/integrations/mapping.ts";
import { addressKey, addressOnlyKey, resolveHoldingUse, sameApartment, apartmentRelation } from "../shared/propertyImport.ts";
import { DEFAULT_HOLDING_USES } from "../shared/holdings.ts";

let passed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
}

test("pilkku, lainausmerkit, rivinvaihto kentässä, CRLF ja BOM", () => {
  const csv = '﻿Nimi,Kuvaus,Hinta\r\n"Kaksio, Kallio","Valoisa koti.\r\nParveke ""länteen""",245000\r\nYksiö,,99000\r\n\r\n';
  const p = parseCsv(csv);
  assert.equal(p.delimiter, ",");
  assert.deepEqual(p.headers, ["Nimi", "Kuvaus", "Hinta"]);
  assert.equal(p.rows.length, 2);
  assert.deepEqual(p.rows[0], ["Kaksio, Kallio", 'Valoisa koti.\r\nParveke "länteen"', "245000"]);
  assert.deepEqual(p.rows[1], ["Yksiö", "", "99000"]);
});

test("puolipiste-erotin (Excel suomeksi) ja desimaalipilkku", () => {
  const csv = "Osoite;Kaupunki;m²;Velaton hinta\nMannerheimintie 1 A 2;Helsinki;62,5;\"315 000 €\"\nHämeenkatu 3;Tampere;41;189000";
  assert.equal(detectDelimiter(csv), ";");
  const p = parseCsv(csv);
  const m = guessMapping("properties", p.headers);
  assert.equal(m.address, 0); assert.equal(m.city, 1); assert.equal(m.size_m2, 2); assert.equal(m.price, 3);
  const r = mapRow("properties", m, p.rows[0]);
  assert.equal(r.value.size_m2, 62.5);
  assert.equal(r.value.price, 315000);
  assert.equal(r.value.title, "Mannerheimintie 1 A 2, Helsinki");
  assert.equal(r.skip, null);
});

test("sarkain-erotin", () => {
  assert.equal(detectDelimiter("a\tb\tc\n1\t2\t3"), "\t");
});

test("puuttuvat solut täydennetään, ylimääräiset säilyvät", () => {
  const p = parseCsv("a,b,c\n1\n1,2,3,4");
  assert.deepEqual(p.rows[0], ["1", "", ""]);
  assert.equal(p.rows[1].length, 4);
});

test("Linear-CSV:n kohdistus ja muunnos", () => {
  const csv = 'ID,Team,Title,Description,Status,Estimate,Priority,Project ID,Project,Creator,Assignee,Labels,Due Date\n' +
    'AKC-12,Myynti,"Valokuvaus, Kallio","Sovi kuvaaja.\nAvaimet toimistolta.",In Progress,,High,p1,Kaksio Kallio,a@x.fi,Nuutti@Asuntokauppa.com,"Kuvaus, Kallio",2026-12-20\n';
  const p = parseCsv(csv);
  const m = guessMapping("issues", p.headers);
  assert.equal(p.headers[m.source_ref], "ID");
  assert.equal(p.headers[m.project], "Project");
  assert.equal(p.headers[m.assignee], "Assignee");
  const r = mapRow("issues", m, p.rows[0]).value;
  assert.equal(r.title, "Valokuvaus, Kallio");
  assert.equal(r.description, "Sovi kuvaaja.\nAvaimet toimistolta.");
  assert.equal(r.status, "in_progress");
  assert.equal(r.priority, 2);
  assert.equal(r.assignee_email, "nuutti@asuntokauppa.com");
  assert.deepEqual(r.labels, ["Kuvaus", "Kallio"]);
  assert.equal(r.due_date, "2026-12-20");
  assert.equal(r.source_ref, "AKC-12");
});

test("tilat ja prioriteetit", () => {
  assert.equal(mapIssueStatus("Backlog"), "backlog");
  assert.equal(mapIssueStatus("Todo"), "todo");
  assert.equal(mapIssueStatus("In Review"), "in_review");
  assert.equal(mapIssueStatus("Done"), "done");
  assert.equal(mapIssueStatus("Duplicate"), "canceled");
  assert.deepEqual(["Urgent", "High", "Medium", "Low", "No priority"].map(mapPriority), [1, 2, 3, 4, 0]);
});

test("luvut ja päivämäärät", () => {
  assert.equal(parseNumber("1 234,50 €"), 1234.5);
  assert.equal(parseNumber("245.000"), 245000);
  assert.equal(parseNumber("1,234.5"), 1234.5);
  assert.equal(parseNumber("62.5"), 62.5);
  assert.equal(parseNumber("–"), null);
  assert.equal(parseDate("5.3.2026"), "2026-03-05");
  assert.equal(parseDate("12/24/2026"), "2026-12-24");
  assert.equal(parseDate("huomenna"), null);
});

test("henkilöt: etu- ja sukunimi, tyyppi, lupa", () => {
  const p = parseCsv("Etunimi;Sukunimi;Sähköposti;Puhelin;Asiakastyyppi;Markkinointilupa\nMaija;Virtanen;MAIJA@example.fi;040 123 4567;Myyjä;kyllä\n");
  const m = guessMapping("contacts", p.headers);
  const r = mapRow("contacts", m, p.rows[0]).value;
  assert.equal(r.name, "Maija Virtanen");
  assert.equal(r.email, "maija@example.fi");
  assert.equal(r.kind, "myyja");
  assert.equal(r.marketing_ok, true);
});

test("sijoituskohteet-pohja: Kohde-ID tunnisteeksi eikä nimeksi", () => {
  const csv = "Kohde-ID;Status;Taloyhtiö;Osoite;Kaupunki;Kaupunginosa;Tyyppi;m²;Velaton hinta €;Yhtiölaina €\nLHT-001;Myyty;As Oy Laitumenkallio;Ahtialanpolku 4;Lahti;Ahtiala;Kerrostalo;34;24 900 €;2 355 €";
  const p = parseCsv(csv);
  const m = guessMapping("properties", p.headers);
  assert.equal(m.source_ref, 0); assert.equal(m.housing_company, 2); assert.equal(m.district, 5);
  const r = mapRow("properties", m, p.rows[0]);
  assert.equal(r.value.source_ref, "LHT-001");
  assert.equal(r.value.title, "Ahtialanpolku 4, Lahti");
  assert.equal(r.value.status, "myyty");
  assert.equal(r.value.price, 24900);
});

test("Ei myynnissä: käyttötapa-sarake ja tila", () => {
  const csv = "Osoite;Kaupunki;Tila;Käyttötapa\nPoikkikatu 4 B 18;Lahti;Ei myynnissä;Vuokrakohde\nKiramo 4 AP 55;Jyväskylä;;Autopaikka\nKalevankatu 8 as 66;Jyväskylä;Myynnissä;";
  const p = parseCsv(csv);
  const m = guessMapping("properties", p.headers);
  const rows = p.rows.map((r) => mapRow("properties", m, r).value);
  assert.equal(rows[0].holding_use, "Vuokrakohde"); assert.equal(rows[0].status, "arkisto");
  assert.equal(rows[1].status, "arkisto");
  assert.equal(rows[2].holding_use, undefined); assert.equal(rows[2].status, "markkinoinnissa");
  assert.equal(resolveHoldingUse("Vuokrakohde", DEFAULT_HOLDING_USES), "vuokrakohde");
  assert.equal(resolveHoldingUse("autopaikka", DEFAULT_HOLDING_USES), "autopaikka");
  assert.equal(resolveHoldingUse("Autohallipaikka", DEFAULT_HOLDING_USES), "autopaikka");
  assert.equal(resolveHoldingUse("Toimisto", DEFAULT_HOLDING_USES), "muu");
  assert.equal(resolveHoldingUse("", DEFAULT_HOLDING_USES), null);
  assert.equal(resolveHoldingUse("Kesämökki", DEFAULT_HOLDING_USES), undefined);
  assert.equal(mapRow("properties", m, ["X 1", "Y", "ei myynnissä", ""]).value.status, "arkisto");
});

test("osoitteen vertailuavain", () => {
  assert.equal(addressKey("Kukintie 2 A 1", "Vantaa"), addressKey("kukintie 2 a1", "VANTAA"));
  assert.notEqual(addressKey("Kukintie 2 A 1", "Vantaa"), addressKey("Kukintie 2 A 6", "Vantaa"));
  assert.equal(addressOnlyKey("Itäkatu 2 B 18"), "itäkatu2b18");
  assert.equal(addressKey("", "Lahti"), null);
});

test("sama asunto eri kirjoitusasulla", () => {
  const same = (a: string, b: string, ca = "Jyväskylä", cb = "Jyväskylä") => sameApartment({ address: a, city: ca }, { address: b, city: cb });
  assert.ok(same("Kalevankatu 8 as 38", "Kalevankatu 8 A 38"));
  assert.ok(same("Kalevankatu 8 as. 66", "Kalevankatu 8 66"));
  assert.ok(same("Kaakkoisväylä 4 A 20", "Kaakkoisväylä 4 a20"));
  assert.ok(!same("Kalevankatu 8 as 66", "Kalevankatu 8"));
  assert.ok(!same("Kalevankatu 8", "Kalevankatu 8"));
  assert.ok(!same("Kalevankatu 8 A 38", "Kalevankatu 8 B 38"));
  assert.ok(!same("Itäkatu 2 B 18", "Itäkatu 2 B 12"));
  assert.ok(!same("Kalevankatu 8 A 38", "Kalevankatu 8 A 38", "Jyväskylä", "Lahti"));
  assert.ok(same("Tavintie 3 E 46", "Tavintie 3 E 46", "Jyväskylä", ""));
});

test("tuplien luokittelu: varma, mahdollinen, eri", () => {
  const rel = (a: string, b: string, ca = "Jyväskylä", cb = "Jyväskylä") => apartmentRelation({ address: a, city: ca }, { address: b, city: cb });
  assert.equal(rel("Kalevankatu 8 as 38", "Kalevankatu 8 A 38"), "same");
  assert.equal(rel("Kaakkoisväylä 4 A 20", "Kaakkoisväylä 4 A 20", "Vantaa", "Vantaa"), "same");
  assert.equal(rel("Visakoivunkuja 11 B", "Visakoivunkuja 11 B"), "same");
  assert.equal(rel("Kalevankatu 8 as 66", "Kalevankatu 8"), "maybe");
  assert.equal(rel("Visakoivunkuja 11 B", "Visakoivunkuja 11 B 5"), "maybe");
  assert.equal(rel("Kalevankatu 8 as 66", "Kalevankatu 8 A 38"), "different");
  assert.equal(rel("Kalevankatu 8 A 38", "Kalevankatu 8 B 38"), "different");
  assert.equal(rel("Kalevankatu 8 A", "Kalevankatu 8 B 38"), "different");
  assert.equal(rel("Kalevankatu 8 A 38", "Kalevankatu 10 A 38"), "different");
  assert.equal(rel("Kalevankatu 8 A 38", "Kalevankatu 8 A 38", "Jyväskylä", "Lahti"), "different");
  assert.equal(rel("Huvilakatu AH 134", "Huvilakatu AH 134"), "maybe"); // ei tunnistettavaa asunnon numeroa: näytetään tarkistettavaksi
});

test("jokaisella kohteella on kentät", () => {
  for (const t of ["properties", "issues", "contacts"] as const) assert.ok(FIELDS[t].length > 3);
});

console.log(`\n${passed} testiä läpi`);
