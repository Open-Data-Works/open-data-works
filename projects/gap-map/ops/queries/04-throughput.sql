-- throughput — runs per day per flow, method and status (a cross-check verdict with method
-- `carried` is an earlier check kept over a reshape, not a new one). Is the pipeline moving? What is failing?
-- Params: ?1 = days back (e.g. '7').
SELECT substr(ran_at, 1, 10) day, flow, method, status, COUNT(*) runs, COUNT(DISTINCT subject_id) subjects
FROM flow_runs WHERE ran_at >= date('now', '-' || ?1 || ' days')
GROUP BY day, flow, method, status ORDER BY day DESC, flow, runs DESC;
