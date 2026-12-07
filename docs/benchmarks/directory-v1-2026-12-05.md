# Website directory v1 benchmark: 2026-12-05

Release numbers for the website directory (goal `odw-v1-release`, stage `directory`): coverage
from the live `civic-directory` D1 and a hand check of a seeded random sample. Read-only: no
website, candidate or status was changed. Coverage regenerates with
`projects/gap-map/scripts/directory-benchmark.mjs`; definitions are in
`projects/gap-map/core/src/directory-benchmark.ts`. The sample and every verdict are in
[`directory-v1-2026-12-05.json`](directory-v1-2026-12-05.json).

| Number                                                            | Value                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------ |
| Active governments                                                | 38,632                                                 |
| **Websites found**                                                | **25,092 (65.0% of governments, 97.8% of population)** |
| Resolved (found + confirmed no website)                           | 27,824 (72.0%, 98.9% of population)                    |
| **Accuracy of found websites** (hand check, n = 100, 88 readable) | **98.9% (87 / 88), 95% Wilson 93.8–99.8**              |
| Accuracy if every unreadable site were wrong                      | 87.0% (87 / 100), 79.0–92.2                            |
| Stratum-weighted accuracy (by count / by population)              | 98.7% / 99.4% (point estimates)                        |
| "Confirmed no website" that holds on one search (n = 30)          | 96.7% (29 / 30), 83.3–99.4                             |

## Definitions

Same as the status report (`scripts/status.mjs`, `core/src/status.ts`). Ops queries 01–03 use
the same statuses and bands but also count the 104 dissolved governments.

- **Denominator:** active governments in the Census of Governments (38,736 listed; 104 recorded
  as dissolved or merged leave every denominator, user decision 2026-10-12).
- **Found:** `government_websites.status = 'found'`, whose candidate is `accepted` (all 25,092
  on the day; the export flags any that is not).
- **Confirmed none:** `confirmed_none`, at least two independent sources say there is no website
  (`core/src/website-absence.ts`).
- **Open:** `none_found` (one source says none, still being researched) plus `unresolved`.
- **Resolved** = found + confirmed none (`RESOLVED_STATUSES`), the milestone measure.
- **By population:** each government's Census population summed. Counties overlap the
  municipalities and townships inside them, so population shares are shares of summed
  government population, not of U.S. residents.

The script was checked against the status report on the same day: identical counts and
percentages by type and overall (a test runs both on one database).

## Coverage

Active governments: 38,632 (population 569,733,740); 104 dissolved governments left out of every denominator.

| Status         | Governments |     % |  Population | % pop |
| -------------- | ----------: | ----: | ----------: | ----: |
| unresolved     |         658 |  1.7% |     790,092 |  0.1% |
| found          |      25,092 | 65.0% | 557,003,550 | 97.8% |
| none_found     |      10,150 | 26.3% |   5,572,536 |  1.0% |
| confirmed_none |       2,732 |  7.1% |   6,367,562 |  1.1% |

### By government type

| Group     | Governments |  Found | Confirmed none |   Open | Resolved | Found % | Resolved % | Found % pop | Resolved % pop |
| --------- | ----------: | -----: | -------------: | -----: | -------: | ------: | ---------: | ----------: | -------------: |
| county    |       3,031 |  2,902 |              0 |    129 |    2,902 |   95.7% |      95.7% |       99.3% |          99.3% |
| municipal |      19,464 | 14,864 |            277 |  4,323 |   15,141 |   76.4% |      77.8% |       99.1% |          99.2% |
| township  |      16,137 |  7,326 |          2,455 |  6,356 |    9,781 |   45.4% |      60.6% |       85.8% |          95.9% |
| **all**   |      38,632 | 25,092 |          2,732 | 10,808 |   27,824 |   65.0% |      72.0% |       97.8% |          98.9% |

### By population band

