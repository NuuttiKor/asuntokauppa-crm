// ActiveCampaign-synkronoinnin testit ilman verkkoa: fetch on korvattu jäljitelmällä ja D1 Noden SQLitellä.
// Aja: node --experimental-strip-types scripts/test-activecampaign.ts
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { acContactSaved, acLeadCreated, acLeadStageChanged, tagSlug } from "../worker/integrations/activecampaign.ts";

// --- D1-jäljitelmä ---------------------------------------------------------
function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const f of ["0001_init.sql", "0100_liidit.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  }
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => (sqlite.prepare(sql).get(...(args as never[])) ?? null),
    all: async () => ({ results: sqlite.prepare(sql).all(...(args as never[])) }),
    run: async () => sqlite.prepare(sql).run(...(args as never[])),
  });
  return { sqlite, DB: { prepare: (sql: string) => stmt(sql) } };
}

// --- fetch-jäljitelmä ------------------------------------------------------
type Call = { method: string; url: string; body: any; headers: Record<string, string> };
let calls: Call[] = [];
let failWith: number | null = null;
let throwNetwork = false;
let nextTagId = 100;
const tags = new Map<string, string>();

globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
  const url = String(input);
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method, url, body, headers: init.headers as Record<string, string> });
  if (throwNetwork) throw new TypeError("fetch failed");
  if (failWith) return new Response(JSON.stringify({ errors: [{ title: "Palvelu ei vastaa" }] }), { status: failWith });
  const path = url.replace(/^https:\/\/demo\.api-us1\.com\/api\/3/, "");
  let json: unknown = {};
  if (path === "/contact/sync") json = { contact: { id: "777", email: body.contact.email } };
  else if (path.startsWith("/tags?")) {
    const q = decodeURIComponent(new URL(url).searchParams.get("search") ?? "");
    json = { tags: tags.has(q) ? [{ id: tags.get(q), tag: q }] : [] };
  } else if (path === "/tags") {
    const id = String(nextTagId++);
    tags.set(body.tag.tag, id);
    json = { tag: { id } };
  } else if (path === "/contactTags") json = { contactTag: { id: "1" } };
  else if (path === "/contactLists") json = { contactList: { id: "1" } };
  return new Response(JSON.stringify(json), { status: 200 });
}) as typeof fetch;

