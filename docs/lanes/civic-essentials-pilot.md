# Lane B pilot — where civic essentials live (2026-10-14)

50 active governments with a found website, drawn at random within type × population band
(12 counties, 24 municipalities, 14 townships; 4 with ≥ 100k people, 9 under 1,000). Each was
hand-checked by reading pages (our real User-Agent, robots.txt honoured, no block bypassed;
web search where the site refused us). The disputed picks of the automated detector were
then judged independently. Fixture: `core/src/__tests__/fixtures/essentials-pilot.json`,
regression floor in `essentials-pilot.test.ts`.

## What the sites look like

- **Access.** 34 fully readable, 6 partly, **8 behind a bot wall** (Akamai / Cloudflare 403 —
  mostly large CivicPlus/Granicus sites: Columbus, Collier, Loveland, Caldwell, Staunton,
  Kershaw, Chisago, Tower Lakes) and **2 whose robots.txt disallows all but search engines**
  (Revize CMS: Glades FL, Bedford Twp MI). The walls held from Cloudflare's network too. Two
  sites (Buffalo, Hampton) served the first crawl and then 403'd later requests — a per-site
  page budget must stay small.
- **Wrong website: 1 of 50** (Rooks County KS → an economic-development site); reported to lane
  A, who traced it to a rule gap affecting ~23 accepted websites (their PR #103).
- **Counties hosting their towns** (Borup MN, Sharon Twp PA): the "website" is a page on the
  county's site. Everything else on that site belongs to the county — the crawl must stay
  inside the government's own page.

## Categories found (hand check, 50 governments)

| Category          | Found | Absent | Unknown | Via vendor | Other gov't | Linked on homepage |
| ----------------- | ----: | -----: | ------: | ---------: | ----------: | -----------------: |
| meetings          |    42 |      5 |       3 |          4 |           1 |                 31 |
| budget_finance    |    35 |     12 |       3 |          3 |           1 |                 17 |
| ordinances_code   |    38 |      9 |       3 |     **22** |           0 |                 21 |
| elections         |    36 |     10 |       4 |          0 |       **9** |                 19 |
| permits_licensing |    39 |      7 |       4 |          3 |           2 |                 20 |
| public_records    |    30 |     16 |       4 |          4 |           0 |                 14 |
| notices_news      |    40 |      6 |       4 |          0 |           0 |                 29 |

Mean 5.2 of 7 per government (counties 5.5, municipalities 5.2, townships 5.0); 20 have all
7, 2 have none (the two robots/WAF-blocked sites with no search results). Vendors matter only
for codes (Municode 9, eCode360 7, American Legal 5, Code Publishing 1); CivicPlus's own
modules (AgendaCenter, CivicAlerts, Archive Center) carry meetings and news on 9 sites.
Elections is most often a link-out to the county or state election office.

## The cheap layers, measured (40 readable sites)

Homepage links + up to 5 "hub" pages (Government, Departments, Clerk, …) + sitemap paths,
scored vendor link > CMS module path > strong label > weak label > URL path > sitemap path.
A pick is correct if it is the hand-checked page or was judged to serve the category.

| Category          | Recall | Precision |
| ----------------- | -----: | --------: |
| meetings          |   0.85 |      0.81 |
| budget_finance    |   0.48 |      0.48 |
| ordinances_code   |   0.68 |      0.75 |
| elections         |   0.45 |      0.59 |
| permits_licensing |   0.58 |      0.62 |
| public_records    |   0.48 |      0.73 |
| notices_news      |   0.65 |      0.65 |
| **all**           |   0.61 |      0.66 |

Sitemaps added ~4 points of recall; hub pages ~3. What went wrong, and is now fixed in the
rules: CivicPlus's "Government Websites by CivicPlus" footer link read as a meetings vendor;
state SOS business pages read as elections; single PDFs, events and posts outranked the
listing page; "Finance" competed equally with "Budget". What remains: budget (department
pages vs the budget page), elections (state pages vs the local office), single-item picks,
JS-built menus (Apptegy, some CivicPlus/Revize), image links without alt text, unquoted
`href`s.

**Conclusion:** the cheap layers are good enough to _propose_ locations, not to assert them.
Each proposal needs a verification fetch of the target page (content check per category) and
an absence needs research, not a crawl miss: 27% of "nothing found" were real misses.

## Verification, measured (2026-10-14)

The content check (`core/src/essentials-verify.ts`) was calibrated on the pilot's own pages,
fetched live (real User-Agent, robots.txt honoured): 346 locations on 89 hosts — every
hand-checked or judged-good page ("pos") and every judged-wrong detector pick ("neg").
251 were readable; 88 were behind a bot wall and 7 disallowed by robots.txt (recorded
`unreadable`, as in the crawl). Of the readable HTML pages (212, vendor portals aside):

|                        | confirmed | rejected | unreadable (scripted/empty) |
| ---------------------- | --------: | -------: | --------------------------: |
| pos (good, 182)        |       85% |      11% |                          4% |
| neg (judged wrong, 30) |       50% |      37% |                         13% |

Rejected goods are mostly pages whose headings do not name the category and mention it
fewer than three times ("Board of Supervisors" for meetings, a clerk's page for public records).
The half of the wrong picks that still confirm are real pages about the category that are not
the best one (BZA minutes, a finance department that holds the audits) — a content check cannot
tell "a page about X" from "the page for X", so choosing among confirmed locations stays with
the score and, later, research. State SOS and voting-guide URLs no longer confirm on their
address alone. Fixture and floors: `essentials-verify.test.ts`.

## Validation run, hand-checked (2026-10-15)

A random 50-site sample crawled and verified in production (run by the lead; the admin key
stays in its session): 37 ok, 12 blocked_waf, 1 blocked_robots; 184 locations proposed →
148 confirmed / 15 rejected / 19 unreadable. Hand check of 10 readable sites: of the 35
locations they got confirmed, 30 serve the category (86%), 5 of those weakly (not the best
page); 5 were wrong — BS&A Online "Tax Information" confirmed as budget and as permits (vendor
rule), a news item as ordinances, a zoning-appeals page as permits, a county alert sign-up as
notices. A scripted site (4 links) got 7 crawl absences from an empty crawl. Fixes: vendor URLs
must name a government and exclude tax lookups, `?aid=`-style item URLs are penalised, an empty
crawl records no absences, "board meetings" names the meetings page, and `requeue` re-judges old
verdicts.

## 600-site run and the stronger-model audit (2026-10-15)

A random 646-site sample (the first 50 plus 600; lead-run): 494 ok / 147 walled (23%) / 5 partial.
2,396 locations proposed → 1,818 confirmed / 235 rejected / 327 unreadable / 16 still pending
(no answer from the proxy). Audit: 42 confirmed locations drawn at random, 6 per category, each
page read independently by two Opus agents (told nothing of the verdicts). 38 were readable
(4 ecode360 pages returned the auditor a 403): **25 best, 12 weak, 1 wrong — 37 of 38 serve the
category (97%; a 95% Wilson interval of about 86–99%)**, 66% are the best page and 32% weak. The
weak ones: a single news post about one election or a school-board budget meeting (3), a state
voter portal instead of the local office (2), a sub-topic only (burn permits, public-works
permits, audits only, one year's budget; 4), an overview page without the request steps (2), a
stale one-notice page (1). The wrong one was a township-scope bug: Carlton KS's website is a
page on the county's site (`dkcoks.gov/carlton`); a lone path segment was read as a whole site,
so the county's pages were proposed. Fixed (a lone segment is a site only when it is a landing
alias such as `/home` or `/en`); its six locations were rejected by audit.

## Which link wins (2026-10-27)

Seven of the audit's 12 weak locations were links to something narrower than the category's own
page: a news post about one election or one budget meeting (3), one year's budget (1), one
permit among many (1), a state voter portal (2). `linkPenalty` demotes those kinds (and a code
vendor's chapter or common documents), so a listing page or the local office wins when the page
offers one; none of the 25 "best" locations is touched (fixture `essentials-audit.json`). Pilot
detector: recall 0.598 → 0.612, precision 0.592 → 0.607 (elections 0.45 → 0.52, ordinances
0.58 → 0.61). Not fixable from the link alone (need the page): an overview without the request
steps (2), a partial page such as audits only or public-works permits (2), a stale one-notice
page (1).

## Two findings from the first 7,893 crawled sites (2026-10-28)

`essentials-status` after block 3: 7,893 of 25,088 found websites crawled, 11,896 locations confirmed,
2,910 unreadable. **Ordinances had 1,163 unreadable, four times any other category**: Municode,
ecode360 and AmLegal answer 403 to our honest User-Agent (checked with curl), so a code library the
government's own site links to could never be verified. A portal that names the government, linked
from its own site, is now confirmed by address (`vendor_page_blocked`); the stuck ones are rejudged
once without a fetch. **Public records had the most "crawled, nothing proposed" (1,680)**: the pilot's
misses show the vocabulary was narrow ("Public Information Request" in Texas, "FOIL" in New York,
"Record Request", the MyCusthelp portal, "Information & Records"). Added; bare "Public Information"
is only a weak label (the press office uses it too). Pilot detector: recall 0.612 → 0.632, precision
0.607 → 0.608, public_records 0.48 → 0.65.

## The three thinnest categories (2026-11-25)

Production after the first full pass: sites with a confirmed location, ordinances 30.9% (24.6% by
population), public records 22.0% (41.3%), elections 34.5% (48.9%). Why, from D1 (read only):

| Cause                                                                                             | Ordinances | Records | Elections |
| ------------------------------------------------------------------------------------------------- | ---------: | ------: | --------: |
| Bot wall (`blocked`); the vendor portals among them confirm by #159's rejudge (admin run pending) |      4,758 |     278 |       698 |
| Non-HTML target (`not_html`): a PDF form, policy or code                                          |        760 |   1,422 |       302 |
| Crawled in full, nothing proposed (`none_found`)                                                  |      3,689 |   9,453 |     7,252 |
| Readable but no category content (`rejected`)                                                     |        423 |     238 |       246 |

What changed:

- **Documents.** Of the 1,764 own-site label links stuck `not_html` in records and ordinances,
  1,118 of 1,169 records labels and 204 of 595 ordinance labels name a request form/policy or a whole
  code; those now confirm (`document_label`). Ordinance labels left out are one topic's ordinance
  ("Dog Ordinance", "Noise Ordinance"), single numbered ordinances, drafts and maps; records logs, reports, retention schedules and fee sheets stay out too. Elections PDFs never confirm.
- **County-run elections.** The pilot found 9 of 36 elections on another government's site. 2,045
  towns (9.6M people) whose own site offers none sit in a county with a confirmed elections office
  page, in a state where the county runs elections: proposed as `county_office` locations.
- **Detector vocabulary**, from the pilot's misses (unjudged picks count as wrong):

| Category        | Recall before → after | Precision before → after |
| --------------- | --------------------: | -----------------------: |
| ordinances_code |         0.613 → 0.677 |            0.655 → 0.700 |
| elections       |         0.517 → 0.586 |            0.556 → 0.630 |
| public_records  |         0.652 → 0.652 |            0.652 → 0.682 |
| all seven       |         0.632 → 0.651 |            0.611 → 0.630 |

No other category moved. Tried and dropped: a bonus for labels naming the category twice (cost
meetings, permits and notices), a minimum score, and "clerk" as a weak label for elections or
records (precision fell, no recall gained). The rest of the records gap is vocabulary-free: the
pilot's records pages are a clerk's, sheriff's or fiscal office page with no records wording.

Expected once the admin runs happen (requeue + verify, county proposals + verify, #159 rejudge):
records ≈ +1,110 governments (22.0% → ≈ 26.4% by count), elections ≈ +2,000 (34.5% → ≈ 42.6%),
ordinances ≈ +200 from documents plus up to ≈ 4,500 from the vendor-wall rejudge.

## Budget and permits (2026-11-26)

After round 1, coverage over the 25,126 governments with a found website (by count / population):
meetings 57.4 / 61.4%, notices 50.1 / 60.8%, ordinances 49.9 / 52.3%, permits 42.7 / 53.5%,
elections 42.7 / 50.6%, budget 36.4 / 58.9%, records 27.4 / 49.1%. Records and elections were round
1's, so round 2 took budget and permits. Read-only D1, governments per class:

| Cause                                                       | Budget | Permits |
| ----------------------------------------------------------- | -----: | ------: |
| Bot wall or robots.txt (`blocked`)                          |  4,492 |   4,492 |
| Crawled in full, nothing proposed (`none_found`)            |  4,952 |   2,744 |
| Every proposal rejected (`rejected`)                        |  2,254 |   2,490 |
| … of which BS&A or a vendor's bare homepage (by rule)       |   ~575 |    ~585 |
| … of which a weak label (Treasurer, Planning Board, Zoning) | ~1,050 |  ~1,275 |
| Every proposal unreadable (`unreadable`)                    |  1,611 |   2,059 |
| … of which a PDF from the government's own label link       |    584 |     652 |

What changed:

- **Links verification always rejects are never proposed.** BS&A Online (a tax/utility lookup) and
  vendors' bare homepages outranked the real page as `vendor_link` (0.9) and then failed by rule.
  The detector and verify now share `vendorStanding` (`vendors.ts`). `munis` no longer matches
  Munising, MI.
- **Weak labels graded on production verdicts.** Permits: planning/zoning boards and zoning maps
  confirmed 28 of 311 and 43 of 170: excluded. "Building & Zoning" is a strong label. Budget: a
  committee's page loses to the finance department; the treasurer's office (311 confirmed / 649
  rejected) a little.
- **`document_label` for budget and permits.** The budget, audit or financial report itself, and a
  building, zoning or business license application, linked under that label from the government's
  own site: 384 of 584 and 216 of 652 stuck PDFs pass. Hearings, minutes, drafts, forms, one fund's
  budget, budgets older than 2020, one kind of permit, fees and rules stay `unreadable`.
- **Redetect** (`essentials-redetect.ts`): the crawl stored its pages in R2 but recorded only the
  best guess. For a category whose every proposal was rejected, the stored pages are read again
  (no fetch) and the best hit not yet proposed becomes a pending location (≤ 3 crawl guesses per
  category, score ≥ 0.45). 8,810 (government, category) pairs qualified on 2026-11-26.

Pilot detector: recall 0.651 → 0.660, precision 0.630 → 0.639 (budget 0.481 → 0.556; no other
category moved). Tried and dropped: a small penalty for `#fragment` links (moved nothing).
