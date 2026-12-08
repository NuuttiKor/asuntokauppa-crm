// Mainosalustoille lähetyksen testit ilman verkkoa (fetch-jäljitelmä, D1 = Noden SQLite).
// Aja: node --experimental-strip-types scripts/test-ad-signals.ts
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { createHash, generateKeyPairSync } from "node:crypto";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(
  "export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}",
));
const { normEmail, normPhone, helsinkiToIso, collectEvents } = await import("../worker/adSignals/collect.ts");
const { runSignals, saveConfig, loadConfig } = await import("../worker/adSignals/run.ts");
const { DEFAULT_SIGNAL_CONFIG } = await import("../shared/adSignals.ts");

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(new URL(f, dir), "utf8"));
  sqlite.exec("INSERT INTO users (id, email, name) VALUES (1, 'nuutti@example.com', 'Nuutti')");
  const stmt = (sql: string, args: unknown[] = []) => ({
    sql, args,
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => (sqlite.prepare(sql).get(...(args as never[])) ?? null),
    all: async () => ({ results: sqlite.prepare(sql).all(...(args as never[])) }),
    run: async () => { const r = sqlite.prepare(sql).run(...(args as never[])); return { meta: { changes: Number(r.changes) } }; },
  });
  const DB = {
    prepare: (sql: string) => stmt(sql),
    batch: async (list: ReturnType<typeof stmt>[]) => {
      sqlite.exec("BEGIN");
      try { for (const s of list) sqlite.prepare(s.sql).run(...(s.args as never[])); sqlite.exec("COMMIT"); }
      catch (e) { sqlite.exec("ROLLBACK"); throw e; }
      return [];
    },
  };
  return { sqlite, DB: DB as unknown as D1Database };
}

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const date = (n: number) => day(n).slice(0, 10);

function seed(sqlite: DatabaseSync) {
  sqlite.exec(`
    INSERT INTO properties (id, title, address, status) VALUES (1, 'Testikoti A', 'Testikatu 1', 'markkinoinnissa'), (2, 'Testikoti B', 'Testikatu 2', 'myyty');
    INSERT INTO contacts (id, name, email, phone, marketing_ok, ac_lists) VALUES
      (1, 'Luvalla', 'Matti.Meika+x@Gmail.com', '+358401234567', 1, NULL),
      (2, 'Ilman lupaa', 'ei@example.com', '+358409999999', 0, NULL),
      (3, 'Sijoittaja', 'sijoittaja@example.com', NULL, 1, '[{"id":"3","name":"Sijoittajadiilit","status":1}]'),
      (4, 'Vain klikki', NULL, NULL, 1, NULL);
    INSERT INTO leads (contact_id, property_id, source, utm, created_at) VALUES
      (1, 1, 'lomake', '{"gclid":"GCLID123"}', '${day(-2)}'),
      (2, 1, 'lomake', NULL, '${day(-1)}'),
      (4, 1, 'meta', '{"fbclid":"FBCLID9"}', '${day(-1)}');
    INSERT INTO leads (contact_id, property_id, source, created_by, created_at) VALUES (1, 2, 'manuaalinen', 1, '${day(-1)}');
    INSERT INTO showings (id, property_id, date, start_time, status) VALUES (1, 1, '${date(-1)}', '17:00', 'pidetty'), (2, 1, '${date(3)}', '17:00', 'suunniteltu');
    INSERT INTO showing_attendees (showing_id, contact_id) VALUES (1, 1), (1, 2), (2, 1);
    INSERT INTO offers (property_id, contact_id, amount, offer_date) VALUES (1, 1, 180000, '${date(-1)}');
    INSERT INTO deals (id, property_id, buyer_contact_id, status, price, closing_date, source, tags) VALUES (1, 2, 1, 'toteutunut', 210000, '${date(-3)}', 'crm', '["Sijoitusasunnoksi"]');
    INSERT INTO deal_buyers (deal_id, contact_id, position) VALUES (1, 1, 0), (1, 2, 1);
  `);
}

