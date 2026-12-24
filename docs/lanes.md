# Lanes — how the lead and the lanes work

Goal 1 is built as **layers**, each a standalone capability that later layers build on, and each
worked by its own **lane**: a Claude session (and its successors). A **lead** session talks with
the user and coordinates the lanes. Read this file at the start of every session.

## Roles

| Role        | Model  | What it does                                                                                                                                                                                                                                                                     |
| ----------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lead**    | Opus   | The user's interactive session: hears ideas, explains, suggests, decides with the user. Coordinates lanes, relays the user's decisions (recorded in `docs/decisions.md`), starts lane successors, keeps the board honest. Does no lane work itself. Brief: `docs/lanes/lead.md`. |
| **Lane**    | Sonnet | Builds one layer. Works on its own branch, merges its own PRs on green CI, deliberates with the lead and other lanes, and asks the user only through the lead. Briefs: `docs/lanes/<lane>.md`.                                                                                   |
| **Routine** | Haiku  | Optional scheduled helpers a lane or the lead creates (monitoring, small batch jobs). They report to the lead (send_message or the board), never to the user directly.                                                                                                           |

## Layers own their tables (decision 2026-10-14)

Each layer is the **only writer** of its tables. Later layers link to earlier ones by a foreign
key on their own tables, or by linking tables for many-to-many; they read earlier layers and never
write them. Shared logs (`source_snapshots`, `flow_runs`) are append-only and conflict-free
(two exceptions: `run_marker` and `server_use` rows are updated while their run is on).

| Layer                    | Lane | Owns (only writer)                                                                                                                                                   | Links to                            |
| ------------------------ | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **0 · registry**         | A    | `governments` (Census load), `government_dissolutions`, `src_census_*`                                                                                               | —                                   |
| **1 · websites**         | A    | `government_websites` (migration 0005; the old `website_*` columns on `governments` were dropped in 0010), `website_candidates`, `website_absences`, website `src_*` | `governments`                       |
| **2 · civic essentials** | B    | its four tables (migration 0006), crawled pages in R2 under `essentials/`                                                                                            | `governments`, `website_candidates` |

Code follows the same split: each lane puts its logic in its own modules and api route files.
Shared files (`core/src/index.ts` exports, `routes/admin.ts` mounts, `AGENTS.md` schema table,
`core/src/__tests__/sqlite-d1.ts`) take one-line additions only; merge `origin/main` before each PR.

## Where information lives

| Kind                                                                                               | Where                                                               |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Rules, contracts, briefs, how-tos                                                                  | Git: this file, `docs/lanes/*.md`, skills, ADRs                     |
| The user's decisions and approvals                                                                 | Git: `docs/decisions.md` (dated, quoted, with where they were said) |
| Live state: what each role is doing, next, blocked by, needs from the user; requests between lanes | The **Lanes Board** artifact: https://claude.ai/artifact/redacted   |
| Handoffs (what a successor needs)                                                                  | The role's board card (`handoff`) plus the handoff section below    |

**The board.** A claude.ai artifact with a small database, written with the `ArtifactData` tool
(`url` above). Collections:

- `roles/<id>` (`lead`, `lane-a`, `lane-b`, …) — `name, role, layer, model, session_id, status`
  (`working | waiting | blocked | idle | retired`), `now`, `next` (list), `blockers`,
  `needs_user`, `handoff`, `updated_at` (ISO). **Each role writes only its own card**, at the end
  of every work block, pinning `if_version` to the version it last read.
- `requests/<yyyy-mm-dd-slug>` — `from, to` (a role id or `user`), `text, status` (`open | done`),
  `resolution, created_at, resolved_at`. The sender creates it; the receiver resolves it.
  Requests to `user` are for the lead to raise.

If the board is unreachable, write the same fields into your handoff section below and say so to
the lead.

## How sessions work together

- **Start of a session:** read this file, your brief, `docs/decisions.md`, and your board card.
- **Deliberate before asking the user.** Lanes and the lead settle questions between themselves
  (send_message to the other session; board `requests` for anything that must outlive a
  session). Only the lead brings things to the user, batched, with a recommendation.
- **Approvals.** A user decision relayed by the lead counts once it is recorded in
  `docs/decisions.md`. If a lane is unsure, it asks the user directly in its own session.
- **End of every work block:** update your board card; keep your handoff section current.

## Succession