| Group       | Governments | Found | Confirmed none |   Open | Resolved | Found % | Resolved % | Found % pop | Resolved % pop |
| ----------- | ----------: | ----: | -------------: | -----: | -------: | ------: | ---------: | ----------: | -------------: |
| 1: 100k+    |         928 |   927 |              0 |      1 |      927 |   99.9% |      99.9% |      100.0% |         100.0% |
| 2: 25k-100k |       2,648 | 2,601 |             10 |     37 |    2,611 |   98.2% |      98.6% |       98.4% |          98.7% |
| 3: 5k-25k   |       6,296 | 5,955 |            246 |     95 |    6,201 |   94.6% |      98.5% |       95.6% |          98.6% |
| 4: 1k-5k    |      11,039 | 8,882 |          1,564 |    593 |   10,446 |   80.5% |      94.6% |       83.1% |          96.3% |
| 5: <1k      |      17,721 | 6,727 |            912 | 10,082 |    7,639 |   38.0% |      43.1% |       54.1% |          60.5% |

### By state (weakest resolved share of population first)

| Group | Governments | Found | Confirmed none |  Open | Resolved | Found % | Resolved % | Found % pop | Resolved % pop |
| ----- | ----------: | ----: | -------------: | ----: | -------: | ------: | ---------: | ----------: | -------------: |
| VT    |         290 |   248 |              0 |    42 |      248 |   85.5% |      85.5% |       52.7% |          52.7% |
| SD    |       1,272 |   226 |              6 | 1,040 |      232 |   17.8% |      18.2% |       88.6% |          89.4% |
| AR    |         575 |   325 |             60 |   190 |      385 |   56.5% |      67.0% |       93.2% |          93.6% |
| ND    |       1,711 |   257 |             68 | 1,386 |      325 |   15.0% |      19.0% |       91.2% |          93.6% |
| OK    |         664 |   335 |              8 |   321 |      343 |   50.5% |      51.7% |       94.5% |          94.7% |
| KS    |       1,948 |   549 |            166 | 1,233 |      715 |   28.2% |      36.7% |       87.8% |          94.8% |
| LA    |         364 |   252 |              6 |   106 |      258 |   69.2% |      70.9% |       94.6% |          94.8% |
| MS    |         380 |   249 |              7 |   124 |      256 |   65.5% |      67.4% |       95.6% |          95.9% |
| AK    |         164 |    84 |              0 |    80 |       84 |   51.2% |      51.2% |       96.0% |          96.0% |
| KY    |         533 |   426 |              3 |   104 |      429 |   79.9% |      80.5% |       96.1% |          96.1% |
| ME    |         500 |   412 |              2 |    86 |      414 |   82.4% |      82.8% |       96.2% |          96.3% |
| MO    |       1,332 |   633 |             38 |   661 |      671 |   47.5% |      50.4% |       95.0% |          96.3% |
| NE    |         954 |   393 |             21 |   540 |      414 |   41.2% |      43.4% |       95.4% |          96.6% |
| MN    |       2,716 | 1,249 |             96 | 1,371 |    1,345 |   46.0% |      49.5% |       96.2% |          97.0% |
| IN    |       1,658 |   715 |            498 |   445 |    1,213 |   43.1% |      73.2% |       85.1% |          97.4% |
| WV    |         285 |   244 |              1 |    40 |      245 |   85.6% |      86.0% |       97.5% |          97.6% |
| IL    |       2,821 | 1,240 |            902 |   679 |    2,142 |   44.0% |      75.9% |       92.8% |          98.2% |
| MT    |         181 |   140 |              1 |    40 |      141 |   77.3% |      77.9% |       98.3% |          98.4% |
| OH    |       2,322 | 1,432 |            386 |   504 |    1,818 |   61.7% |      78.3% |       93.8% |          98.4% |
| WI    |       1,920 | 1,659 |              6 |   255 |    1,665 |   86.4% |      86.7% |       98.6% |          98.7% |
| WY    |         122 |    96 |              0 |    26 |       96 |   78.7% |      78.7% |       98.7% |          98.7% |
| IA    |       1,039 |   727 |              0 |   312 |      727 |   70.0% |      70.0% |       98.9% |          98.9% |
| PA    |       2,624 | 2,022 |            323 |   279 |    2,345 |   77.1% |      89.4% |       97.4% |          99.0% |
| AL    |         529 |   418 |              4 |   107 |      422 |   79.0% |      79.8% |       99.1% |          99.2% |
| ID    |         242 |   196 |              1 |    45 |      197 |   81.0% |      81.4% |       99.2% |          99.3% |
| OR    |         276 |   244 |              1 |    31 |      245 |   88.4% |      88.8% |       99.4% |          99.4% |
| UT    |         283 |   251 |              0 |    32 |      251 |   88.7% |      88.7% |       99.4% |          99.4% |
| MI    |       1,856 | 1,714 |             50 |    92 |    1,764 |   92.3% |      95.0% |       99.3% |          99.6% |
| NM    |         138 |   109 |              0 |    29 |      109 |   79.0% |      79.0% |       99.6% |          99.6% |
| GA    |         689 |   582 |              4 |   103 |      586 |   84.5% |      85.1% |       99.7% |          99.7% |
| NY    |       1,581 | 1,500 |              8 |    73 |    1,508 |   94.9% |      95.4% |       99.6% |          99.7% |
| TN    |         437 |   370 |             16 |    51 |      386 |   84.7% |      88.3% |       99.6% |          99.7% |
| TX    |       1,477 | 1,295 |             49 |   133 |    1,344 |   87.7% |      91.0% |       99.7% |          99.7% |
| CO    |         332 |   306 |              0 |    26 |      306 |   92.2% |      92.2% |       99.8% |          99.8% |
| NH    |         244 |   239 |              0 |     5 |      239 |   98.0% |      98.0% |       99.8% |          99.8% |
| SC    |         317 |   267 |              0 |    50 |      267 |   84.2% |      84.2% |       99.8% |          99.8% |
| VA    |         322 |   295 |              1 |    26 |      296 |   91.6% |      91.9% |       99.8% |          99.8% |
| CA    |         539 |   531 |              0 |     8 |      531 |   98.5% |      98.5% |       99.9% |          99.9% |
| FL    |         478 |   458 |              0 |    20 |      458 |   95.8% |      95.8% |       99.9% |          99.9% |
| NC    |         652 |   587 |              0 |    65 |      587 |   90.0% |      90.0% |       99.9% |          99.9% |
| WA    |         320 |   288 |              0 |    32 |      288 |   90.0% |      90.0% |       99.9% |          99.9% |
| AZ    |         106 |   106 |              0 |     0 |      106 |  100.0% |     100.0% |      100.0% |         100.0% |
| CT    |         179 |   179 |              0 |     0 |      179 |  100.0% |     100.0% |      100.0% |         100.0% |
| DC    |           1 |     1 |              0 |     0 |        1 |  100.0% |     100.0% |      100.0% |         100.0% |
| DE    |          60 |    60 |              0 |     0 |       60 |  100.0% |     100.0% |      100.0% |         100.0% |
| HI    |           4 |     4 |              0 |     0 |        4 |  100.0% |     100.0% |      100.0% |         100.0% |
| MA    |         356 |   355 |              0 |     1 |      355 |   99.7% |      99.7% |      100.0% |         100.0% |
| MD    |         180 |   167 |              0 |    13 |      167 |   92.8% |      92.8% |      100.0% |         100.0% |
| NJ    |         585 |   583 |              0 |     2 |      583 |   99.7% |      99.7% |      100.0% |         100.0% |
| NV    |          35 |    35 |              0 |     0 |       35 |  100.0% |     100.0% |      100.0% |         100.0% |
| RI    |          39 |    39 |              0 |     0 |       39 |  100.0% |     100.0% |      100.0% |         100.0% |

