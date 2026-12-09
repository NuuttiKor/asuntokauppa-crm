-- Ideapankki: whiteboard-tyylinen taulu tulevaisuuden ideoille (markkinointi, myynti, uusasiakashankinta, näkyvyys...).
-- Alueet ovat taululla kehyksiä, joihin lappuja ryhmitellään. Puhelimessa alueet näkyvät listan otsikkoina.
CREATE TABLE idea_groups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  color       TEXT NOT NULL DEFAULT 'vihrea',
  x           REAL NOT NULL DEFAULT 0,
  y           REAL NOT NULL DEFAULT 0,
  w           REAL NOT NULL DEFAULT 560,
  h           REAL NOT NULL DEFAULT 420,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE ideas (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  body        TEXT,
  color       TEXT NOT NULL DEFAULT 'keltainen',
  status      TEXT NOT NULL DEFAULT 'uusi' CHECK (status IN ('uusi','harkinnassa','tehdaan','tehty','hylatty')),
  x           REAL NOT NULL DEFAULT 0,
  y           REAL NOT NULL DEFAULT 0,
  group_id    INTEGER REFERENCES idea_groups(id) ON DELETE SET NULL,
  issue_id    INTEGER REFERENCES issues(id) ON DELETE SET NULL,
  link_url    TEXT,
  created_by  INTEGER REFERENCES users(id),
  updated_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_ideas_group ON ideas(group_id);

-- Tykkäykset: yksi per käyttäjä per idea, auttaa näkemään mitkä ideat kiinnostavat koko tiimiä.
CREATE TABLE idea_votes (
  idea_id    INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (idea_id, user_id)
);

CREATE TABLE idea_comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  idea_id    INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_idea_comments_idea ON idea_comments(idea_id);

-- Valmiit alueet Nuutin mainitsemille aihepiireille; niitä voi nimetä uudelleen, siirtää ja poistaa.
INSERT INTO idea_groups (title, color, x, y, w, h) VALUES ('Markkinointi', 'vihrea', 40, 40, 600, 440);
INSERT INTO idea_groups (title, color, x, y, w, h) VALUES ('Myynti', 'sininen', 680, 40, 600, 440);
INSERT INTO idea_groups (title, color, x, y, w, h) VALUES ('Uusasiakashankinta', 'oranssi', 40, 520, 600, 440);
INSERT INTO idea_groups (title, color, x, y, w, h) VALUES ('Näkyvyys', 'violetti', 680, 520, 600, 440);
