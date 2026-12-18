-- Kohdeparit, jotka ylläpitäjä on merkinnyt eri kohteiksi, ettei niitä enää ehdoteta tuplina (worker/propertyMerge.ts).
-- a_id < b_id.
CREATE TABLE IF NOT EXISTS property_not_duplicates (
  a_id       INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  b_id       INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (a_id, b_id)
);
