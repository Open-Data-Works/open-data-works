-- Layer 0 keeps only the Census registry (user decision 2026-10-14, docs/decisions.md): the four
-- layer-1 columns that migration 0005 copied into government_websites are dropped from
-- governments. Nothing has read or written them since 0005 deployed; the live values were
-- compared row by row with government_websites then (0 differences over 38,736 governments), and
-- the daily D1 export (civic-ledger-backups) holds the old columns until it ages out.
--
-- An index on website_status goes first: SQLite refuses to drop an indexed column.
DROP INDEX idx_governments_status;
ALTER TABLE governments DROP COLUMN website_url;
ALTER TABLE governments DROP COLUMN website_status;
ALTER TABLE governments DROP COLUMN website_candidate_id;
ALTER TABLE governments DROP COLUMN website_checked_at;
