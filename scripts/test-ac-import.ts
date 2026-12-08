// ActiveCampaign → CRM -tuonnin testit ilman verkkoa (fetch-jäljitelmä, D1 = Noden SQLite).
// Aja: node --experimental-strip-types scripts/test-ac-import.ts
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

// Workerin koodi tuo tiedostoja ilman .ts-päätettä; lisätään se Nodelle.
register("data:text/javascript," + encodeURIComponent(
  "export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}",
));
const { parseAcPage, applyAcPeople, fetchAcPage, acWebhookContact } = await import("../worker/integrations/acImport.ts");

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const f of ["0001_init.sql", "0100_liidit.sql", "0800_ac_tuonti.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  }
  sqlite.exec("INSERT INTO users (id, email, name) VALUES (1, 'nuutti@example.com', 'Nuutti')");
  const stmt = (sql: string, args: unknown[] = []) => ({
    sql, args,
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => (sqlite.prepare(sql).get(...(args as never[])) ?? null),
    all: async () => ({ results: sqlite.prepare(sql).all(...(args as never[])) }),
    run: async () => sqlite.prepare(sql).run(...(args as never[])),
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

// AC-vastaus kahdella henkilöllä, listoilla ja tunnisteilla
const PAGE = {
  contacts: [
    { id: "10", email: "Matti@Example.com", phone: "040 123 4567", firstName: "Matti", lastName: "Meikäläinen" },
    { id: "11", email: "liisa@example.com", phone: "", firstName: "Liisa", lastName: "" },
    { id: "12", email: "", phone: "", firstName: "Tyhjä", lastName: "" },
  ],
  contactLists: [
    { contact: "10", list: "3", status: "1" },
    { contact: "11", list: "3", status: "2" },
    { contact: "11", list: "5", status: "2" },
  ],
  contactTags: [{ contact: "10", tag: "7" }, { contact: "10", tag: "8" }, { contact: "11", tag: "7" }],
  tags: [{ id: "7", tag: "Sijoittaja" }, { id: "8", tag: "crm-ostaja" }],
  lists: [{ id: "3", name: "Sijoittajadiilit" }, { id: "5", name: "Yleinen markkinointi" }],
  meta: { total: "3" },
};

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
}

await test("parseAcPage: nimet, normalisointi, listat, omat tunnisteet pois", async () => {
  const r = parseAcPage(PAGE);
  assert.equal(r.total, 3);
  assert.equal(r.lastId, "12");
  const [m, l] = r.people;
  assert.equal(m.email, "matti@example.com");
  assert.equal(m.phone, "+358401234567");
  assert.equal(m.name, "Matti Meikäläinen");
  assert.deepEqual(m.tags, ["Sijoittaja"]);
  assert.equal(m.marketing, true);
  assert.equal(l.marketing, false);
  assert.equal(l.lists.length, 2);
  assert.equal(r.people[2].marketing, null);
});

await test("ensimmäinen tuonti luo henkilöt tekijän nimellä, toinen ei luo tuplia", async () => {
  const { sqlite, DB } = makeDb();
  const people = parseAcPage(PAGE).people;
  const r1 = await applyAcPeople(DB, people, 1, "ActiveCampaign-tuonti");
  assert.deepEqual(r1, { created: 2, updated: 0, unchanged: 0, skipped: 1 });
  const rows = sqlite.prepare("SELECT * FROM contacts ORDER BY id").all() as any[];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source, "activecampaign");
  assert.equal(rows[0].ac_contact_id, "10");
  assert.equal(rows[0].marketing_ok, 1);
  assert.equal(rows[1].marketing_ok, 0);
  assert.equal(rows[0].created_by, 1);
  const logs = sqlite.prepare("SELECT * FROM activity_log WHERE action = 'imported'").all() as any[];
  assert.equal(logs.length, 2);
  assert.equal(logs[0].user_id, 1);
  assert.equal(logs[0].entity_id, rows[0].id);
  const r2 = await applyAcPeople(DB, people, 1, "ActiveCampaign-tuonti");
  assert.deepEqual(r2, { created: 0, updated: 0, unchanged: 2, skipped: 1 });
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM contacts").get() as any).n, 2);
});

await test("olemassa oleva henkilö yhdistetään sähköpostilla, tyhjät kentät täydennetään, mitään ei ylikirjoiteta", async () => {
  const { sqlite, DB } = makeDb();
  sqlite.exec("INSERT INTO contacts (name, email, phone, kind, marketing_ok, notes) VALUES ('Matti M.', 'matti@example.com', NULL, 'myyja', 0, 'tärkeä')");
  const r = await applyAcPeople(DB, parseAcPage(PAGE).people.slice(0, 1), 1, "ActiveCampaign-tuonti");
  assert.deepEqual(r, { created: 0, updated: 1, unchanged: 0, skipped: 0 });
  const c = sqlite.prepare("SELECT * FROM contacts").get() as any;
  assert.equal(c.name, "Matti M.");
  assert.equal(c.kind, "myyja");
  assert.equal(c.notes, "tärkeä");
  assert.equal(c.phone, "+358401234567");
  assert.equal(c.marketing_ok, 1);
  assert.equal(c.ac_contact_id, "10");
  const log = sqlite.prepare("SELECT * FROM activity_log WHERE action = 'updated'").get() as any;
  const ch = JSON.parse(log.changes);
  assert.deepEqual(ch.phone, [null, "+358401234567"]);
  assert.deepEqual(ch.marketing_ok, [0, 1]);
  assert.equal(ch.name, undefined);
});

await test("puhelimella yhdistetään vain, jos toiselta puuttuu sähköposti", async () => {
  const { sqlite, DB } = makeDb();
  sqlite.exec("INSERT INTO contacts (name, phone, kind) VALUES ('Soittaja', '+358401234567', 'ostaja')");
  sqlite.exec("INSERT INTO contacts (name, email, phone, kind) VALUES ('Toinen', 'toinen@example.com', '+358409999999', 'ostaja')");
  const people = parseAcPage({ ...PAGE, contacts: [
    PAGE.contacts[0],
    { id: "20", email: "eri@example.com", phone: "0409999999", firstName: "Eri", lastName: "Ihminen" },
  ] }).people;
  const r = await applyAcPeople(DB, people, 1, "x");
  assert.deepEqual(r, { created: 1, updated: 1, unchanged: 0, skipped: 0 });
  const first = sqlite.prepare("SELECT * FROM contacts WHERE id = 1").get() as any;
  assert.equal(first.email, "matti@example.com");
  assert.equal(first.ac_contact_id, "10");
});

await test("AC:ssa peruttu tilaus poistaa markkinointiluvan", async () => {
  const { sqlite, DB } = makeDb();
  sqlite.exec("INSERT INTO contacts (name, email, kind, marketing_ok) VALUES ('Liisa', 'liisa@example.com', 'ostaja', 1)");
  await applyAcPeople(DB, parseAcPage(PAGE).people.slice(1, 2), 1, "x");
  assert.equal((sqlite.prepare("SELECT marketing_ok FROM contacts").get() as any).marketing_ok, 0);
});

// --- verkkokutsut ---
let urls: string[] = [];
globalThis.fetch = (async (input: string) => {
  urls.push(String(input));
  return new Response(JSON.stringify(PAGE), { status: 200 });
}) as typeof fetch;

await test("fetchAcPage rakentaa kyselyn oikein", async () => {
  urls = [];
  await fetchAcPage({ base: "https://demo.api-us1.com", key: "k" }, { cursor: "99", listId: "3", updatedAfter: "2026-12-01T00:00:00.000Z" });
  const u = new URL(urls[0]);
  assert.equal(u.pathname, "/api/3/contacts");
  assert.equal(u.searchParams.get("id_greater"), "99");
  assert.equal(u.searchParams.get("listid"), "3");
  assert.equal(u.searchParams.get("orders[id]"), "ASC");
  assert.equal(u.searchParams.get("filters[updated_after]"), "2026-12-01T00:00:00.000Z");
  assert.equal(u.searchParams.get("include"), "contactLists.list,contactTags.tag");
});

await test("webhook (subscribe) hakee henkilön rajapinnasta ja kirjaa järjestelmän nimissä", async () => {
  const { sqlite, DB } = makeDb();
  const r = await acWebhookContact({ DB, AC_API_URL: "https://demo.api-us1.com", AC_API_KEY: "k" }, "subscribe", { "contact[id]": "10" });
  assert.equal(r.created, 1);
  const log = sqlite.prepare("SELECT * FROM activity_log").get() as any;
  assert.equal(log.user_id, null);
});

await test("webhook ilman API-avainta käyttää webhookin kenttiä", async () => {
  const { sqlite, DB } = makeDb();
  const r = await acWebhookContact({ DB }, "subscribe", {
    "contact[id]": "55", "contact[email]": "uusi@example.com", "contact[first_name]": "Uusi", "contact[last_name]": "Tilaaja",
    "contact[phone]": "0501112222", "contact[tags]": "Sijoittaja, crm-ostaja",
  });
  assert.equal(r.created, 1);
  const c = sqlite.prepare("SELECT * FROM contacts").get() as any;
  assert.equal(c.name, "Uusi Tilaaja");
  assert.equal(c.marketing_ok, 1);
  assert.equal(c.ac_tags, '["Sijoittaja"]');
});

console.log(`\n${passed} testiä läpi`);
