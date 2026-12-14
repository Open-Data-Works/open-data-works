-- site-events — raw analytics events (90 days): "what did visitors do?" Newest first.
-- Params: ?1 = limit (e.g. '50'), ?2 = type ('' for all: view search filter export outbound report
-- error frustration), ?3 = text/name/value contains ('' for any; case-insensitive), ?4 = days back (e.g. '7').
SELECT id, substr(at, 1, 19) at, tab, device, type, page, name, value, text, n
FROM site_events
WHERE (?2 = '' OR type = ?2)
  AND day >= date('now', '-' || CAST(?4 AS INTEGER) || ' days')
  AND (?3 = '' OR lower(COALESCE(text, '') || ' ' || COALESCE(name, '') || ' ' || COALESCE(value, ''))
                  LIKE '%' || lower(?3) || '%')
ORDER BY id DESC LIMIT CAST(?1 AS INTEGER);
