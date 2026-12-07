# Accuracy audit, 2026-12-01 (random sample, websites and civic essentials)

Read-only; no data changed. Copied into the repo on 2026-12-03 from the audit's working note so
that `docs/FUNDER_BRIEF.md` and the release checklist can cite it. Follow-up fixes for its
biggest failure pattern are in [`2026-12-wrong-government.md`](2026-12-wrong-government.md).

## Sample

- Seed 20261201 (mulberry32 Fisher-Yates) over the 24,895 governments that had a found website,
  sorted by id. Websites: the first 300 of that order.
- Essentials: per (government, category) cell, walking the same order over 354 governments; for
  each, one random current confirmed location on the government's own host or one of 43 known
  vendor hosts, until each category had 100.
- One live GET per item with the project's real user agent, robots.txt respected, at least 2 s per
  host. Walled vendor portals the project does not fetch were never fetched.

## Results

95% Wilson intervals. "Judged" leaves out pages the crawler could not read (bot wall,
robots.txt, no answer). Wrong, dead and uncertain all count against accuracy.

| Category           | Judged / n | Accuracy | 95% CI    | Wrong            | Dead | Bar (release checklist) |
| ------------------ | ---------: | -------: | --------- | ---------------- | ---: | ----------------------- |
| Websites           |  272 / 300 |    98.5% | 96.3–99.4 | 3 (+1 uncertain) |    0 | 97%: point passes       |
| Meetings           |   94 / 100 |    95.7% | 89.6–98.3 | 3                |    1 | 95%: point passes       |
| Budget & finance   |   99 / 100 |    90.9% | 83.6–95.1 | 8                |    1 | below                   |
| Ordinances & code  |   96 / 100 |    92.7% | 85.7–96.4 | 6                |    1 | below                   |
| Elections          |   96 / 100 |    95.8% | 89.8–98.4 | 2                |    2 | 95%: point passes       |
| Permits & licenses |   95 / 100 |    96.8% | 91.1–98.9 | 1                |    2 | 95%: point passes       |
| Public records     |   97 / 100 |    99.0% | 94.4–99.8 | 1                |    0 | 95%: passes             |
| Notices & news     |   96 / 100 |    96.9% | 91.2–98.9 | 2                |    1 | 95%: point passes       |

After the wrong-government fixes, budget is 90/97 = 92.8% and ordinances 89/93 = 95.7% on the
same sample (see the follow-up note).

## Limits

- 28 of the 300 websites (9%) were unreadable to the crawler (22 walls or robots.txt blocks, 6 no
  answer). If every one were wrong, website accuracy would be 90.7%.
- With n = 100 per category, no essentials category can prove ≥ 95% at the 95% level; about 400
  items per category are needed.
- Locations on another government's site (for example county election pages) and vendors outside
  the 43-host list were not sampled.
- The website and essentials samples share governments and errors cluster by government, so the
  intervals are somewhat optimistic. Counts are unweighted by population.

## Failure patterns found

1. A location belonging to a different government on a shared or confusable site (the largest
   source; fixed and guarded, see the follow-up note).
2. OpenGov and ClearGov portal links classed as budget (5 of the 8 budget errors).
3. Empty or placeholder pages confirmed ("Coming Soon").
4. Label matched but content off-topic.
5. Pages that ask the crawler to log in.
6. A few websites that are not the government's own (a scraped search page, a LAFCo profile).
7. Two locations on walled vendor portals the project's rules say not to record.
