# Wrong-government locations on shared sites — budget and ordinances (2026-12-01)

The 2026-12 accuracy audit's biggest failure pattern was a confirmed essential location that
belongs to a **different government** on a shared or confusable site. This note records the fixes
made, a read-only detector for the pattern, and a hand check of its hits.

## 1. Fixes made (normal reject path)

Only the audit's flagged items whose evidence clearly names another government:

| Government                            | What                                              | Evidence                                                                                                                               | Action                                                                                                                                                                      |
| ------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| County of Fayette AL (194424)         | website fayetteal.org (candidate 37939, wikidata) | home page footer "City of Fayette, 203 Temple Avenue N."; the City (189550) has the same site                                          | `reject.mjs` reason `audit:other_government_city_of_fayette`: website withdrawn, no alternate. Its meetings/budget/ordinances locations (25060-25062) stop counting with it |
| Village of Avon NY (131236)           | meetings 50739, ordinances 50740                  | our link labels: "Town Minutes and agendas" (path /town-of-avon/), "Town of avon law & code" (ecode360 AV1136, also the Town's, 38228) | `essentials-requeue.mjs --reject`, reason `audit_wrong_government`                                                                                                          |
| City of Thomson GA (211668)           | ordinances 38334                                  | label "McDuffie County Code of Ordinances" (municode mcduffie_county)                                                                  | same                                                                                                                                                                        |
| Village of Mount Sterling OH (172513) | budget 60993                                      | westjeffersonoh.portal.opengov.com, label "Make a Payment"                                                                             | same                                                                                                                                                                        |

Result: 1 website withdrawn, 4 locations rejected (the 3 Fayette County locations were already
non-current once the website was withdrawn, so the reject call skipped them).
Fayette County now has no website and goes back to research.

Not fixed (outside the audit's list, left for the follow-up): County of Madison OH budget
location 12323 is the same West Jefferson payments portal.

## 2. Detector

`projects/gap-map/scripts/wrong-government-scan.mjs` — read-only. It pages the release export
(`GET /admin/export/page`) and matches names in each confirmed address against the 38,736
governments of the state. No page is fetched. Signals (see the script header):

- `tenant_other`, `tenant_county`: a vendor tenant slug (municode, amlegal, codepublishing,
  OpenGov, ClearGov, municipalcodeonline, …) names another government, or a county for a town.
- `county_site`: a municipality's or township's page on a county's own site that does not name it.
- `muni_for_county`: a county's page is a municipality's (tenant, host, or a site shared with a
  same-named city that never says "county" — the Fayette case).
- `path_other`: the path names another government ("town-of-x" when a Town of X exists,
  "x-county-auditor" on a city site).
- `shared_named`, `shared_namesake`: one address credited to several governments, naming another
  of them, or credited to same-named governments of different types (Town and Village of Avon);
  when the address spells out one side's type, only the other side is flagged.

```
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/wrong-government-scan.mjs --out hits.json
```

### Counts (live, after the fixes)

|                                      | budget | ordinances | total                            |
| ------------------------------------ | ------ | ---------- | -------------------------------- |
| Confirmed, current locations scanned |        |            | 26,181                           |
| Flagged                              | 99     | 117        | **216** (167 governments, 0.83%) |

Signal tally (a hit can carry several): shared_named 95, shared_namesake 76, tenant_county 39,
county_site 34, tenant_other 32, muni_for_county 11, path_other 8. Weak, not flagged:
shared_tenant 320, shared_url 197.

All 5 of the audit's wrong-government items in these two categories were flagged.

## 3. Hand check: precision

Seeded sample: the 224 flagged hits of the pre-fix export, sorted by government id + category,
mulberry32 Fisher-Yates with seed 20261201, first 50. Judged on the address, our link label and,
where unclear, one polite GET with our user agent (robots.txt read first; municode/amlegal were not
fetched, they are judged by slug as in the audit).

|                                           | count | share   | 95% Wilson CI |
| ----------------------------------------- | ----- | ------- | ------------- |
| Another government's page                 | 44    | **88%** | 76.2–94.4     |
| Wrong for another reason (off-topic site) | 1     | 2%      |               |
| Correct                                   | 5     | 10%     |               |
| Any wrong                                 | 45    | 90%     | 78.6–95.7     |

**Expected effect:** about 0.88 × 216 ≈ **190 wrong locations** (CI ≈ 165–204) in budget and
ordinances, 0.7% of the two categories. Recall is unknown: the audit's sample put
wrong-government items at 5 of 195 (2.6%, CI 1.1–5.9%), so own-site pages that name nobody
(Avon's meetings page was caught only by its path) are probably missed. A title check would close
much of that gap (proposal below).

**Where it is wrong.** 4 of the 5 false positives are the _owner_ side of a shared address
(Park Ridge IL vs the WI village, Town vs Borough of Stonington, City of Wilmington vs the Greene
County village, Village vs Town of Greenville). Each of those pairs had a true wrong side too — and
in 3 of them the wrong side's _website_ is the other government's (Village of Wilson WI on the
Town of Wilson, Lincoln County site; Town of Princeton WI on the City's site; Town of Greenville on
the Village's), the Fayette pattern at layer 1.

**Judgment calls to rule on.** 9 of the 44 are a county code credited to a town or village that
may live under county zoning (Rusk, Vernon, Juneau WI; Craig VA; Marion OH). I counted them wrong:
the page is the county's ordinances, not the town's. If the chief rules a county code in force in a
town counts as the town's, precision on this sample falls to 35/50 (70%).

| #   | Government                 | Cat        | Address                                                                                         | Signals                                     | Verdict          | Note                                                                    |
| --- | -------------------------- | ---------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------- | ----------------------------------------------------------------------- |
| 1   | CITY OF THOMSON GA         | ordinances | https://library.municode.com/ga/mcduffie_county/codes/code_of_ordinances                        | tenant_other, tenant_county, shared_named   | other gov        | label "McDuffie County Code of Ordinances" (fixed)                      |
| 2   | TOWNSHIP OF OAK PARK IL    | budget     | https://www.cookcountytreasurer.com/default.aspx                                                | county_site                                 | other gov        |                                                                         |
| 3   | VILLAGE OF MARBLE CLIFF OH | budget     | https://grandviewheightsoh.portal.opengov.com/                                                  | tenant_other                                | other gov        |                                                                         |
| 4   | TOWN OF STRICKLAND WI      | ordinances | https://library.municode.com/wi/rusk_county/codes/code_of_ordinances                            | tenant_county, shared_named                 | other gov        |                                                                         |
| 5   | VILLAGE OF LENA WI         | ordinances | https://villageoflena.net/general/oconto-county-code-red-sytem/                                 | path_other                                  | other gov        |                                                                         |
| 6   | VILLAGE OF CASTILE NY      | budget     | https://castileny.gov/wpfd_file/2022-town-budget/                                               | shared_namesake                             | other gov        |                                                                         |
| 7   | VILLAGE OF WILMINGTON IL   | ordinances | https://www.municode.com/library/il/wilmington/codes/code_of_ordinances                         | shared_namesake                             | other gov        |                                                                         |
| 8   | COUNTY OF FAYETTE AL       | ordinances | https://fayetteal.org/about-2/municipal-code/                                                   | muni_for_county, shared_namesake            | other gov        | City of Fayette site (fetched, fixed)                                   |
| 9   | TOWNSHIP OF SHERWOOD MI    | budget     | https://branchcounty.gov/departments/treasurer/                                                 | county_site                                 | other gov        |                                                                         |
| 10  | TOWNSHIP OF ELA IL         | ordinances | https://elatownship.gov/notice-of-public-hearing-september-9-2026-lake-county-code-of-ordinance | path_other                                  | other gov        |                                                                         |
| 11  | VILLAGE OF DECATUR MI      | ordinances | https://library.municode.com/mi/decatur/codes/code_of_ordinances                                | shared_namesake                             | correct          | village of Decatur code (the township shares the tenant)                |
| 12  | CITY OF PARK RIDGE IL      | budget     | https://www.parkridge.us/budget/index.php                                                       | shared_namesake                             | correct          | Park Ridge IL city budget (the WI village is the wrong side)            |
| 13  | TOWN OF GREENVILLE WI      | ordinances | https://library.municode.com/wi/greenville/codes/code                                           | shared_namesake                             | other gov        | the town website townofgreenville.com is the Village of Greenville site |
| 14  | COUNTY OF JEFFERSON TX     | ordinances | http://www.fishsabine.com/                                                                      | muni_for_county                             | wrong, off-topic | a fishing site, not another government: wrong but not this pattern      |
| 15  | TOWN OF GOLDSTON NC        | budget     | https://chathamcountync.portal.opengov.com/categories/1080                                      | tenant_other, tenant_county                 | other gov        |                                                                         |
| 16  | COUNTY OF LOGAN KS         | ordinances | http://oakleyks.citycode.net/index.html#!codeOfTheCityOfOakleyKansas                            | tenant_other, muni_for_county, shared_named | other gov        |                                                                         |
| 17  | TOWN OF DEWEY WI           | ordinances | https://library.municode.com/wi/rusk_county/codes/code_of_ordinances                            | tenant_county, shared_named                 | other gov        |                                                                         |
| 18  | TOWN OF COBLESKILL NY      | budget     | https://www2.schohariecounty-ny.gov/EdocWebApp/faces/SchoCo/BudgetsIndex.xhtml                  | shared_named                                | other gov        | Schoharie County budgets index lists county budgets only (fetched)      |
| 19  | VILLAGE OF BURDETT NY      | budget     | http://www.schuylercounty.us/201/Treasurer                                                      | county_site                                 | other gov        |                                                                         |
| 20  | TOWN OF STUBBS WI          | budget     | https://ruskcounty.org/finance                                                                  | shared_named                                | other gov        |                                                                         |
| 21  | TOWNSHIP OF GERMAN IN      | ordinances | https://germantownshipsb.com/st-joseph-county-code-enforcement/                                 | path_other                                  | other gov        |                                                                         |
| 22  | TOWN OF WADDINGTON NY      | ordinances | https://www.waddingtonnewyork.com/codesandlaws                                                  | shared_namesake                             | other gov        | page says "Village of Waddington local laws"                            |
| 23  | TOWN OF CARLISLE NY        | budget     | https://www2.schohariecounty-ny.gov/EdocWebApp/faces/SchoCo/BudgetsIndex.xhtml                  | shared_named                                | other gov        |                                                                         |
| 24  | COUNTY OF DIVIDE ND        | ordinances | https://www.dividecountynd.org/cities/city_of_crosby/ordinances                                 | path_other                                  | other gov        |                                                                         |
| 25  | TOWN OF NEW CASTLE VA      | ordinances | https://library.municode.com/va/craig_county/codes/code_of_ordinances                           | tenant_other, tenant_county, shared_named   | other gov        |                                                                         |
| 26  | TOWN OF SOUTH FORK WI      | budget     | https://ruskcounty.org/finance                                                                  | shared_named                                | other gov        |                                                                         |
| 27  | VILLAGE OF SHERMAN NY      | ordinances | https://www.shermanny.gov/town-code                                                             | shared_namesake                             | other gov        |                                                                         |
| 28  | BOROUGH OF STONINGTON CT   | budget     | https://stoningtonct.portal.opengov.com/categories/1087                                         | shared_namesake                             | other gov        |                                                                         |
| 29  | VILLAGE OF WILSON WI       | budget     | https://wilson-lincoln-wi.gov/financial-information/                                            | shared_namesake                             | other gov        |                                                                         |
| 30  | TOWN OF SCHOHARIE NY       | budget     | https://www2.schohariecounty-ny.gov/EdocWebApp/faces/SchoCo/BudgetsIndex.xhtml                  | shared_namesake                             | other gov        |                                                                         |
| 31  | VILLAGE OF HUSTLER WI      | ordinances | https://library.municode.com/wi/juneau_county/codes/code_of_ordinances                          | tenant_other, tenant_county, shared_named   | other gov        |                                                                         |
| 32  | CITY OF DUNWOODY GA        | ordinances | https://library.municode.com/ga/dekalb_county/codes/code_of_ordinances?nodeId=ORAC              | tenant_other, tenant_county, shared_named   | other gov        |                                                                         |
| 33  | TOWNSHIP OF PAYSON IL      | ordinances | https://paysonil.com/ordinances                                                                 | shared_namesake                             | other gov        |                                                                         |
| 34  | TOWN OF STONINGTON CT      | ordinances | https://stonington-ct.gov/1224/Ordinances                                                       | shared_namesake                             | correct          | Town of Stonington code (the borough is the wrong side)                 |
| 35  | TOWN OF SHARON NY          | budget     | https://www2.schohariecounty-ny.gov/EdocWebApp/faces/SchoCo/BudgetsIndex.xhtml                  | shared_named                                | other gov        |                                                                         |
| 36  | VILLAGE OF MILLINGTON MI   | budget     | https://www.tuscolacounty.org/treasurer/                                                        | county_site                                 | other gov        |                                                                         |
| 37  | TOWN OF FULTON NY          | budget     | https://www2.schohariecounty-ny.gov/EdocWebApp/faces/SchoCo/BudgetsIndex.xhtml                  | shared_named                                | other gov        |                                                                         |
| 38  | TOWN OF SOUTH FORK WI      | ordinances | https://library.municode.com/wi/rusk_county/codes/code_of_ordinances                            | tenant_county, shared_named                 | other gov        |                                                                         |
| 39  | CITY OF WILMINGTON IL      | ordinances | https://www.municode.com/library/il/wilmington/codes/code_of_ordinances                         | shared_namesake                             | correct          | Wilmington IL city code (the Greene County village is the wrong side)   |
| 40  | TOWN OF WEST ALMOND NY     | budget     | https://www.alleganyco.gov/financial-assistance/                                                | county_site                                 | other gov        |                                                                         |
| 41  | TOWNSHIP OF RICHLAND OH    | ordinances | https://marioncountyohio.gov/agencies/regional_planning/zoning.php                              | county_site                                 | other gov        |                                                                         |
| 42  | VILLAGE OF GREENVILLE WI   | ordinances | https://library.municode.com/wi/greenville/codes/code                                           | shared_namesake                             | correct          | Village of Greenville code (the town is the wrong side)                 |
| 43  | TOWN OF PRINCETON WI       | budget     | https://www.cityofprincetonwi.com/index.asp?SEC=F86CF62C-D239-45C8-8DC3-D757F61908AA            | shared_namesake                             | other gov        |                                                                         |
| 44  | TOWN OF ANDOVER NY         | ordinances | https://www.alleganyco.gov/government/local-laws/                                               | county_site, shared_named                   | other gov        |                                                                         |
| 45  | TOWN OF GENOA WI           | ordinances | https://library.municode.com/wi/vernon_county/codes/code_of_ordinances                          | tenant_other, tenant_county, shared_named   | other gov        |                                                                         |
| 46  | TOWN OF CONESVILLE NY      | budget     | https://www2.schohariecounty-ny.gov/EdocWebApp/faces/SchoCo/BudgetsIndex.xhtml                  | shared_named                                | other gov        |                                                                         |
| 47  | TOWN OF JEFFERSON WI       | ordinances | https://library.municode.com/wi/vernon_county/codes/code_of_ordinances                          | tenant_other, tenant_county, shared_named   | other gov        |                                                                         |
| 48  | TOWN OF MECAN WI           | budget     | https://www.co.marquette.wi.us/departments/treasurer/property-tax                               | county_site                                 | other gov        |                                                                         |
| 49  | TOWN OF TRUE WI            | budget     | https://ruskcounty.org/finance                                                                  | shared_named                                | other gov        |                                                                         |
| 50  | VILLAGE OF CHASEBURG WI    | ordinances | https://library.municode.com/wi/vernon_county/codes/code_of_ordinances                          | tenant_other, tenant_county, shared_named   | other gov        |                                                                         |

## 4. Proposed guard (built: section 5)

1. **At verification** (`core/src/essentials-verify.ts`): before confirming, reject
   `other_government` when (a) a vendor tenant names another government of the state and not this
   one, (b) a municipality's/township's page is on a county host (or tenant) and the page title/H1
   names the county and not the government, or (c) the page title/H1 names "Town/Village/City of
   X" of a different type when that namesake exists. Reuse the name index of this script; add the
   title check the script cannot do.
2. **At layer 1** (`core/src/website-assess.ts`): a county whose candidate site is also a
   same-named municipality's accepted website, and never says "county", goes `inconclusive`
   (`shared_with_municipality`) instead of `accepted`.
3. **Cleanup run** after the guard ships: requeue the 216 flagged locations so the new rule re-judges
   them, rather than bulk-rejecting by script.

## 5. Follow-up, 2026-12-01: every flag reviewed, guard shipped

**Review.** The live scan again flagged 216 (99 budget, 117 ordinances). Each was judged on its
address, our link's label and, where the owner was unclear (Mendon, Payson, Greenville IN, DeTour,
Quincy, Canton, Waddington, Hyde Park, Ludlow, Somers, Bowman, Wilson: 14 pages), one polite GET of
the page (robots.txt read, our user agent, 2 s per host; no vendor page fetched).

| Verdict                                                   | budget | ordinances | total |
| --------------------------------------------------------- | ------ | ---------- | ----- |
| Rejected: another government's (`audit_wrong_government`) | 84     | 98         | 182   |
| Rejected: not a government page (`audit_wrong_page`)      | 0      | 1          | 1     |
| Kept: the government's own                                | 15     | 18         | 33    |

Rejected, by shape: a county's page or treasurer credited to a town (budget 66), a county's code
credited to a town or village (ordinances 49, includes the 9-in-50 judgment call of section 3:
a county code in force in a town is still the county's code, not the town's), the same-named
town/village/city/township's page (44), a city's page credited to its county (11), a neighbour's
code or portal (12). The one off-topic page was fishsabine.com (a fishing charter) as Jefferson
County TX's ordinances. Kept: the owner side of each shared address (Park Ridge IL, Wilmington IL,
Greenville WI village, Decatur MI village, Scales Mound village, Massena village, Canton village,
Mendon village, Payson village, Quincy village, Greenville IN town, Alpena SD city, Arcola and
Colona cities, Stonington town, Bowman County, Wilson WI town, Waddington village), and joint
Town & Village pages (Ludlow audits, Somers budgets, Hyde Park finance, the Waddington budget post).
Not changed: Stonington's OpenGov "Sewer Connection Permit" as the Town's budget is wrong but not
another government's (the OpenGov-as-budget pattern of the accuracy audit).

After the rejects the scan flags 9 (all budget, all the kept owners' side of a pair it can no longer
see the other half of). Several of the rejected towns' _websites_ are another government's site
(Rusk and Vernon County WI towns on the county's pages, Village of Woodstock on the Town's,
Town of Princeton on the City's, Logan County KS on Oakley's): a layer-1 follow-up.

**Accuracy estimate.** The accuracy audit's sample took each government's own host and 43 vendor
hosts, so none of the 183 rejected locations was in it; its point estimates move only by this
audit's earlier fixes: budget 90/97 = **92.8%** (95% CI 85.8–96.5), ordinances 89/93 = **95.7%**
(89.5–98.3). The 183 rejects (0.7% of the two categories) were outside that frame, so the true
pre-fix rate was lower than measured by about that much; a fresh sample including off-site
locations is the way to measure it.

**Guard.** `core/src/other-government.ts` (the scan's name logic, now shared with the scan script)
runs in `recordVerifications` on every budget and code location that would be confirmed. A hit is
held `unreadable` (reason `other_government`, signal in the flow log), listed by
`GET /admin/essentials/held`, and a person releases (`POST /admin/essentials/release`, never held
again) or rejects it. Beyond the scan's address signals it reads the page's title and top
headings and our link's label (`title_other`), the host of a same-named government
(`host_namesake`: townofwoodstock.org for the village, co.pepin.wi.us for the Village of Pepin) and a
path that says another type ("/town-code" for the Village of Sherman, `path_namesake`).

Replay on addresses and labels only (no page titles): it would have held 154 of the 182 rejected
locations (85%) and 0 of the 33 kept; over the 25,998 confirmed budget and code locations left it
holds 5 (0.02%), 4 of them likely wrong (DeTour Township's "village-council/finance", Onekama
Township's "village-ordinances", Kenyon Township's "city-code", Town of Greene's "village-code") and
one a probable false hold (Hanover Township PA's hanleco.org, which the page title should clear).
The 28 it misses are mostly a website that is wholly the namesake's (arcolaillinois.org for the
Township of Arcola): only the page title, or the layer-1 fix, can tell those.

**Known limits of the guard** (from the independent review):

- A held location is live (`unreadable`), so the research lane skips that government and category
  until a person releases or rejects it: work the held list (`essentials-requeue.mjs --list-held`)
  after each verify wave.
- `ops/queries/24-essentials-documents.sql` matches any past `not_html` verify, not the latest
  reason, so it can offer a held PDF for requeue; re-verifying holds it again (a wasted pass only).
- `COUNTY_MARK` still treats a host ending in `…co.org/.com` as a county's; the government's own
  name in the address or title clears it.
