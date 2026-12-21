-- Confirmed essentials locations waiting for a recheck (chief's ruling 2026-12-20): a requeue keeps
-- a confirmed location `confirmed` (still published) and clears verified_at; the verify queue and
-- the cron's pending count serve `verdict = 'confirmed' AND verified_at IS NULL`
-- (essentials-verify.ts awaitingVerificationSql). Without this index each tick would read every
-- confirmed row (about 95,000) to find the few waiting. Two equality terms, so the planner takes it
-- over (verdict, category) without statistics (a partial index it did not). Index only; no data
-- changes.
CREATE INDEX IF NOT EXISTS idx_essential_locations_recheck
  ON essential_locations(verdict, verified_at);
