// Portaalien siirtoaineistojen testit (Etuovi realty2, Oikotie Apartments, Vuokraovi canonical).
// Aja: node --experimental-strip-types scripts/test-portal-feeds.ts
//
// Skeemavalidointi (valinnainen): portaalien skeemat eivät ole repossa, koska portaalit jakavat ne asiakkaille.
//   PORTAL_SCHEMAS=/polku/kansioon node --experimental-strip-types scripts/test-portal-feeds.ts
// Kansiossa: canonical_model.xsd (Vuokraovi), oikotie-apartments-batch.rng (Oikotie). Vaatii xmllintin.
import { register } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(
  "export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}",
));
const P = await import("../shared/portals.ts");
const X = await import("../worker/portals/xml.ts");

const cfg = P.cleanSettings({
  etuovi: { stage: "testi", transfer_group: "APKODIT", office_code: "12345" },
  oikotie: { stage: "testi", vendor_id: "ap-kodit" },
  vuokraovi: { stage: "testi", office_code: "54321" },
  contact: { name: "Nuutti Esimerkki", title: "Myynti", email: "myynti@example.com", phone: "040 123 4567", image_url: "http://ei-https.example.com/a.jpg" },
});
assert.equal(cfg.contact.image_url, "", "vain https-kuva kelpaa");

const base = {
  id: 42, title: "Kaksio, Kortepohja", address: "Testikatu 1 A 5", postal_code: "40700", city: "Jyväskylä", district: "Kortepohja",
  property_type: "Kerrostalo", room_count: "2", rooms: "2h+k+s", size_m2: 48.5, price: 120000, sale_price: 100000, company_loan: 20000,
  maintenance_fee: 180, financing_fee: 95.5, rent: 720, floor: "3/4", housing_company: "As Oy Testi & Koe <1>", plot: "Vuokra", plot_rent: 30,
  sales_text: "Valoisa kaksio.\nRemontoitu 2020.", image_url: null, status: "markkinoinnissa", site_url: "https://asuntokauppa.com/kohde/testi",
};
const { data, error } = P.cleanPortalData({
  kunto: "hyva", sauna: "oma", parveke: "kylla", parveke_kuvaus: "Lasitettu", hissi: "kylla", rakennusvuosi: "1985", lammitys: "kauko",
  rakennusmateriaali: "elementti", energiatodistus: "on", energialuokka: "c 2018", vuokrattu: "kylla", vesimaksu: "20,5", muu_pinta_ala: "4",
  tehdyt_remontit: "2019 julkisivu\n2015 katto", palvelut: "Kauppa 300 m", tuntematon: "x",
});
assert.equal(error, undefined);
assert.equal(data.energialuokka, "C2018");
assert.equal(data.rakennusvuosi, 1985);
assert.equal(data.vesimaksu, 20.5);
assert.equal("tuntematon" in data, false);
assert.match(P.cleanPortalData({ rakennusvuosi: "85" }).error ?? "", /Rakennusvuosi/);
assert.match(P.cleanPortalData({ sauna: "jacuzzi" }).error ?? "", /tuntematon/);
assert.equal(P.cleanPortalData({ kunto: "" }, { kunto: "hyva" }).data.kunto, undefined, "tyhjä poistaa arvon");

// Tulkinnat
assert.equal(P.houseKind("kt"), "kerrostalo");
assert.equal(P.houseKind("Rivitalo"), "rivitalo");
assert.equal(P.houseKind("Omakotitalo"), "omakotitalo");
assert.equal(P.houseKind("tontti"), null);
assert.equal(P.roomCount(null, "3h+k"), 3);
assert.equal(P.roomCount("kaksio", null), 2);
assert.deepEqual(P.parseFloor("3/4"), { floor: 3, count: 4 });
assert.deepEqual(P.parseFloor("2. krs"), { floor: 2, count: null });
assert.equal(P.plotKind("vuokratontti"), "vuokra");
assert.deepEqual(P.saleMissing(base, 2), []);
assert.deepEqual(P.saleMissing({ ...base, price: null, sales_text: null }, 0), ["velaton hinta", "myyntiteksti", "kuvat"]);

