-- The two read-only D1 queries behind the raw hits (civic-directory, 2026-12-03). x = ' '||lower(title)||' '
-- with newlines turned into spaces; agenda_items.superseded_at IS NULL.
-- 1) The word "AI" (175 rows):
SELECT a.id, g.state||'|'||g.name gov, m.meeting_date d, a.platform p, a.outcome o, substr(a.title,1,230) t
FROM agenda_items a JOIN meetings m ON m.id=a.meeting_id JOIN governments g ON g.id=a.government_id
WHERE a.superseded_at IS NULL
  AND (' '||lower(replace(replace(a.title,char(10),' '),char(13),' '))||' ') GLOB '*[^a-z0-9]ai[^a-z0-9]*'
ORDER BY gov, d;
-- 2) Every other term in terms.csv, minus rows already in 1) (167 rows):
--    WHERE NOT (x GLOB '*[^a-z0-9]ai[^a-z0-9]*') AND (x LIKE '%artificial intelligence%' OR x LIKE '%a.i.%'
--    OR x LIKE '%generative%' OR x LIKE '%chatgpt%' OR x LIKE '%openai%' OR x LIKE '%open ai%' OR x LIKE '%copilot%'
--    OR x LIKE '%co-pilot%' OR x LIKE '%chatbot%' OR x LIKE '%chat bot%' OR x LIKE '%virtual assistant%'
--    OR x LIKE '%machine learning%' OR x LIKE '%large language%' OR x GLOB '*[^a-z]llm*' OR x LIKE '%algorithm%'
--    OR x LIKE '%automated decision%' OR x LIKE '%predictive%' OR x LIKE '%transcription%' OR x LIKE '%speech-to-text%'
--    OR x LIKE '%speech to text%' OR x LIKE '%otter.ai%' OR x LIKE '%computer vision%' OR x LIKE '%natural language%'
--    OR x LIKE '%draft one%' OR x LIKE '%truleo%' OR x LIKE '%polimorphic%' OR x LIKE '%govai%' OR x LIKE '%citydetect%'
--    OR x LIKE '%ai-%' OR x LIKE '%shotspotter%' OR x LIKE '%soundthinking%' OR x LIKE '%gunshot%'
--    OR x LIKE '%facial recognition%' OR x LIKE '%face recognition%' OR x LIKE '%clearview%')
