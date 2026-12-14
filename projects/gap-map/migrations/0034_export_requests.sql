-- Explore page: large exports by emailed link (Desk spec 2026-12-14, principal's ruling).
--
-- One row per request. The requester's email is stored ONLY to send that export: it is set to NULL
-- as soon as the link is sent (or the request gives up), and any row still holding an email is
-- purged 30 days after creation (core/src/explore-requests.ts, run by the api's daily cron). No
-- other use, no marketing. The export file itself lives in R2 bucket civic-exports under
-- requests/<id>.<format> and its link expires (expires_at); the id is a long random token, so the
-- download link needs no account.
-- Vocabularies (status) are code-owned (EXPORT_STATUSES), no CHECK constraints.
CREATE TABLE export_requests (
  id            TEXT PRIMARY KEY,        -- random token, also the R2 file name and the link
  email         TEXT,                    -- NULL once sent, failed, or purged
  query         TEXT NOT NULL,           -- canonical filters + sections + format (query string)
  format        TEXT NOT NULL,           -- csv | json
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | ready | sent | failed
  attempts      INTEGER NOT NULL DEFAULT 0,
  claimed_at    TEXT,                    -- lease: a tick works a request only if this is unset or old
  row_count     INTEGER,
  r2_key        TEXT,
  error_kind    TEXT,                    -- coarse failure category, never the email
  created_at    TEXT NOT NULL,
  built_at      TEXT,
  sent_at       TEXT,
  expires_at    TEXT,                    -- the link stops working at this time
  purge_after   TEXT NOT NULL            -- created_at + 30 days: the row and any email go
);
CREATE INDEX idx_export_requests_status ON export_requests(status, created_at);
CREATE INDEX idx_export_requests_purge ON export_requests(purge_after);