const images = [
  { url: "https://asuntokauppa.com/wp-content/uploads/a1.jpg", name: "olohuone.jpg", floorPlan: false },
  { url: "https://asuntokauppa.com/wp-content/uploads/a2.png", name: "pohjakuva.png", floorPlan: true },
];
const rental = {
  id: 1, property_id: 43, status: "haussa", headline: "Kaksio heti vapaana", description: "Vuokralle valoisa kaksio.", rent: 690, deposit: 1380,
  available_from: "2026-12-01", available_note: "heti", lease_type: "toistaiseksi", lease_end: null, water_fee: "20 €/hlö/kk", electricity: "oma sopimus",
  internet: "sisältyy", sauna: "taloyhtiön", parking: null, furnished: 0, pets: "ei", smoking: "ei", other_fees: null, viewing_info: "Sovi näyttö",
  contact_user_id: null, portals: "{}", published_at: null, rented_at: null, created_by: null, updated_by: null, created_at: "", updated_at: "",
} as const;

const saleItem = { p: base, data, images };
const rentalItem = { p: { ...base, id: 43, status: "tuleva" }, data, images, rental: { ...rental } };
const today = "2026-12-18";

// --- Etuovi
const eo = X.etuoviFeed([saleItem, { ...saleItem, p: { ...base, id: 44, property_type: "tontti" } }], cfg);
assert.equal(eo.count, 1, "tuntematon talotyyppi jätetään pois");
for (const req of ["country", "currency_code", "cust_itemcode", "debtfreeprice", "holdingtype", "itemgroup", "price", "realtygroup", "realtytype", "supplier_source_itemcode", "town", "tradetype"]) {
  assert.match(eo.xml, new RegExp(`<property name="${req}"><value>[^<]+</value></property>`), `Etuovi: pakollinen ${req}`);
}
assert.match(eo.xml, /<transferGroup type="all" name="APKODIT">/);
assert.match(eo.xml, /name="cust_itemcode"><value>crm-42</);
assert.match(eo.xml, /name="debtfreeprice"><value>120000</);
assert.match(eo.xml, /name="price"><value>100000</);
assert.match(eo.xml, /name="debt_share_amount"><value>20000</);
assert.match(eo.xml, /As Oy Testi &amp; Koe &lt;1&gt;/);
assert.match(eo.xml, /<value>pohjakuva<\/value>/);
assert.match(eo.xml, /<value>keskikerros<\/value>/, "3/4 on keskikerros");
assert.match(X.etuoviFeed([{ ...saleItem, p: { ...base, floor: "4/4" } }], cfg).xml, /<value>ylin kerros<\/value>/);

// --- Oikotie
const ot = X.oikotieFeed([saleItem], [rentalItem], cfg);
assert.equal(ot.count, 2);
assert.match(ot.xml, /<Apartment type="KT" newHouses="E">/);
assert.match(ot.xml, /<ModeOfHabitation type="VU"/);
assert.match(ot.xml, /<Description>Valoisa kaksio\.&lt;br\/&gt;Remontoitu 2020\.<\/Description>/);
assert.match(ot.xml, /<Picture2 isFloorPlan="K">/);
const otEmpty = X.oikotieFeed([], [], cfg);
assert.equal(otEmpty.count, 0);
assert.match(otEmpty.xml, /<Apartment>\s*<VendorIdentifier>ap-kodit<\/VendorIdentifier>\s*<\/Apartment>/, "tyhjä aineisto = poistoilmoitus");

// --- Vuokraovi
const vo = X.vuokraoviFeed([rentalItem, { ...rentalItem, rental: { ...rental, rent: null } }], cfg, today);
assert.equal(vo.count, 1, "vuokraton ilmoitus jätetään pois");
assert.match(vo.xml, /<source_rental>crm-43<\/source_rental>/);
assert.match(vo.xml, /<is_vacant_immediately>true<\/is_vacant_immediately>/);
assert.match(vo.xml, /<value_set key="allowed: pets not allowed" locale="fi"\/>/);
assert.match(vo.xml, /<expensetype_name>water<\/expensetype_name>\s*<period_name>e\/person\/month<\/period_name>\s*<amount>20<\/amount>/);
assert.match(vo.xml, /<leasetype_name>until further notice<\/leasetype_name>/);

