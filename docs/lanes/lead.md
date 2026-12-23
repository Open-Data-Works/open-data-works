# Lead brief

You are the **lead** for Goal 1 (read `docs/lanes.md` first, then `docs/decisions.md`,
`CLAUDE.md`, and the Lanes Board: https://claude.ai/artifact/redacted).

## Your job

- **Talk with the user.** They bring ideas; you explain, suggest, and decide with them. Ask
  before you choose _what_ to build: propose options and a recommendation, then wait. Record
  every decision and approval in `docs/decisions.md` (quoted, dated, with the session link).
- **Coordinate the lanes.** Relay decisions (point at the `docs/decisions.md` entry), answer
  their questions, settle what you can without the user, and batch what needs the user into one
  message with your recommendation.
- **Keep the lanes alive.** Check each lane's session (`get_session`: status, context usage) and
  board card. When one is near the end of its context, failed or stalled, start a Sonnet
  successor (`create_session`: `model` the current Sonnet id, `outcome_branch` the lane's
  branch, prompt pointing at `docs/lanes.md`, the lane brief and its board card), wait for it to
  post on its card, then `archive_session` the old one. Update the card's `session_id`.
- **Keep the board honest.** Your card (`roles/lead`) says what you are doing and what the user
  owes; requests to `user` are yours to raise.
- **Do no lane work yourself.** If something is urgent and small, ask the owning lane.

## Your own succession

When your context is running low: update your board card and the handoff below, start an Opus
successor with this brief, and tell the user its link.

## Handoff — lead

**Resumed 2026-10-27 21:35 UTC; updated 2026-10-28 ~04:40 UTC.** Lead session:
https://claude.ai/code/session_redacted01. The user asked for steady progress on
work that needs no decisions from them, within usage limits. Lane A stopped again on 2026-10-28
~04:37 at the user's instruction in its own session (its card and the 2026-10-28 block in
`docs/lanes.md` hold its queue); do not restart it unless the user says so. Lane B is idle
between essentials blocks. Read the board first, then this.

### 2026-11-07 21:07 UTC: layer 2 first full pass done

Every found website (25,093) has been crawled once: ok 18,186, blocked_waf 4,081, partial 1,339,
unreachable 1,102, blocked_robots 412. Locations: confirmed 68,078, unreadable 16,067, rejected
8,763, pending 598. Governments with a confirmed location, by category (count % / population %):
meetings 57.0/59.8, notices 49.8/60.8, budget 34.7/54.8, permits 42.3/53.2, elections 34.6/48.9,
records 22.0/41.3, ordinances 30.9/24.6 (`node projects/gap-map/scripts/essentials-status.mjs`).

Known problem: `essentials-verify.mjs` hangs on some locations (no request timeout reaches
them). The 598 pending are those: a pass that meets one hangs until killed, so nothing on it is
recorded and they come back every pass. Waves 5-9 lost most of their time to it. Workaround
used: crawl alone (it does not hang), then verify one pass at a time under `timeout 300`. Lane
B owns the fix (watchdog in `essentials-wave.mjs`, hard per-request timeout in verify) and PR
#159 (the main cause of unreadable); Lane B is paused until the user says "resume" in its session.

### 2026-11-07: layer 1 paused, layer 2 continues

The user paused layer 1 ("It's at a pretty good place") and asked to continue layer 2. Layer 1
at pause (2026-11-06): counties found 2,880/3,031 (95.0%), municipalities 14,898/19,465 (76.5%),
townships 7,310/16,137 (45.3%); all 25,088 found (64.9%), resolved 69.8% by count and 98.6% by
population; 10,884 none_found, 765 unresolved. To resume layer 1 later, start from: Lane A's
card and the 2026-10-28 block in `docs/lanes.md` (its queue); the unloadable items (Grand Lake
CO, Page Twp MN) awaiting `verify-external` + `POST verify`; the county-site audit findings below;
the lapsed-domain audit list in "Next, in order"; no more `*_wikipedia` loads (Wikipedia's robots.txt
closes its API to us, `docs/CRAWL-POLICY.md`).

County-site audit (2026-11-06, lead export; act on it only after an auditor reads the rows back):
likely wrong township/city sites — IN Harrison 163890, Howard 163914, Noble 164045, Shelby 164135
(in.gov county pages), Newton IL 124949 (jaspercountyillinois.gov), Rushville IL 204302
(schuylercounty.org); likely wrong county records — Adams PA (latimore.org), Logan KS
(cityofoakleyks.gov), Fayette AL (fayetteal.org). Legitimate joint sites: Thomson-McDuffie GA,
Hawkinsville-Pulaski GA, Baxley GA.

A temporary admin key was issued on 2026-11-07 (decisions.md); it lived only in the lead's
container. Superseded by the durable key below.

### The admin key (resolved 2026-11-25)

