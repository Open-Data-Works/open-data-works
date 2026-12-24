---
name: website-research
description: Website researcher. ALWAYS invoke this skill when finding a government's official website by web research (AI candidates, source `ai`) or when running research agents over the research queue. Do not search ad hoc or write candidates with SQL — use this skill first so every proposal carries evidence and is recorded through `scripts/research.mjs`.
---

# Skill: Website research (AI candidates)

The automatic sources (Census, CISA .gov registry, Wikidata) are exhausted for the governments
still missing a website. Research finds the rest: a person-like look on the web for each
government, recorded as an `ai` candidate that goes through the same verification as every
other candidate.

## The flow

```
node projects/gap-map/scripts/research.mjs queue --limit 25 [--offset 0] > batch.json
   → research each government (protocol below) → results.json
node projects/gap-map/scripts/research.mjs propose results.json --session <session URL>
```

- `queue` lists active governments without a website, most populous first, with the
  candidate URLs already tried and their verdicts. It skips governments researched in the
  last 90 days, so a re-run does not repeat work.
- `propose` stores the results file raw in R2 (`sources/ai_research/<date>/…`, one
  `source_snapshots` row per request), inserts each URL as a `website_candidates` row with
  source `ai` and `source_ref` = `<session URL>#snapshot=<id>`, and logs one `flow_runs` row
  per government (flow `website_research`: `proposed`, `duplicate` or `none_found`).
- The cron verifies the new candidates within minutes, but only for governments without a
  website: a pending candidate of a government that already has one (a research proposal for
  the own domain of a site on a vendor origin) waits as an alternate. Check those by id: `propose`
  prints the new `candidate_ids`; pass them to `POST /admin/websites/verify {candidate_ids}`. A researched candidate whose page
  answers but cannot be confirmed automatically (blocked by a firewall, or worded so our
  rules cannot find the name) is accepted with reason `research_confirmed`. Rejected,
  dead and non-government pages are never accepted on research alone.

## The standard search (Desk rulings/directory-not-found v2, 2026-12-09; measured, not yet live)

The same five steps for every government, so each has a known cost and a clear stop
(`core/src/standard-search.ts`). Steps 1, 2, 3 and 5 are scripted; the model does only step 4.

```
node projects/gap-map/scripts/directory-dossier.mjs --standard --out DIR --limit 20 [--offset n]   # 8 governments at once (--concurrency); ~16 s each, was 72 s
```

1. **Registries**: earlier candidates (CISA .gov, Wikidata, state directories, leagues and township
   associations, census) re-fetched, the absences on record, and the Wikipedia infobox.