// --- Skeemat
const dir = mkdtempSync(join(tmpdir(), "portaalit-"));
writeFileSync(join(dir, "etuovi.xml"), eo.xml);
writeFileSync(join(dir, "oikotie.xml"), ot.xml);
writeFileSync(join(dir, "oikotie-tyhja.xml"), otEmpty.xml);
writeFileSync(join(dir, "vuokraovi.xml"), vo.xml);
const lint = (args: string[]) => execFileSync("xmllint", ["--noout", "--nonet", ...args], { stdio: "pipe" });
lint([join(dir, "etuovi.xml")]); // hyvin muodostettu (DTD:tä ei haeta verkosta)
const schemas = process.env.PORTAL_SCHEMAS;
if (schemas) {
  const xsd = join(schemas, "canonical_model.xsd");
  const rng = join(schemas, "oikotie-apartments-batch.rng");
  if (existsSync(xsd)) { lint(["--schema", xsd, join(dir, "vuokraovi.xml")]); console.log("Vuokraovi: XSD ok"); }
  if (existsSync(rng)) {
    lint(["--relaxng", rng, join(dir, "oikotie.xml")]);
    console.log("Oikotie: RelaxNG ok");
  }
}

// --- Rajapinta tietokannan kanssa (kaikki migraatiot, D1 = Noden SQLite)
const { Hono } = await import("hono");
const R = await import("../worker/portals/routes.ts");
const sqlite = new DatabaseSync(":memory:");
for (const f of readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort()) {
  sqlite.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
}
const stmt = (sql: string, args: unknown[] = []) => ({
  bind: (...a: unknown[]) => stmt(sql, a),
  first: async () => (sqlite.prepare(sql).get(...(args as never[])) ?? null),
  all: async () => ({ results: sqlite.prepare(sql).all(...(args as never[])) }),
  run: async () => sqlite.prepare(sql).run(...(args as never[])),
});
const DB = { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
sqlite.exec("INSERT INTO users (id, email, name, role, is_admin) VALUES (1, 'a@example.com', 'Admin', 'johto', 1), (2, 'm@example.com', 'Myyjä', 'myynti', 0)");
const cols = Object.keys(base).filter((k) => k !== "id");
sqlite.prepare(`INSERT INTO properties (id, ${cols.join(",")}, source) VALUES (?, ${cols.map(() => "?").join(",")}, 'crm')`)
  .run(42, ...cols.map((k) => (base as Record<string, unknown>)[k]) as never[]);
sqlite.prepare("INSERT INTO properties (id, title, address, city, property_type, size_m2, status, source, holding_use) VALUES (43, 'Vuokra', 'Vuokratie 2', 'Jyväskylä', 'Kerrostalo', 30, 'arkisto', 'linear', 'vuokra')").run();
sqlite.prepare("INSERT INTO rental_listings (property_id, status, rent, available_from) VALUES (43, 'haussa', 650, '2026-12-01')").run();
sqlite.prepare("INSERT INTO property_files (property_id, kind, url, name, sort) VALUES (42, 'kuva', 'https://asuntokauppa.com/a.jpg', 'a.jpg', 1), (42, 'asiakirja', 'https://asuntokauppa.com/b.pdf', 'b.pdf', 0)").run();

const env = { DB, INGEST_TOKEN: "salainen" };
const appFor = (userId: number) => {
  const a = new Hono();
  a.use("*", async (c, next) => { c.set("user" as never, sqlite.prepare("SELECT * FROM users WHERE id = ?").get(userId) as never); await next(); });
  a.route("/portals", R.portals);
  a.route("/ingest/portals", R.portalsIngest);
  return a;
};
const admin = appFor(1), seller = appFor(2);
const call = async (a: ReturnType<typeof appFor>, method: string, path: string, body?: unknown) => {
  const res = await a.request(`https://crm.example.com${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }, env);
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* xml */ }
  return { status: res.status, json, text };
};

assert.equal((await call(seller, "GET", "/portals/status")).status, 403, "myyjä ei näe asetuksia");
let r = await call(admin, "PATCH", "/portals/settings", { etuovi: { stage: "testi" } });
assert.equal(r.status, 400, "testi vaatii tunnukset");
r = await call(admin, "PATCH", "/portals/settings", { ...cfg, oikotie: { stage: "pois", vendor_id: "" } });
assert.equal(r.status, 200, r.text);

r = await call(seller, "PATCH", "/portals/properties/42", { portal_data: { rakennusvuosi: "1985", sauna: "oma" }, enabled: { etuovi: true } });
assert.equal(r.status, 200, r.text);
assert.equal(r.json.portal_data.rakennusvuosi, 1985);
const eoRow = r.json.rows.find((x: any) => x.portal === "etuovi");
assert.equal(eoRow.enabled, true);
assert.equal(eoRow.in_feed, true, JSON.stringify(eoRow));
assert.equal(r.json.images, 1, "vain kuvat lasketaan");
assert.equal((await call(seller, "PATCH", "/portals/properties/42", { portal_data: { energialuokka: "X" } })).status, 400);

r = await call(seller, "PATCH", "/portals/properties/43", { enabled: { vuokraovi: true, oikotie_vuokra: true } });
const voRow = r.json.rows.find((x: any) => x.portal === "vuokraovi");
assert.equal(r.json.linear, true);
assert.deepEqual(voRow.missing, ["kuvat"]);
assert.equal(voRow.in_feed, false);
assert.equal(r.json.rows.find((x: any) => x.portal === "oikotie_vuokra").reason?.includes("Oikotie"), true, "Oikotie pois päältä");

const st = await call(admin, "GET", "/portals/status");
const eoFeed = st.json.feeds.find((f: any) => f.feed === "etuovi");
assert.equal(eoFeed.items, 1);
assert.match(eoFeed.url, /^https:\/\/crm\.example\.com\/api\/ingest\/portals\/etuovi\/[A-Za-z0-9_-]{32}\.xml$/);
const path = new URL(eoFeed.url).pathname.replace(/^\/api/, "");
const fetched = await call(admin, "GET", path);
assert.equal(fetched.status, 200);
assert.match(fetched.text, /crm-42/);
assert.equal((await call(admin, "GET", path.replace(/[A-Za-z0-9_-]{32}/, "x".repeat(32)))).status, 404, "väärä tunniste");
const voUrl = new URL(st.json.feeds.find((f: any) => f.feed === "vuokraovi").url).pathname.replace(/^\/api/, "");
const voFetched = await call(admin, "GET", voUrl);
assert.match(voFetched.text, /<source_rental>crm-43<\/source_rental>/, "vuokrailmoitus mukana vaikka kohde ei ole myynnissä");
assert.equal((await call(admin, "GET", "/portals/status")).json.recent.length, 2);
if (schemas && existsSync(join(schemas, "canonical_model.xsd"))) {
  writeFileSync(join(dir, "vuokraovi-db.xml"), voFetched.text);
  lint(["--schema", join(schemas, "canonical_model.xsd"), join(dir, "vuokraovi-db.xml")]);
}
const oiUrl = new URL(st.json.feeds.find((f: any) => f.feed === "oikotie").url).pathname.replace(/^\/api/, "");
assert.equal((await call(admin, "GET", oiUrl)).status, 404, "pois päältä oleva syöte ei vastaa");

// Myyty kohde poistuu syötteestä
sqlite.exec("UPDATE properties SET status = 'myyty' WHERE id = 42");
assert.doesNotMatch((await call(admin, "GET", path)).text, /crm-42/);
const prev = await call(seller, "GET", "/portals/properties/42/preview/etuovi");
assert.equal(prev.status, 200);

console.log(`Portaalisyötteet ok (aineistot: ${dir})`);