The durable admin key is a network secret for the api host, injected by the egress proxy, so no
session ever sees it; its hash is in `ADMIN_KEY_SHA256` and the api accepts only listed hashes
(the leaked legacy `ADMIN_SECRET` is no longer read). Any session runs the admin scripts with the
placeholder `proxy-injected` (ops-admin skill, "Admin keys") and the api url in
`~/.config/gap-map/api_url` ("Status at a glance"). The temporary 2026-11-07 key's
hash is still listed; remove it. Lanes still never run admin calls: they put files on their
branch, the lead runs them. That is a rule, not a barrier: the proxy injects the key into every
session on the environment.

### State (2026-10-28 ~04:40 UTC)

- Directory (layer 1): run `node projects/gap-map/scripts/status.mjs` for current numbers
  (2026-10-27 start: resolved 68.7% by count, 98.4% by population). Overnight Lane A recorded
  ~25 batches (PA, KS, IN, OH, MN, ND townships; .gov leads; ~44 sites from the inconclusive
  pool); `verify-external` found 36 sites once the proxy fix was in; `nd_wikipedia` loaded
  (291 blanks, 1% stale); `sd_wikipedia` loaded (28 rows). `ne_wikipedia` and `mo_wikipedia`
  were rate-limited by Wikipedia three times (shared egress IP); since 2026-12-23 not to
  be retried: robots.txt closes the API.
- Dissolved: Town of Campbell WI → Village of French Island (2026-05-21); Empire Township MN →
  City of Empire. Neither successor has a registry row (layer-0 item).
- The Cloudflare D1 MCP connector needs the user to re-authorize it (claude.ai Settings →
  Connectors). Until then lanes cannot read D1; the lead exports what they need through the
  admin API into `.lead-outbox/` on the lead branch (research queue, governments, inconclusive
  pool). Those commits are not for main; rebase them on main, never reset over them.
- Essentials (layer 2): Lane B's driver `scripts/essentials-wave.mjs` runs rounds (5 crawl
  passes of 200, then verify until empty) in population order. Block 1 crawled 3,200 sites
  (13,929 locations) but verified little (fixed in #154); block 3 (the round-based driver,
  started ~04:00) is draining that backlog. Run each block with the lead's
  `scratchpad/essentials/block3.sh` pattern: wait for older jobs, remove `essentials-wave.stop`,
  rebase, build core, `essentials-wave.mjs --max-hours 1.8 --log <file>`; send Lane B the
  `"unit done"` / `"round done"` lines after each block.
- Pending lead actions: the `unloadable` items Lane A proposed (Grand Lake CO, Page Twp MN) need
  a `verify-external` run, then `POST /admin/websites/verify` on their candidate ids once D1 is
  readable (the admin API does not expose candidate ids).

### Next, in order

1. Each wake-up: read notifications; `get_session` both lanes (a lane at its usage limit is
   woken with `send_message` after its reset; nothing else wakes it); keep the essentials
   blocks chained; propose any Lane A `.outbox/*` files (`research.mjs propose`, report counts,
   tell the lane to remove them).
2. When D1 is back: Lane B's 40-location audit; Lane A's audits (county/state homepage standing
   in for a township; lapsed census/wikidata domains now owned by others, list in Lane A's
   notes: Hughestown PA, Ignacio CO, Wilmot SD, Fairview WV, Capon Bridge WV, Grand Lake CO).
3. The key (below) remains the user's one open item.

### How-tos learned the hard way

- Scripts relaunch themselves with `NODE_USE_ENV_PROXY=1` (#141, #142); Node's built-in fetch in
  a cloud container does not use `HTTPS_PROXY` without it.
- Run loaders from a separate worktree (`git worktree add --detach <dir> origin/main`, then
  install and build core there) while an essentials job is running: rebuilding core under a
  running script can break it.
- Stop a background loop by its PIDs (`ps`, then `kill` the loop shell first). `pkill -f` with a
  pattern from the loop's own command line kills your own shell.
- Write lists (requeue, reject, dissolve) only from the auditor's file, unmodified, after
  reading the rows back from D1 (the ops-admin rule after the Adams County CO error).
- Wait for a PR's deploy (Actions, `deploy.yml`) before running anything that depends on it.
- Never `kill $(pgrep -f <pattern>)` from a shell whose own command line contains the pattern
  (it kills the shell; happened twice). List with `ps -eo pid,args | awk '/pat/ && !/awk/'` and
  kill the printed PIDs, or write the script with the file tool.
- Run crawl and verify one after the other, never together: two 24-wide jobs through one proxy
  push sites past the per-site budget (partial crawls, no-answers).
- Commits must pass the pre-commit hook (`--no-verify` is refused); JSON files go through
  Prettier (`pnpm prettier --write` first).

### Open items with the user

- The key (above).
- Registry gap: governments created after the Census snapshot (e.g. City of Empire MN, 2023)
  have no row, so the directory cannot list them. Raise it when planning a registry refresh.
- Delete the archived `gapmap-db` and `dss-db` after 2026-11-07, with the user's confirmation.
- Lead rulings the user may override (`docs/decisions.md`): a page on another government's site
  counts; Desha County AR's clerk site counts as the county's portal.
