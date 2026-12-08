// Kauppakirjat: pohjat ja niistä laaditut kauppakirjat. Liitetään index.ts:ssä polkuun /api/contracts.
// Jokainen luonti, muutos, tilanvaihto, tulostus ja poisto kirjataan tapahtumalokiin tekijän nimellä.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import {
  CONTRACT_KINDS, CONTRACT_STATUSES, DEFAULT_TEMPLATES, LOCKED_STATUSES, PARTY_FIELDS, FIELD_BY_KEY,
  initialData, labelFor, type ContractData, type ContractKind, type ContractStatus, type Party,
} from "../shared/contracts";

type Env = { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

const contracts = new Hono<{ Bindings: Env; Variables: Vars }>();

const now = () => new Date().toISOString();

function fail(status: 400 | 403 | 404 | 409, message: string): never {
  throw Object.assign(new Error(message), { status, isContractError: true });
}

contracts.onError((err, c) => {
  const e = err as Error & { status?: number; isContractError?: boolean };
  if (e.isContractError) return c.json({ error: e.message }, (e.status ?? 400) as 400);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

async function log(c: C, entityType: string, entityId: number, action: string, changes?: Record<string, [unknown, unknown]> | null) {
  await c.env.DB.prepare(
    "INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(c.get("user").id, entityType, entityId, action, changes && Object.keys(changes).length ? JSON.stringify(changes) : null)
    .run();
}

const canEditTemplates = (u: User) => !!u.is_admin || u.role === "johto";

// ---------------------------------------------------------------------------
// Pohjat
// ---------------------------------------------------------------------------

let seeded = false;
async function ensureDefaults(c: C) {
  if (seeded) return;
  const { results } = await c.env.DB.prepare("SELECT default_key FROM contract_templates WHERE default_key IS NOT NULL").all<{ default_key: string }>();
  const have = new Set(results.map((r) => r.default_key));
  for (const t of DEFAULT_TEMPLATES) {
    if (have.has(t.key)) continue;
    const row = await c.env.DB.prepare(
      "INSERT INTO contract_templates (name, kind, body, is_default, default_key) VALUES (?, ?, ?, 1, ?) RETURNING id",
    ).bind(t.name, t.kind, t.body, t.key).first<{ id: number }>();
    await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (NULL, 'contract_template', ?, 'created')")
      .bind(row!.id).run();
  }
  seeded = true;
}

const TEMPLATE_LIST = "SELECT id, name, kind, is_default, default_key, archived, approved_by, approved_at, created_by, updated_by, created_at, updated_at FROM contract_templates";

contracts.get("/templates", async (c) => {
  await ensureDefaults(c);
  const all = c.req.query("archived") === "1";
  const { results } = await c.env.DB.prepare(
    `${TEMPLATE_LIST} ${all ? "" : "WHERE archived = 0"} ORDER BY archived, kind, is_default DESC, name`,
  ).all();
  return c.json(results);
});

contracts.get("/templates/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM contract_templates WHERE id = ?").bind(Number(c.req.param("id"))).first();
  if (!row) fail(404, "Pohjaa ei löytynyt");
  return c.json(row);
});

function validKind(k: unknown): ContractKind {
  if (!CONTRACT_KINDS.includes(k as never)) fail(400, "Tuntematon sopimustyyppi");
  return k as ContractKind;
}

contracts.post("/templates", async (c) => {
  if (!canEditTemplates(c.get("user"))) fail(403, "Vain johto tai ylläpitäjä voi muokata pohjia");
  const b = await c.req.json<{ name?: string; kind?: string; body?: string; copy_from?: number }>();
  let { name, kind, body } = b;
  if (b.copy_from) {
    const src = await c.env.DB.prepare("SELECT * FROM contract_templates WHERE id = ?").bind(Number(b.copy_from)).first<Record<string, string>>();
    if (!src) fail(404, "Pohjaa ei löytynyt");
    name = name || `${String(src.name).replace(/\s*\(oletuspohja\)$/, "")} (kopio)`;
    kind = kind || src.kind;
    body = body ?? src.body;
  }
  if (!name?.trim()) fail(400, "Pohjan nimi puuttuu");
  const row = await c.env.DB.prepare(
    "INSERT INTO contract_templates (name, kind, body, created_by, updated_by) VALUES (?, ?, ?, ?, ?) RETURNING *",
  ).bind(name.trim(), validKind(kind ?? "asunto_osake"), body ?? "# KAUPPAKIRJA\n\n", c.get("user").id, c.get("user").id).first<{ id: number }>();
  await log(c, "contract_template", row!.id, "created", b.copy_from ? { copy_from: [null, b.copy_from] } : null);
  return c.json(row, 201);
});

contracts.patch("/templates/:id", async (c) => {
  if (!canEditTemplates(c.get("user"))) fail(403, "Vain johto tai ylläpitäjä voi muokata pohjia");
  const id = Number(c.req.param("id"));
  const b = await c.req.json<{ name?: string; kind?: string; body?: string; archived?: boolean | number }>();
  const before = await c.env.DB.prepare("SELECT * FROM contract_templates WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!before) fail(404, "Pohjaa ei löytynyt");
  const patch: Record<string, unknown> = {};
  if (b.name !== undefined) {
    if (!b.name.trim()) fail(400, "Pohjan nimi puuttuu");
    patch.name = b.name.trim();
  }
  if (b.kind !== undefined) patch.kind = validKind(b.kind);
  if (b.body !== undefined) patch.body = String(b.body);
  if (b.archived !== undefined) patch.archived = b.archived ? 1 : 0;
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (before[k] === v) delete patch[k];
    else changes[k] = k === "body" ? ["", "muokattu"] : [before[k], v];
  }
  if (!Object.keys(patch).length) return c.json(before);
  // Tekstin muuttaminen poistaa juristin tarkistusmerkinnän.
  if ("body" in patch && before.approved_at) {
    patch.approved_at = null;
    patch.approved_by = null;
    changes.approved = [true, false];
  }
  const cols = Object.keys(patch);
  await c.env.DB.prepare(
    `UPDATE contract_templates SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE id = ?`,
  ).bind(...cols.map((k) => patch[k]), c.get("user").id, now(), id).run();
  await log(c, "contract_template", id, "updated", changes);
  return c.json(await c.env.DB.prepare("SELECT * FROM contract_templates WHERE id = ?").bind(id).first());
});

contracts.post("/templates/:id/approve", async (c) => {
  if (!c.get("user").is_admin) fail(403, "Vain ylläpitäjä voi merkitä pohjan tarkistetuksi");
  const id = Number(c.req.param("id"));
  const { approved } = await c.req.json<{ approved: boolean }>();
  await c.env.DB.prepare("UPDATE contract_templates SET approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?")
    .bind(approved ? c.get("user").id : null, approved ? now() : null, now(), id).run();
  await log(c, "contract_template", id, "updated", { approved: [!approved, !!approved] });
  return c.json(await c.env.DB.prepare("SELECT * FROM contract_templates WHERE id = ?").bind(id).first());
});

contracts.post("/templates/:id/reset", async (c) => {
  if (!canEditTemplates(c.get("user"))) fail(403, "Vain johto tai ylläpitäjä voi muokata pohjia");
  const id = Number(c.req.param("id"));
  const row = await c.env.DB.prepare("SELECT default_key FROM contract_templates WHERE id = ?").bind(id).first<{ default_key: string | null }>();
  const def = DEFAULT_TEMPLATES.find((t) => t.key === row?.default_key);
  if (!def) fail(400, "Pohjalla ei ole oletusversiota");
  await c.env.DB.prepare(
    "UPDATE contract_templates SET body = ?, approved_by = NULL, approved_at = NULL, updated_by = ?, updated_at = ? WHERE id = ?",
  ).bind(def.body, c.get("user").id, now(), id).run();
  await log(c, "contract_template", id, "reset");
  return c.json(await c.env.DB.prepare("SELECT * FROM contract_templates WHERE id = ?").bind(id).first());
});

// ---------------------------------------------------------------------------
// Kauppakirjat
// ---------------------------------------------------------------------------

const CONTRACT_SELECT = `SELECT ct.*, p.title AS property_title FROM contracts ct LEFT JOIN properties p ON p.id = ct.property_id`;

function parseContract(row: Record<string, unknown> | null) {
  if (!row) return row;
  let data: ContractData = {};
  try { data = JSON.parse(String(row.data ?? "{}")); } catch { /* rikkinäinen data -> tyhjä */ }
  return { ...row, data };
}

async function getContract(c: C, id: number) {
  const row = await c.env.DB.prepare(`${CONTRACT_SELECT} WHERE ct.id = ?`).bind(id).first<Record<string, unknown>>();
  if (!row) fail(404, "Kauppakirjaa ei löytynyt");
  return parseContract(row) as Record<string, unknown> & { data: ContractData; status: ContractStatus };
}

contracts.get("/", async (c) => {
  const where: string[] = [];
  const params: unknown[] = [];
  const q = c.req.query();
  if (q.property_id) { where.push("ct.property_id = ?"); params.push(Number(q.property_id)); }
  if (q.status) { where.push("ct.status = ?"); params.push(q.status); }
  const { results } = await c.env.DB.prepare(
    `SELECT ct.id, ct.title, ct.kind, ct.status, ct.property_id, ct.template_id, ct.template_name, ct.template_approved,
       ct.created_by, ct.updated_by, ct.created_at, ct.updated_at, ct.signed_at, ct.printed_at, p.title AS property_title,
       json_extract(ct.data, '$.myyjat') AS myyjat, json_extract(ct.data, '$.ostajat') AS ostajat
     FROM contracts ct LEFT JOIN properties p ON p.id = ct.property_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ct.updated_at DESC LIMIT 500`,
  ).bind(...params).all<Record<string, unknown>>();
  // Listaan vain osapuolten nimet (ei henkilötunnuksia).
  const names = (v: unknown) => {
    try { return ((JSON.parse(String(v ?? "[]")) as Party[]) ?? []).map((p) => p.nimi).filter(Boolean); } catch { return []; }
  };
  return c.json(results.map((r) => ({ ...r, myyjat: names(r.myyjat), ostajat: names(r.ostajat) })));
});

contracts.post("/", async (c) => {
  await ensureDefaults(c);
  const b = await c.req.json<{ template_id: number; property_id?: number | null; title?: string }>();
  const tpl = await c.env.DB.prepare("SELECT * FROM contract_templates WHERE id = ?").bind(Number(b.template_id)).first<Record<string, unknown>>();
  if (!tpl) fail(400, "Valitse pohja");
  const property = b.property_id
    ? await c.env.DB.prepare("SELECT * FROM properties WHERE id = ?").bind(Number(b.property_id)).first<Record<string, unknown>>()
    : null;
  if (b.property_id && !property) fail(400, "Kohdetta ei löytynyt");
  const kind = tpl.kind as ContractKind;
  const title = b.title?.trim() || `Kauppakirja – ${property?.title ?? "uusi"}`;
  const me = c.get("user").id;
  const row = await c.env.DB.prepare(
    `INSERT INTO contracts (title, kind, property_id, template_id, template_name, template_approved, body, data, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(title, kind, property?.id ?? null, tpl.id, tpl.name, tpl.approved_at ? 1 : 0, tpl.body,
    JSON.stringify(initialData(kind, property)), me, me).first<{ id: number }>();
  await log(c, "contract", row!.id, "created", { pohja: [null, tpl.name] });
  return c.json(await getContract(c, row!.id), 201);
});

contracts.get("/:id", async (c) => c.json(await getContract(c, Number(c.req.param("id")))));

/** Kenttäkohtaiset muutokset lokia varten. Henkilötunnuksia ei kirjata lokiin. */
function dataChanges(before: ContractData, after: ContractData) {
  const changes: Record<string, [unknown, unknown]> = {};
  const show = (key: string, v: unknown) => {
    const sensitive = FIELD_BY_KEY[key]?.sensitive || PARTY_FIELDS.find((f) => f.key === key)?.sensitive;
    if (v === undefined || v === null || v === "") return null;
    return sensitive ? "••••" : v;
  };
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of keys) {
    if (k === "myyjat" || k === "ostajat") {
      const role = k === "myyjat" ? "Myyjä" : "Ostaja";
      const a = (before[k] ?? []) as Party[];
      const b = (after[k] ?? []) as Party[];
      if (a.length !== b.length) changes[k === "myyjat" ? "Myyjien määrä" : "Ostajien määrä"] = [a.length, b.length];
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        for (const f of PARTY_FIELDS) {
          const x = a[i]?.[f.key as keyof Party] ?? null;
          const y = b[i]?.[f.key as keyof Party] ?? null;
          if ((x ?? "") !== (y ?? "")) {
            const label = `${role}${b.length > 1 || a.length > 1 ? ` ${i + 1}` : ""}: ${f.label.toLowerCase()}`;
            changes[label] = [show(f.key, x), show(f.key, y)];
          }
        }
      }
      continue;
    }
    if (JSON.stringify(before[k] ?? "") !== JSON.stringify(after[k] ?? "")) {
      changes[labelFor(k)] = [show(k, before[k]), show(k, after[k])];
    }
  }
  return changes;
}

contracts.patch("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const before = await getContract(c, id);
  const b = await c.req.json<{ title?: string; status?: string; data?: ContractData; property_id?: number | null; body?: string }>();
  const locked = LOCKED_STATUSES.includes(before.status);
  const patch: Record<string, unknown> = {};
  const changes: Record<string, [unknown, unknown]> = {};

  if (b.status !== undefined && b.status !== before.status) {
    if (!CONTRACT_STATUSES.includes(b.status as never)) fail(400, "Tuntematon tila");
    patch.status = b.status;
    changes.status = [before.status, b.status];
    if (b.status === "allekirjoitettu") patch.signed_at = now();
  }
  const editing = b.title !== undefined || b.data !== undefined || b.property_id !== undefined || b.body !== undefined;
  if (editing && locked && !("status" in patch)) {
    fail(409, "Allekirjoitettua tai peruttua kauppakirjaa ei voi muokata. Vaihda ensin tila.");
  }
  if (b.title !== undefined && b.title.trim() !== before.title) {
    if (!b.title.trim()) fail(400, "Otsikko puuttuu");
    patch.title = b.title.trim();
    changes.Otsikko = [before.title, patch.title];
  }
  if (b.property_id !== undefined && (b.property_id ?? null) !== (before.property_id ?? null)) {
    patch.property_id = b.property_id ? Number(b.property_id) : null;
    const np = patch.property_id
      ? await c.env.DB.prepare("SELECT title FROM properties WHERE id = ?").bind(patch.property_id).first<{ title: string }>()
      : null;
    if (patch.property_id && !np) fail(400, "Kohdetta ei löytynyt");
    changes.Kohde = [before.property_title ?? null, np?.title ?? null];
  }
  if (b.body !== undefined && b.body !== before.body) {
    patch.body = String(b.body);
    changes.Teksti = ["", "muokattu"];
  }
  if (b.data !== undefined) {
    if (typeof b.data !== "object" || Array.isArray(b.data)) fail(400, "Virheelliset tiedot");
    const d = dataChanges(before.data, b.data);
    if (Object.keys(d).length) {
      patch.data = JSON.stringify(b.data);
      Object.assign(changes, d);
    }
  }
  if (!Object.keys(patch).length) return c.json(before);
  const cols = Object.keys(patch);
  await c.env.DB.prepare(`UPDATE contracts SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE id = ?`)
    .bind(...cols.map((k) => patch[k]), c.get("user").id, now(), id).run();
  await log(c, "contract", id, "updated", changes);
  return c.json(await getContract(c, id));
});

contracts.post("/:id/printed", async (c) => {
  const id = Number(c.req.param("id"));
  const before = await getContract(c, id);
  await c.env.DB.prepare("UPDATE contracts SET printed_at = ? WHERE id = ?").bind(now(), id).run();
  await log(c, "contract", id, "printed", { status: [null, before.status] });
  return c.json({ ok: true });
});

contracts.post("/:id/duplicate", async (c) => {
  const id = Number(c.req.param("id"));
  const src = await getContract(c, id);
  const me = c.get("user").id;
  const row = await c.env.DB.prepare(
    `INSERT INTO contracts (title, kind, property_id, template_id, template_name, template_approved, body, data, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(`${src.title} (kopio)`, src.kind, src.property_id ?? null, src.template_id ?? null, src.template_name ?? null,
    src.template_approved ?? 0, src.body, JSON.stringify(src.data), me, me).first<{ id: number }>();
  await log(c, "contract", row!.id, "created", { kopio: [null, `K${id}`] });
  return c.json(await getContract(c, row!.id), 201);
});

/** Päivittää kauppakirjan tekstin pohjan nykyiseen versioon (tiedot säilyvät). */
contracts.post("/:id/refresh-template", async (c) => {
  const id = Number(c.req.param("id"));
  const ct = await getContract(c, id);
  if (LOCKED_STATUSES.includes(ct.status)) fail(409, "Allekirjoitettua tai peruttua kauppakirjaa ei voi muokata.");
  const tpl = await c.env.DB.prepare("SELECT * FROM contract_templates WHERE id = ?").bind(ct.template_id ?? 0).first<Record<string, unknown>>();
  if (!tpl) fail(404, "Pohjaa ei enää ole");
  await c.env.DB.prepare(
    "UPDATE contracts SET body = ?, template_name = ?, template_approved = ?, updated_by = ?, updated_at = ? WHERE id = ?",
  ).bind(tpl.body, tpl.name, tpl.approved_at ? 1 : 0, c.get("user").id, now(), id).run();
  await log(c, "contract", id, "updated", { Teksti: ["", "päivitti tekstin pohjan uusimpaan versioon"] });
  return c.json(await getContract(c, id));
});

contracts.delete("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const ct = await getContract(c, id);
  const me = c.get("user");
  if (!me.is_admin && !["luonnos", "peruttu"].includes(ct.status)) {
    fail(403, "Vain luonnoksen tai perutun kauppakirjan voi poistaa (ylläpitäjä voi poistaa kaikki).");
  }
  await c.env.DB.prepare("DELETE FROM contracts WHERE id = ?").bind(id).run();
  await log(c, "contract", id, "deleted", { title: [ct.title, null] });
  return c.json({ ok: true });
});

export default contracts;
