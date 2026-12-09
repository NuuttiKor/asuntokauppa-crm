// Ideapankki: whiteboard-tyylinen taulu tulevaisuuden ideoille. Liitetään index.ts:ssä polkuun /api/ideas.
//
// Jokainen kirjaus tallentuu tapahtumalokiin tekijän nimellä (action 'marketing', changes.kuvaus = valmis lause,
// jonka Toiminta-sivu näyttää sellaisenaan). Pelkkää lapun siirtelyä taululla ei kirjata, ettei loki täyty kohinasta.
import { Hono } from "hono";
import type { Context } from "hono";
import type { User } from "../shared/constants";
import {
  GROUP_MIN_H, GROUP_MIN_W, IDEA_COLORS, IDEA_STATUSES, IDEA_STATUS_LABELS, freeSpot, groupAt,
  type Idea, type IdeaBoard, type IdeaComment, type IdeaGroup, type IdeaStatus,
} from "../shared/ideas";

type Env = { DB: D1Database };
type Vars = { user: User };
type C = Context<{ Bindings: Env; Variables: Vars }>;

const ideas = new Hono<{ Bindings: Env; Variables: Vars }>();

class IdeaError extends Error {
  constructor(public status: 400 | 403 | 404, message: string) { super(message); }
}
const fail = (status: 400 | 403 | 404, message: string): never => { throw new IdeaError(status, message); };

ideas.onError((err, c) => {
  if (err instanceof IdeaError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Palvelinvirhe" }, 500);
});

const now = () => new Date().toISOString();
const idParam = (c: C, name = "id") => {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) fail(400, "Virheellinen tunniste");
  return n;
};
const clip = (v: unknown, n: number) => (v == null ? null : String(v).trim().slice(0, n) || null);
const num = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(Math.max(-20000, Math.min(20000, n))) : fallback;
};
const body = async (c: C) => (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;

async function log(c: C, entityType: "idea" | "idea_group", id: number, kuvaus: string) {
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, ?, ?, 'marketing', ?)")
    .bind(c.get("user").id, entityType, id, JSON.stringify({ kuvaus: [null, kuvaus] })).run();
}

const IDEA_SELECT = `
  SELECT i.*,
    (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS votes,
    (SELECT json_group_array(v.user_id) FROM idea_votes v WHERE v.idea_id = i.id) AS voters_json,
    (SELECT COUNT(*) FROM idea_comments k WHERE k.idea_id = i.id) AS comment_count
  FROM ideas i`;

function parseIdea(r: Record<string, unknown>): Idea {
  const { voters_json, ...rest } = r;
  let voters: number[] = [];
  try { voters = (JSON.parse(String(voters_json ?? "[]")) as unknown[]).map(Number).filter(Boolean); } catch { /* tyhjä */ }
  return { ...(rest as unknown as Idea), voters };
}

async function loadIdea(c: C, id: number): Promise<Idea> {
  const r = await c.env.DB.prepare(`${IDEA_SELECT} WHERE i.id = ?`).bind(id).first<Record<string, unknown>>();
  if (!r) fail(404, "Ideaa ei löytynyt");
  return parseIdea(r!);
}

async function loadGroups(c: C) {
  return (await c.env.DB.prepare("SELECT * FROM idea_groups ORDER BY id").all<IdeaGroup>()).results;
}

function checkColor(v: unknown) {
  if (!IDEA_COLORS.includes(v as never)) fail(400, "Tuntematon väri");
  return v as string;
}

// ---------------------------------------------------------------------------
// Taulu
// ---------------------------------------------------------------------------

ideas.get("/", async (c) => {
  const [groups, rows] = await Promise.all([
    loadGroups(c),
    c.env.DB.prepare(`${IDEA_SELECT} ORDER BY i.updated_at`).all<Record<string, unknown>>(),
  ]);
  const board: IdeaBoard = { groups, ideas: rows.results.map(parseIdea) };
  return c.json(board);
});

