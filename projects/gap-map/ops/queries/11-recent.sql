-- recent — the last N job runs: "what just happened?"
-- Params: ?1 = limit (e.g. '30'), ?2 = flow ('' for all).
SELECT f.id, substr(f.ran_at, 1, 19) at, f.flow, f.status, f.method, f.subject_id,
       substr(COALESCE(f.note, f.failure_reason, ''), 1, 120) note
FROM flow_runs f WHERE (?2 = '' OR f.flow = ?2)
ORDER BY f.id DESC LIMIT CAST(?1 AS INTEGER);
