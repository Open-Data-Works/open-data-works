# Topic candidates

Rules for six more topic pages, made from the agenda items ODW already publishes. **Nothing here is
public on `/topics`**: the principal approves each topic, and publishing follows the `topic-pages`
skill.

**The data files are not in git yet.** Titles will show as the government published them (Desk ruling
odw-show-and-label-2026-12-23), and this public repository holds no private names, so `rows.json`,
`meta.json` and `checks.json` are written to the script's working folder outside the repository, until
the committed form (item ids, no titles) is agreed. A first build was checked and is being replaced: it left out rows whose titles name a
person, and a review found outcomes its samples had missed.

| Folder                    | Topic                                                                   |
| ------------------------- | ----------------------------------------------------------------------- |
| `housing-zoning`          | Rules on what homes may be built or rented                              |
| `no-competitive-bidding`  | Contracts the agenda describes as sole source, or whose bids are waived |
| `government-ai`           | Local governments' own use of artificial intelligence                   |
| `energy-siting`           | Where solar, wind, batteries and transmission lines may go              |
| `immigration-enforcement` | Agreements and local policies on immigration enforcement                |
| `settlements`             | What local governments paid to settle claims and lawsuits               |

Counts, dates and check results are in each folder's `meta.json` (`counts`, `accuracy`), never here.

Settlements goes to the principal as a private preview before any page is public. It leaves out
workers' compensation, cases about a child or a person's health, taxes, land, supplier payments,
national (opioid, PFAS) settlements, money received, offers, and cases the government itself brought.

## Files

- `rows.json`, `meta.json`: the format of the topic trackers (`odw-tracker-rows/1`,
  `odw-tracker-meta/1`), so a topic can move there without a change.
- `checks.json`: every round of the blind check, also the failed ones: ids judged, ids found wrong and why.
- `rulings.json`: items a person read and left out, or gave another kind. Keys are hashes of the
  title, so a refresh keeps the ruling and git holds no withheld title.

Only `rulings.json` is in git. All four are generated or written by `scripts/topic-candidates.mjs`; never edit them by hand.
The rules are `scripts/lib/topic-candidates/`, one file per topic.

## What a row says

- One row is one matter at one government, at the meeting it reports: the one that decided it, else
  the latest with something recorded.
- **`passed` only when the governing body took what the record shows as a final vote.** Everything
  else is `other`, with the record's words and why it is not a decision: hearings, first readings,
  introductions, referrals, votes of committees and planning commissions, motions without a result.
  A denial or a tabling whose motion failed is not a denial.
- An outcome is what the meeting system recorded. Final minutes can differ.
- Only the title is searched. The quote is the title's own words, found again in the stored copy of
  the platform's answer; a cut never drops the "not" before what it keeps.
- An item on a consent agenda with nothing recorded beside it says so. It is `passed` only when we hold
  the vote on that agenda and nothing was pulled from it.
- An amount is given only when the quote shows every amount in the title.
- Titles are used as the government published them, names included. No row is dropped, and no check
  fails, because a title names someone. `may_name` in the working folder's `found.jsonl` marks titles
  the name screen would stop; it never goes into git.

## The check

1. Every row is read once against its whole record; wrong rows are corrected by rule or ruling.
2. Then a seeded sample of 120 rows (or every row of a smaller file) from the unchanged file goes to
   two readers who did not write the rules, on two different models, blind to each other. **A row
   counts as wrong when either says so.** It takes 95%. Rounds on one unchanged file add up; a round
   made before a change does not count.

Every round is in `checks.json`, also the ones that failed. `accuracy` becomes null as soon as
`rows.json` changes.

## Refresh

Skill `topic-candidates`.
