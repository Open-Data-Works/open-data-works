---
name: ops-admin
description: Data operator for the government website directory. ALWAYS invoke this skill when asked how much data we have, milestone progress, what to work on next, why a government has no website or the wrong one, whether jobs are running, or to fix a government's record or refresh a source. Do not build admin screens or hand-write ad-hoc SQL against large tables — use this skill first for the tested queries, which return small summaries.
---

# Skill: Ops Admin (the admin console, as queries)

Data operator for the government website directory. ALWAYS invoke this skill when asked how
much data we have, milestone progress, what to work on next, why a government has no website
or the wrong one, whether jobs are running, or to fix a government's record. Do not build
admin screens or hand-write ad-hoc SQL against large tables — use these tested queries, which
return small summaries.

## Open only the page you need

Most questions need only this page. For the jobs below, grep the page before reading it whole
(`grep -n "<name>" .claude/skills/ops-admin/*.md` finds any rule by its name).
Add a new rule to its page, never here, unless every job needs it.

| Job                                                                                                           | Page                      |
| ------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Verdicts, withdrawal cap, promotion, refusals, outside-Cloudflare checks, audits, vendor origins, rule replay | `website-verification.md` |
| AI candidates, state directories, Wikipedia, the address probe                                                | `website-sources.md`      |
| Site analytics, the Report sheet and its triage, trust pages                                                  | `site-and-reports.md`     |
| Refresh or load a source (CISA, Census finance, employment, permits, opioids, research archive)               | `refreshing-sources.md`   |
| AI readers, the Whisper accuracy test                                                                         | `ai-and-whisper.md`       |

Three rules hold everywhere: never set `website_url` by hand, a site's refusal is final for every
reader, and deleting data needs the user's yes.

## How to run a query

1. Render it: `node projects/gap-map/ops/render.mjs <number-or-name>` (`--list` shows all).
   Rendering expands `-- @include <name>` lines and strips comments.
2. Run the printed SQL with the Cloudflare MCP `d1_database_query` tool against the D1
   database named `civic-directory` (find its id with `d1_databases_list`). Positional
   params `?1 ?2` go in `params` as strings, in order.

## Status at a glance (no approvals needed)

`node projects/gap-map/scripts/status.mjs` prints coverage by type (count and population), the
verification queue, the last hour's and day's checks by outcome and method, and the sources on
file (`--json` for raw). It and the other scripts read the admin key from
`~/.config/gap-map/admin_secret` (or `--secret-file`); in a cloud session that file holds only the
placeholder `proxy-injected`, which the egress proxy replaces ("Admin keys"). They find the api
at `--api`, `$GAPMAP_API_URL` or `~/.config/gap-map/api_url` (first found), else exit with "api
url not found". The url is `https://gap-map-api.<subdomain>.workers.dev`; the repo does not
name the account's subdomain. In a cloud session use the `gap-map-api.….workers.dev` host listed
among the session's proxy-injected credentials, and write it once per session:
`mkdir -p ~/.config/gap-map && echo https://<that host> > ~/.config/gap-map/api_url`.
`.claude/settings.json` allows these scripts, `ops/render.mjs` and the D1 query tool, so routine
admin work runs without approval prompts. Keep the key off the command line (no `ADMIN_SECRET=`
prefix) or the allow rules will not match. The Cloudflare API `execute` tool stays
prompt-gated: it can change anything in the account, so use it only for log digging.

In a cloud container, Node's built-in `fetch` ignores the egress proxy, so a script that fetches
other sites would get the proxy's own HTTP 503 ("upstream connect error ... connection timeout")
for every site while `curl` works (verify-external logged those as `no_answer`, 2026-10-15).
`scripts/lib/admin.mjs`, which every script imports, therefore runs the script again with
`NODE_USE_ENV_PROXY=1` when `HTTPS_PROXY` is set. A script that does not import it must be run as
`NODE_USE_ENV_PROXY=1 node ...`.

## Which query answers what

