-- verify-reasons — why checked candidates got their verdict: the first reason code per verdict,
-- for tuning website verification (core/src/website-assess.ts) and sizing the AI residue.
-- Also shows the backlog still pending or in flight. Params: none.
SELECT verdict, COALESCE(json_extract(reasons, '$[0]'), '') reason, COUNT(*) candidates,
       ROUND(AVG(score), 2) avg_score
FROM website_candidates GROUP BY verdict, reason ORDER BY verdict, candidates DESC;
