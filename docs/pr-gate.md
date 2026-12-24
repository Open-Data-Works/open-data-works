# The PR gate: privacy and safety checks in CI

Every pull request runs the **PR gate** workflow (`.github/workflows/pr-gate.yml`) next to **CI**
(lint, type-check, test) and **Docs** (Prettier). None of the three has a path filter, so no PR
skips one. A PR merges when all are green and a reviewer has read the diff; the gate replaces the
by-hand privacy and safety pass, not the reviewer's judgment.

## What it checks

`pr-gate.mjs` reads only the lines the PR **adds**, never the whole tree.

| Finding  | Fails when an added line holds                                                                                                                                                                                  | Fix                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `secret` | a token, private key or assigned secret value (gitleaks over the PR's commits, and the patterns in `scripts/pr-gate.mjs`)                                                                                       | remove it, rotate it, rewrite the commit                      |
| `cf_id`  | a 32-hex value outside a URL or a labelled hash (a Cloudflare D1/KV/account id)                                                                                                                                 | use the placeholder (`D1_ID_RESOLVED_IN_CI`, `*_PLACEHOLDER`) |
| `email`  | an address that is not `contact@opendataworks.org`, `exports@mail.opendataworks.org`, on `example.*`, `.test`, `.invalid`, `users.noreply.github.com`, or a redaction placeholder (`name.removed@`, `someone@`) | use an `example.*` address                                    |
| `name`   | in a test, fixture or data file (`__tests__/`, `fixtures/`, `data/`, `*.test.*`, `.csv`, `.tsv`, `.jsonl`, `.sql`), a quoted string or cell that core's private-name screen (`screenTitle`) flags               | use a synthetic name, or mask the real one                    |

For `name`, the gate reads the text between any two quotes on a line, so a quote before it cannot
hide a name, and every cell of a CSV or TSV row. Unquoted cells in `docs/research/` are left to the
next check, which reads them against its reviewed list. It works line by line: a string that starts
on one line and ends on another is not read.

Output names the rule, file and line, never the matched text, so a leaked value is not copied into
the CI log.

## The research folders, read whole

`docs/research/` is published as it stands, so `scripts/research-privacy.mjs` reads **every file in
it on every PR**, not only added lines:

| Finding   | Fails when a file holds                                                                 | Fix                                                                                                                        |
| --------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `email`   | an address outside the allowlist above                                                  | write `name.removed@<domain>`                                                                                              |
| `phone`   | a phone number                                                                          | write `[phone removed]`                                                                                                    |
| `name`    | a person-like name nobody has reviewed                                                  | a private person: write `[name removed]`. An official in office, staff, a company or a place: read it, then run `--review` |
| `comment` | a quote of what a resident said or wrote                                                | drop the row if that is all it records, else trim the quote                                                                |
| `excerpt` | a data-center `snapshots/*.txt` file with more than its row's quote, or one no row uses | keep only the quoted passage                                                                                               |

`--review` records every name it still finds as reviewed (hashed, per folder, in
`scripts/research-privacy-reviewed.json`), so run it only after reading each one. The name screen is
a floor: it misses some names (a cell holding only a name, `Last, First`) and
lower-case text such as `matter_key` entirely. The comment rule is a floor too: it knows common
wordings only, and reads columns that hold a quote or title. A person still reads new quotes.
`officials-roster/` tables list seat holders from public rosters, so their names are not screened.
The pre-commit hook runs the same check when a file there changes.
A phone number, email or comment has no exception; an official text that cites residents
("WHEREAS, residents ...") is not a comment.

## Export rule numbers

`scripts/export-rule-numbers.mjs` fails when a pack's public files change under rule numbers `main`
already uses (`export-rules.lock.json`). Two open pull requests can both take the next number, and
the nightly job compares numbers, so it would keep the old files. Fix: bring `main` in and move the
pack in `NIGHTLY_EXPORT_RULES` to the next free number.

## A deliberate exception

A line that must hold a flagged value on purpose (the name screen's own test names, a government
role mailbox a test needs) carries `pr-gate: allow` in a comment. The marker is in the diff, so the
reviewer sees every exception. It excuses a name or an email only: a secret or a Cloudflare id on that line still fails.

## The topic pages' data

`projects/gap-map/workers/site/src/data/topics.json` is generated JSON and cannot carry the marker,
while its quotes name places and firms the screen takes for people ("Ann Arbor"). A flagged name in
**that one file** passes only when (`scripts/pr-gate-topics.mjs`):

- the file is byte for byte what `topic-pages.mjs` writes from `docs/research/trackers`
  (`topic-pages.mjs --check`), so a hand edit gets no exception;
- the topic and name are in `scripts/topic-names-reviewed.json`: a hash and what it is (place,
  agency, company, statute, or ordinary words such as "Large Scale"). A person is never entered.
  An official named right beside their own public office ("Jane Roe, Planning & Zoning Director")
  needs no entry: core's `officeHolders` finds them, the rule the tracker build masks by.

An email, phone number or street address there fails as `contact` and has no exception. After
reading each new name, add it with
`node scripts/topic-names.mjs --add "<topic>|<name>|<kind>"`; without `--add` it prints the names
not reviewed yet.

## The turnout data

`projects/gap-map/workers/api/src/data/voter-turnout.json` is generated JSON too. It holds the federal
election survey's own row names, and the screen takes a few places for people. A flagged text in
**that one file** passes only when it is, letter for letter, in
`scripts/turnout-places-reviewed.json` (`scripts/pr-gate-turnout.mjs`). Each entry says why it is a
place. A person is never entered. Anything else flagged there still stops the push, and secrets, ids
and emails have no exception.

## The saved essentials pages

`core/src/__tests__/fixtures/essentials-verify-pilot.json` holds the text of real government pages,
one page a line. Private people in it read `[Name]`. What the screen still flags passes in **that one
file** only through `scripts/essentials-names-reviewed.json` (`scripts/pr-gate-essentials.mjs`): each
entry is an exact text with its kind (official, place, agency, ordinary words) and why. The gate takes
those texts out and screens the rest again, so an official passes beside the office and nowhere else.
An entry marked `alone` passes only as a whole heading. A private person is never entered.

## Before a push

The `pre-push` hook (`lefthook.yml`) runs `pr-gate.mjs` on the branch's committed lines and stops the
push on a finding, a failed build or a missing `origin/main`. It checks the checked-out branch, so
push the branch you are on. gitleaks runs in CI only.

## Run it yourself

```
pnpm turbo build --filter=@gap-map/core
node scripts/pr-gate.mjs --base origin/main     # the PR's added lines
node scripts/research-privacy.mjs               # all of docs/research
node --test scripts/pr-gate.test.mjs scripts/research-privacy.test.mjs   # synthetic cases
```

The gitleaks version and sha256 are pinned in the workflow; change both together.
