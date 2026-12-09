// Ajo: npx tsx scripts/test-site-history.ts
import { parsePayload, toIso } from "../worker/siteHistory";
import { listedEstimate, statusChanges } from "../shared/siteHistory";

const ok = (c: unknown, m: string) => { if (!c) { console.error("VIRHE:", m); process.exit(1); } console.log("ok:", m); };

ok(toIso("2026-02-25T10:05:02.000000Z") === "2026-02-25T10:05:02.000Z", "Linearin aika mikrosekunneilla");
ok(toIso(1764000000) === new Date(1764000000 * 1000).toISOString(), "unix-aika");
ok(toIso("2026-03-01 08:00:00") === "2026-03-01T08:00:00.000Z", "WP:n GMT-aika");
ok(toIso("5.3.2026")?.startsWith("2026-03-05"), "suomalainen päiväys");
ok(toIso("2099-01-01") === null && toIso("roskaa") === null, "virheelliset hylätään");

const bulk = 1760000000;
const { rows } = parsePayload({
  first_seen: { linear_1: bulk, linear_2: bulk, linear_3: bulk, sheets_a: bulk + 86400 * 30 },
  source_created: { linear_1: "2026-02-25T10:05:02.000000Z", linear_2: "2026-02-25T10:05:02.000000Z", linear_3: "2026-02-25T10:05:02.000000Z", linear_4: "2026-11-19T16:35:06Z" },
  products: [{ uid: "sheets_a", created: "2025-01-10 09:00:00", id: 5 }],
  reservations: [{ uid: "sheets_a", paid: "2026-11-01 12:00:00", order: 77 }],
  log: [{ uid: "linear_1", e: "tila", from: "Myynnissä", to: "Varattu", t: bulk + 1000 }, { uid: "x", e: "outo", t: bulk }, { uid: "bad uid!", e: "tila", to: "Myyty", t: bulk }],
});
const fs = rows.filter((r) => r.kind === "first_seen");
ok(fs.filter((r) => r.site_ref.startsWith("linear_")).every((r) => r.precise === 0), "joukkokirjaus tunnistetaan");
ok(fs.find((r) => r.site_ref === "sheets_a")!.precise === 1, "yksittäinen on tarkka");
ok(rows.find((r) => r.site_ref === "linear_4")!.precise === 1, "Linearin yksittäinen luontiaika tarkka");
ok(!rows.some((r) => r.site_ref === "bad uid!"), "virheellinen tunniste hylätään");

const ev = (ref: string) => rows.filter((r) => r.site_ref === ref).map((r) => ({ ...r, status_from: r.status_from as never, status_to: r.status_to as never }));
const a = listedEstimate(ev("sheets_a"))!;
ok(a.on === "2025-01-10" && a.exact && a.kind === "product_created", "aikaisin lähde voittaa (varaustuote)");
const l1 = listedEstimate(ev("linear_1"))!;
ok(!l1.exact, "linear_1 viimeistään-arvio");
ok(statusChanges(ev("sheets_a"))[0].to === "varattu", "varausmaksu = varattu");
ok(statusChanges(ev("linear_1"))[0].to === "varattu", "tilaloki");
console.log("Kaikki testit läpi");
