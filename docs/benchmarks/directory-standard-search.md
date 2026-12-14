# Directory standard search: first measurement (20 governments, no writes)

Desk `tasks/odw-directory-standard-search-build`, ruling `rulings/directory-not-found` v2. The
dossier replay (`directory-dossier-replay.md`) failed its cost gate because the model still did
its own searching. This build scripts steps 1, 2, 3 and 5 of the standard search
(`directory-dossier.mjs --standard`, `core/src/standard-search.ts`) and leaves the model only
step 4: the four fixed queries, the top 10 results each.

## Run (2026-12-09, reads only)

- Governments: the head of the live research queue (`--limit 20 --offset 0`).
- Script: `node projects/gap-map/scripts/directory-dossier.mjs --standard --out std20 --limit 20`.
  Coe Township MI (128444) was re-run alone after the short-name fix (below).
- Step 4: Sonnet researchers in batches of 5, 5, 4 and 4. The brief was `std20/step4.md`, with at
  most 2 pages opened per government to confirm a candidate. A fifth batch covered the 2
  governments the first script version had settled (see "Wrong settle"). No
  `research.mjs propose`, no D1 writes.
- No blind check: it is not part of this measurement, and the live gate keeps the 20-item blind
  check.

## Numbers

| Measure                          | Result                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| Script wall time                 | 28m41s for 20 (mean 86 s, range 12-133 s), plus 1m02s for the Coe re-run            |
| Script fetches                   | 470 (+20): 195 fetched, 122 404, 89 no answer, 40 robots, 15 403, 9 other           |
| Settled by script, no model call | **0 of 20** under the final rule (see below); none and not found are never scripted |
| Step-4 tokens (harness totals)   | 627,090 for 20: **31.4k per government**                                            |
| Tokens per researcher            | 133,929 (5) · 134,936 (5) · 126,421 (4) · 123,638 (4) · 108,166 (2)                 |
| Step-4 wall time                 | 40-68 s per batch, run in parallel                                                  |
| Searches                         | exactly 4 per government (80); pages opened 0-2 per government                      |

Outcomes (20): **website 9**, **none 0**, **not found 11**.

- Website (step 4): 100005, 100334, 101954, 129597, 127820, 225820, 166033, 176103, 128444.
- Not found: 190693, 187099, 186926, 177012, 205377, 174981, 161017, 162788, 131319, 161081, 177435.

## What the numbers say

- **Cost is not lower yet.** Round 37 cost ~840k tokens for 45 governments: 18.7k each, about 13k
  of it the researchers'. Here step 4 cost 31.4k per government. Most of a researcher's tokens are
  a fixed cost per agent. The five batches fit about 90k per agent plus about 9k per government.
  At 15 governments per researcher that would be about 15k per government. This is an **estimate
  from five points, not a measurement.**
- **The script settles nothing on this slice.** The head of the queue is mostly small places whose
  earlier candidates are dead or parked. Steps 1-3 and 5 still shape step 4: researchers opened
  0-2 pages per government instead of fetching on their own.
- **Six of the nine websites were never seen live.** 100005 answered 404, 100334 502 and 129597
  500; 127820 and 166033 had no DNS; 128444 did not answer. The verifier would mark them
  unreachable and they would come back to the queue.
  - Batches 1-4 ran before the step-4 brief said a dead site is not a website. It now says so
    (website-research skill), unless the site meets the "unloadable" rule.
  - Under that rule these six would likely be not found, giving 3 websites and 17 not found.
- **Hosting platforms (step 5) cost 14 fetches per government.** GovOffice and Google Sites answer
  for any name (38 pages each), so reading the page decides. None of these 20 was found on a
  platform.

## Wrong settle found by the review

The first script version let a probe page settle a website on the government's name plus its
state. It settled two:

- **Town of Auburn, Fond du Lac County, WI (177435):** it settled `townofauburn.net`. That page
  says "Town of Auburn, Chippewa County, Wisconsin", so it is another government's site.
- **Bald Knob, AR (161081):** it settled `baldknobar.com`. Step 4 judged that an unfilled template
  with no independent source.

A guessed address (probe, platform, the infobox of a guessed article title, a `guess` candidate)
now settles only if its page also names the government's county. An address a registry lists for
the government still needs only the name and the state. Under this rule neither page settles, and
step 4 found neither government's site.

## Fixes found by the run

- **Short names had no probes.** The calibrated address probe makes no host for a name under four
  letters. Coe Township (128444) got no probes and no platform addresses, although its census
  address was coetownship.com. `standardProbeHosts` now falls back to the name joined to its type
  word wherever the probe makes no host. `probe-addresses.mjs` is unchanged.

## Before a live run

1. Re-measure with the dead-site rule and 15 governments per researcher (the cost gate).
2. Run the 20-item blind check (ruling section 3).
3. Decide how script leads are recorded. `settled.json` is a list of leads, not a results file,
   because `propose` would record them as research (source `ai`).
4. Decide how not found shows in the headline. `government_websites.status` is unchanged; the
   record is the snapshot plus one `website_research` flow run with status `not_found`.

## Re-measure (chief, 2026-12-09): fresh 20, 15 per researcher, blind check of 20

Queue offset 20-39, no writes. Script with `--concurrency 10` (the fetcher keeps one request at a
time per host); step 4 run by Sonnet researchers in batches of 15 and 3. An Opus blind checker saw
names and places only.