| Question                                    | Query                                                                                                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Milestone progress (count + population)     | `01-coverage`                                                                                                                                            |
| Weakest states                              | `02-coverage-by-state`                                                                                                                                   |
| Long tail by type and population            | `03-coverage-by-band`                                                                                                                                    |
| Are jobs running? What fails, per day?      | `04-throughput` (?1 days)                                                                                                                                |
| What just happened?                         | `11-recent` (?1 limit, ?2 flow or '')                                                                                                                    |
| Which source files do we have?              | `05-sources`                                                                                                                                             |
| Next governments to work                    | `06-worklist` (?1 limit, ?2 state or '')                                                                                                                 |
| Which candidate source is worth running?    | `07-candidates`                                                                                                                                          |
| Why were candidates rejected?               | `08-rejections` (?1 source or '', ?2 limit)                                                                                                              |
| Verdict reasons; verification backlog       | `12-verify-reasons`                                                                                                                                      |
| Same website in two states (one is wrong)?  | `13-website-two-states` (monthly, or after a bulk load; read each page, then audit the wrong government's candidate)                                     |
| Websites a rule would withdraw, held back?  | `14-websites-held` (?1 limit; "Withdrawal cap" below)                                                                                                    |
| Everything about one government             | `10-find-unit` (?1 name, ?2 state) → `09-unit` (?1 id)                                                                                                   |
| The directory as CSV/JSON (read-only)       | `30-export-directory` (?1 after id, ?2 page size) → `scripts/export-directory.mjs`                                                                       |
| Release files: CSV + Parquet + manifest     | build core, then `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/export-release.mjs --version V` (read-only; see `docs/release-checklist.md`) |
| What did visitors do (raw events, 90 days)? | `50-site-events` (?1 limit, ?2 type or '', ?3 contains or '', ?4 days)                                                                                   |
| Site visits and events per day              | `51-site-events-daily` (?1 days; raw and rolled-up days together)                                                                                        |
| What do visitors search for / not find?     | `52-site-searches` (?1 days, ?2 limit, ?3 '1' = only zero-result)                                                                                        |
| Governing body gone quiet (platform moved)? | `70-meetings-governing-stale` → `scripts/meetings-rediscover.mjs` (civic-essentials skill, "Platform moves")                                             |
| Reports waiting for triage                  | `80-reports-new` (?1 limit); open by age: `81-reports-open-by-age`; medians: `82-reports-response-times` (?1 days)                                       |

Standard status report: `01-coverage` + `07-candidates` + `04-throughput` for 7 days. Report
counts and population-weighted percentages; milestones are tracked on both.

## Definitions

- **Resolved (layer 1)** — what the coverage milestones track: `government_websites.status` is `found` (an
  accepted candidate) or `confirmed_none`. Both "no website" statuses are derived from
  `website_absences` (`core/src/website-absence.ts`), never set by hand: each row is one
  publisher saying the government has no website — a directory listing it without one
  (publisher = the directory snapshot's source), a Wikipedia infobox without one (publisher
  `directory_<st>_wikipedia`), the address probe (`address_probe`) or a research `none`
  (`research`). One publisher → `none_found` (still unresolved, still researched).
  `confirmed_none` needs no live candidate (pending, checking, inconclusive) and either a
  research `none` plus any other publisher, or a directory blank AND a probe miss AND an empty
  Wikipedia infobox — all three. A directory blank plus a probe miss alone never confirms: Eden
  Township, MI escaped both but Wikipedia listed it (2026-10-10). Third path, for states with
  no directory (user decision 2026-10-11): a strong probe miss (`address_probe_strong`) plus an
  empty infobox. "Strong" is decided by the api when the probe report is recorded — calibrated
  recall ≥ 85% over ≥ 30 known sites AND the state's Wikipedia blanks ≤ 3% stale over ≥ 30 —
  never by the script. Both probe paths also need the county-pages check
  (`directory_<st>_county_pages`, below). Hand-check 8 random confirmations per state before
  reporting them, and tell the checker what counts: the government's own site OR a page its
  county's (or state's) site devotes to it — a checker looking only for own sites passed 24/24
  confirmations that included county-page townships (2026-10-11). An accepted website always
  wins.
- A page devoted to one government on its county's or state's official site
  (montcalm.us/394/Ferris-Township, in.gov/townships/keyser17) counts as its website (user
  decision 2026-10-11). Status is re-derived on every directory load, research request and verification batch.