Vermont's low population share comes from its 14 county governments, all still open
(`none_found`): Vermont counties have almost no county government, so this is a definitional
question for the directory, not a research gap. 129 counties nationally are open.

## Accuracy: 100 found websites

**Sample.** Seed `20261205`, mulberry32 Fisher-Yates over the 25,092 active governments with a
found website, sorted by id. Strata are government type x population band (the ops 03 bands),
proportional allocation with a floor of one per stratum, so the sample is close to
self-weighting by count. Rerun: `directory-benchmark.mjs --seed 20261205` on the same export.

**Check.** One GET of each URL with `scripts/check-fetch.mjs`: the project's real user agent,
robots.txt read and obeyed first, at least 2 s per host, walls recorded and never worked around.
Each readable home page was judged by the reviewer from a summary of the fetched page (its title, opening
text and every mention of the government's name) on one question: is this the official site of this exact
government (right name, type, county and state)? A page devoted to the government on another
government's site (a county page for a small city) counts, as in the project's verification
rules. Wrong, dead or uncertain all count against.

| Stratum                | Eligible | Drawn | Judged | Pass | Fail | Unreadable |
| ---------------------- | -------: | ----: | -----: | ---: | ---: | ---------: |
| county, 1: 100k+       |      557 |     3 |      3 |    3 |    0 |          0 |
| county, 2: 25k-100k    |      954 |     4 |      4 |    4 |    0 |          0 |
| county, 3: 5k-25k      |    1,118 |     5 |      5 |    5 |    0 |          0 |
| county, 4: 1k-5k       |      244 |     2 |      2 |    2 |    0 |          0 |
| county, 5: <1k         |       29 |     1 |      1 |    1 |    0 |          0 |
| municipal, 1: 100k+    |      328 |     2 |      2 |    2 |    0 |          0 |
| municipal, 2: 25k-100k |    1,226 |     5 |      5 |    5 |    0 |          0 |
| municipal, 3: 5k-25k   |    3,233 |    12 |     11 |   11 |    0 |          1 |
| municipal, 4: 1k-5k    |    5,124 |    18 |     14 |   14 |    0 |          4 |
| municipal, 5: <1k      |    4,953 |    18 |     15 |   15 |    0 |          3 |
| township, 1: 100k+     |       42 |     1 |      1 |    1 |    0 |          0 |
| township, 2: 25k-100k  |      421 |     2 |      2 |    2 |    0 |          0 |
| township, 3: 5k-25k    |    1,604 |     7 |      5 |    4 |    1 |          2 |
| township, 4: 1k-5k     |    3,514 |    13 |     12 |   12 |    0 |          1 |
| township, 5: <1k       |    1,745 |     7 |      6 |    6 |    0 |          1 |
| **all**                |   25,092 |   100 |     88 |   87 |    1 |         12 |

**The one failure.** Township of Fairmount, Leavenworth Co, KS (candidate 4363, source
`census`): `https://www.fairmountfd.org/` is the township fire department's site. The township
board has its own site, linked from it:
`https://sites.google.com/fairmountfd.org/fairmounttownshipks/home` (board, minutes, finances).

**Passes worth a note:**

- Village Of Bellerive (MO): Site of the City of Bellerive Acres, the current name of the Census 'Village of Bellerive' (St Louis Co).
- City Of Golva (ND): Page devoted to Golva (contact, form of government) on the neighbouring City of Beach's site; counts under the devoted-page rule.
- City Of Wheaton (MO): City of Wheaton's own site on a municipal hosting platform (citygovt.org): news, court documents, bill pay.
- City Of Lane (KS): Franklin County's page devoted to the City of Lane; counts under the devoted-page rule.
- Township Of Cornell (MI): Delta County's page devoted to Cornell Township; counts under the devoted-page rule.

**Unreadable (12): not judged.** Eight sites returned a 403 bot wall, one a 202 wall, two did
not answer and one sets a robots.txt crawl delay above the crawler's limit. Every one is on a
domain naming the government, but none was read, so none counts as a pass.

| Government id | Government                                    | URL                                                   | Outcome            |
| ------------- | --------------------------------------------- | ----------------------------------------------------- | ------------------ |
| 172602        | Village Of Kingston (Ross Co, OH)             | https://villageofkingstonohio.gov/                    | wall_403           |
| 177217        | Village Of Sturtevant (Racine Co, WI)         | https://sturtevant-wi.gov/                            | wall_403           |
| 193573        | Township Of Money Creek (Houston Co, MN)      | https://moneycreektwpmn.com/                          | no_answer          |
| 161900        | City Of Hartwell (Hart Co, GA)                | https://www.hartwellga.gov/                           | wall_403           |
| 122921        | City Of Hazen (Prairie Co, AR)                | https://cityofhazenar.gov/                            | wall_403           |
| 174131        | Borough Of Donora (Washington Co, PA)         | http://donoraboro.org/                                | wall_403           |
| 162616        | Village Of Galatia (Saline Co, IL)            | https://villageofgalatia.com/                         | no_answer          |
| 102760        | Village Of Arrowsmith (Mclean Co, IL)         | https://arrowsmithil.gov/                             | wall_403           |
| 164901        | City Of Wallace (Wallace Co, KS)              | https://www.wallacecounty.net/government/localgov.php | wall_403           |
| 135953        | Town Of Wolcott (Lamoille Co, VT)             | http://www.wolcottvt.org/                             | wall_202           |
| 133807        | Township Of West Hempfield (Lancaster Co, PA) | https://www.westhempfield.org/                        | wall_403           |
| 193754        | Township Of Greenwich (Warren Co, NJ)         | https://www.greenwichtownship.org/                    | robots_crawl_delay |

## Confirmed no website: 30 governments

Seed `20261206` (the accuracy seed + 1), a simple random sample of the 2,732 active governments
with `confirmed_none`. One honest web search each (a second only when the first was ambiguous),
judged on whether a site run by this exact government exists. Directory and data-aggregator
listings do not count; a page devoted to the government on its county's site would.

- **Holds: 29 of 30.** Most results were Wikipedia, statistical aggregators and state audit
  reports; several same-name townships in other counties or states have sites (Liberty,
  Franklin and Dover townships in Ohio, Ogden Township in Michigan), which were checked and set
  aside.
- **Counted as not holding (borderline): Township of Hampton, Rock Island Co, IL** (pop 21,557).
  The county's Township Assessors page links the township assessor's office site,
  `http://www.hamptontownshipassessor.com/` (assessment only; no board, supervisor or
  meetings). Whether an assessor-only site is the township's website is a policy question.

## Proposed for the chief (nothing was changed)

| Action | Government                         | Candidate                | Reason                                                                                                     |
| ------ | ---------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Reject | Township of Fairmount, KS (190270) | 4363                     | Fire department's site, not the township's. Suggested replacement candidate: the township board site above |
| Review | Township of Hampton, IL (225536)   | (none, `confirmed_none`) | Assessor-office site exists; decide whether it counts, and if so add it as a candidate                     |

## Limits

- 12 of 100 sampled sites (12%) were unreadable to a polite crawler. The headline rate is over
  the 88 that were read; the worst case is shown above. The 2026-12-01 audit saw 9% unreadable.
- The 88 judged sites give a lower bound of 93.8% at the 95% level, not ≥ 97% (the release-checklist bar is met
  on the point estimate only). About 400 checks would narrow it to ±1.5 points.
- Judgments are one reviewer's reading of the home page, not a second source. Only the home page
  was read. Each pass records the page title and the government features it rests on; a
  same-name government in another county of the same state would pass only if the page did not
  name its county (most do not), so that error is not fully excluded.
- The confirmed-none check is one search per government, so it can miss a site that search
  engines do not index.
- Strata with one to three draws (large counties, cities and townships) say little alone; the
  stratum-weighted rates are point estimates without intervals.

## Regenerate

```
pnpm turbo build --filter=@gap-map/core
node projects/gap-map/scripts/directory-benchmark.mjs --out export/directory-benchmark --seed 20261205
```

`coverage.md` holds the coverage tables above; `sample-accepted.json` and `sample-none.json`
hold the samples (the same rows only on the same export, as statuses change daily). `rows.json`
caches the export for `--rows`. The hand-check verdicts are not regenerated: they are in the
JSON file next to this report.