// Uusi idea: { title, body?, color?, group_id?, x?, y?, link_url? }. Ilman sijaintia idea sijoitetaan alueen vapaaseen kohtaan.
ideas.post("/", async (c) => {
  const b = await body(c);
  const title = clip(b.title, 200) ?? fail(400, "Kirjoita idealle otsikko");
  const groups = await loadGroups(c);
  let groupId = b.group_id == null || b.group_id === "" ? null : Number(b.group_id);
  if (groupId != null && !groups.some((g) => g.id === groupId)) groupId = null;
  let x: number, y: number;
  if (b.x != null && b.y != null) {
    x = num(b.x, 0); y = num(b.y, 0);
    if (b.group_id === undefined) groupId = groupAt(groups, x, y);
  } else {
    const existing = (await c.env.DB.prepare("SELECT x, y FROM ideas").all<{ x: number; y: number }>()).results;
    ({ x, y } = freeSpot(groups, existing, groupId));
  }
  const me = c.get("user").id;
  const row = await c.env.DB.prepare(
    `INSERT INTO ideas (title, body, color, x, y, group_id, link_url, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(title, clip(b.body, 5000), b.color ? checkColor(b.color) : "keltainen", x, y, groupId, clip(b.link_url, 500), me, me)
    .first<{ id: number }>();
  const g = groups.find((gr) => gr.id === groupId);
  await log(c, "idea", row!.id, g ? `lisäsi idean alueelle ${g.title}` : "lisäsi idean");
  return c.json(await loadIdea(c, row!.id), 201);
});

ideas.patch("/:id", async (c) => {
  const id = idParam(c);
  const before = await loadIdea(c, id);
  const b = await body(c);
  const groups = await loadGroups(c);
  const patch: Record<string, unknown> = {};
  const said: string[] = [];
  if ("title" in b) {
    patch.title = clip(b.title, 200) ?? fail(400, "Otsikko ei voi olla tyhjä");
    if (patch.title !== before.title) said.push("muokkasi ideaa");
  }
  if ("body" in b) {
    patch.body = clip(b.body, 5000);
    if (patch.body !== before.body && !said.length) said.push("muokkasi ideaa");
  }
  if ("link_url" in b) patch.link_url = clip(b.link_url, 500);
  if ("color" in b) patch.color = checkColor(b.color);
  if ("status" in b) {
    if (!IDEA_STATUSES.includes(b.status as never)) fail(400, "Tuntematon tila");
    patch.status = b.status;
    if (b.status !== before.status) said.push(`merkitsi idean tilaan ${IDEA_STATUS_LABELS[b.status as IdeaStatus]}`);
  }
  if ("x" in b || "y" in b) {
    patch.x = num(b.x, before.x);
    patch.y = num(b.y, before.y);
    // Lapun alue päätellään siitä, mihin se pudotettiin.
    if (!("group_id" in b)) patch.group_id = groupAt(groups, patch.x as number, patch.y as number);
  }
  if ("group_id" in b) {
    const gid = b.group_id == null || b.group_id === "" ? null : Number(b.group_id);
    patch.group_id = gid != null && groups.some((g) => g.id === gid) ? gid : null;
    // Listanäkymästä siirretty idea saa paikan uuden alueen sisältä.
    if (!("x" in b) && patch.group_id !== before.group_id) {
      const others = (await c.env.DB.prepare("SELECT x, y FROM ideas WHERE id != ?").bind(id).all<{ x: number; y: number }>()).results;
      Object.assign(patch, freeSpot(groups, others, patch.group_id as number | null));
    }
  }
  if ("group_id" in patch && patch.group_id !== before.group_id) {
    const g = groups.find((gr) => gr.id === patch.group_id);
    said.push(g ? `siirsi idean alueelle ${g.title}` : "siirsi idean alueiden ulkopuolelle");
  }
  const cols = Object.keys(patch);
  if (!cols.length) return c.json(before);
  const contentChanged = cols.some((k) => !["x", "y"].includes(k));
  const sets = [...cols.map((k) => `${k} = ?`), ...(contentChanged ? ["updated_by = ?", "updated_at = ?"] : [])];
  const values = [...cols.map((k) => patch[k]), ...(contentChanged ? [c.get("user").id, now()] : [])];
  await c.env.DB.prepare(`UPDATE ideas SET ${sets.join(", ")} WHERE id = ?`).bind(...values, id).run();
  for (const s of [...new Set(said)]) await log(c, "idea", id, s);
  return c.json(await loadIdea(c, id));
});

ideas.delete("/:id", async (c) => {
  const id = idParam(c);
  const me = c.get("user");
  const idea = await loadIdea(c, id);
  if (idea.created_by !== me.id && !me.is_admin) fail(403, "Vain idean lisääjä tai ylläpitäjä voi poistaa idean. Voit merkitä sen tilaan Ei nyt.");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM idea_votes WHERE idea_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM idea_comments WHERE idea_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM ideas WHERE id = ?").bind(id),
    c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'idea', ?, 'deleted', ?)")
      .bind(me.id, id, JSON.stringify({ title: [idea.title, null] })),
  ]);
  return c.json({ ok: true });
});

// Tykkäys päälle/pois
ideas.post("/:id/vote", async (c) => {
  const id = idParam(c);
  const me = c.get("user").id;
  await loadIdea(c, id);
  const had = await c.env.DB.prepare("SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_id = ?").bind(id, me).first();
  if (had) await c.env.DB.prepare("DELETE FROM idea_votes WHERE idea_id = ? AND user_id = ?").bind(id, me).run();
  else {
    await c.env.DB.prepare("INSERT INTO idea_votes (idea_id, user_id) VALUES (?, ?)").bind(id, me).run();
    await log(c, "idea", id, "tykkäsi ideasta");
  }
  return c.json(await loadIdea(c, id));
});

ideas.get("/:id/comments", async (c) => {
  const id = idParam(c);
  const { results } = await c.env.DB.prepare("SELECT * FROM idea_comments WHERE idea_id = ? ORDER BY id").bind(id).all<IdeaComment>();
  return c.json(results);
});

ideas.post("/:id/comments", async (c) => {
  const id = idParam(c);
  await loadIdea(c, id);
  const text = clip((await body(c)).body, 4000) ?? fail(400, "Kommentti on tyhjä");
  const row = await c.env.DB.prepare("INSERT INTO idea_comments (idea_id, user_id, body) VALUES (?, ?, ?) RETURNING *")
    .bind(id, c.get("user").id, text).first<IdeaComment>();
  await log(c, "idea", id, "kommentoi ideaa");
  return c.json(row, 201);
});

// Ideasta tehtävä: { assignee_id?, due_date?, priority? } → luo tehtävän, linkittää sen ja merkitsee idean tilaan Tehdään.
ideas.post("/:id/issue", async (c) => {
  const id = idParam(c);
  const idea = await loadIdea(c, id);
  if (idea.issue_id) {
    const exists = await c.env.DB.prepare("SELECT id FROM issues WHERE id = ?").bind(idea.issue_id).first();
    if (exists) fail(400, "Ideasta on jo tehty tehtävä");
  }
  const b = await body(c);
  const me = c.get("user").id;
  const assignee = b.assignee_id == null || b.assignee_id === "" ? me : Number(b.assignee_id);
  const user = await c.env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(assignee).first();
  if (!user) fail(400, "Tuntematon vastuuhenkilö");
  const due = typeof b.due_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.due_date) ? b.due_date : null;
  const priority = Number.isInteger(Number(b.priority)) && Number(b.priority) >= 0 && Number(b.priority) <= 4 ? Number(b.priority) : 0;
  const description = [idea.body, idea.link_url, "", "Tehty Ideapankin ideasta."].filter((s) => s != null).join("\n").trim();
  const issue = await c.env.DB.prepare(
    `INSERT INTO issues (title, description, status, priority, assignee_id, labels, due_date, source, source_ref, created_by)
     VALUES (?, ?, 'todo', ?, ?, '["Ideapankki"]', ?, 'idea', ?, ?) RETURNING id`,
  ).bind(idea.title, description, priority, assignee, due, String(id), me).first<{ id: number }>();
  await c.env.DB.prepare("UPDATE ideas SET issue_id = ?, status = 'tehdaan', updated_by = ?, updated_at = ? WHERE id = ?")
    .bind(issue!.id, me, now(), id).run();
  await c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action) VALUES (?, 'issue', ?, 'created')").bind(me, issue!.id).run();
  await log(c, "idea", id, "teki ideasta tehtävän");
  return c.json(await loadIdea(c, id));
});

// ---------------------------------------------------------------------------
// Alueet (kehykset taululla)
// ---------------------------------------------------------------------------

ideas.post("/groups", async (c) => {
  const b = await body(c);
  const title = clip(b.title, 80) ?? fail(400, "Anna alueelle nimi");
  const groups = await loadGroups(c);
  // Uusi alue nykyisten oikealle puolelle, ellei sijaintia annettu.
  const right = groups.length ? Math.max(...groups.map((g) => g.x + g.w)) + 40 : 40;
  const x = b.x != null ? num(b.x, right) : right;
  const y = b.y != null ? num(b.y, 40) : 40;
  const row = await c.env.DB.prepare("INSERT INTO idea_groups (title, color, x, y, w, h, created_by) VALUES (?, ?, ?, ?, 600, 440, ?) RETURNING *")
    .bind(title, b.color ? checkColor(b.color) : "vihrea", x, y, c.get("user").id).first<IdeaGroup>();
  await log(c, "idea_group", row!.id, `lisäsi ideapankkiin alueen ${title}`);
  return c.json(row, 201);
});

// Alueen muokkaus. Kun alue siirtyy, sen laput siirtyvät mukana (palautetaan koko taulu).
ideas.patch("/groups/:id", async (c) => {
  const id = idParam(c);
  const before = await c.env.DB.prepare("SELECT * FROM idea_groups WHERE id = ?").bind(id).first<IdeaGroup>();
  if (!before) fail(404, "Aluetta ei löytynyt");
  const b = await body(c);
  const patch: Record<string, unknown> = {};
  if ("title" in b) patch.title = clip(b.title, 80) ?? fail(400, "Alueen nimi ei voi olla tyhjä");
  if ("color" in b) patch.color = checkColor(b.color);
  if ("x" in b) patch.x = num(b.x, before!.x);
  if ("y" in b) patch.y = num(b.y, before!.y);
  if ("w" in b) patch.w = Math.max(GROUP_MIN_W, num(b.w, before!.w));
  if ("h" in b) patch.h = Math.max(GROUP_MIN_H, num(b.h, before!.h));
  const cols = Object.keys(patch);
  if (cols.length) {
    const stmts = [
      c.env.DB.prepare(`UPDATE idea_groups SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
        .bind(...cols.map((k) => patch[k]), now(), id),
    ];
    const dx = (patch.x as number ?? before!.x) - before!.x;
    const dy = (patch.y as number ?? before!.y) - before!.y;
    if (dx || dy) stmts.push(c.env.DB.prepare("UPDATE ideas SET x = x + ?, y = y + ? WHERE group_id = ?").bind(dx, dy, id));
    await c.env.DB.batch(stmts);
    if (patch.title && patch.title !== before!.title) await log(c, "idea_group", id, `nimesi alueen ${before!.title} uudelleen:`);
  }
  const [groups, rows] = await Promise.all([loadGroups(c), c.env.DB.prepare(`${IDEA_SELECT} ORDER BY i.updated_at`).all<Record<string, unknown>>()]);
  return c.json({ groups, ideas: rows.results.map(parseIdea) } satisfies IdeaBoard);
});

// Alueen poisto: ideat säilyvät paikoillaan ilman aluetta.
ideas.delete("/groups/:id", async (c) => {
  const id = idParam(c);
  const g = await c.env.DB.prepare("SELECT * FROM idea_groups WHERE id = ?").bind(id).first<IdeaGroup>();
  if (!g) fail(404, "Aluetta ei löytynyt");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE ideas SET group_id = NULL WHERE group_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM idea_groups WHERE id = ?").bind(id),
    c.env.DB.prepare("INSERT INTO activity_log (user_id, entity_type, entity_id, action, changes) VALUES (?, 'idea_group', ?, 'marketing', ?)")
      .bind(c.get("user").id, id, JSON.stringify({ kuvaus: [null, `poisti ideapankin alueen ${g!.title}`] })),
  ]);
  return c.json({ ok: true });
});

export default ideas;
