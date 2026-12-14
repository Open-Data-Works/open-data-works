-- Name index for the public site's search (Desk ruling odw-public-site-2026-12-14; the principal
-- approved a D1 migration for search, relayed by the chief 2026-12-14). Replaces the full scan behind
-- GET /v1/search (one scan read ~48,000 rows, ~120 ms of D1 time).
--
-- A plain table, one row per word of a government's name: "CITY OF ST. PAUL" gives city, of, st,
-- paul. Search looks each query word up as a prefix (token >= 'pau' AND token < 'pau{') on the primary
-- key, so no scan. A plain table (not an FTS5 virtual table) keeps `wrangler d1 export` and import
-- working for the daily backup. `governments` stays the only source (layer 0 the only writer): the
-- triggers below keep this table in step with every insert, delete and name or state change.
--
-- Words are the lower-cased name with . ' " \ removed and , - / ( ) & as spaces, split on spaces
-- (json_each does the split: SQLite triggers cannot use WITH). A name's words are never read back
-- from here, so a government whose name changes is simply re-tokenised.
CREATE TABLE government_name_tokens (
  token         TEXT NOT NULL,
  government_id TEXT NOT NULL REFERENCES governments(id),
  state         TEXT NOT NULL,
  PRIMARY KEY (token, government_id)
) WITHOUT ROWID;
CREATE INDEX idx_government_name_tokens_gov ON government_name_tokens(government_id);

CREATE TRIGGER government_name_tokens_ai AFTER INSERT ON governments BEGIN
  INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
  SELECT j.value, new.id, new.state FROM json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(new.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j WHERE length(j.value) > 0;
END;

CREATE TRIGGER government_name_tokens_ad AFTER DELETE ON governments BEGIN
  DELETE FROM government_name_tokens WHERE government_id = old.id;
END;

CREATE TRIGGER government_name_tokens_au AFTER UPDATE OF name, state ON governments
WHEN old.name IS NOT new.name OR old.state IS NOT new.state BEGIN
  DELETE FROM government_name_tokens WHERE government_id = old.id;
  INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
  SELECT j.value, new.id, new.state FROM json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(new.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j WHERE length(j.value) > 0;
END;

-- Backfill in ten slices (about 120,000 rows in all), so no one statement runs long.
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 0 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 1 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 2 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 3 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 4 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 5 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 6 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 7 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 8 AND length(j.value) > 0;
INSERT OR IGNORE INTO government_name_tokens (token, government_id, state)
SELECT j.value, g.id, g.state FROM governments g, json_each('["' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(g.name), '.', ''), '''', ''), '"', ''), '\', ''), ',', ' '), '-', ' '), '/', ' '), '(', ' '), ')', ' '), '&', ' '), ' ', '","') || '"]') j
WHERE g.rowid % 10 = 9 AND length(j.value) > 0;
