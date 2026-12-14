# Accuracy re-check, 2026-12-14

A fresh seeded hand check of every published band on the data as it stands on 2026-12-14
(25,520 found, 5,125 confirmed none, 7,465 none found, 626 unresolved; 316k meetings; 589k live
agenda items). Seed 20261214; earlier checks used seeds 20261201 to 20261207, so the draws differ,
and ids already in an earlier `checks.csv` were skipped where one exists. Read-only: no data
changed. Counts only here. The numbers feed `release/v1/TRUST.md` through
`docs/benchmarks/*-recheck-2026-12-14.json`.

Gate: 95% (97% for websites) and at least 60 judged. "Meets gate" means the Wilson 95% lower
bound is at or above the bar. Unjudged rows (walls, robots, no answer) are left out and counted
separately. Wrong, dead and uncertain count against accuracy.

## Results

| Band                                                                        | Drawn | Judged | Correct |   Rate | Wilson 95% | Against the bar | Previous check                 |
| --------------------------------------------------------------------------- | ----: | -----: | ------: | -----: | ---------- | --------------- | ------------------------------ |
| Agenda items, CivicClerk                                                    |    60 |     60 |      59 |  98.3% | 91.1–99.7  | point passes    | 96.0% (96/100, 12-05)          |
| Agenda items, Escribe                                                       |    40 |     40 |      39 |  97.5% | 87.1–99.6  | judged < 60     | 100% (100/100, 12-05)          |
| Agenda items, Legistar                                                      |    60 |     60 |      52 |  86.7% | 75.8–93.1  | below bar       | 97.0% (96/99, 12-05)           |
| No website (website_status confirmed_none)                                  |   100 |    100 |     100 | 100.0% | 96.3–100.0 | point passes    | 99.2% (129/130, 12-07)         |
| Civic essential: Budget & finance (odw-governments budget_finance_url)      |    90 |     83 |      64 |  77.1% | 67.0–84.8  | below bar       | 90.9% (90/99, 12-01)           |
| Civic essential: Elections (odw-governments elections_url)                  |    90 |     89 |      76 |  85.4% | 76.6–91.3  | below bar       | 95.8% (92/96)                  |
| Civic essential: Meetings (odw-governments meetings_url)                    |    90 |     78 |      65 |  83.3% | 73.5–90.0  | below bar       | 95.7% (90/94)                  |
| Civic essential: Notices & news (odw-governments notices_news_url)          |    90 |     87 |      61 |  70.1% | 59.8–78.7  | below bar       | 96.9% (93/96)                  |
| Civic essential: Ordinances & code (odw-governments ordinances_code_url)    |    90 |     55 |      46 |  83.6% | 71.7–91.1  | judged < 60     | 92.7% (89/96)                  |
| Civic essential: Permits & licenses (odw-governments permits_licensing_url) |    90 |     83 |      58 |  69.9% | 59.3–78.7  | below bar       | 96.8% (92/95)                  |
| Civic essential: Public records (odw-governments public_records_url)        |    90 |     80 |      61 |  76.2% | 65.9–84.2  | below bar       | 99.0% (96/97)                  |
| Not yet found (website_status none_found)                                   |   100 |     98 |      96 |  98.0% | 92.9–99.4  | point passes    | (none)                         |
| Official website (odw-governments website_url)                              |   100 |     84 |      77 |  91.7% | 83.8–95.9  | below bar       | 98.9% (87/88, 12-05)           |
| Platform meetings, all four platforms pooled (odw-meetings)                 |   120 |    112 |     104 |  92.9% | 86.5–96.3  | below bar       | 87.8%-100% by platform (12-03) |
| Roll-call votes, CivicClerk                                                 |    70 |     52 |      51 |  98.1% | 89.9–99.7  | judged < 60     | 94.4% (17/18, 12-05)           |
| Roll-call votes, Legistar (53 direct + 16 inherited judged)                 |    70 |     69 |      69 | 100.0% | 94.7–100.0 | point passes    | 100% (120/120, 12-06)          |

Failures by kind are in each benchmark file's notes.

## What changed, and how to read it

- **Websites found** is 91.7% (77/84), below the 97% bar; the interval's upper end (95.9%) is also
  below it. The seven failures: four county-host pages that are contact cards or officer lists
  (the government has no page of its own there), one suspended-hosting page, one aggregator
  directory page, one uncertain township (counted against). 16 of 100 rows could not be read.
  **Confirmed none** holds (100/100).
- **None found**: 2 of 98 judged rows hide a findable site (a city site and a thin township page on
  a county site). The first run judged only 29 rows, picked as likeliest to have a site, so the
  other 69 were judged in three further rounds to remove that bias.
- **Agenda items, Legistar** is the one real drop (86.7%, was 97.0%). Six of eight failures are
  section calls (a stale running heading, or a lettered sub-item not placed under its numbered
  parent). A lenient reading of those gives 58/60.
- **Essentials** are lower than on 2026-12-01 in every category. Part of the gap is the rules: this
  check applied the civic-essentials guard rules (single notice, single permit type, office page
  with no documents) and counted borderline pages against. The benchmark notes give the lenient
  figure where the checker recorded one. No wrong-government failures were found in budget.
- **Ordinances** is the least measured: 14 Municode rows (crawling paused) and 17 vendor rows
  (403) were not judged.
- **CivicClerk votes** judged only 52 (10 scanned minutes with no text layer, no OCR), below the
  60-judged gate; one failure.
- **Platform meetings** are pooled over four platforms at 30 each; no single platform clears the
  gate. All 8 unjudged rows are eScribe pages that render empty to a crawler.

## Limits

- One reader per band, AI assistants doing the reading; verdicts were not re-judged by a second
  reader.
- Legistar checks compare with Legistar's live data, not with the clerk's printed record.
- Essentials and votes take one row per government, but intervals still assume independence.
- Searches for none and none found are as good as web search; a site no engine indexes is missed.

## Are the ten topic trackers visible on opendataworks.org?

No. They are in the repo only: `docs/research/*-pilot/`, the data cards, and the rows bundled with
the api worker as `src/data/pilot-evidence.json`. The public site serves seven static pages and
proxies only `/v1/search`, `/v1/coverage`, `/v1/dictionary` and `/v1/governments/*`. The api's
trust pages (`/status`, `/receipts/*`), which list the trackers with their checks, are closed:
`TRUST_PAGES` is unset in `wrangler.toml`, and the site does not route to them. On 2026-12-14 the
live site's `/status` and `/receipts/*` returned 404. Not verified: the deployed api's setting
beyond what the committed config says.
