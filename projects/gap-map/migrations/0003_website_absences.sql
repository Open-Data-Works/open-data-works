-- Evidence that a government has no website, the mirror of website_candidates: each row is one
-- publisher saying "this government, no website" (a state directory listing it without one, a
-- county page listing its townships without a link for it, a researcher who searched and found
-- none), with where that came from. governments.website_status is derived from these rows
-- (core/src/website-absence.ts): one publisher → none_found (still researched); two
-- independent publishers and no live candidate → confirmed_none (resolved, leaves the queue).
-- An accepted website always wins.
CREATE TABLE website_absences (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id TEXT NOT NULL REFERENCES governments(id),
  source        TEXT NOT NULL,  -- directory | ai | manual
  publisher     TEXT NOT NULL,  -- who says so: a directory snapshot's source, or 'research'
  source_ref    TEXT NOT NULL,  -- snapshot:<id>[:<row ref>], as for candidates
  found_at      TEXT NOT NULL,
  note          TEXT,
  UNIQUE (government_id, publisher)
);
CREATE INDEX idx_absences_government ON website_absences(government_id);
