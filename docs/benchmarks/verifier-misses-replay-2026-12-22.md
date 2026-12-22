# Verifier rules replay, 2026-12-22

Old rules against new ones on the same pages (fetched once on 2026-12-22, robots.txt first, 2 s per
host, our User-Agent; a page that failed with one address is fetched at the alternates the new rules
try). Covers this change together with the fetch (www twin, homepage sent with an error status) and
department-domain changes of the same day. The county, sibling and peer-site guards, which only
turn candidates down, did not run.

| Set                                                                     | Candidates | Accepted before → after | Newly accepted | Newly turned down |
| ----------------------------------------------------------------------- | ---------- | ----------------------- | -------------- | ----------------- |
| Seeded sample of accepted websites (check-sample seeds 20261222-24)     | 1,193      | 1,066 → 1,071           | 5              | 0                 |
| Every candidate not accepted of a government without a website          | 2,450      | 223 → 248               | 12 governments | 3                 |
| Rejected and inconclusive registered .gov of governments with a website | 626        | 171 → 175               | 4              | 0                 |

Every changed verdict was read. The new accepts are 21 sites: 19 are the government's own; the other
2 are police department pages behind domains the job turned down as `department_domain`, which it no longer
re-checks. The 3 newly turned down were wrong accepts, seen once titles past the first 300,000
characters are read: a chamber of commerce for its city, a city's site for the township of the same
name, a tourist page for a village. 40 of the 1,193 accepted sites have such a late title; none
changed verdict.
