# Confirmed-none hand check, rounds 12–18 (2026-12-07)

Question: when the directory records a government as having **no official website**
(`government_websites.status = 'confirmed_none'`), is that right? Rounds 12–18 raised
confirmed-none from about 1,900 to 4,136, and only a 30-row spot check (29/30, 2026-12-05) backed it.

## Result

| Measure               | Value                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| Frame                 | confirmed_none rows with a verdict dated 2026-12-05 or later: **1,540** (1,198 townships, 342 municipalities) |
| Sample                | 100, seeded draw (seed 20261207, ordered by `(id * 2654435761 + seed) mod 4294967291`)                        |
| Judged                | 100 (0 unclear)                                                                                               |
| Correct none          | **100 / 100 = 100%**                                                                                          |
| Wilson 95% interval   | **96.3 – 100%**                                                                                               |
| Has a qualifying site | 0                                                                                                             |

Sample mix: 81 townships, 19 municipalities (frame: 78% / 22%). States: IL, IN, OH, WI, MN, KS,
MO, PA, SD, NE, TN, OK, AL, NY, LA, VA, TX, MI, FL. Populations 482–1,305 (the frame covers
89–1,325: the rounds worked the smallest governments).

## Method

- Each government searched fresh on the web (2–3+ queries: name + county + state, "official
  website", trustee/clerk/minutes; domain-style queries for towns, villages, cities and boroughs;
  `site:in.gov/townships` for Indiana). Likely URLs were fetched with the project's honest
  fetcher (robots.txt respected, no blocks worked around).
- Rules from `.claude/skills/website-research/SKILL.md`: own site or a page devoted to this one
  government counts; social media, aggregators, contact cards, shared county township pages,
  department-only sites, same-named governments elsewhere and dead sites do not.
- Searches were run by research agents in four batches of 25; the lead checked every flag and
  re-checked two municipal rows independently.

## Notes

- One agent flagged a site; the lead's fetch showed it belongs to a same-named township in another
  state (footer and address), so the row holds. Same-name confusion was the main trap: 12 other
  same-named sites in other counties or states were found and correctly set aside.
- Three directory-listed town domains were dead (DNS error or a closed site-builder account); one
  lead was a parked sign-up page. Dead sites count as no website under the rules.
- The check is as strong as web search: a site that no search engine indexes would be missed.
- Combined with the 2026-12-05 spot check (29/30), confirmed-none stands at 129/130 = 99.2%
  (Wilson 95.8–99.9%).

No row-level list is committed (counts only).
