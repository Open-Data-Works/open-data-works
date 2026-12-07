-- vote-raw-values — every platform vote value stored in agenda_item_votes, with its class and
-- count. Read-only. The vote-value registry (core/src/vote-values.ts) must know every value here:
-- refresh core/src/__tests__/fixtures/vote-raw-values.json from this query and its completeness
-- test names any value to add. Unknown values only: scripts/agenda-votes-renormalize.mjs --unknown.
SELECT vote_raw, vote, COUNT(*) n
FROM agenda_item_votes
GROUP BY vote_raw, vote
ORDER BY n DESC;
