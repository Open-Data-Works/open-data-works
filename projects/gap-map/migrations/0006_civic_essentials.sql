-- Lane B (layer 2): where each civic essential lives on each found website. Approved by the
-- user 2026-10-14 under the layer rule: lane B is the only writer of these four tables; they
-- link to layer 0 (governments) and layer 1 (website_candidates) by foreign key only.
-- Keyed to (government_id, website_candidate_id): when lane A changes a website, the candidate
-- id changes and these rows go stale by construction. Vocabularies are code-owned
-- (ESSENTIAL_CATEGORIES, DETECT_METHODS, ESSENTIAL_VERDICTS, ESSENTIAL_STATUSES), no CHECKs.

-- One row per crawl pass over one website: what we could read, and where the raw pages are.
CREATE TABLE essential_crawls (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id         TEXT NOT NULL REFERENCES governments(id),
  website_candidate_id  INTEGER NOT NULL REFERENCES website_candidates(id),
  site_access           TEXT NOT NULL,  -- ok | partial | blocked_waf | blocked_robots | unreachable | js_only
  pages_fetched         INTEGER NOT NULL DEFAULT 0,
  sitemap_urls          INTEGER,        -- URLs read from the sitemap, NULL = no sitemap
  evidence_r2_prefix    TEXT,           -- essentials/<government_id>/<candidate_id>/<crawled_at>/ in civic-sources
  crawled_at            TEXT NOT NULL
);
CREATE INDEX idx_essential_crawls_gov ON essential_crawls(government_id, crawled_at DESC);

-- Every proposed location of a category, from any method (crawl, research, manual), with the
-- verdict of checking it. Like website_candidates: proposals are never deleted.
CREATE TABLE essential_locations (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id         TEXT NOT NULL REFERENCES governments(id),
  website_candidate_id  INTEGER NOT NULL REFERENCES website_candidates(id),
  category              TEXT NOT NULL,  -- meetings | budget_finance | ordinances_code | elections | permits_licensing | public_records | notices_news
  url                   TEXT NOT NULL,  -- the page that serves the category
  host_kind             TEXT NOT NULL,  -- own_site | vendor | other_gov
  vendor                TEXT,           -- VENDOR_FINGERPRINTS label, when a vendor portal
  method                TEXT NOT NULL,  -- vendor_link | module_path | strong_label | weak_label | url_path | sitemap_path | research | manual
  score                 REAL,
  label                 TEXT,           -- the anchor text that pointed at it
  found_on_url          TEXT,           -- the page whose link (or sitemap) named it
  crawl_id              INTEGER REFERENCES essential_crawls(id),
  source_ref            TEXT,           -- research: snapshot id / session link
  verdict               TEXT NOT NULL DEFAULT 'pending', -- pending | confirmed | rejected | unreadable
  verified_at           TEXT,
  evidence_r2_key       TEXT,           -- the target page's HTML as fetched at verification
  found_at              TEXT NOT NULL,
  UNIQUE (government_id, website_candidate_id, category, url)
);
CREATE INDEX idx_essential_locations_pending ON essential_locations(verdict, category);
CREATE INDEX idx_essential_locations_gov ON essential_locations(government_id, category);

-- "This government's site does not publish <category>", one row per publisher (crawl, research).
-- A crawl miss alone is weak; confirmation needs research too (mirrors website_absences).
CREATE TABLE essential_absences (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id         TEXT NOT NULL REFERENCES governments(id),
  website_candidate_id  INTEGER NOT NULL REFERENCES website_candidates(id),
  category              TEXT NOT NULL,
  publisher             TEXT NOT NULL,  -- crawl | research | manual
  source_ref            TEXT,
  note                  TEXT,
  recorded_at           TEXT NOT NULL,
  UNIQUE (government_id, website_candidate_id, category, publisher)
);

-- The derived answer per (government, category): re-computed by code from the two tables
-- above, never set by hand. Rows whose website_candidate_id no longer matches
-- governments.website_candidate_id are stale and are re-mapped on the next pass.
CREATE TABLE government_essentials (
  government_id         TEXT NOT NULL REFERENCES governments(id),
  category              TEXT NOT NULL,
  website_candidate_id  INTEGER NOT NULL REFERENCES website_candidates(id),
  status                TEXT NOT NULL,  -- found | none_found | confirmed_none | unresolved
  location_id           INTEGER REFERENCES essential_locations(id),
  updated_at            TEXT NOT NULL,
  PRIMARY KEY (government_id, category)
);
CREATE INDEX idx_government_essentials_status ON government_essentials(category, status);
