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
   Not a department (police, library, utility, tourism, elections), not a social media page,
   not a vendor-hosted page for a single service. A page devoted to this one government on its
   county's or state's official site (montcalm.us/394/Ferris-Township, in.gov/townships/…) does
   count as its website when it has no site of its own. A contact card does not: a county
   directory entry with only the office's address, phone and officer name
   (portercountyin.gov/Directory.aspx?did=90) carries none of the civic essentials, so a
   government whose only web presence is such a card has no website (decided 2026-10-14).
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