- **Lanes.** When a lane session is near the end of its context, failed, or stalled, the lead
  starts a successor (`create_session`, model Sonnet, the lane's branch as outcome branch) with a
  prompt pointing at this file, the lane brief and the board card, waits for the successor to
  post on its card, then archives the old session. A lane that sees its own context running
  low writes its handoff and tells the lead.
- **Lead.** When the lead's context runs low it writes its handoff (board card `lead` and
  `docs/lanes/lead.md`), starts its successor (model Opus), and tells the user the new session's
  link. The user continues there.

## The contract (layer 1 → layer 2)

Lane B reads only active governments with a found website: after 0005, from
`government_websites` (`status = 'found'`: `government_id, website_url, candidate_id`); until then
from `governments` (`website_status = 'found'`, `website_url`, `website_candidate_id`), plus
`id, name, gov_type, state, county_name, population` from `governments`.

- B keys every finding to `(government_id, website_candidate_id)`. When A changes or withdraws
  a website, the candidate id changes and B's rows for the old one are stale by construction.
- A may withdraw websites at any time. B never caches a website without its candidate id.
- If B finds a wrong website, it files a board request to `lane-a` with the candidate id and
  evidence; it never edits A's tables. New website candidates B discovers go through A's path
  (`scripts/research.mjs propose`, source `ai`).

## Shared resources

- **Migrations:** reserved numbers — A: 0005, 0010–0019; B: 0006–0009, 0020–0029. Each needs the
  user's approval (recorded in `docs/decisions.md`). Add the file to `sqlite-d1.ts` MIGRATIONS in
  the same PR.
- **Fetch budget:** the api cron belongs to A's verification (`WEBSITE_VERIFY_BATCH`). B never
  adds work to it; it crawls from scripts or its own throttled job, honouring robots.txt
  (`packages/robots`) with our real User-Agent (never spoofed).
- **Storage:** crawled HTML goes to R2 (`civic-sources`), never to D1 (`.claude/rules/sources.md`).
- **Deploys:** every lane deploys through `main`; CI serialises them. Watch your own deploy.
- **Admin key:** a network secret the egress proxy injects for the api host; scripts run with
  the placeholder `proxy-injected` (ops-admin skill, "Admin keys") and read the api url from
  `~/.config/gap-map/api_url` ("Status at a glance"). Never paste a key anywhere.
- **Web search** is shared per turn; keep research agents within the skill's budgets.

## Handoff — lane A

**2026-10-28 state. Resume cold from here.** The user is away; the lead relays decisions. All results
files below were spot-checked and proposed by the lead; no outbox is pending (check `git ls-files
.outbox`; never open a PR while one is on the branch, and remove a folder when the lead says it was
applied).

Done 2026-10-27/28 (all proposed): PA batch 2, KS A-C (75 townships), IN A-D (100), OH A-C (75), MN A-B
(50), ND A-C (90), plus hand files (Emery UT, Greeley KS, Union/Erie PA, Locke and Thorncreek IN,
Smithfield OH), the inconclusive-pool batch inc-0 (10 sites of 22), and the Campbell WI dissolution.
Merged code: PA OOR blanks are hints only (#143), soft-404 sibling for id-routed URLs such as CivicPlus
`/1921/German` (#151), proxy relaunch (#142), county-aware CISA matching (#140).

How a batch runs: build it from the lead's research-queue export (`.lead-outbox/research-queue-*.json.gz`
on branch `claude/usa-transparency-platform-142v9a`; D1 reads need a re-authorized connector), most
populous first, walled counties excluded; one opus agent per 20-30 townships with the
`website-research` protocol; a second opus agent spot-checks 4-5 nones from scratch; I fetch every
proposed site by hand; one results file per batch with README in `.outbox/<name>/`. Walled county hosts
(Cloudflare 403/Radware even through `gapmap_fetch_url`) mean `skipped`, never `none`.

Still queued: inconclusive pool (`.lead-outbox/inconclusive-2026-10-28.json.gz`; no_government_evidence
and name_not_found, 170 governments in 8 batches of 22 under scratchpad `INC-n.batch.json`; batch 0 gave
10 sites, batch 1 was running), then more KS/IN/OH/MN/ND township batches, the remaining 10 unloadable
counties' hand-check (item 3 below), the German/Fulton check (proposed before #151 deployed; re-propose if
still rejected), Wayne County WV re-check on or after 2026-11-13.

Held (re-check when the host can be read): Garrison/Crow Wing MN (invalid cert, needs 2 sources), 10 MN
townships in Rice/Becker/Scott/Cass/Blue Earth, Rushseba/Chisago, Benton/Carver, Pleasant Grove/Olmsted;
Grand Forks and Cass ND (county hosts walled), Allen and Elkhart IN (Milan, Marion, York), Smith/Whitley
IN (empty in.gov shell), Reno, Dickinson, Gray, Haskell, Rooks, Smith, Graham, Lane KS counties, Silver
Lake KS (page exists, 403), Wayne/Muskingum OH, Madison/Columbiana OH, Saltcreek/Pickaway and
Jackson/Darke OH, Harrison/Preble OH, PA Bell, Clearfield/Cambria, Monroe/Wyoming.

