# Where website candidates come from

Part of the ops-admin skill. How to run a query, definitions and admin keys are in `SKILL.md`.

## Website research (AI candidates)

Governments the automatic sources cannot settle are researched on the web, most populous
first: `.claude/skills/website-research/SKILL.md`. `node projects/gap-map/scripts/research.mjs
queue` lists the next ones (with every URL already tried); `research.mjs propose <file>
--session <link>` stores the results file raw as an `ai_research` snapshot, inserts `ai`
candidates (`source_ref = snapshot:<id>`; the snapshot's `source_url` is the session link) and
logs `flow_runs` (flow `website_research`: `proposed`, `duplicate`, `none_found`). Researched
governments leave the queue for 90 days. The cron verifies the candidates as usual.

## State directories (bulk candidates for small governments)

A state's own directory of its townships/towns with their websites proposes hundreds of
candidates at once (`core/src/directory.ts`). One module per directory in
`projects/gap-map/scripts/directories/<state>_<name>.mjs` (fetch + parse);
`node projects/gap-map/scripts/load-directory.mjs <state>_<name>` stores everything it fetched as
one raw snapshot (`directory_<state>_<name>`), then matches rows by state + county + name (unique
matches only) and inserts `directory` candidates (`source_ref = snapshot:<id>:<row ref>`).
`--dry-run` parses without writing. A website listed for two or more governments (a county page
shared by its townships) is skipped: it is no one's own site. A module returns rows the directory
lists without a website with `website: ""`: each records an absence. The load prints how many of
those name a government whose website is already verified — the directory's stale-blank rate; a
high rate means its blanks are weak evidence. Measured 2026-10-10: OH townships 0.6%, IN
municipalities 2.4%, MI townships 7.8%, TN 7.9%, TX 9.6%, AR 9.8%, PA 13.1%; NY towns 46% and NY
cities/villages 37% (the open-data website column is just not filled in). Rule: a directory above
~20% sets `export const blanksAreEvidence = false` in its module (both NY modules do) and its
absences are deleted (`DELETE FROM website_absences WHERE publisher = 'directory_<slug>'`, then
re-derive status for that state: the UPDATE in `core/src/website-absence.ts`).

County listings (`<st>_county_listings --listings FILE`, `scripts/directories/county_listings.mjs`):
an agent reads each county's own page listing its townships; the script stores the pages and
keeps a website only if the page links it, a blank only if the page names the township and links
township websites at all. Pilot 2026-10-10, 12 Indiana counties: 7 had a trustee page, all
contact-only (names, phones, emails; no township website on any) → nothing loadable. Indiana
county pages are not a source of website evidence; try another state before scaling. Loaded 2026-10-10: `ny_towns`
(data.ny.gov, 684 new), `wi_towns` (Wisconsin Towns Association, ~880), `mi_townships`
(Michigan Townships Association, 933), `oh_townships` (Ohio Township Association, 586),
`pa_municipalities` (PA DCED Municipal Statistics report, CSV export; all counties, cities,
boroughs and townships, 1,317 new), `ny_municipalities` (data.ny.gov cities/villages/counties,
425), `in_municipalities` (Aim static JSON, 344), `ia_cities` (Iowa League of Cities, 422),
`ne_municipalities` (League of Nebraska Municipalities, no county, 309), `tx_cities` (Texas
Municipal League profiles, 842), `ar_cities` (Arkansas Municipal League table JSON, 183),
`al_municipalities` (Alabama League of Municipalities iMIS grid, no county, 197), `tn_cities`
(UT MTAS city profiles, 193), `in_townships` (township homepages hosted on in.gov, 30). `pa_oor` (PA Office of Open Records, Agency Open Records Officer directory: every borough, township and city's registered website; a "does not maintain an Internet website" statement counts as a blank only when the record was updated within two years; public RTKL directory, no terms of use, robots allows it, 2026-10-15; ~2,700 polite fetches, `PA_OOR_COUNTIES=1,2` for a trial). Not to be scraped: GA (terms forbid automated access), IL (robots
disallows all but search engines), NC (data behind a third-party search key); member-only or
paid: MO, OK, KY, MN, KS, IL townships (Township Officials of Illinois). Townships with no
directory of websites: MN, IN, KS, ND, SD.

## Wikipedia as a directory (`<st>_wikipedia`)

No new loads: robots.txt closes Wikipedia's API to us (`docs/CRAWL-POLICY.md`). What is loaded stays.

`node projects/gap-map/scripts/load-directory.mjs mi_wikipedia [--type municipal] [--dry-run]`
(`scripts/directories/wikipedia.mjs`): every article in the state's "Townships in <County> County,
<State>" categories (with `--type municipal`: "Cities/Towns/Villages/Boroughs in <County>
County|Parish|Borough, <State>"; rows are named "Arcola city" for matching) and its infobox
`website`. Both types share the publisher `directory_<st>_wikipedia`; the strong probe measures
the stale rate per type. A URL → `directory` candidate; an empty field → an
absence from `directory_<st>_wikipedia` (the third voice the probe path needs); no infobox or an
unresolvable template (`{{Official URL}}`) → no row. The bundle keeps every MediaWiki API
response verbatim (revision ids in each row's ref). Requests are paced (~1/s) with backoff on
429 — the egress IP is shared and Wikipedia rate-limits it.

Michigan, 2026-10-11 (snapshot 84): 1,238 articles, 605 new candidates, 175 blanks — 33% of
which name a township whose website is verified, so a Wikipedia blank is weak alone and is only
ever the third voice. With the MTA directory and the address probe: 46 townships
`confirmed_none`; an independent hand-check of 8 random ones (infobox + two searches each) found
no website for any. Pennsylvania, 2026-10-11 (snapshot 87): 1,534 articles, 570 new candidates,
541 blanks (7.6% stale); probe 665 townships → 60 proposed, 242 misses; ~219 confirmed; hand-check
of 8 random: none has a website (several same-named townships elsewhere correctly excluded).
Townships 2026-10-11 — new candidates / blanks / blank stale rate: OH 187 / 832 / 19.5%, IN 50 /
885 / 2.6%, IL 106 / 1,219 / 2.0%, KS 7 / 806 / 0.1% (68 rows shared a county site, 128
unmatched), MN 284 / 1,428 / 1.1%.
Strong path, 2026-10-11: Illinois probe recall 88.9% (193/217), Wikipedia blanks 2.0% stale →
798 `address_probe_strong` misses, 792 townships `confirmed_none`; hand-check of 8 random: none
has a website (Galatia village, Fairview Twp PA and Jackson Twp in Will Co. correctly excluded).
Minnesota recall 84.5% (288/341) is under 85%: its 1,043 misses stay ordinary and confirm
nothing. 24 of 24 random confirmations checked by hand across MI, PA and IL held.

Stored-file overwrite, fixed 2026-10-11: the first Georgia and Louisiana fetches found no
categories (empty bundles, snapshots 145 and 153); the fixed fetch the same day had the same R2
key, so the upload wrote over the stored file and then failed on the unique `r2_key` (HTTP 500).
Neither empty snapshot had rows, so both were deleted and the reloads stored cleanly; a file
whose key is taken is now stored beside it as `<sha256[:12]>-<filename>`.

New York's and Utah's Wikipedia blanks are not evidence (51% and 49% stale on the 2026-10-11
municipal loads; other states 0–32%): the module does not send them (`blanksAreEvidence`), and
those recorded that day were deleted (NY 145, UT 59) and their `none_found` governments with no
other absence returned to `unresolved` (71, 30).

County pages (user decision 2026-10-11): a page a county's site devotes to one township or
borough is that government's website, and neither the probe, Wikipedia nor a state directory
sees it — a hand-check of 11 would-be Pennsylvania confirmations found 4 (Potter, Susquehanna,
Warren, Fulton counties; the earlier 24/24 checks had looked only for a township's own site).
So the probe paths to `confirmed_none` also require the county-pages check:
`node projects/gap-map/scripts/county-pages.mjs --state PA` reads every county site with a
verified website (homepage + municipality index pages, two levels, ≤ 12 pages), then
`load-directory.mjs pa_county_pages --pages FILE` records each page found as a candidate and
each government with none as an absence from `directory_pa_county_pages`. A county whose site
cannot be read records nothing, so its governments cannot be confirmed. After a rule change run
`POST /admin/websites/refresh-status?state=PA`. Spot-checkers must look for county-hosted pages.

County-pages crawl, all states (2026-10-11/12): 46 states crawled and loaded (the runner:
crawl → `<st>_county_pages` load → `refresh-status`, six states at a time). The crawler also
reads the county sitemap and matches a town's distinctive bare name ("Zinc", Boone County AR).
Hand-checks with county pages counted: PA boroughs 10/10, TX cities 9/10 (Orange Grove's
bare-name county page, since caught), AR 8/10 before the bare-name fix (Zinc, Anthonyville);
probe states then confirmed: PA municipal 79, TX municipal 46. A county whose homepage loads but
whose inner pages are blocked (Elkhart IN) gets no check.

Parser bug, fixed 2026-10-11: the infobox was read line by line up to the first line starting
`}}`, which is often the end of a nested template (a map) — every field after it was lost and
the website read as blank (Chicago). Now `templateParams` tracks nesting. Re-parsing the seven
township bundles found 12 such false blanks (MI 2, PA 10); all 12 townships were already
`found`, so no confirmation was wrong; their absences were deleted.

## Address probe (likely hostnames → sites, and "no website" evidence)

Municipalities (2026-10-11): calibrated recall 82.8% over 11,423 known city/village sites (48
hosts each, six city-specific patterns added). Differences from townships, from the first Kansas
dry run: the county test needs "Scott County", not the bare word (Scott City, MO's page was
proposed for Kansas's CITY OF SCOTT); a page with the bare name only ("Arcola, IL") proposes
only with county and state; and an error on a bare-name host is unknown, not a miss
(northnewton.org, North Newton KS, answers with a bot challenge). Small Kansas cities often
live on `<town>.krwa.net` (Plains), which no pattern guesses: the probe alone never confirms.

`core/src/address-probe.ts` + `scripts/probe-addresses.mjs` (build core first:
`pnpm turbo build --filter=@gap-map/core`).

- `--calibrate --type township [--states …] [--all-patterns]` (read-only): on governments with a
  verified website, how many of those addresses the generator produces. 2026-10-10, townships:
  79.6% overall with all 141 patterns; the 37 `PROBE_PATTERNS` keep 97.7% of hits (~59 hosts per
  township). By state: CT VT NY IL MN NH MA ME RI 87–97%, NJ MI PA 77–85%, WI 72%, OH 60%, IN 27%
  (Indiana sites sit on in.gov/townships or trustee domains).
- `--run --states MI,PA [--type township] [--limit N] [--dry-run]`: per state, calibrates first;
  then for each unsettled government (`GET /admin/governments?…&unprobed=1`) resolves the likely
  hosts, fetches those that resolve, keeps a page that names the government ("X Township") and
  its county — or its state when no other government there shares the name. A page naming a
  same-named government without the county is ambiguous (no absence). Another government's
  verified site and a site found for two governments in the run are skipped. Reports go to
  `POST /admin/websites/probe` (stored raw as `address_probe` snapshots): pages → `guess`
  candidates; "nothing answered" → an `address_probe` absence only when the state's calibration
  met `MIN_PROBE_RECALL` (0.7) over `MIN_CALIBRATION_SAMPLE` (30) and every lookup was answered.
- Combined error with a directory blank: e.g. Michigan 7.8% stale blanks × 19% probe misses ≈ 1.5%.
- Before scaling to a new state: run it on that state, then spot-check 5–6 of the governments it
  moved to `confirmed_none` by hand (Wikipedia infobox + one search). The first Michigan run
  (2026-10-10) failed this: an HTTPS certificate failure comes back through the agent proxy as
  HTTP 503, not an exception, so eastontownship.org (live over plain HTTP) counted as a miss. Its
  147 absences were deleted (`DELETE FROM website_absences WHERE publisher = 'address_probe'`,
  then re-derive status) and the script fixed: both schemes are tried, and an error status from
  a typed host is "unknown" (blocks the absence). Error pages from bare-name commercial hosts
  (castleton.com, winsor.net — someone else's or for-sale domains) count as misses.
- The second Michigan run failed the spot-check too: antiochtownship.org names "Antioch
  Township" but neither "Michigan" nor "Wexford", only "MI 49663". Its 118 absences were deleted.
  A miss is now strictly a real page (≥ 200 characters of text) that does not name the
  government, or a page naming another state and not ours; a page naming it without a usable
  state or county, a near-empty page and a typed host's error page are all "unknown". A state
  counts when spelled out, in "ST 12345" or in "City, ST". DNS timeouts are retried once.
- Regression check after any change: `--run --states MI --dry-run --only
167038,167340,166871,167004,193499,167010,167005,128545` — Easton and Antioch must be proposed,
  none of the eight may be wrongly absent (Hazelton undecided is fine). A full `--dry-run` ends
  with 10 random would-be absences: check them by hand before the real run.
