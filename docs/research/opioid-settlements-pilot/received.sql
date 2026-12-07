-- Read-only queries behind received_vs_spent.csv, run after the opioid payment files are loaded
-- (scripts/load-opioid-payments.mjs; migration 0031). Run each with d1_database_query on
-- civic-directory and save the result as JSON.

-- received.json: per linked government and source, money received (amount_kind 'paid' or
-- 'computed_from_notice') and money projected, from the newest complete snapshot of each source
-- (the loader recorded its row count and exactly that many rows are stored: a load that stopped
-- part way, or rows left over from an earlier parse, never count).
-- Pass to: received_vs_spent.mjs --received-json received.json
SELECT p.government_id, p.state, g.name, g.population, s.source,
       SUM(CASE WHEN p.amount_kind <> 'projected' THEN p.amount_cents ELSE 0 END) AS received_cents,
       SUM(CASE WHEN p.amount_kind <> 'projected' THEN 1 ELSE 0 END) AS received_payments,
       SUM(CASE WHEN p.amount_kind = 'projected' THEN p.amount_cents ELSE 0 END) AS projected_cents,
       MAX(CASE WHEN p.amount_kind <> 'projected' THEN p.round_date END) AS last_received_round
FROM src_opioid_payments p
JOIN source_snapshots s ON s.id = p.snapshot_id
JOIN governments g ON g.id = p.government_id
WHERE p.snapshot_id = (SELECT MAX(s2.id) FROM source_snapshots s2
                       WHERE s2.source = s.source
                         AND s2.row_count = (SELECT COUNT(*) FROM src_opioid_payments p2
                                             WHERE p2.snapshot_id = s2.id))
GROUP BY p.government_id, s.source
ORDER BY p.government_id, s.source;

-- agenda_governments.json: governments in the payment-file states with agenda items loaded
-- (shape the result as {"<state>": ["<government id>", ...]}).
SELECT g.state, group_concat(g.id) AS ids
FROM governments g
WHERE g.state IN ('MN', 'NY', 'OH') AND g.is_active = 1
  AND EXISTS (SELECT 1 FROM agenda_items a WHERE a.government_id = g.id AND a.superseded_at IS NULL)
GROUP BY g.state;
