# Public snapshot: scan report (2026-12-06)

> History: the repository made from this snapshot is this one. The scripts were removed on 2026-12-23;
> `docs/pr-gate.md` describes the checks that run now.

The plan (Desk `needs/odw-public-repo-plan`, option a): publish a fresh public repository from
one cleaned commit of `main`, with a noreply author. This private repository keeps the history.
Nothing has been pushed anywhere; the snapshot is built locally and waits for the principal's go.

## How to build it

```
node scripts/public-snapshot.mjs --out <empty dir outside the repo> --ref origin/main \
  --names <private names list> --ids <real Cloudflare ids list> --report <report.md> --commit
```

- `--names` and `--ids` are kept outside the repo (same rule as the pilots' `REDACT_FILE`) and
  never put on the Desk. Rebuild them with the steps below.
- `PRINCIPAL_EMAIL` (env) adds a check that the maintainer's personal address appears nowhere.
- Unit tests: `node --test scripts/public-snapshot.test.mjs`.

## Regenerating the private lists

Both lists live only in the session that built the snapshot. A fresh worker rebuilds them from
the repo and its PR history. Write them outside the repo, for example in the session scratchpad.

**Names list (`--names`)**

1. `git fetch --unshallow origin` (or `git fetch origin main`), so the PR merge commits and their
   parents are local. `gh api` must reach the repo.
2. `python3 scripts/public-snapshot-names.py --out <outside>/private-names.txt`. It reads the
   redaction PRs #287, #324, #325, #328, #330, #333 and #334 and writes:
   - full names removed from `redact.txt`
   - each run of capitalized words that a PR removed from an evidence row, and the adjacent
     pairs in it
   - the run's surname alone, when that surname is rare outside the files the PR changed.

   On 2026-12-06 it printed 9 full names, 67 pairs and 40 surnames: 116 terms.

3. Build a snapshot with the list. Review every `private_names` hit and every file that
   "Private names replaced" touched. On 2026-12-06 there were 7 hits on `main` before the fix:
   - 4 were real leftovers (2 names in 3 files), now fixed on `main`
   - 3 were one product brand that shares a surname, in 2 files.

   The list also matched 1 official with the same name in the officials roster.

4. For each collision, append an exemption line `!<term><TAB><path>` to the list, one line per
   file. On 2026-12-06: 3 lines, covering 2 terms in 3 files.
5. Re-run the snapshot. Expect `Private names replaced: 0` on `main` after the fix, and `Blocking: none`.

**Ids list (`--ids`)**

1. List the account's D1 databases with the Cloudflare MCP `d1_databases_list` tool and its KV
   namespaces with `kv_namespaces_list`. Do not use the `execute` tool.
2. Write each `uuid` (D1) and `id` (KV), one per line, to `<outside>/known-ids.txt`.
   On 2026-12-06 there were 6 ids: 4 D1 and 2 KV. The account id is not in the list. The scan's
   generic `account_id` pattern covers it.

## What the script changes in the snapshot

Files are rewritten, not dropped, so the tests still pass.

| Check                    | Rewrite                                                                                                                            | Blocks if left over |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| claude.ai session links  | id becomes `session_redactedNN` (distinct ids stay distinct)                                                                       | yes                 |
| claude.ai artifact links | id becomes `redacted`                                                                                                              | yes                 |
| Email addresses          | person or free-mail local part masked; office mailboxes and reserved test domains kept                                             | yes                 |
| Private names            | `[name removed]`, with per-file exemptions for a different person (an official) of the same name                                   | yes                 |
| Scraped contact files    | `officials-roster/handcheck-roster-pages.json`: copied page text (street addresses, phones, mailboxes) stripped; the findings stay | review              |
| Cloudflare resource ids  | none found; the known ids and wrangler id fields are scanned                                                                       | yes                 |
| Secrets                  | none found; key, token, private-key and `.env` patterns are scanned                                                                | yes                 |
| Contact                  | `CONTACT` placeholder in `CONTRIBUTING.md` until the address is chosen                                                             | n/a                 |

## Verified on the snapshot

- One commit, author and committer `Open Data Works <open-data-works@users.noreply.github.com>`.
- `pnpm turbo run lint type-check test`: 19 of 19 tasks pass. `pnpm format:check`: clean.
- Two names that earlier PRs redacted in one pilot were still present on `main` in other files
  (4 occurrences in 3 files). The snapshot replaced them, and a follow-up PR fixed `main` in the
  same `[name removed]` style. With that fix, a snapshot of `main` replaces 0 names.

## Left for review (not blocking)

- `contact_heavy` files below hold office phone numbers from public agendas and government pages,
  and the masked `name.removed@` addresses. Office numbers are organizational, so they stay.
- `.claude/`, `docs/decisions.md` and `docs/lanes*.md` are internal working notes (session links
  removed). Whether they belong in the public repo is the principal's call.
- The `data problem` label the new issue form uses must exist on the public repo.

## Generated report

- Source: `HEAD` at `e17dc259d0cf`
- Files in snapshot: 1197
- Commit: one commit, author `Open Data Works <open-data-works@users.noreply.github.com>`
- Contact: `CONTACT` placeholder in 1 file(s), to be replaced with the project address
- Private names scan: 457 names from an out-of-repo list
- Known Cloudflare ids checked: 6
- Prettier: 29 file(s) re-formatted

### Rewrites applied

| What                                       | Count |
| ------------------------------------------ | ----- |
| Files changed                              | 33    |
| claude.ai session ids replaced (distinct)  | 6     |
| Personal-provider addresses masked         | 9     |
| Staff (person-like) addresses masked       | 237   |
| Private names replaced with [name removed] | 4     |
| Files excluded                             | 0     |
| Scraped page text stripped (files)         | 1     |

### Changed files

- `.claude/skills/fact-video/SKILL.md`
- `docs/benchmarks/meetings-selfhosted-page-v16-300-2026-12-05.json`
- `docs/decisions.md`
- `docs/lanes.md`
- `docs/lanes/lead.md`
- `docs/research/finances-feasibility/scan.json`
- `docs/research/housing-zoning-pilot/evidence.csv`
- `docs/research/immigration-enforcement-pilot/evidence.csv`
- `docs/research/officials-roster/handcheck-roster-pages.json`
- `docs/research/opioid-settlements-pilot/evidence.csv`
- `docs/research/topic-sources.md`
- `projects/gap-map/core/src/__tests__/budget-guards.test.ts`
- `projects/gap-map/core/src/__tests__/directory-export.test.ts`
- `projects/gap-map/core/src/__tests__/dissolutions.test.ts`
- `projects/gap-map/core/src/__tests__/essentials-research.test.ts`
- `projects/gap-map/core/src/__tests__/fixtures/agenda-items/legistar-dane-items.json`
- `projects/gap-map/core/src/__tests__/fixtures/agenda-items/legistar-riverside-items.json`
- `projects/gap-map/core/src/__tests__/fixtures/essentials-pilot.json`
- `projects/gap-map/core/src/__tests__/fixtures/essentials-verify-pilot.json`
- `projects/gap-map/core/src/__tests__/fixtures/meetings-pages/fort-collins-co-range.html`
- `projects/gap-map/core/src/__tests__/listing-doubt.test.ts`
- `projects/gap-map/core/src/__tests__/officer-email.test.ts`
- `projects/gap-map/core/src/__tests__/official-terms.test.ts`
- `projects/gap-map/core/src/__tests__/refused-urls.test.ts`
- `projects/gap-map/core/src/__tests__/release-export.test.ts`
- `projects/gap-map/core/src/__tests__/research-absence-withdraw.test.ts`
- `projects/gap-map/core/src/__tests__/unloadable.test.ts`
- `projects/gap-map/core/src/__tests__/website-research.test.ts`
- `projects/gap-map/workers/api/src/__tests__/admin.test.ts`
- `projects/gap-map/workers/api/src/__tests__/essentials.test.ts`
- `projects/gap-map/workers/api/src/__tests__/officials.test.ts`
- `projects/gap-map/workers/api/src/__tests__/research-absence-withdraw.test.ts`
- `projects/gap-map/workers/api/src/data/pilot-evidence.json`

### Scan of the finished snapshot

Blocking: none

| Category        | Blocking | Files | Hits |
| --------------- | -------- | ----- | ---- |
| claude_links    | yes      | 0     | 0    |
| emails          | yes      | 0     | 0    |
| principal_email | yes      | 0     | 0    |
| private_names   | yes      | 0     | 0    |
| cloudflare_ids  | yes      | 0     | 0    |
| secrets         | yes      | 0     | 0    |
| secret_files    | yes      | 0     | 0    |
| contact_heavy   | review   | 5     | 723  |

#### contact_heavy

- `docs/benchmarks/meetings-selfhosted-page-v14-docgate-300-2026-12-05.json` (9)
- `docs/research/housing-zoning-pilot/evidence.csv` (147)
- `projects/gap-map/core/src/__tests__/fixtures/essentials-pilot.json` (170)
- `projects/gap-map/core/src/__tests__/fixtures/essentials-verify-pilot.json` (250)
- `projects/gap-map/workers/api/src/data/pilot-evidence.json` (147)
