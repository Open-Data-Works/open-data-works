# CivicClerk cross-check: four matcher fixes from the 77 mismatches, 2026-12-06

Follow-up to section 3 of `2026-12-agenda-headings-followups.md` (Desk task
`odw-crosscheck-matcher-fixes`). Code in `core/src/agenda-crosscheck.ts` and
`core/src/agenda-items.ts`, test-first (blocks "matcher fixes from the 77 mismatches" and "strips
an unrendered platform token"). Nothing published, no migration, no vendor traffic: every figure
below is from stored tree answers (`/admin/agenda-items/snapshot/:id`) and stored agenda PDFs
(`/receipts/snapshot/:id`, `pdftotext -layout`), parsed and judged by the old build (main at
054b6dc) and the new one on the same files. The old build reproduced every recorded verdict of the
four tenants (285/285), and 1,115 of the 1,118 sampled ones (3 recorded mismatches already match on
main: the tree or matcher moved since).

## The fixes

| Cause (tenant)                                                                                                              | Fix                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[AGENDA_OFFICIAL_BODY]` in titles; the PDF prints "Council" or "City Council" (Clovis CA)                                  | **Parser:** platform tokens (`[UPPER_SNAKE]`) are stripped from CivicClerk names; the value is not in the answer and the PDF's wording varies, so the title says less rather than guess. **Cross-check:** where the raw tree row had a token, its place reads as 0–4 words, on the spaced text only. |
| Sole row printed with no number under its parent, its lines' letters under the grandparent (Prescott AZ 4. / notice / `A.`) | A row with **no sibling** in the tree may be printed unnumbered on the line right after its parent's numbered line; its own children's letters may then sit under the grandparent. With a sibling the letter is information, and the row is held.                                                    |
| Section names printed flush left over flush-left lists (Shady Shores TX `5.1` printed `1.`)                                 | An unnumbered line equal to the section's name at or left of the item's indent is its parent, only when the sibling chain runs unbroken back to the list's first number and no other number is passed.                                                                                               |
| Number after a wrapped citation on its line (Erath Co TX "551.0411. 1. Pledge")                                             | One token holding a digit and closed by "." at the line start, under a printed line on the same page, then the number. A word ("Item. 1.") or several words before it are not.                                                                                                                       |

## Dry run

| Set                                                          | Meetings | Match stays match | Mismatch → match | Items in new matches |
| ------------------------------------------------------------ | -------: | ----------------: | ---------------: | -------------------: |
| Clovis, Prescott, Shady Shores, Erath (every match/mismatch) |      285 |       **210/210** |               41 |                  480 |
| Seeded sample of all other tenants' matches (≈2.3%)          |      519 |       **519/519** |                — |                    — |
| Seeded sample of all other tenants' mismatches (≈8.9%)       |      596 |                 — |        50 (8.4%) |                  407 |

Seed: `(meeting_id * 2654435761) % 1000003`, below 22,600 for matches and 89,000 for mismatches,
latest verdict per meeting. **No match flips anywhere.** By tenant the 41: Clovis 24 (of 27), Prescott 14
(of 18), Shady Shores 2 (of 18), Erath 1 (of 12). If the sample holds, about 560 of the other
6,690 mismatches flip (8.4%, 95% CI 6.2–10.6%: 415–710), across Wausau WI, Kenmore WA, Spokane Co WA, Jo
Daviess Co IL, Brecksville OH (the same token), Chardon OH, Norcross GA, Laurel MT
(`[RESOLUTION_FORMATTED_NUMBER]` printed "Resolution No. R26-71:") and others.

What is left in the four tenants is the source: Shady Shores' trees lack items its PDFs print
(numbers shift after them), or print a number the PDF does not (an executive-session action row);
Prescott 391003 and Clovis 380643 order their items differently from the PDF; Erath's PDF text
layer misreads ("287(9)", "lnterlocal") and its trees carry minutes notes as titles.

## Hand check

About 20 flipped meetings read against the PDF text: Clovis 380652, 380675, 380684 (number and
date right, PDF "City Council"); Prescott 391047 (notice under "4.", `A.`–`F.` under it), 390947,
390976, 391059; Shady Shores 179472 (all 14 items); Erath 391468; and Chardon OH 173851, Saginaw
MI 78633, Delta Co CO 97649, Fairbanks North Star Borough AK 43149 ("4. CONTRACTS/BID AWARDS" /
"None"), Kenmore WA 114206, Laurel MT 167951, College Place WA 383228 ("1. Agenda November 2,
2026"), Wausau WI 81707, Bristol CT 65627 ("8. New Business" / "• School Solar Carports"), Jo
Daviess Co IL 116775, Spokane Co WA 384149, Clayton NC 103923. **No false match found.**

One to know: in Prescott 390947, 390976 and 391059 the clerk put a single `A.` business line
inside the notice row (the parser splits a row's lettered lines only from two up), so the
published item is the notice, whose text holds that line. Nothing is lost or wrong, but the gate
does not check that `A.` line on its own: lettered lines are never checked for coverage (see
`2026-12-civicclerk-held-recovery.md`), as before this change.

## Independent review

An Opus reviewer given the brief, plan and diff found three real defects and one risk, all fixed
test-first (block "review cases"):

1. The flush-section rule walked past another heading to the section's line ("CONSENT AGENDA" /
   "None." / "REGULAR AGENDA" / "1. ..." matched 5.1 under CONSENT AGENDA). Now only prose (four
   words or more, mostly lowercase) may stand between the section's line and the list.
2. A name that is only a token was stripped to nothing and the row silently dropped, so the gate
   never saw it. It now stays as stored: an item the cross-check cannot find, and the meeting is
   held.
3. A token opening a short title ("[AGENDA_OFFICIAL_BODY] Comments") let any words come first
   ("9. Public Comments"). A leading token now needs three words or more after it.
4. The token lookup was keyed by text alone, so another row with the same words ("Approve
   Minutes") took the open pattern. It is now keyed by the row's number too.

Also: the folded lines' section is stripped too, and the only-child rule is off when the raw tree
could not be read (the items alone lack its other rows). Left: stripping can leave odd text where a
token sat mid-sentence ("Meeting at on,", "( )"); it only makes a title miss or read awkwardly.
**Re-run after the fixes: every figure above is unchanged** (no match flips; the same 41 + 50 new
matches).

## After merge

1. **Reshape CivicClerk** (`scripts/agenda-items-reshape.mjs --platform civicclerk`, dry run first):
   titles with tokens change (40 of the 285 meetings: Clovis 26, Prescott 14, all now mismatches;
   13 of the 1,118 sampled; 3 of 519 sampled
   matches, so about 130 current matches go stale until re-checked, and all still match under the
   new matcher).
2. **Re-run the cross-check** on changed and `verdict=mismatch` meetings
   (`scripts/agenda-crosscheck.mjs`, stored-PDF dry run already done here).
3. Titles stripped of a token can read awkwardly where the token sat mid-sentence (Prescott's
   notice: "a Meeting at on, in the Executive Conference Room"); they never print a value the
   agenda did not.
