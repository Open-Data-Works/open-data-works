-- Re-run after the 2026 backfill (2026-12-03): search.sql's two queries as one, over the whole
-- live index, tagged q = 1 (the word "AI") or 2 (every other term in terms.csv, not in 1).
-- x = ' '||lower(title)||' ' with newlines turned into spaces, as in search.sql.
-- Old hit set = hits first seen at or before 2026-12-03T10:28:44.486Z (the last kept item's
-- first_seen_at): 348 (175 + 173), two more than the first pass's 346 (see README). New = the rest.
-- civic-directory, read-only.
WITH b AS (SELECT a.id, a.first_seen_at fs, a.platform p, a.snapshot_id sid, a.government_id gid,
 g.state||'|'||g.name gov, m.meeting_date d, a.title,
 ' '||lower(replace(replace(a.title,char(10),' '),char(13),' '))||' ' x
 FROM agenda_items a JOIN meetings m ON m.id=a.meeting_id JOIN governments g ON g.id=a.government_id
 WHERE a.superseded_at IS NULL),
h AS (SELECT b.*, CASE WHEN x GLOB '*[^a-z0-9]ai[^a-z0-9]*' THEN 1
 WHEN (x LIKE '%artificial intelligence%' OR x LIKE '%a.i.%'
 OR x LIKE '%generative%' OR x LIKE '%chatgpt%' OR x LIKE '%openai%' OR x LIKE '%open ai%' OR x LIKE '%copilot%'
 OR x LIKE '%co-pilot%' OR x LIKE '%chatbot%' OR x LIKE '%chat bot%' OR x LIKE '%virtual assistant%'
 OR x LIKE '%machine learning%' OR x LIKE '%large language%' OR x GLOB '*[^a-z]llm*' OR x LIKE '%algorithm%'
 OR x LIKE '%automated decision%' OR x LIKE '%predictive%' OR x LIKE '%transcription%' OR x LIKE '%speech-to-text%'
 OR x LIKE '%speech to text%' OR x LIKE '%otter.ai%' OR x LIKE '%computer vision%' OR x LIKE '%natural language%'
 OR x LIKE '%draft one%' OR x LIKE '%truleo%' OR x LIKE '%polimorphic%' OR x LIKE '%govai%' OR x LIKE '%citydetect%'
 OR x LIKE '%ai-%' OR x LIKE '%shotspotter%' OR x LIKE '%soundthinking%' OR x LIKE '%gunshot%'
 OR x LIKE '%facial recognition%' OR x LIKE '%face recognition%' OR x LIKE '%clearview%') THEN 2 END q FROM b)
SELECT id, q, p, sid, gid, gov, d, substr(replace(title,char(10),' '),1,400) t FROM h
WHERE q IS NOT NULL AND fs > '2026-12-03T10:28:44.486Z'
ORDER BY gov, d, id;
