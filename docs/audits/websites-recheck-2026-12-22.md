# Websites found: re-check on 2026-12-22 data, after the wrong-website cleanup

A fresh, larger seeded hand check of `status = found` websites, after the 2026-12-22 cleanup (152
websites withdrawn that day) and the stricter checker (PRs #99, #100, #101). Read-only: no website,
candidate or status was changed. Counts and ids only; the judged sheet stays out of git. Benchmark
file: [`directory-websites-found-recheck-2026-12-22.json`](../benchmarks/directory-websites-found-recheck-2026-12-22.json).

## Result

| Drawn | Judged | Correct |  Rate | Wilson 95% | Bar | Against the bar | Previous (seed 20261219) |
| ----: | -----: | ------: | ----: | ---------- | --: | --------------- | ------------------------ |
|   300 |    261 |     252 | 96.6% | 93.6–98.2  | 97% | below bar       | 96.6% (86/89), 90.6–98.8 |

- **Range for the close calls: 248 to 255 of 261 (95.0% to 97.7%).** See "Close calls" below. Seven
  rows could be argued either way, so this check does not settle which side of 97% the directory is
  on.
- **The cleanup does not show in this number.** It removed 152 of about 25,200 websites (0.6
  points), less than a sample of 261 can detect.
- **Not judged: 39.** 29 walled (27 answering 403, 2 answering 202), 8 with no answer after one
  retry, 1 answering 409 and 1 blank page. If every one were wrong: 252 of 300 (84.0%).
- If the unread sites are like the read ones, about 860 of the 25,047 listed websites are wrong or
  cannot be confirmed (interval about 460 to 1,610).

## Sample and method

- Frame: 25,047 active governments with a found website on 2026-12-22. Seed 20261222, the same key
  as the 2026-12-14 to 2026-12-19 checks.
- Left out: 9 rows of this draw that the 2026-12-14, 2026-12-15 or 2026-12-19 check had drawn. No row
  of the 2026-12-05 or 2026-12-18 check, and none listed by the cleanup, fell in the draw.
- **Not fully left out:** no id list was kept for the 2026-12-01 audit (300 rows), the cleanup's
  blind sample (150) or the roughly 4,600 pages it judged by rule. About five rows of the first two
  are expected here by chance.
- Each URL was fetched once with `check-harness.mjs fetch` (our user agent, robots.txt obeyed, at
  least 2 s per host); the 9 that gave no answer were asked once more and 1 answered. Walls were not
  worked around.
- Two AI readers on different models, blind to each other, judged 261 pages by the website-research
  rule. They agreed on 257. The county was added to each row, so that same-named places in one
  state could be told apart.
- The session that ran the check read again, from the whole stored page, 11 of the 12 rows a reader
  did not call right; the twelfth is the blank page. It changed two verdicts both readers shared as
  uncertain, because the readers' excerpt ended before the page did: the footer of 46702 gives the
  county, and that of 84687 the village's copyright line. An independent review caught the second.

## Misses (9)

| Cause                                                     | Count | Candidate ids        | Checker today (same page)             |
| --------------------------------------------------------- | ----: | -------------------- | ------------------------------------- |
| County page: profile, officers or tax papers only         |     3 | 48386, 98501, 100807 | accepts all 3                         |
| County directory entry that names the borough's own site  |     1 | 95976                | accepts                               |
| Township association's page: officers and meeting time    |     1 | 45913                | accepts                               |
| Dead page (404) on the state's portal                     |     1 | 92819                | not run; accepted while answering 503 |
| Residents' private community site                         |     1 | 80003                | accepts                               |
| City's old site, last notices 2021, now with casino links |     1 | 15358                | accepts                               |
| Page never shows who runs it (uncertain, counts against)  |     1 | 133084               | inconclusive                          |

None is another place's site: no same name in another state or county, and no town's site listed
for a township. Those were 38 of the 117 the cleanup listed; none turned up here.

## Close calls

| Candidate ids | Counted | Why it is close                                                                       |
| ------------- | ------- | ------------------------------------------------------------------------------------- |
| 10040         | right   | "Website coming soon", but it calls itself the town's official site, with its address |
| 41739, 27810  | right   | The government's own live sites, with injected spam links                             |
| 84687         | right   | Carries the village's copyright and officials, but was last updated in January 2021   |
| 15358         | wrong   | The city's own address, but stale and carrying gambling links                         |
| 95976         | wrong   | A county directory entry, but it links the borough's ordinances and zoning map        |
| 133084        | wrong   | Has the city's bill payment link, but the copyright is a power district's             |

Counting the first four wrong gives 248; counting the last three right gives 255.

## Repeated causes, and the rule that would catch each

No rule was written in this task. One cause repeats: **a page about the place on somebody else's
site (5 of 9; the dead state-portal page was a sixth).** Three checks would catch the five:

- Count only the page's own body as the government's business, not the host's menu. On 48386, 98501
  and 100807 words such as "Budget", "Agendas & Minutes" and "Forms" appear only in the county's own
  navigation.
- When a county page names the government's own website, as 95976 does, propose that address as a
  candidate instead.
- Treat a county's township association host like the state associations already refused (45913).

## Limits

- The readers are AI assistants, and so was the third. No person judged the rows.
- One page per site was read, so a site whose business sits on inner pages is judged by its menu.
- Readers saw an excerpt of long pages unless they opened the longer one, which can also stop before
  the footer.
- Unweighted by population.
