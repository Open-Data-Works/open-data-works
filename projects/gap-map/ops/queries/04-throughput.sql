-- throughput — runs per day per flow and status. Is the pipeline moving? What is failing?
-- Params: ?1 = days back (e.g. '7').
SELECT substr(ran_at, 1, 10) day, flow, status, COUNT(*) runs, COUNT(DISTINCT subject_id) subjects
FROM flow_runs WHERE ran_at >= date('now', '-' || ?1 || ' days')
GROUP BY day, flow, status ORDER BY day DESC, flow, runs DESC;
