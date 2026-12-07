-- Layer 1 (websites) gets its own table (user decision 2026-10-14, docs/decisions.md): layer 0
-- owns `governments` (the Census registry), layer 1 owns `government_websites`, so the two never
-- write the same rows.
--
-- One row per government: the website we stand behind, or why we have none. Only verification
-- (core/src/website-verify.ts) sets status 'found' with a candidate; website-absence.ts derives
-- none_found / confirmed_none. A government with no row here is 'unresolved' (readers LEFT JOIN
-- and COALESCE), so a new Census government needs no layer-1 write.
--
-- governments.website_url / website_status / website_candidate_id / website_checked_at stay in
-- place but are no longer written or read; a later migration drops them (needs user approval).
CREATE TABLE government_websites (
  government_id TEXT PRIMARY KEY REFERENCES governments(id),
  website_url   TEXT,
  status        TEXT NOT NULL DEFAULT 'unresolved', -- unresolved | found | none_found | confirmed_none
  candidate_id  INTEGER REFERENCES website_candidates(id),
  checked_at    TEXT,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_government_websites_status ON government_websites(status);
CREATE INDEX idx_government_websites_candidate ON government_websites(candidate_id);

INSERT INTO government_websites (government_id, website_url, status, candidate_id, checked_at, updated_at)
SELECT id, website_url, website_status, website_candidate_id, website_checked_at, updated_at
FROM governments;
