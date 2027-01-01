# Not found after a standard check, and research

Part of the civic-essentials skill. The layer rule and the etiquette rules in `SKILL.md` apply here too. A name this page does not explain is in the table there.

## The standard check: found, or not found after a standard check (lane 2b)

The residue detection leaves (`unresolved`, `none_found`) gets one fixed, published, no-AI check
per (government, category) pair, as the directory does (Desk ruling `directory-not-found`):
`core/src/essentials-standard.ts` (`STANDARD_CHECK_VERSION`, now `standard-v1`).

```
node projects/gap-map/scripts/essentials-standard-check.mjs --states OH,PA [--limit 2000]
    [--concurrency 8] [--cursor-file oh-pa.cursor] [--log oh-pa.log] [--max-minutes 110]
   → GET  /admin/essentials/standard-queue?state=&after=<government id>  (pairs still open)
   → check each site politely (below)
   → POST /admin/essentials/standard-check  (≤ MAX_STANDARD_REPORTS reports per request)
```

The steps, the same for every website, stopping per category at the first find
(`STANDARD_CHECK_STEPS`): 1. `vendor_links`, the homepage's links a vendor fingerprint or CMS
module path names; 2. `sitemap`, up to `MAX_STANDARD_SITEMAP_FILES` files (hits under
`MIN_STANDARD_SCORE` are items, not pages); 3. `common_paths`, the fixed `STANDARD_CHECK_PATHS` of
the category on the website's own host (judged by `standardPathResult`: a 200 page in scope, not
the homepage again, with text, naming the category in its address or title). A URL verification
already rejected for the pair is never proposed again.

What the api records (`recordStandardChecks`): the report raw in R2 + `source_snapshots`
(`essentials_standard_check`); a find as a `pending` location, `source_ref`
`standard_check:snapshot:<id>`, which verify judges like any guess; a check that ran in full with
no find (`standardCheckComplete`: every fixed path asked and answered, the sitemap answered) as a
`standard_check` absence whose note holds the version, the date and each step's result. Either
makes the pair `not_found` once no location is live (a confirmed find makes it `found`).
`not_found` is a dated finding, never proof: `standard_check` is not an ABSENCE_PUBLISHER, so it
never makes `confirmed_none`, and research can still prove the absence. One `flow_runs` row per
pair (flow `essentials_standard_check`, `STANDARD_CHECK_STATUSES`). An incomplete check (no
answer, out of time) or a homepage that lands on another non-vendor host (`landed_off_host`:
tell lane A) records nothing and is retried up to `MAX_STANDARD_TRIES`; a wall (`blocked_waf`,
`blocked_robots`) or a page-scope website takes the site out of the queue. A find verification
rejects reopens the pair (the next check passes over it), at most `MAX_STANDARD_PROPOSALS` finds
per pair. Run verify after a pass so the finds are judged.

Parallel streams: one process per group of states; inside one, `--concurrency` sites at a time,
every request waiting its host's turn (≥ 2 s or the robots Crawl-delay), so two governments on one
host never double its rate. Resumable: recorded pairs leave the queue, and `--cursor-file` keeps the
last government id per state; at the end of a state the run starts it over once to retry
incomplete pairs. Every run prints `start`, `progress` and `end` JSON lines (minutes, sites per
minute, outcomes, finds by step, nothing found, incomplete, api counts). Dry run without the admin
key: `--sites queue.json --out checks.json` (a list of queue items). Start at a few writing streams
and add one at a time (the database is the shared ceiling).

## Research: proving an absence, or finding what the crawl missed

A crawl miss never proves an absence on its own. On the hand-checked pilot 16 of 58 crawl misses
were real pages, and on sites with a sitemap of 20+ URLs 10 of 19 were. So "the sitemap was read,
no link, no vendor fingerprint" (which is what a `crawl` absence already means) is not proof. The
second voice is research, as in layer 1 (`core/src/essentials-research.ts`):

```
node projects/gap-map/scripts/essentials-research.mjs queue [--limit 25] [--state OH] [--category budget_finance]
   → GET  /admin/essentials/research-queue  (governments whose current website's crawl recorded an
                                             absence, nobody has researched that category, and no
                                             proposed page is still pending or unreadable; most
                                             populous first; each with its open categories and the
                                             crawl's rejected guesses)
   … research each open category (below) into a results file …
node projects/gap-map/scripts/essentials-research.mjs record results.json --session <session URL>
   → POST /admin/essentials/research        (≤ 100 entries per request; the file is stored raw in R2
                                             as an essentials_research snapshot)
```

Per open category, a researcher (an agent with web search, or a person) looks for the page that
serves it: `site:<host> <terms>` searches (several wordings: "agenda", "minutes", "budget",
"municipal code", "FOIA", "public records request", "permits", "elections", "public notices"),
the site's own search box, and the vendor portals the category uses (Legistar, Municode,
ecode360, CivicClerk, …). Look at the crawl's rejected guesses too. Read pages only through
search results and ordinary visits: walls are not worked around. Then, one entry per category:

```json
{
  "items": [
    {
      "government_id": "…",
      "website_candidate_id": 123,
      "category": "public_records",
      "url": "https://x.gov/clerk/foia",
      "evidence": [{ "url": "…", "note": "linked from the clerk page" }]
    }
  ],
  "none": [
    {
      "government_id": "…",
      "website_candidate_id": 123,
      "category": "budget_finance",
      "queries": [
        "site:x.gov budget",
        "site:x.gov annual financial report",
        "x.gov site search: budget"
      ],
      "note": "no budget, audit or finance page; finance dept page lists staff only"
    }
  ]
}
```

- A page found becomes a `pending` location (method `research`); verification judges it like any
  crawl guess, so it counts as `found` only once confirmed.
- A "none" becomes a `research` absence. With the crawl's absence it makes the category
  `confirmed_none`. It needs the searches run and a note on what was looked at. At least one
  search must be a `site:` search of the whole website: exactly its host (`site:x.gov`; a folder
  such as `site:x.gov/parks` does not count), or for a site under a shared host's directory that
  directory (`site:in.gov/counties/shelby`). Otherwise it is logged `off_site` and not recorded. A
  website that is one page on another government's site (a township's page on the county's;
  `page_scope: true` in the queue) cannot be searched that way: its "none" is logged `page_scope`
  and not recorded, so record only pages found for it.
- An entry for a website lane A has since changed is logged `stale` and not recorded; the
  `website_candidate_id` from the queue pins it. Every entry is logged as flow
  `essentials_research` (`ESSENTIALS_RESEARCH_STATUSES`). Recording the same file twice writes
  nothing. If a request fails part-way, send the same file again and it finishes.
- A proposed page still `pending` or `unreadable` holds `confirmed_none` back and keeps the pair
  out of the queue: it needs verification (or a requeue), not research. A page research proposed
  that verification rejected puts the pair back in the queue, listed under `rejected`.

Walled sites never reach the queue (a wall records no absence). For off-wall research on them (a
meetings portal on Legistar, Granicus, CivicClerk, …), list the worklist with
`essentials-research.mjs blocked --category meetings [--limit 100] [--state XX]`
(`GET /admin/essentials/blocked`: the governments the scoreboard counts as `blocked` for that
category, most populous first, each with its `website_candidate_id`). Record only `items` for them:
search results cannot prove an absence behind a wall. Never fetch through or around the wall.

The top of the queue is mostly detector misses (on 2026-11-25 it started with NYC ordinances and
records), so expect pages more often than absences there. Size of the work: `ops/render.mjs
essentials-research` (per category: pairs queued, their population, research absences, proven
absences).