// Fetch-jäljitelmä: tallentaa pyynnöt ja vastaa kuten alustat.
interface Req { url: string; method: string; body: string }
let calls: Req[] = [];
let nextAudienceId = 900;
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const body = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? "");
  calls.push({ url, method: init?.method ?? "GET", body });
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "gtoken", expires_in: 3600 });
  if (url.includes("/userLists")) return json({ id: String(nextAudienceId++), name: "accountTypes/GOOGLE_ADS/accounts/1234567890/userLists/x" });
  if (url.includes("datamanager.googleapis.com")) return json({ requestId: "r1" });
  if (url.includes("/customaudiences")) return json({ id: String(nextAudienceId++) });
  if (url.includes("graph.facebook.com")) return json({ events_received: 1, num_received: 1 });
  return json({ error: "tuntematon" }, 404);
}) as typeof fetch;

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = JSON.stringify({ client_email: "crm@test.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
}

await test("normalisointi: gmail-pisteet ja +-osa vain Googlelle, puhelin E.164", async () => {
  assert.equal(normEmail(" Matti.Meika+x@Gmail.com ", "google"), "mattimeika@gmail.com");
  assert.equal(normEmail("Matti.Meika+x@Gmail.com", "meta"), "matti.meika+x@gmail.com");
  assert.equal(normEmail("ei-osoite", "meta"), null);
  assert.equal(normPhone("040 123 4567", "google"), "+358401234567");
  assert.equal(normPhone("+358 40 123 4567", "meta"), "358401234567");
  assert.equal(normPhone("123", "google"), null);
});

await test("Suomen aika: kesä- ja talviaika", async () => {
  assert.equal(helsinkiToIso("2026-12-08", "17:00"), "2026-12-08T15:00:00.000Z");
  assert.equal(helsinkiToIso("2026-06-08", "17:00"), "2026-06-08T14:00:00.000Z");
  assert.equal(helsinkiToIso("2026-06-08"), "2026-06-08T09:00:00.000Z");
});

await test("tapahtumat: itse lisätty liidi ja tuleva näyttö jäävät pois, klikkitunnus löytyy", async () => {
  const { sqlite, DB } = makeDb();
  seed(sqlite);
  const ev = await collectEvents(DB, day(-60), DEFAULT_SIGNAL_CONFIG);
  const keys = ev.map((e) => e.key).sort();
  assert.deepEqual(keys, ["kauppa:1", "lead:1", "lead:2", "lead:3", "naytto:1", "naytto:2", "tarjous:1"]);
  assert.equal(ev.find((e) => e.key === "lead:1")!.gclid, "GCLID123");
  assert.equal(ev.find((e) => e.key === "lead:3")!.fbclid, "FBCLID9");
  assert.equal(ev.find((e) => e.key === "kauppa:1")!.value, 210000);
});

await test("pois päältä: mitään ei lähetetä", async () => {
  const { sqlite, DB } = makeDb();
  seed(sqlite);
  calls = [];
  const r = await runSignals({ DB, GOOGLE_SERVICE_ACCOUNT_JSON: SA, META_ACCESS_TOKEN: "mtoken", META_AD_ACCOUNT_ID: "act_42" });
  assert.ok(r.skipped);
  assert.equal(calls.length, 0);
  // Päälle ilman tietosuojavahvistusta: ei silti lähetetä
  const cfg = await loadConfig(DB);
  cfg.enabled = true;
  cfg.google.conversions = true;
  await saveConfig(DB, cfg);
  await runSignals({ DB, GOOGLE_SERVICE_ACCOUNT_JSON: SA });
  assert.equal(calls.length, 0);
});

await test("päällä: vain luvan antaneet, tiivisteinä; toinen ajo ei lähetä uudelleen", async () => {
  const { sqlite, DB } = makeDb();
  seed(sqlite);
  const cfg = await loadConfig(DB);
  cfg.enabled = true;
  cfg.privacy_ack = { by: "Nuutti", at: day(0) };
  cfg.google = { ...cfg.google, conversions: true, audiences: true, cm_terms: true, customer_id: "123-456-7890",
    actions: { yhteydenotto: "111", naytto: "222", tarjous: "", kauppa: "444" } };
  cfg.meta = { ...cfg.meta, conversions: true, audiences: true, dataset_id: "555" };
  await saveConfig(DB, cfg);
  const env = { DB, GOOGLE_SERVICE_ACCOUNT_JSON: SA, META_ACCESS_TOKEN: "mtoken", META_AD_ACCOUNT_ID: "act_42" };
  calls = [];
  const r = await runSignals(env);
  const all = calls.map((c) => c.body).join("\n");
  // Selväkielisiä yhteystietoja ei lähde
  for (const plain of ["matti", "Matti", "ei@example.com", "sijoittaja@example.com", "+358401234567", "358409999999"]) assert.ok(!all.includes(plain), `selväkielinen ${plain} lähti`);
  // Google: konversiot oikeille toiminnoille, gmail-normalisoitu tiiviste
  const gEvents = calls.filter((c) => c.url.endsWith("/events:ingest")).map((c) => JSON.parse(c.body));
  assert.equal(gEvents.length, 3); // yhteydenotto, näyttö, kauppa (tarjoukselle ei toimintoa)
  const lead = gEvents.find((b) => b.destinations[0].productDestinationId === "111");
  assert.equal(lead.destinations[0].operatingAccount.accountId, "1234567890");
  assert.deepEqual(lead.events.map((e: { transactionId: string }) => e.transactionId).sort(), ["lead:1"]); // lead:2 ilman lupaa, lead:3:lla vain Metan klikki
  const l1 = lead.events.find((e: { transactionId: string }) => e.transactionId === "lead:1");
  assert.equal(l1.adIdentifiers.gclid, "GCLID123");
  assert.equal(l1.userData.userIdentifiers[0].emailAddress, sha("mattimeika@gmail.com"));
  assert.equal(l1.userData.userIdentifiers[1].phoneNumber, sha("+358401234567"));
  const deal = gEvents.find((b) => b.destinations[0].productDestinationId === "444").events[0];
  assert.equal(deal.conversionValue, 210000);
  assert.equal(deal.userData.userIdentifiers.length, 2); // vain luvan antanut ostaja (sähköposti + puhelin)
  const naytto = gEvents.find((b) => b.destinations[0].productDestinationId === "222");
  assert.equal(naytto.events.length, 1);
  // Meta: yksi lähetys, vakiotapahtumat, fbc klikistä
  const mEvents = calls.filter((c) => c.url.includes("/555/events")).map((c) => JSON.parse(new URLSearchParams(c.body).get("data")!));
  assert.equal(mEvents.length, 1);
  const names = mEvents[0].map((e: { event_name: string }) => e.event_name).sort();
  assert.deepEqual(names, ["Contact", "Contact", "Purchase", "Schedule", "SubmitApplication"]);
  const m1 = mEvents[0].find((e: { event_id: string }) => e.event_id === "crm-lead:1");
  assert.deepEqual(m1.user_data.em, [sha("matti.meika+x@gmail.com")]);
  assert.deepEqual(m1.user_data.ph, [sha("358401234567")]);
  assert.equal(m1.action_source, "system_generated");
  const m3 = mEvents[0].find((e: { event_id: string }) => e.event_id === "crm-lead:3");
  assert.match(m3.user_data.fbc, /^fb\.1\.\d+\.FBCLID9$/);
  // Yleisöt: listat luotiin ja tunnukset tallennettiin; vain luvan antaneet
  const after = await loadConfig(DB);
  assert.ok(after.google.lists.ostajat && after.google.lists.sijoittajat);
  assert.ok(after.meta.audience_ids.ostajat && after.meta.audience_ids.sijoittajat);
  const gAud = calls.filter((c) => c.url.endsWith("/audienceMembers:ingest")).map((c) => JSON.parse(c.body));
  assert.equal(gAud.length, 2);
  assert.equal(gAud[0].termsOfService.customerMatchTermsOfServiceStatus, "ACCEPTED");
  assert.equal(gAud[0].audienceMembers.length, 1); // ostajat: vain luvan antanut
  assert.equal(gAud[1].audienceMembers.length, 2); // sijoittajat: ostaja + AC-sijoittaja
  assert.equal(r.google?.sent, 3);
  assert.equal(r.meta?.sent, 5);

  // Toinen ajo: ei uusia lähetyksiä
  calls = [];
  const r2 = await runSignals(env);
  assert.equal(calls.filter((c) => c.url.includes("events")).length, 0);
  assert.equal(calls.filter((c) => c.url.includes("audienceMembers") || c.url.includes("/users")).length, 0);
  assert.equal(r2.google?.sent, 0);

  // Lupa peruttu: henkilö poistetaan yleisöistä
  sqlite.exec("UPDATE contacts SET marketing_ok = 0 WHERE id = 1");
  calls = [];
  await runSignals(env);
  const removes = calls.filter((c) => c.url.endsWith("/audienceMembers:remove"));
  assert.equal(removes.length, 2);
  const metaDeletes = calls.filter((c) => c.method === "DELETE" && c.url.includes("/users"));
  assert.equal(metaDeletes.length, 2);
  const left = sqlite.prepare("SELECT COUNT(*) AS n FROM ad_audience_members WHERE contact_id = 1").get() as { n: number };
  assert.equal(left.n, 0);
});

await test("virhe kirjataan ja yritetään uudelleen enintään kolmesti", async () => {
  const { sqlite, DB } = makeDb();
  seed(sqlite);
  const cfg = await loadConfig(DB);
  cfg.enabled = true;
  cfg.privacy_ack = { by: "Nuutti", at: day(0) };
  cfg.meta = { ...cfg.meta, conversions: true, dataset_id: "555" };
  await saveConfig(DB, cfg);
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "Invalid OAuth access token", code: 190 } }), { status: 400 })) as typeof fetch;
  const env = { DB, META_ACCESS_TOKEN: "salainen-tunnus-123" };
  for (let i = 0; i < 4; i++) await runSignals(env);
  globalThis.fetch = orig;
  const row = sqlite.prepare("SELECT status, attempts, detail FROM ad_signal_log WHERE platform = 'meta' AND event_key = 'lead:1'").get() as { status: string; attempts: number; detail: string };
  assert.equal(row.status, "error");
  assert.equal(row.attempts, 3);
  assert.ok(!row.detail.includes("salainen-tunnus-123"));
  const err = sqlite.prepare("SELECT value FROM integration_state WHERE key = 'sig.error'").get() as { value: string };
  assert.match(err.value, /Invalid OAuth/);
});

console.log(`\n${passed} testiä läpi`);