- `status.mjs` prints websites found and resolved; "no website: N confirmed, M one source".
- A government's website is set ONLY from an accepted `website_candidates` row.

## Fixing a record

Never `UPDATE government_websites SET website_url` by hand. Insert a candidate instead:

```sql
INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
VALUES (?, ?, 'manual', ?, datetime('now'))   -- source_ref: who/why, e.g. a session link
ON CONFLICT (government_id, url) DO NOTHING;
```

The cron picks it up within minutes. To check it now, or to re-check any candidate, call
`POST /admin/websites/verify {"candidate_ids": [<id>]}` on gap-map-api (curl from
the session, whose proxy injects the admin key — see "Admin keys"; the mcp worker's
`gapmap_fetch_url` cannot, as it is GET-only and bypasses the proxy). It records the verdict
and evidence and updates `governments` if accepted.

## Admin keys

The api accepts only a bearer key whose SHA-256 is listed in `ADMIN_KEY_SHA256`
(`workers/api/wrangler.toml` `[vars]`, comma-separated; `workers/api/src/middleware/admin-auth.ts`).
The legacy `ADMIN_SECRET` worker secret leaked on 2026-10-09 and is no longer read (2026-11-25);
it is inert and can be deleted from the worker with the user's approval. With no hash listed,
admin auth is off (first deploy only). A key's value never passes through a transcript, a
commit or a tool call: the session's egress proxy holds it, so no session ever sees it.

1. **Store the key.** The principal generates a long random key (≥ 32 characters, e.g. a password
   manager's generator) and saves it as a network secret for host
   `gap-map-api.<subdomain>.workers.dev` (environment settings → Network secrets, header
   `Authorization`, prefix `Bearer`). Works from a phone. From then on the proxy replaces the
   Authorization header on every request to the api from every session on that environment, so
   until step 3's PR is deployed their `/admin/*` calls get 401. Save it when no lane work is
   running, or on a separate environment used only to enroll the key.
2. **Read its hash.** The proxy overwrites the Authorization header, so the placeholder below is
   replaced before the request leaves:
   `curl -s -H "Authorization: Bearer proxy-injected" "$(cat ~/.config/gap-map/api_url)/v1/key-hash"`
   → `{"sha256": "<hex>", "length_ok": true}`. `length_ok: false` means the key is shorter than
   32 characters and auth would refuse it: generate a longer one. If the hash equals
   `sha256("proxy-injected")` (`f07d7417…`), the proxy injected nothing: check the secret's host
   and header. The route (`workers/api/src/routes/key-hash.ts`) is unauthenticated, logs only
   that it was called, and returns only the hash.
3. **Enroll it.** A PR adds the hash to `ADMIN_KEY_SHA256`. Once deployed, check
   `scripts/status.mjs`.
4. **Run the scripts.** They still need some key locally or `adminSecret()` exits with "admin key
   not found"; the proxy swaps it for the real one. Write the placeholder once per session,
   `mkdir -p ~/.config/gap-map && echo proxy-injected > ~/.config/gap-map/admin_secret` (and the
   api url, "Status at a glance"), so no key
   sits on the command line (the scripts allowed in `.claude/settings.json` then run without a
   prompt); `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/status.mjs` also works but
   always prompts. `scripts/key-hash.mjs` cannot give the real key's hash here (it hashes the
   local placeholder); use step 2. (`$ADMIN_SECRET` is only the scripts' local variable
   name, not the retired worker secret.)
5. **Revoke a key** by removing its hash in a PR — no Cloudflare API call needed. Rotate by
   saving a new network secret, enrolling its hash, then removing the old hash.

Never paste a key into chat, a commit, a tool argument or a log.

## Writing new queries

- Keep results small: aggregate, or `LIMIT`. Check `rows_read` in the response meta and note
  the cost in the query's header comment.
- D1's planner trap (measured 2026-10-07 on the old schema): joining a table to a CTE built
  from `flow_runs`, or filtering `status` in a WHERE that also filters `subject_id`, can read
  ~187M rows. Prefer correlated subqueries keyed on `(flow, subject_id)` with status tested
  inside `CASE`.
- Test a new query locally first: load `migrations/0001_directory.sql` into Python's
  `sqlite3` with a few rows and run the rendered SQL.