ND note: a research `none` confirms an ND township only if it has an English Wikipedia article with a
blank infobox website (nd_wikipedia is loaded; the loader reads county categories). Others stay
`none_found`.

Rules learned: any `none` that would confirm needs a stronger-model pass; first passes may only
propose sites or skip. Check the county's other hosts (election site, township sections) before a
none. A county contact card, an officers/phones/meeting-time page, or a page shared by several
governments is not a website. A page devoted to one government on another government's official site
with its own documents (ordinances, minutes, budget, zoning) counts. A site that loads and names the
township and county itself needs no second source (the second-source rule is for the unloadable rule).
A state-platform page counts when it carries its own content; an empty meeting-streaming shell does
not. A lapsed domain now hosting spam is not the site. Write ids only from your own files, never from
a message. Admin calls run from files in `.outbox/<name>/`; this environment has no admin key.

2026-10-14 (second block). Done and merged: migration 0005 (`government_websites`, #108) and 0010
(old `governments.website_*` columns dropped, #117); the county-pages fix (#114: a bare township
name under `/township/<name>/` is the township's even when a city shares it; township/city child
sitemaps are read first); the unloadable-site rule (#116, #118: see the `website-research` skill).
Coverage at the 0005 deploy: 38,736 governments, found 25,074, none_found 11,418, confirmed_none
1,246, unresolved 998; found is ~25,090 now. Research is recorded through the lead (no admin key
in lane sessions): results files go to `.outbox/<name>/` on the lane branch, the lead proposes
them and says when to remove them.

**Search budget is the limit** (~200 WebSearch per turn across all agents; ~70–100 governments
per turn). Never run more than ~3 batches of 25 in one turn. WebFetch is not rationed: do the
county-site check first by fetch, then one search per government.

Township research-none (decided 2026-10-14; the lead's proposal, the prompt that worked): for a
township under 2,500 people with county-pages + Wikipedia blanks and no probe, check the county
site for a page devoted to it, run one search, then commit: a site, or `none` with what was seen.
A research `none` plus any other publisher confirms (`confirmed_none`). Pilot: 25/25 committed,
10/10 nones agreed by a stronger model. Ohio batches 0–6 are done in the scratchpad of the session
that ran them (lost with it): only batch 0, 5, 6 were clean enough; rerun from the queue query in
`.claude/skills/website-research` order. Always spot-check at least 1 in 5 nones and every site;
stop and tell the lead if a batch disagrees on more than one item.

Open, in order (the lead's decisions, 2026-10-14):

1. **Audit of wrong found records** (third block, 2026-10-14). Shipped: county guard + soft-404
   (#120), the audit reject path `scripts/reject.mjs` / `POST /admin/websites/reject` (#121: an
   audit verdict sticks, nothing re-accepts it; the directory rescue no longer applies to a page
   that is `name_not_found` + `title_names_other_government` with no `text_name`), and the
   reference-host guard (#123: Wikipedia, web archive, place-lookup pages and a state portal's
   county entry are rejected). Applied by the lead from audit files: 31 shell/wrong-government
   candidates, 7 contact cards, 106255 and 8 others, 154 on shared non-government hosts, 10 follow-ups.
   Rule: write lists are taken only from the auditor's own file, never from a message. Remaining:
   the title-names-other-government audit covered 141 of 193 rows (52 not returned); the shared
   hosts that are county sites with township sections (ottertail, morrison, in.gov, local.wv.gov,
   sites.google.com, ...) still need a per-row fetch audit; 9 Arkansas counties and Cavalier ND
   went back to research (check each for a real county site).
2. **Township research-none** scale-up (stronger pass is the default, 2026-10-15: a first pass
   may only propose sites or skip; a stronger model re-researches every `none` that would
   confirm). Done and proposed: OH 75, KS 75, IN 50, MN 52 (2026-10-15). The first pass missed
   sites in 5 of 12 spot-checked Indiana nones and in Kansas (Harvey County hosts a page per
   township on its election site). Next: MN county sections via county-pages, then PA, then the
   OH/KS/IN/MN remainder. Thin nones to retry: counties behind Cloudflare (Rice, Cass, Becker,
   Scott, Blue Earth MN; Reno, Gray, Kearny, Haskell KS).
3. **Unloadable sites**: 22 counties share host 144.208.84.130 (19 MS, Madison Parish LA, Choctaw
   and Hale AL). The 12 hand-checked MS ones are in the lead's hands (propose, verify-external,
   admin verify). Hand-check the other ten (Clay, Jefferson Davis, Montgomery, Newton, Smith,
   Wilkinson, Yalobusha MS; Madison Parish LA; Choctaw, Hale AL) before proposing them.
4. **Officer sites** (decided 2026-10-14): a clerk's or other officer's site counts only when it is
   the county's portal. Check Casey KY and Stoddard MO against that.
5. **Admin key rotation**: the durable key is a proxy network secret, its hash is enrolled, and
   the api no longer reads the legacy `ADMIN_SECRET` (2026-11-25). Still open: remove the
   temporary 2026-11-07 key's hash from `ADMIN_KEY_SHA256` (ops-admin "Admin keys").
6. **Cloudflare 520s**: ~20 URLs fail only with HTTP 520 to our User-Agent. 52x now counts as
   connection-level for unloadable sites (user, 2026-10-14); still decide on a hand-checked sample
   whether a 520 with resolving DNS should count as `blocked:`. Never spoof a User-Agent.
7. Re-run county-pages for MN (lead has the command), then WI, MI, OH, IN, KS, IL, PA; re-check
   Wayne County WV (real commission site, compromised with spam) in 30 days.
8. Re-calibrate the "no pattern ⇒ no website" rule outside Minnesota.
9. **Layer-0 open item** (the lead raises it with the user at the registry refresh): governments
   created after the Census snapshot have no row, so the directory cannot list them (the City of
   Empire, MN, incorporated from Empire Township on 2023-02-14; the Village of French Island, WI, incorporated from the Town of Campbell on 2026-05-21).

## Handoff — lane B

2026-10-15, paused (the user asked the lead and lane A to stop; nothing here needs the admin key
to stay safe). Paths on main (all exercised in production): crawl (`scripts/essentials-crawl.mjs`
→ `/admin/essentials/{queue,crawls}`; `--random` for samples), verify (`scripts/essentials-verify.mjs`
→ `/{verify-queue,verify}`), re-judge or overrule (`scripts/essentials-requeue.mjs [--reject]` →
`/{requeue,reject}`, ≤ 200 ids, logged). Scripts: ≥ 2 s per host, robots.txt, ≤ 8 pages, per-site
120 s / per-host 300 s budgets, Crawl-delay > 30 s ⇒ `blocked_robots`, incremental posting,
retries, proxy flag handled in `scripts/lib/polite.mjs`. Rules learned (all in the skill and
tests): vendor URLs confirm only when they name one government; BS&A lookups and bare vendor
homepages are rejected; item URLs are penalised; an empty crawl records no absences; a lone path
segment is a page on another government's site. Accuracy: stronger-model audit of 42 confirmed
locations from the 646-site random run: 97% serve their category (25 best, 12 weak, 1 wrong; the
bug is fixed); the 95% interval is wide (about 86–99%), so a second audit is owed.

**Where the run stopped.** Population-descending wave (1), part A: crawl 1 (195 sites) plus 7
passes (1,285 sites) on main 003af9f at concurrency 24, i.e. about 1,480 of the most populous
governments crawled. Verify pass 1 checked 198 (146 confirmed / 18 rejected / 34 unreadable); pass 2
was stopped mid-run, so most locations from these crawls are still `pending` in D1.
**Queue, in order** (each step needs the admin key, which the proxy injects — ops-admin "Admin
keys"; commands in the skill, "Validation run" and "Verification"):

1. `essentials-verify.mjs --limit 200 --concurrency 24`, repeated until it prints `{}`.
2. Wave (1) part B: about 7 more `essentials-crawl.mjs --limit 200 --concurrency 24` passes (to the
   top ~3,000), then verify until `{}`.
3. Audit 40 random confirmed locations from wave (1) with the same recipe (two Opus agents, blind,
   categories split between them, grades best/weak/wrong/unreadable); combine with the first 42
   (80 audited); if the lower bound of the interval is still under 90%, report to the lead before
   the state-by-state waves.
4. State by state (`--state XX`), then: prefer the listing page / local office over item and state
   pages (the weak 32%); research agents for walled sites (about 23% of sites; the lead deferred
   whether search-only evidence is good enough for layer 2), rejected categories and absences.
   Open: the lead's `mcp` deploy on #135 hit a Cloudflare 502 (transient, left as is; the next merge
   redeploys it). The 16 pending proxy no-answers in D1 and any `pending` locations simply wait for
   the next verify pass: no state is stuck.
