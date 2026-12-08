// Tietokannan päivitys ajetaan automaattisesti ensimmäisellä pyynnöllä,
// joten käyttöönotossa ei tarvita komentoriviä.
const files = import.meta.glob("../migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const migrations = Object.entries(files)
  .map(([path, sql]) => ({ name: path.split("/").pop()!, sql }))
  .sort((a, b) => a.name.localeCompare(b.name));

function statements(sql: string): string[] {
  return sql
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

let done: Promise<void> | null = null;

export function ensureMigrated(db: D1Database): Promise<void> {
  if (!done) {
    done = run(db).catch((e) => {
      done = null;
      throw e;
    });
  }
  return done;
}

async function run(db: D1Database) {
  // Sama taulu, jota `wrangler d1 migrations apply` käyttää, joten molemmat tavat toimivat yhdessä.
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
  ).run();
  const { results } = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  const applied = new Set(results.map((r) => r.name));
  for (const m of migrations) {
    if (applied.has(m.name)) continue;
    await db.batch([
      ...statements(m.sql).map((s) => db.prepare(s)),
      db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(m.name),
    ]);
  }
}