2. **Parent pages**: the county's verified site, its sitemap, its clerk/election hosts, pages naming
   the government. (Indiana's state platform is covered by `in-gov-townships.mjs` candidates.)
3. **Address probes**: every calibrated likely address is resolved; at most 12 that resolve are fetched.
4. **Web search (model)**: the four fixed queries in `DIR/step4.md`, each run once, the top 10
   results of each read. No other searches. Paced in waves (below).
5. **Hosting platforms**: fixed addresses on GovOffice, Google Sites, Weebly and WordPress.com, made
   from the two likeliest name labels (Wix, Squarespace and Webs were cut: none answered in the
   first 40 governments).

The script settles without a model only (a) a page verification's own homepage rules accept for this
government, naming its state, on an earlier candidate, the infobox site, a probe or a platform
(`DIR/settled.json` items; a site settled for two governments is neither's), and (b) a wall skip.
Never none, never not found. Everything else is in `DIR/step4.md`.

### Running step 4 (standard-search v2, runs 2a and 2b, 2026-12-10)

- **Pace to the search limit.** WebSearch allows about 200 searches per turn, shared by every agent
  in it (run 2b: six researchers at once ran out and left 44 governments half searched). Use
  `DIR/step4-waves.json`: each researcher gets one list (at most 13 governments), a wave is at most 3
  researchers (156 searches), and a wave starts only when the one before it has finished (run 2b ran
  waves of three back to back without hitting the limit again).
- **The rules at the top of `DIR/step4.md`** (`STEP_FOUR_RULES` in `standard-search.ts`) go into every
  researcher's brief, word for word:
  1. A listed or registry address that now serves spam, parking, a blog or other unrelated content,
     with no government content, is not its site and does not end the search (Desk
     `rulings/lapsed-domains`; the brief's `LAPSED:` lines). Run all four queries and look for where
     the government went (North Bend NE: registries list `northbendne.org`, now a blog; the city is on
     `northbendne.com`, shared with the chamber). If nothing else turns up it is not found, with the
     lapsed address in the note. Only a live government site with injected spam is left open as
     hacked (`rulings/hacked-official-sites`).
  2. A site on the government's own domain titled for one department or utility is its website when
     it carries the government's own business: code or ordinances, board or council meetings, or
     officials (Humboldt IL: `villageofhumboldt.com`, "Village of Humboldt Water Department", hosts
     the Village Code and the board's meetings). A department site with none of these is not.
  3. A government whose four searches did not all run (a failed or refused search, the limit) goes
     under `not_searched`, never `not_found`. A search that ran and found nothing still ran.

  A hacked official site (a live government site with injected spam) is left out of the results
  file altogether: list it in your report as left open (`rulings/hacked-official-sites`).

A step-4 researcher ends each government as one of:

- **website**: an `items` entry as below (the verifier still checks it). The site must answer: one
  that is dead (404, 5xx, no DNS) is not a website unless it meets the "unloadable" rule below; otherwise
  it is not found, with the dead address in the note (6 of 9 step-4 sites in the first measurement
  were never seen live);
- **none**: only when a source says the government has no website (a state association listing it
  without one, a county page saying so); quote it in the note;
- **not_found**: all five steps ran and found no official site. A page on a county or state site,
  a social page or a listing is noted but does not make a website (website-research rules below).
  A lapsed listed domain counts as no site (rule 1);
- **not_searched**: its searches were cut short. Stored raw with the file, no flow run: it stays in
  the queue for the next run. Re-run it in a later wave.

```json
"not_found": [{ "government_id": "654321", "searched_at": "2026-12-09T19:00:00Z",
  "version": "standard-search-v2", "queries": ["<the four queries as run>"],
  "steps": { "registries": { "checked": 2, "answered": 1, "naming": [], "walls": [], "gaps": [] },
             "parent_pages": { "checked": 1, "answered": 1, "naming": [], "walls": [], "gaps": [] },
             "address_probes": { "checked": 3, "answered": 0, "naming": [], "walls": [], "gaps": [] },
             "web_search": { "searches_run": 4, "results_read": 40, "noted": [] },
             "hosting_platforms": { "checked": 1, "answered": 0, "naming": [], "walls": [], "gaps": [] } },
  "note": "what was found and why it is not the site" }],
"not_searched": [{ "government_id": "654322", "note": "search limit after 2 of 4 queries" }]
```

`steps` copies the script's per-step record from `DIR/standard.json` verbatim (the api refuses an empty `{}` for a scripted step: each needs `checked`, `answered`, `naming`, `walls`, `gaps`, and `checked` 0 needs a reason in `gaps`; its `registries.lapsed` lists
lapsed listed addresses) and adds `web_search`: `searches_run` (the searches that ran, an empty
results page included; a failed or refused search does not count; the api refuses a not found with
fewer than 4, or with `cut_short: true`), results read, anything noted. A not-found file written
before v2 (no `searches_run`) is refused: those were all recorded on 2026-12-10. `propose` stores the file raw (R2 + `source_snapshots`)
and logs one `website_research` flow run `not_found` per government; it adds no absence and never
touches `government_websites`, and the government leaves the queue for 365 days. Counting not found
as _answered_ in the headline (ruling section 4) is a separate change.

## The confirming pass (scripted pre-check, 2026-12-15)

A government whose standard search ended `not_found` and whose directory also lists it without a
website needs one more voice (`research`) to become `confirmed_none`. A model used to supply it
for every one (2026-12-14: 429 governments, about $127). Maintenance runs under
rulings/odw-maintenance-cap-10pct, so a script sorts the queue first
(`core/src/confirm-precheck.ts`, replay in `docs/benchmarks/confirm-precheck-replay.md`):

```
node projects/gap-map/scripts/confirm-precheck.mjs --out DIR --limit 100 [--offset n]
   → DIR/needs-model.json, DIR/audit-sample.json, DIR/precheck-none.pending.json
   (a stronger model searches the audit sample blind; write {"sample": [ids], "sites_found": n})
node projects/gap-map/scripts/confirm-precheck.mjs release --out DIR --audit-result RESULT.json
node projects/gap-map/scripts/research.mjs propose DIR/precheck-none.json --session <session URL>
```

- **Stored checks** (the api's `GET /admin/websites/confirm-queue`): active, `none_found`, a v2+
  `not_found` with four queries and no red-flag word in its note (lapsed, parked, wall, blocked,
  robots, 403/503, hacked, dissolved or merged, near miss, unloadable, two-query tier, chamber or
  department site), a directory or probe voice, no pending, inconclusive, accepted or unreachable
  candidate, and no earlier none or not_found withdrawn or reopened (someone doubted it: a model
  looks again, a script never re-records it).
- **Fresh checks**: the script re-runs the standard search's steps 1, 2, 3 and 5 now (robots,
  polite fetch, walls recorded, never worked around), stamped with when its fetches ran. Any page
  naming the government, wall, gap, lapsed listing or website lead sends it to a model.
  A guessed platform address that does not exist (WordPress.com's typo redirect, GovOffice's 404
  page) is `absent`: no evidence, no reason. A guessed Google Sites address that asks for sign-in is
  a gap (missing and private look the same), and so is a platform page that answered unread. As
  measured on 2026-12-22 the fresh stage passes no township or town
  (`docs/benchmarks/confirm-precheck-replay.md`): do not run it expecting scripted nones.
- **Clearly none** is recorded as a `research` none with source `script_precheck`; the note is
  generated from the record of what was checked and says no model ran. `POST /admin/websites/
research` re-runs the stored checks against D1, refuses a record whose stored claims D1 does not
  back, and re-applies the fresh rules to the record (409 for the whole request when any
  government fails). It cannot see the fetches themselves: the fresh half is the script's own
  result, stored raw with the snapshot. It never writes `government_websites`.
- **Needs a model**: `DIR/needs-model.json` (ids and reasons). Only these get a confirming
  researcher, run as before (stronger model, from scratch, with the county's other hosts).
- **Blind check before anything is recorded**: a seeded 10% (at least 10) of the clearly-none are
  held out (`DIR/audit-sample.json`) and go to a stronger model with no access to the scripted
  answer; its confirmations are recorded the ordinary way. `release` writes the proposable file
  only for that run's own sample and fewer than two sites found; two or more fails the batch
  (record none of it, fix the rules before the next run).
- A scripted none that turns out wrong is withdrawn like any research none
  (`/admin/websites/research-absences/withdraw`); that government then goes to a model, never back
  through the script.

## The pre-pass: a dossier per government (trial, principal's ruling 2026-12-09)

Before researchers start, a script gathers what needs no model, so the model searches and judges
instead of fetching. **On trial until the replay and one live round pass**
(`docs/benchmarks/directory-dossier-replay.md`); until then rounds run as before.

```
node projects/gap-map/scripts/directory-dossier.mjs --out DIR --limit 45 --offset <n> \
    [--skips <earlier results files with skipped notes>]
node projects/gap-map/scripts/directory-dossier.mjs --out DIR --ids <list|file> --before <round start>  # a replay
```

- Per government it fetches, once each through check-fetch's etiquette (`scripts/lib/polite-fetch.mjs`:
  robots.txt first, our User-Agent, 2 s per host, walls recorded; a host that refuses once is not
  asked again for a day, `host_stopped`): every earlier candidate (census,
  CISA, Wikidata, directories, guesses, research), the Wikipedia article and its infobox website,
  the first 6 likely addresses, the county's verified site, its sitemap, up to 3 clerk/election
  hosts it links, and up to 5 county pages whose link or address names the government. It lists the
  absences already recorded and earlier skip notes.
- `DIR/dossiers.md` is what a researcher reads: each fetch with its outcome, page title, whether the
  page names the government and the state, and the newest dated agenda/minutes (STALE past 3
  years). **NOT CHECKED** lists what it did not look at (web search, JavaScript menus, a county
  without a verified site, a sitemap index): a gap, never evidence of no website.
- `DIR/auto-skips.json` holds the only decision made without a model (`autoHandle`,
  `core/src/directory-dossier.ts`): skip a government when an earlier candidate from a source that
  names its site (not a guess, not rejected) answers 403/406 or is blocked by robots.txt on that same
  host, and nothing else fetched names it (ruling: walls stay skipped). A wall on the Wikipedia
  infobox site never skips (the guessed article can be a same-named place's). It never writes `none`
  and never proposes a site; the api ignores `skipped`, so the file is a record, not a write.
- The researcher still runs 1-3 searches per government; **no `none` without a search**, whatever
  the dossier says. The blind checker does its own search, not just a re-read of the dossier.

## Towns shown on another government's page that names their own site

`node projects/gap-map/scripts/own-website-scan.mjs --out DIR/leads.json` lists every town whose
published website is a page on another government's site while that page links the town's own
website (13 on 2026-12-24). It only reads the stored copies. Run it after a round of county pages or
website checks; `--rows` takes a saved release export, otherwise it is a full pass over the
database. A lead is not a finding: a county can still link a lapsed domain (Lanesboro PA's now lands
on a gambling blog). Look at what our check of that address said first, never ask again a site that
refused us, and propose an address not yet tried through `load-directory.mjs <st>_county_listings`.

## Research protocol (one government)

1. Read what was already tried (`candidates`): a URL that was `inconclusive` because it was
   blocked is usually the right site; a dead one (`unreachable`) usually moved.
2. Search the web: `"<name>" <state> official website` (for a county, also
   `"<X> County" <state> government`). Prefer the government's own homepage.
3. Confirm with **at least one independent source** that names this URL as this
   government's site: the state's association of counties/municipal league directory, the
   state government's local-government list, the county's page linking its cities and
   towns, Wikipedia's infobox, or a search result whose title shows the government's name.
   The site itself saying "City of X" counts as one source, not as independent.
4. Report the homepage URL exactly as it is served (`https://`, `www.` as the site uses it).
   Not a department (police, library, utility, tourism, elections), except a site on the
   government's own domain that carries its own business (step-4 rule 2 below), not a social media page,
   not a vendor-hosted page for a single service. A page devoted to this one government on its
   county's or state's official site (montcalm.us/394/Ferris-Township, in.gov/townships/…) does
   count as its website when it has no site of its own. A contact card does not: a county
   directory entry with only the office's address, phone and officer name
   (portercountyin.gov/Directory.aspx?did=90) carries none of the civic essentials, so a
   government whose only web presence is such a card has no website (decided 2026-10-14).
   Judge the page's own content, footer read but not counted: the host's menu, banner, footer and
   tax or assessment files are the host's business. If the page links the government's own website,
   propose that address, not the page (the verifier does the same: `hosted_page_names_own_site`).
   A page shared by several governments is not any one of them's website (decided 2026-10-15): a
   county page with a section per township (officers, meeting place, fire district), such as
   Shawnee County KS's snco.gov townships page, Stafford KS, Blackford IN's
   blackfordcounty.com/196/Blackford-Townships (full content for one township, one line for the
   others), Wayne OH's wayneohio.org/townships or Preble OH's prebco.org/221, is the same as a
   contact card. A page devoted to ONE township on another government's site does count, and so does
   a trustee-office page that the township's own fire department hosts when it carries the
   trustee's content (Brown Township IN: btfd.com/brown-twp-trustees-office/).
   A county has more than one official host. Before concluding a township has none, check the
   county's OTHER hosts for per-township pages: the clerk's, election, treasurer, appraiser or
   GIS site, linked from the county's main site (Harvey County, KS hosts a page for each of its 15
   townships at hvcoksvote.gov/<name>-township: officers, annual reports, budgets; two of them were
   wrongly recorded as `none` after only the main county site was read). Search
   `"township" "annual report"` or `"township" budget` with `site:<county host>`, and try patterns
   such as `<county>vote.gov`, `<county>clerk.*`. A page devoted to the township on a city's or
   county's site counts when it carries its own content; an officer list alone does not (decided
   2026-10-15). Evidence for a county-hosted page is the county's own page that links or hosts
   its documents.
   **A first pass may only propose sites or skip; it never records a `none` that would confirm.** A
   research `none` plus a blank elsewhere makes a government `confirmed_none`, so every `none` goes
   through the stronger pass first: a stronger model re-researches it from scratch (county's other
   hosts, 3+ searches, domain variants, the state's township platform) and the `none` note carries
   that evidence. Evidence: Kansas and Indiana first-pass nones missed 2 of 12 and 2 of 12 (a county
   clerk/election site hosting a page per township; a trustee's own site named after the town).
   Indiana townships may also have a page on the state's platform
   (`www.in.gov/townships/<name><county number>/`): `scripts/in-gov-townships.mjs` probes every
   Indiana township for one.
5. If you searched and there is no official website (common for small townships; Vermont
   counties have no county government), report it under `none` with a short note: that
   government leaves the queue for 90 days, and the `none` is recorded as an absence from
   publisher `research` (`core/src/website-absence.ts`). With a second publisher saying the same
   (a directory listing it without a website), the government becomes `confirmed_none`:
   resolved, counted in the milestones. If you could not research it properly (search budget
   gone, unsure), put it under `skipped`: the api ignores that list, so it stays in the queue.
   A wrong URL is worse than none, and an unsearched `none` hides a government.
   **A `none` found to be wrong** (a later check finds the site, a spot-check disagrees) is
   withdrawn, never deleted by SQL: `POST /admin/websites/research-absences/withdraw
{government_ids, reason: "<slug>", by: "<session link or name>"}`. The absence is kept as
   history (publisher `withdrawn_research:<id>`, who and why in its note and a
   `website_absence_withdraw` flow run), stops counting, the status is re-derived (a
   `confirmed_none` it supported drops back) and the government is back in the research queue at
   once, so the next wave looks again. It never writes a website.
   **A `not_found` found to be wrong** (it holds the government out of the queue for a year, and
   there is no absence to withdraw): `node projects/gap-map/scripts/reopen.mjs <id>... --reason
   <slug> --evidence "<url and what it shows>" --by <session link or name>`
   (`POST /admin/websites/research-not-found/reopen`). One logged `website_absence_withdraw` flow
   run (kind `not_found_reopened`) puts it back in the queue; the not_found run stays. Governments
   with a website, no standing not_found, or already reopened are skipped. Then research it as
   usual: the site is proposed and verified, never written directly.

6. If the government no longer exists — dissolved, merged into a neighbour, or incorporated as
   a city (Baldwin Township, MN became the City of Baldwin in 2024) — do not propose its
   successor's site and do not report `none`: put it under `skipped` with a note starting
   `dissolved:` naming the successor, the effective date and a source URL (a state record or
   news report). The operator records it with `scripts/dissolve.mjs` (migration 0004), which
   sets it inactive.

   **Before a batch**, run `node projects/gap-map/scripts/dissolution-precheck.mjs --out <dir>`
   (admin key as for the other scripts): it reads the Census BAS boundary-change files (stored raw,
   `source_snapshots` source `bas_boundary_changes`), matches deleted entities (action X) to active
   governments and writes `dissolve-candidates.json` and `dissolve-review.json`. These are candidates,
   not facts: an X row can be a village that became the city we list. Skip a candidate in the queue
   only after an official record confirms it; the script records nothing (`core/src/dissolution-precheck.ts`).

Model choice (2026-10-13): Haiku researchers are good enough for waves — in a blind calibration
they found 6 of 6 known sites plus 6 the crawlers missed, and a stronger model confirmed 19 of
19 of their `none`s. Keep the per-wave spot-check by a stronger model.

Web searches are limited per turn and shared by all agents running in it (~200 in Oct 2026).
Check the Wikipedia infobox and fetch the likely site first; search only when those do not
settle it, at most ~3 searches per government, and run at most ~100 governments per turn.

Watch for: a same-named place in another state; a city vs. its county; a township vs. a
village of the same name; consolidated city-counties (Nashville-Davidson, Louisville-Jefferson,
Anchorage) whose one site serves both names.

## Results file

```json
{
  "items": [
    {
      "government_id": "123456",
      "url": "https://www.example.gov/",
      "evidence": [
        {
          "url": "https://www.state-municipal-league.org/members",
          "note": "lists example.gov for City of Example"
        }
      ],
      "note": "census URL dead; city moved to .gov in 2022"
    }
  ],
  "none": [{ "government_id": "654321", "note": "township has no website; county page only" }],
  "skipped": [{ "government_id": "777777", "note": "search budget ran out" }]
}
```

### A chamber, tourism, shared or department site (decided 2026-12-22)

Do not turn one down, or ask for its rejection, from its home page. Open its city, village, county,
government, council, minutes, ordinances, notices or budget links first. It is out only when no inner
page carries the government's own business (minutes, agendas, budgets, ordinances, notices, forms);
names and phone numbers alone are not business. When one inner page does, propose that page. Four
right sites were rejected from the home page alone: Sugar Mountain NC (`seesugar.com/village`),
Keosauqua IA (`keosauqua.com/council-and-boards`), Baxley GA (`baxley.org/government`) and
Burkesville KY (`cityofburkesville.org`).

### A site no path can load (decided 2026-10-14)

Some sites exist but answer none of our paths: a shared vendor host that times out or returns 503
to the Worker and to the container alike (in Oct 2026, 22 counties on one IP). Propose such a site
with an `unloadable` block on the item and the verifier accepts it on your evidence, as a website
"found on evidence only" (shown separately in `scripts/status.mjs`):

```json
{
  "government_id": "168561",
  "url": "https://www.alcorncounty.org/",
  "evidence": [
    {
      "url": "https://en.wikipedia.org/wiki/Alcorn_County,_Mississippi",
      "note": "infobox website"
    },
    {
      "url": "https://www.searchsystems.net/us/ms/county/alcorn",
      "note": "lists county offices on it"
    }
  ],
  "unloadable": { "indexed_pages": ["https://www.alcorncounty.org/chancery-clerk/"] }
}
```

The api refuses the item unless it has at least two evidence entries on **other** sites, each with a
note, and at least one `indexed_pages` URL on the site itself (a county-government page a search
engine shows). The verifier then accepts it only when the Worker's check ends in a timeout,
refused connection, TLS failure or Cloudflare 52x, the host's public DNS resolves today, and the
external checker (`scripts/verify-external.mjs`) also tried within 60 days and got no answer. A 404,
a parked or spam page, a redirect elsewhere or a host with no DNS record keep the ordinary rules.
Re-checked every 30 days by both paths; a page that loads is judged normally and the site is
withdrawn if it no longer qualifies. Not a department, chamber, tourism or economic-development site.

### An officer's site (decided 2026-10-14)

A county officer's site (clerk, auditor, judge-executive) counts as the county's website only when
it is the portal: it serves the whole county, listing county offices or agencies and their
meetings. A site for the officer's own office alone, or a bare contact card, does not.

A URL another source already lists (the common case for firewalled sites) is recorded on its
other spelling, trailing slash toggled, so the research keeps its own row and rule.

Every item needs `government_id`, `url` and at least one `evidence` entry; the api rejects
the request otherwise. At most 100 items + `none` per request.
