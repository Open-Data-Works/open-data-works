# CivicClerk cross-check v2 (template trees, section numbering, near-misses), 2026-12-04

Follow-up to `2026-12-civicclerk-backfill-crosscheck.md` (PR #326), which left 8,071 Jan–Sep
2026 CivicClerk meetings with a `mismatch` verdict. Desk task `odw-civicclerk-crosscheck-v2`.
Code in `core/src/agenda-crosscheck.ts` and `core/src/agenda-items.ts`, test-first. Nothing
published. No migration (`flow_runs.status` is free text).

## What changed

| Brief item                       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Template trees                | New verdict `template` (`isTemplateTree`): every item's title holds a template blank ("held on \_\_\_\_", "MONTH DD, YYYY", "XX/XX/XXXX") or is live word for word in ≥ 3 other meetings of the tenant, **and** the read is a mismatch with nothing of the tree printed or a row holding a blank (a match is never a template). Never publishable (the gate needs `match`); counted apart on `/admin/agenda-items/status` and the public status page. |
| 2. Section numbering             | Brecksville OH prints each committee's restarting number behind its abbreviation ("B&G 1.", "FIN 1."): read as the line's number. Abington PA restarts letters per section behind a file number "BOC-01-010826": the file-number pattern takes it. See "Section numbering" below for why Fayetteville AR is not this case.                                                                                                                            |
| 3. Near-misses and "other", read | A number printed alone on its line over the title (Hamden CT, Collier Co FL, Poughkeepsie NY, Portage Co WI); a time between number and title ("1. 5:15 PM Call to Order", Mitchell SD); a flat parent beside its child under an indented grandparent (Pinehurst NC); the CivicClerk parser drops rows named with no letter or digit ("\_\_\_\_\_\_", Watertown MA).                                                                                  |
| 4. Section-only topics           | Each verdict's `detail` lists the raw tree's numbered topics with no row under them and no item (`sectionOnly`, `sectionOnlyCount`). They stay non-items; a `match` proves the stored items right, and `sectionOnly` shows what else the agenda prints as a numbered topic (Ada OK's "5. Discussion of and action on appointment ...").                                                                                                               |

Every loosening has a test that a wrong tree is still refused (wrong number, another parent,
another grandparent, a sentence before a number, a bare number over another numbered line).

## How it was measured

The deployed api still runs the old matcher, so nothing was posted. Instead:

- **One polite fetch pass** over the 8,160 meetings whose latest verdict (Jan–Sep 2026) is
  `mismatch` (8,071 in #326 plus re-checks since): `check-fetch.mjs`, robots first, ≥ 2 s per
  host, one client per host, 6 hosts at a time, resumable. 8,159 fetched, 0 walls, 0 robots
  refusals (one URL shared by two meetings). Text by `pdftotext -layout`, as the script does.
- **Trees** from our own api (`GET /admin/agenda-items/snapshot/:id`, the snapshot each verdict
  names): no vendor traffic. 15 snapshots could not be read; 8,144 meetings judged.
- **Judged locally** with the old build and the new build of `@gap-map/core`, exactly as
  `recordAgendaCrosscheck` does (items from the stored tree, outline numbers and tree text from
  it; the tenant's repeated titles from D1). The old build reproduced `mismatch` for all 8,144
  (item counts equal to the verdict's except 89 meetings that #316's reshape emptied or changed
  after their verdict, e.g. Chaffee Co CO's pointer rows; those now have no live items and leave
  scope).
- **Regression sample:** 400 seeded current `match` meetings (196 tenants), fetched the same
  way: 400/400 still `match` with the new build.

## Results (dry run, 8,144 mismatched meetings)

| New verdict  | Meetings | Live items |
| ------------ | -------: | ---------: |
| **match**    |  **708** |  **8,452** |
| **template** |    1,490 |          — |
| mismatch     |    5,946 |          — |

- 239 of the 708 matches (2,326 items, almost all Watertown MA) match only once the CivicClerk
  reshape drops their blank "\_\_\_\_\_\_" row; the other 469 match on the new matcher alone.
- Publishable CivicClerk items: **175,667 → about 184,119 (+8,452)** after merge, reshape and
  re-check. Matches come from 130 tenants (Watertown MA 238, Mitchell SD 58, Abington PA 29,
  Burlington VT 27, Hamden CT 19, Cass Co MI 18, Pinehurst NC 18, Mandan ND 15).
- `template`: San Juan Co WA 185, Clallam Co WA 153, Clarksville TN 80, Watertown MA 74,
  Wyandotte Co KS 71, West Chester PA 64, Bristol CT 62. Spot-read: San Juan's "APPROVAL OF
  MINUTES: MONTH DD, YYYY"; Bristol CT, Kalamazoo Co MI and Charleston WV trees are the generic
  "Call to Order / Approval of Minutes / New Business / Adjournment" list against a real,
  different agenda. Caveat: a real tree of standing rows judged against the wrong document (a
  cancellation notice: Imperial CA) is labelled `template`, not `mismatch`; both are held.
- By the #326 categories (old → new): near-miss 549 match / 2,230 held; 0-of-tree "numbering"
  53 match; per-section restart 8 match / 145 held; 0-of-tree "template" 1,266 template; 0-of-tree
  "blank" 59 template.
- `sectionOnly`: 254 of the 400 sampled matches and 531 of the 708 new matches print at least one
  numbered topic with no item (most are "Call to Order", "Adjournment"; some are real business,
  as Ada's).

## Hand check: 20 flips

Seeded (`(flow_runs.id * 2654435761) % 1000003`) 20 of the 712 new matches before the review fixes (all 20 still match after them), each tree read in
full against its PDF text: **20/20 meetings have every stored item right (number and title).**

| Meeting | Tenant          | Items | Why it now matches                                     |
| ------- | --------------- | ----: | ------------------------------------------------------ |
| 92213   | watertownma     |    10 | blank row dropped                                      |
| 378395  | colliercofl     |     9 | "9.A." printed alone over its title                    |
| 64557   | hamdenct        |     2 | bare "1." / "2." over one-entry lists                  |
| 63826   | hamdenct        |     5 | bare "1." over the title                               |
| 381291  | pinehurstnc     |    15 | flat "A." / "1." under "4."                            |
| 386710  | winnebagocowi   |     5 | bare "1." over bullets                                 |
| 97680   | deltacoco       |     4 | bare "1." over bullets; "1." restarts per section      |
| 137565  | mitchellsd      |    13 | "1. 5:15 PM Call to Order"                             |
| 57578   | portagecowi     |     9 | bare "1." / "3." over bullets                          |
| 92848   | watertownma     |    11 | blank row dropped                                      |
| 137380  | mitchellsd      |    13 | time before the title                                  |
| 96683   | poughkeepsieny  |     3 | bare "1." under "II." / "III."                         |
| 108904  | tarponspringsfl |     6 | bare "4." over "C-4 Case # ..."                        |
| 137563  | mitchellsd      |    12 | time before the title                                  |
| 74660   | burlingtonvt    |     6 | bare "4.1." etc. over the case lines                   |
| 71971   | casscomi        |    10 | "1. M-137-2026 - Motion ..." (letters-hyphen file no.) |
| 109519  | mandannd        |    20 | flat "1." / "a." under "I." and "K."                   |
| 112975  | faribaultmn     |     1 | bare "A." over the notice text                         |
| 92239   | watertownma     |     7 | blank row dropped                                      |
| 92077   | watertownma     |     7 | blank row dropped                                      |

## Readings: 30 near-misses, 30 "other"

Seeded samples from #326's categories (near-miss: ≤ 2 misses and no extra PDF number; "other":
nothing of the tree found, not template, blank or numbering).

**Near-misses: 11 now match, 19 stay held, each correctly.** Fixed: number alone on its line 6,
blank row 2, time before the title 2, flat parent 1. Held: title not printed in the PDF 5; title
printed differently (an address typo, "and" for "&", other wording) 4; a lone child printed with
no letter under its parent (Wausau WI, Jo Daviess Co IL) 3; bullets where the tree letters
(Parker CO, Northwood OH) 2; unnumbered PDF 2; numbered differently (Kenmore WA 9.A, Bondurant IA
b/c) 2; a parent hidden by a nested list (Brandon MS) 1.

**"Other": 0 fixed, 29 held correctly, 1 now `template`.** Wrong document (cancellation notices,
a notice of possible attendance, another agenda) 9; numbered or lettered differently 8; rows that
are file names, packet pointers or time slots, not items 6; title wording or typos 3; unnumbered
layout (time tables, bullets) 2; an unfilled merge-field template ("Approve/Deny the
[AGENDA_OFFICIAL_BODY] Meeting Minutes of XXXXXXX DD, 20YY", Tolleson AZ) 1. None supports a
safe matcher change.

## Section numbering

#326 flagged 152 meetings where a missing number repeats (Fayetteville AR 45). Reading them:
**Fayetteville's advisory-board PDFs print no numbers at all** (titles under section headings),
so they are the "numbered tree against an unnumbered PDF" case that matcher v2 deliberately holds
(the Spearfish SD rule: with no numbers nothing proves the tree covers the agenda). Whitehall OH
and Bartlett TN are unnumbered too; DeLand FL, Moraine OH and Bay City MI number differently from
their trees. The real per-section cases were Brecksville OH (abbreviation before the number) and
Abington PA (file number after the letter), both fixed; Larimer CO already matched on numbers
(its misses are unfilled merge fields).

## Independent review

An Opus reviewer read the brief, plan and diff (not this reasoning) and found:

1. **A bare number took a list's first entry as its title while the list went on** ("3." over
   "a. Acme Paving" / "b. Zenith Roofing" matched an item 3 "Acme Paving"). Fixed: the title line
   may open with "1." / "a." / "i." only when no "2." / "b." / "ii." follows under it; test added.
2. **Abbreviated lines ("B&G 3.") were read as matches but never checked as lines the tree must
   hold**, and any capitalised word before a number counted ("NOTE 3."). Fixed: each abbreviated
   line must be claimed by one item or it is reported (`pdfNumbersNotInTree: ["B&G 3"]`), and the
   scheme counts only when the PDF prints two or more such lines; tests added. Not fixed: the
   matcher does not check that "B&G 2." sits in the item's own section (no whole-number match
   checks the section today); titles carry the identity.
3. **A match could become `template`** (a standing agenda with one "Other business \_\_\_\_"
   row). Fixed: only a mismatch can be a template; test changed.
4. Minor: a blank-named numbered row showed in `sectionOnly`. Fixed.

A second review of those fixes found the bare-number check still open when the list was printed
at the bare number's indent or shallower, a column start on an abbreviated line claiming it, and
page headers ("JUNE 10 2026", "ROOM 201") read as abbreviated numbers. Fixed: the list's next
entry is looked for whatever its indent (until the item's own next number or another bare
number); only the abbreviated start claims its line; an abbreviated number must close with "." or
")". Tests for each.

After both rounds: 708 matches, 400/400 sampled matches unchanged, the 20 hand-checked flips all
still match.

## After merge (not done here)

1. Deploy (merge to `main`).
2. CivicClerk reshape from stored answers: `POST /admin/agenda-items/reshape {platform:
"civicclerk", dry_run: true}`, read the examples (blank rows dropped), then apply. This changes
   those trees' keys, so their verdicts go stale and become pending.
3. Re-run the cross-check over the mismatched meetings with `scripts/agenda-crosscheck.mjs
--verdict mismatch` (same etiquette), then the pending ones; expect about the counts above.
   Report `/admin/agenda-items/status` before and after.

## Follow-ups

- 97 mismatches carry unfilled merge fields in stored titles ("Submitted by:
  [AGENDA_ITEM_CREATED_BY]", Larimer CO, Clovis CA, Brecksville OH): a parser rule could drop the
  field's label and value, then reshape.
- A lone child printed with no letter under its parent (Wausau WI, Jo Daviess Co IL): ask whether
  the item's number may be taken from its position when the parent is the only line above it.
- 253 `too_large` PDFs from #326 are untouched here.
