-- unit — everything about ONE government as JSON: the record, every website candidate with its
-- verdict and how it was last checked (`via:` in reasons), and the check history (newest 25:
-- status, method = how it was fetched, failure reason). Params: ?1 = government id
-- (see 10-find-unit). Reads one government's rows only (indexed by government / subject).
SELECT json_object(
  'government', (SELECT json_object('id', g.id, 'name', g.name, 'type', g.gov_type, 'state', g.state,
      'county', g.county_name, 'population', g.population, 'census_website', g.census_website,
      'website_url', w.website_url, 'website_status', COALESCE(w.status, 'unresolved'),
      'website_candidate_id', w.candidate_id, 'checked_at', w.checked_at)
      FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id
      WHERE g.id = ?1),
  'candidates', (SELECT json_group_array(json_object('id', c.id, 'url', c.url,
      'source', c.source, 'source_ref', c.source_ref, 'verdict', c.verdict,
      'is_website', c.id = (SELECT candidate_id FROM government_websites WHERE government_id = ?1),
      'score', c.score, 'http_status', c.http_status, 'final_url', c.final_url,
      'title', c.page_title, 'reasons', c.reasons, 'verified_at', substr(c.verified_at, 1, 16),
      'evidence', c.evidence_r2_key))
      FROM website_candidates c WHERE c.government_id = ?1),
  'history', (SELECT json_group_array(json_object('at', substr(f.ran_at, 1, 16),
      'flow', f.flow, 'status', f.status, 'method', f.method, 'why', f.failure_reason,
      'url', substr(f.note, 1, 120)))
      FROM (SELECT * FROM flow_runs WHERE flow = 'website_verify' AND subject_id = ?1
            ORDER BY id DESC LIMIT 25) f)
) unit;