| Measure            | Result                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------- |
| Script wall time   | 4m48s for 20 (464 fetches): about 24 min per 100 at concurrency 10 (linear estimate)         |
| Settled by script  | 2 of 20 (173145 Pickaway Twp OH, 132665 Milford Twp OH); 3 of 20 with the spelling fix below |
| Step-4 tokens      | 227,536 for the batch of 15 (**15.2k per government**); 117,185 for the batch of 3           |
| Blind check tokens | 163,426 for 20 (8.2k per government)                                                         |
| Outcomes (20)      | website 4 (173145, 132665 by script; 126961, 193769 by step 4), none 0, not found 16         |

**Blind check: 18 of 20 agree.**

- **205441 Panhandle TX: the checker was right; this was our miss.** The registries list
  `www.panhandletx.govoffice2.com`, which does not answer, while `panhandletx.govoffice2.com` serves
  the city's site. Fix: an earlier candidate that does not answer is now also tried on its other
  host spelling. Re-run live, the script settles Panhandle with no model call.
- **173145 Pickaway Twp OH: we were right.** The settled page is the township's own site: trustees'
  meetings and the township house address in Circleville. The checker missed it.
- **132665 Milford Twp OH:** both found a website, at different addresses. We have `milfordtwp.org`
  ("Milford Township | Knox County, Ohio"); the checker has a Google Sites page that also names Knox
  County. Which one is official is not hand-checked.

The ruling's gate passes: the checker found an official site for 1 of our 16 not founds (the batch
fails at 2).

**Projection for 8,177 governments.** If the script settles about 15% (3 of 20), step 4 costs about
15.2k per government at 15 per researcher, and the blind check about 1.6k per government (20 per
100), the total is about 14.5k per government, **about 119M tokens**. The round-37 method's 18.7k
per government would be about 153M. These are estimates from one batch of 15 and one blind check.
The script at concurrency 10 would take about 33 hours.

### Each step on these 40 governments

| Step                | Fetches   | Result                                                                                                                                                                         |
| ------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 Registries        | 79        | 0 accepted pages: the queue holds governments whose registry addresses already failed. Keep: it is cheap, gives evidence, and the spelling retry found Panhandle               |
| 2 Parent pages      | 76        | 1 government named (Milford); 0 settled alone. Keep                                                                                                                            |
| 3 Address probes    | 239       | The only step with yield: accepted pages for 6 governments, 2 settled under the county rule. Keep                                                                              |
| 5 Hosting platforms | 546 (58%) | 0 pages naming the government. GovOffice and Google Sites answer for any name. **Drop the scripted guesses**: Panhandle's GovOffice site came from a registry, not from step 5 |

### After the re-measure (chief, 2026-12-09)

- **Step 5 is kept, but cut to the builders that answered at all in the 40 governments.** Kept:
  GovOffice (80 of 80 answered), Google Sites (80 of 80), WordPress.com (6 of 80) and Weebly (3 of
  80). Cut: Wix, Squarespace and Webs, which answered none of 80 each (all 404 or no answer). Step 5
  goes from 14 to 8 fetches per government. None of the 40 governments was found on any builder.
- **Milford Twp OH (132665), hand-checked:** `milfordtwp.org` is the township's site. It is on its
  own domain, says "Knox County, Ohio", and its trustee meeting time (2nd and 4th Monday, 8 PM)
  matches Knox County's own Milford Township page (co.knox.oh.us/362). It also links the township
  Facebook page the directory lists. The checker's Google Sites page
  (sites.google.com/view/milford-township-knox-county) is a second site, probably older. Both
  found a website, so this one counts as agreement.

## Live run 1 (worker, 2026-12-10): first 100 of the queue, recorded

Desk `tasks/odw-directory-standard-search-run-1`. Queue offset 0-99 (the head still held the 40
measured governments: the measurements wrote nothing). Script `--standard --concurrency 10`; step 4
by six Sonnet researchers of 14-16 governments, three at a time; an Opus blind check of 20.

| Measure             | Result                                                                           |
| ------------------- | -------------------------------------------------------------------------------- |
| Wall time, 100      | **26 min** end to end: script 15m19s (1,736 fetches), step 4 ~5 min, check 4 min |
| Settled by script   | 6 of 100 (website leads, source `standard_search`)                               |
| Step-4 tokens       | 1,363,139 for 94: **14.5k per government** (212k-235k per researcher)            |
| Blind check tokens  | 179,000 for 20 (1.8k per government of the 100)                                  |
| Model tokens, total | 1.54M: **15.4k per government**                                                  |
| Outcomes (100)      | **website 13**, **none 0**, **not found 85**, skipped 2 (walls)                  |
| Blind check         | **19 of 20 agree: passes** (fails at 2)                                          |

- Websites proposed (13): script 205441, 173145, 132665, 171325, 126271, 171299; step 4 176103,
  126961, 205151, 169217, 170655, 184241; blind check 174156. Verifier on the day: 8 accepted,
  3 rejected `spam_content` (126961, 169217, 184241: the real sites carry injected casino links),
  1 unreachable (173145, 520), 1 inconclusive (132665, 429).
- Skipped, not recorded (walls under the standing ruling): 172722 (Wikipedia names
  rometwp-ohio.us, 403), 165616 (township page on the city's site, 403).
- Not found: 85 `website_research` flow runs, snapshots 338609, 338610, 338612, 338614.
- **The one disagreement, 174156 North Belle Vernon PA:** step 4 saw `northbellevernonboro.com` but
  no source named the URL, so it was held back as not found. The checker tied the site's address
  to the PA Office of Open Records and a local news report. It was proposed with that evidence
  (accepted, score 1) and never recorded as not found.
- Blind sample: the 10 least certain not founds plus 10 drawn at random (seed 20261210).
