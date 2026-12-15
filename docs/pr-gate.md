# The PR gate: privacy and safety checks in CI

Every pull request runs the **PR gate** workflow (`.github/workflows/pr-gate.yml`) next to **CI**
(lint, type-check, test) and **Docs** (Prettier). None of the three has a path filter, so no PR
skips one. A PR merges when all are green and a reviewer has read the diff; the gate replaces the
by-hand privacy and safety pass, not the reviewer's judgment.

## What it checks

It reads only the lines the PR **adds**, never the whole tree.

| Finding  | Fails when an added line holds                                                                                                                                                                                  | Fix                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `secret` | a token, private key or assigned secret value (gitleaks over the PR's commits, and the patterns in `scripts/pr-gate.mjs`)                                                                                       | remove it, rotate it, rewrite the commit                      |
| `cf_id`  | a 32-hex value outside a URL or a labelled hash (a Cloudflare D1/KV/account id)                                                                                                                                 | use the placeholder (`D1_ID_RESOLVED_IN_CI`, `*_PLACEHOLDER`) |
| `email`  | an address that is not `contact@opendataworks.org`, `exports@mail.opendataworks.org`, on `example.*`, `.test`, `.invalid`, `users.noreply.github.com`, or a redaction placeholder (`name.removed@`, `someone@`) | use an `example.*` address                                    |
| `name`   | in a test, fixture or data file (`__tests__/`, `fixtures/`, `data/`, `*.test.*`, `.csv`, `.tsv`, `.jsonl`, `.sql`), a quoted string or cell that core's private-name screen (`screenTitle`) flags               | use a synthetic name, or mask the real one                    |

Output names the rule, file and line, never the matched text, so a leaked value is not copied into
the CI log.

## A deliberate exception

A line that must hold a flagged value on purpose (the name screen's own test names, a government
role mailbox a test needs) carries `pr-gate: allow` in a comment. The marker is in the diff, so the
reviewer sees every exception. It excuses a name or an email only: a secret or a Cloudflare id on that line still fails.

## Run it yourself

```
pnpm turbo build --filter=@gap-map/core
node scripts/pr-gate.mjs --base origin/main     # the PR's added lines
node --test scripts/pr-gate.test.mjs            # the scanners, on synthetic cases
```

The gitleaks version and sha256 are pinned in the workflow; change both together.
