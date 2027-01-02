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
A phone number or email has no exception; an official text that cites residents
("WHEREAS, residents ...") is not a comment. A comment has one exception: a row of
`trackers/<topic>/rows.json` marked `resident_words: true`. The name screen misses many speakers, so in
such a row every run of capitalised words is a `name` until somebody has read it and run `--review`.

## Export rule numbers

`scripts/export-rule-numbers.mjs` fails when a pack's public files change under rule numbers `main`
already uses (`export-rules.lock.json`). Two open pull requests can both take the next number, and
the nightly job compares numbers, so it would keep the old files. Fix: bring `main` in and move the
pack in `NIGHTLY_EXPORT_RULES` to the next free number. The meetings and links packs have no
number: they are built every night.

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

## Reviewed texts

Some files hold public names the screen takes for private people, and cannot carry `pr-gate: allow`.
`scripts/names-reviewed.json` lists, for each such file, the exact texts we read, with a kind and why
(`scripts/pr-gate-reviewed.mjs`). A text passes in **the file it was reviewed for** and nowhere else:

| File                                                                          | What the texts may be                           |
| ----------------------------------------------------------------------------- | ----------------------------------------------- |
| `voter-turnout.json` (the federal survey's row names)                         | a place                                         |
| `libraries.json` (library names, some named after a person)                   | a library                                       |
| `essentials-verify-pilot.json` (text of government pages)                     | an official, a place, an agency, ordinary words |
| `city-electric.json` (names of electric utilities)                            | a utility                                       |
| `city-transit.json` (names of transit agencies, some named after a place)     | a transit agency                                |
| `pensions.json`, `census-pensions.json` (names of governments' pension plans) | a place                                         |

- A text passes as a whole string only. An entry marked `inside` may stand in a longer string: the
  gate takes it out and screens the rest again, so an official passes beside the office and in no
  other sentence.
- A private person is never entered. There is no kind for one. Mask the name in the file instead.
- Anything else flagged still stops the push. Secrets, ids and emails have no exception.
- To add a file, add it with its kinds to `REVIEWED_FILES`. The topic file has its own rule, above.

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