const state = (sqlite: DatabaseSync, key: string) =>
  (sqlite.prepare("SELECT value FROM integration_state WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  calls = []; failWith = null; throwNetwork = false;
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
}

function seed() {
  const { sqlite, DB } = makeDb();
  sqlite.exec(`
    INSERT INTO users (email, name, is_admin) VALUES ('a@x.fi', 'Admin', 1);
    INSERT INTO properties (title, city) VALUES ('Kaksio Kallio', 'Helsinki');
    INSERT INTO contacts (name, email, phone, kind, marketing_ok) VALUES ('Matti Meikäläinen', 'matti@example.fi', '+358401234567', 'ostaja', 1);
    INSERT INTO contacts (name, email, phone, kind, marketing_ok) VALUES ('Liisa Myyjä', 'liisa@example.fi', NULL, 'myyja', 0);
    INSERT INTO contacts (name, phone) VALUES ('Ei Sähköpostia', '+358501112223');
    INSERT INTO leads (contact_id, property_id, source) VALUES (1, 1, 'lomake');
  `);
  return { sqlite, env: { DB: DB as any, AC_API_URL: "https://demo.api-us1.com/", AC_API_KEY: "salainen-avain", AC_LIST_ID: "3" } };
}

await test("ilman asetuksia ei tehdä mitään", async () => {
  const { sqlite, env } = seed();
  await acContactSaved({ DB: env.DB }, 1);
  assert.equal(calls.length, 0);
  assert.equal(state(sqlite, "ac.last_sync"), null);
});

await test("henkilön synkronointi: payload, tunnisteet, lista ja ac_contact_id", async () => {
  const { sqlite, env } = seed();
  await acContactSaved(env, 1);
  const sync = calls.find((c) => c.url.endsWith("/api/3/contact/sync"))!;
  assert.equal(sync.method, "POST");
  assert.equal(sync.headers["Api-Token"], "salainen-avain");
  assert.deepEqual(sync.body, { contact: { email: "matti@example.fi", firstName: "Matti", lastName: "Meikäläinen", phone: "+358401234567" } });
  const createdTags = calls.filter((c) => c.url.endsWith("/api/3/tags")).map((c) => c.body.tag.tag);
  assert.deepEqual(createdTags, ["asuntokauppa-crm", "crm-ostaja"]);
  assert.equal(calls.filter((c) => c.url.endsWith("/contactTags")).length, 2);
  const list = calls.find((c) => c.url.endsWith("/contactLists"))!;
  assert.deepEqual(list.body, { contactList: { list: "3", contact: "777", status: 1 } });
  assert.equal((sqlite.prepare("SELECT ac_contact_id FROM contacts WHERE id = 1").get() as any).ac_contact_id, "777");
  assert.match(state(sqlite, "ac.last_sync")!, /Henkilö #1/);
  assert.equal(state(sqlite, "ac.tag.crm-ostaja"), "101");
});

await test("ei markkinointilupaa → ei listalle", async () => {
  const { env } = seed();
  await acContactSaved(env, 2);
  assert.equal(calls.filter((c) => c.url.endsWith("/contactLists")).length, 0);
  assert.ok(calls.some((c) => c.body?.tag?.tag === "crm-myyja"));
});

await test("ilman sähköpostia ohitetaan", async () => {
  const { sqlite, env } = seed();
  await acContactSaved(env, 3);
  assert.equal(calls.length, 0);
  assert.equal(state(sqlite, "ac.last_sync"), null);
});

await test("tunnisteiden id:t välimuistissa: toinen synkronointi ei hae tunnisteita uudelleen", async () => {
  const { env } = seed();
  await acContactSaved(env, 1);
  calls = [];
  await acContactSaved(env, 1);
  assert.equal(calls.filter((c) => c.url.includes("/tags")).length, 0);
});

await test("uusi liidi: lähde- ja kaupunkitunnisteet", async () => {
  const { env } = seed();
  await acLeadCreated(env, 1);
  const names = calls.filter((c) => c.url.endsWith("/api/3/tags")).map((c) => c.body.tag.tag);
  assert.ok(names.includes("crm-lahde-lomake"), names.join());
  assert.ok(names.includes("crm-kaupunki-helsinki"), names.join());
});

await test("vaiheen muutos: crm-vaihe-<vaihe>", async () => {
  const { env } = seed();
  await acLeadStageChanged(env, 1, "uusi", "naytto");
  assert.ok(calls.some((c) => c.body?.tag?.tag === "crm-vaihe-naytto"));
});

await test("HTTP-virhe niellään ja kirjataan ac.last_error", async () => {
  const { sqlite, env } = seed();
  failWith = 500;
  await acContactSaved(env, 1); // ei saa heittää
  const err = state(sqlite, "ac.last_error")!;
  assert.match(err, /HTTP 500/);
  assert.match(err, /Palvelu ei vastaa/);
  assert.ok(!err.includes("salainen-avain"));
  assert.equal(state(sqlite, "ac.last_sync"), null);
});

await test("verkkovirhe niellään (liidi ja vaihe)", async () => {
  const { sqlite, env } = seed();
  throwNetwork = true;
  await acLeadCreated(env, 1);
  await acLeadStageChanged(env, 1, "uusi", "kauppa");
  assert.match(state(sqlite, "ac.last_error")!, /fetch failed/);
});

await test("tuntematon liidi ei kaada", async () => {
  const { env } = seed();
  await acLeadCreated(env, 999);
  await acLeadStageChanged(env, 999, "uusi", "kauppa");
  assert.equal(calls.length, 0);
});

await test("tagSlug", async () => {
  assert.equal(tagSlug("Etelä-Helsinki "), "etelä-helsinki");
  assert.equal(tagSlug("Järvenpää / Kerava"), "järvenpää-kerava");
});

console.log(`\n${passed} testiä läpi`);
