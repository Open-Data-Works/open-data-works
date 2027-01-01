# Agenda items: outcomes, votes, officials, reshape, daily re-read

Part of the civic-essentials skill. The layer rule and the etiquette rules in `SKILL.md` apply here too. A name this page does not explain is in the table there.

4. **Outcomes and votes.** Legistar `EventItemPassedFlag` 1 → `passed` unless the action puts the item off (`isDeferralAction`: held, hold, tabled, continued, referred, ... → none; Milwaukee's flag-1 "HELD TO CALL OF THE CHAIR"), 0 → `failed`; with no flag, the action text decides (`outcomeFromAction`: "approved on the Consent Calendar" → `passed`, "denied" → `failed`; tabled, referred, withdrawn, received and filed → none; `outcome_raw` = `action: ...`; the roll-call pass skips these, Legistar recorded no vote on them); CivicClerk's
   minutes motions: `passFail` 1 → `passed`, any other non-zero → `other` (its meaning is not
   verified); a consent motion on a section ("Approve Consent Agenda Items 4A through 4J") gives every item under it without a motion of its own that result and those named votes (other section motions, "Close the public hearing", are not passed down; with several motions, or one that leaves items out, an item takes those that name it, else the one on the whole section, else none; a motion counts only when all its words are read, so a wording not known gives no result: add it, with a test, to `core/src/consent-motions.ts`); eScribe's agenda view records none. **An outcome is the motion's, not the item's**: a passed motion to deny is stored `passed`. Never print it alone: use `outcomeSentence`, or `outcomeReading` before saying an item passed (`core/src/agenda-outcome.ts`; measured in `docs/audits/agenda-outcome-2026-12-23/`). Votes: `AGENDA_VOTE_VALUES` from the platform's
   value (`vote_raw` keeps it); CivicClerk lists names per motion (`motion_seq`); a re-read replaces an item's CivicClerk votes
   (corrected minutes), and a Legistar roll-call post replaces that item's roll call (an empty one never erases it).

   **Vote values** (`core/src/vote-values.ts`): `normalizeVote` is an exact lookup in a registry
   (`VOTE_RAW_CLASSES`; ASCII case and outer spaces folded), not a pattern. A value it does not
   know still reads as `other` but is reported: ops query `vote-raw-values` lists every stored
   value; its fixture (`__tests__/fixtures/vote-raw-values.json`) feeds a completeness test. To
   add a value: add it to `VOTE_FORMS`, refresh the fixture, then re-normalize stored rows from
   `vote_raw` with the SQL `node projects/gap-map/scripts/agenda-votes-renormalize.mjs --dry-run`
   (then `--apply`, then `--unknown`) prints, run through `d1_database_query`. The UPDATE is
   idempotent; re-run it after any pass that wrote votes with an older build.

   **Whose roll call** (migration 0026): Legistar's `/eventitems/<id>/votes` can answer with a
   roll call taken on another item (`VoteEventItemId`). Each vote keeps the requested item and
   records `source_vendor_item_id` and `attribution` (`AGENDA_VOTE_ATTRIBUTIONS`): `direct` (its own
   item, or none named), `inherited` (another item of the same meeting: a shared consent vote,
   live like CivicClerk's), `misattributed` (an item not in that meeting's items: kept as evidence,
   skipped by every reader through `LIVE_VOTE_SQL`). NULL (CivicClerk, not yet re-shaped) reads as
   live. Every new read classes its votes; to re-class stored ones from their raw answers (no
   refetch, no deletion) run `ADMIN_SECRET=proxy-injected node
projects/gap-map/scripts/agenda-votes-attribution.mjs [--examples FILE]` (dry run) and then with
   `--apply` (`POST /admin/agenda-items/votes-attribution`, dry run by default, ≤ 50 items a call).
   Any reader of `agenda_item_votes` must filter with `LIVE_VOTE_SQL`.

   **Officials roster** (migration 0027, `docs/research/officials-roster/README.md`): roll-call
   names link to `officials` (one government each) through `official_vote_names`. Load with
   `POST /admin/officials/load {phase, after_id, limit, dry_run}` (core `loadOfficials`; dry run by
   default, ≤ `MAX_OFFICIALS_LOAD_PAGE` units a call, page on with `after_id = nextAfterId`), for
   each phase in `OFFICIALS_LOAD_PHASES` order: `legistar_votes` (VotePersonId from stored votes
   answers), `legistar_items` (mover/seconder ids from items answers), `civicclerk` (names only).
   Reads stored data only; re-running changes nothing. **Run each Legistar phase twice**: a
   surname- or initials-only name ("Mayor Lago", "J. Smith") links only through a person id some
   page already tied to a full name, so the first pass's `reviewAwaitingId` overcounts; the second
   pass's is what is left. `conflicts` counts names seen under two person ids (two people): they
   stay `review` until a person settles them. Never write `official_*` rows by hand except
   `match_rule = 'reviewed'`, which the loader never overwrites and never creates an official or
   claims an id for; review rows wait for a vendor id, a roster page or a person.

   **Offices and terms** (`official_terms`, core `official-terms.ts`): `ADMIN_SECRET=proxy-injected
   node projects/gap-map/scripts/officials-terms.mjs --client <one>` first, then `--all` (shaping
   is a dry run until `--write`; `--shape-only` re-shapes from stored answers with no request to
   Legistar). It fetches each client's `/bodies` and `/officerecords` (only `legistarRosterUrl`'s
   URL, whose `$select` names no contact field; ≥ 5 s apart, robots honoured, stops at the first
   429/5xx), posts each raw page to `POST /admin/officials/roster-answer` (stored in R2 +
   `source_snapshots` as `legistar_bodies` / `legistar_officerecords`; any other URL, or a row
   with a field outside the `$select`, is refused and nothing is stored), then `POST
   /admin/officials/terms {client, dry_run}`. A record becomes a term only for the official its
   person id is tied to in `official_vendor_ids`; a new official is created only for a seat on the
   Primary Legislative Body the record states is held today, in a one-government client, with a
   full name no other official there has. Everything else is counted in `unlinked`
   (`ROSTER_UNLINKED_REASONS`). Dates as stated; `end_date` is never inferred. Terms do not
   verify an official (a later step).

   **After a Legistar or CivicClerk parser fix, re-shape from the stored answers** — never
   re-read the platform for it. Measure first: replay stored answers old vs new parser (`GET
   /admin/agenda-items/snapshot/:id` returns one stored answer) and hand-read a random sample of
   the changes, counting per tenant the rows whose section is lost or moved. Then `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-items-reshape.mjs
   [--platform legistar|civicclerk] [--samples FILE] [--keep-dropped] [--kept-ids FILE] [--ids FILE]` (dry run: meetings and rows that would change, sample rows) and with
   `--apply --gate FILE`. **The gate (every reshape):** the dry run returns every row whose section
   is lost, moved or gained and every row dropped or listed, prints them per tenant, and with `--gate FILE` writes them with a seeded
   sample of each kind (`RESHAPE_GATE` in `core/src/reshape-gate.ts`: 30 a kind, or all when fewer,
   one tenant after another so a big one cannot fill it). Read each sampled row in its whole stored
   agenda and set `verdict` to `right` (lost: the old section was not the item's; moved and gained:
   the new one is; dropped: the row is no item; listed: it is one, under the right section) or `wrong`. `--apply` posts the file to `POST /admin/agenda-items/reshape/gate`,
   which refuses it unless the sample is the one its seed draws, every row is judged and each kind is
   at least 95% right, and stores it in R2 (`gates/agenda-reshape/<sha256>.json`). The write itself is
   gated: `dry_run: false` needs that `gate_id`, and a meeting with any section change, dropped or
   listed row the gate does not hold, row by row, is not written (409: dry-run and judge again).
   `--ids FILE` (one meeting id a line) limits a run to those meetings: the gate keeps the list, and an apply
   without the same list is refused.
   `flow_runs.detail.gate` names the gate of every reshaped meeting. Not gated: a row that changes
   only its number, title, tags or files. One wrong pattern in one tenant is a parser
   bug even when the gate passes: fix it and dry-run again. The reason: on 2026-12-21 a reshape took
   47 right sections off Fontana CA rows, and the totals did not show it. Keep the gate file out of
   git. `--keep-dropped` is the no-drop mode (`keep_dropped`): rows the new parse no longer lists stay
   live and are counted as `rowsKept` (ids to `--kept-ids`), so a fix that turns items into headings can be
   applied without dropping anything. They stay live until a later read or a reshape without the flag
   supersedes them (final meetings are rarely re-read), so keep the ids file. The script probes the api
   first and stops if it has not been redeployed. Apply it (`POST /admin/agenda-items/reshape`, dry run by default, ≤ 25 meetings a call,
   resumable with `--after-id`). It re-parses each meeting's latest stored items answer (same
   snapshot), only for answers already final (read `AGENDA_SETTLE_DAYS`+ after the meeting; the
   rest are the loader's `--pending`), logs flow_runs method `reshape` (never `items`), and never
   touches Legistar roll calls (CivicClerk votes come in the same answer and are re-written from
   it). Never run it while a full (non-`--pending`) Legistar loader run is going:
   a read landing between its select and its write would be overwritten by the older answer.
   **CivicClerk verdicts over a reshape** (`core/src/agenda-verdict-carry.ts`): a changed meeting
   keeps its cross-check verdict only when it was current, names the raw answer the reshape reads
   (`treeSnapshotId`), and every live item has the same number, title and own heading. It is recorded
   as a new `agenda_crosscheck` row, method `carried`, with `carriedFrom` (the original check's id and
   date). It is not a new check: date a verdict with `verdictCheckedAtSql`, never `ran_at`.
   Any other changed meeting becomes `not_checked`: run the cross-check after the reshape. The totals
   print `verdicts` by fate and `droppedByReason` (`DROP_REASONS`; the gate file has each dropped
   row's reason and title).
   **Busy database:** `--apply` pauses 2 s after each page that wrote (`--pause-ms`). When D1 is
   overloaded, a run waits a minute, and stops at the third time. Go on with `--after-id`
   (`--apply`) or `--resume PARTIAL_GATE --gate NEW_FILE` (dry run; the gate file is saved every 10
   pages). A carry is recorded before the items are written, so a write that fails part-way finds it
   again when the page is repeated.
   **Known misreads of the vote rule** (`approvedByVote`; blind read of 120 rows on 2026-12-24, 117
   right): `passed` can be wrong when (1) the motion is recorded on the wrong row, e.g. minutes that
   carry another item's motion, or a roll call saved as a vote to "approve"; (2) a bare "Approved"
   may have approved what the item's text recommends, such as a continuance.

   **Daily re-read** (outcomes and roll calls arrive with the minutes): one command, nothing to
   judge. `ADMIN_SECRET=proxy-injected GAPMAP_API_URL=... node projects/gap-map/scripts/agenda-reread.mjs`
   (build core first; run it as a background command, it can take almost two hours). It reads the
   meetings held 14 to 42 days ago with no read since they settled, then runs the name screen
   whatever the load did, and its last line is the report: send that line. It reads the oldest
   meetings first (`--oldest-first`), with Legistar always in one of the three slots, and prints a
   `progress` line every 3 minutes. Rates on 2026-12-22: about 4 s a CivicClerk meeting (two slots),
   and 20 s a Legistar one (7 roll calls): a normal weekday takes 10 to
   20 minutes, and a backlog of 900 Legistar meetings three daily runs. `PROBLEM` (exit 1) means
   someone has to look. Exit 3 means it did not start because another long run is on
   (**Run marker** above) or wrote in the last few minutes. To resume, run it again, the same day or the next. A platform
   that refuses us (403, 429, a challenge: 3 clients in a row that let us in before, 5 when that is
   not known) is asked no more in that run (core
   `platform-refusal.ts`, in every loader and the roll-call pass; `meetings-discover.mjs` then ends
   after its name screen): never retry it another way. It is one `flow_runs` row, flow
   `platform_refusal`, subject the platform; no source gets a failure, a hold or a mark for it, and
   their pages keep their honest last-read date. A client's own refusal is recorded only once the
   platform has answered another client after it. **Legistar** is one host for all its clients
   (`core/src/client-refusals.ts`): a client that answers 401 or 403 is written down at once and left
   alone by every reader for 30 days, and 5 different clients in one run, any 429 or a refused
   robots.txt close the host to every reader for 30 days (chief, 2026-12-24). Only when the principal
   has decided it, such as with the vendor's permission, `POST /admin/meetings/platform-reopen
   {platform: "legistar", reason}` ends that early; never to try again. **After a closing**, once the
   meetings reload has read the lists, read the agendas the daily window has passed by, once:
   `agenda-items-load.mjs --platform legistar --pending --backoff --oldest-first --span 50000
   --since <42 days before the closing> --until <43 days ago> --max-minutes 100` (closing of
   2026-12-24: `--since 2026-11-10`); repeat until nothing is left, then
   `agenda-name-screen.mjs --apply`. A client that refused the last time too is
   closed for 30 days again and does not count toward the 5. The queues leave them out, and each loader
   reads `GET /admin/meetings/client-refusals` first. **AgendaCenter** clients are read on their own
   websites, so each site speaks for itself (chief, 2026-12-24): any 401, 403, 429 or challenge, on a
   page or on robots.txt, closes that site's AgendaCenter for 30 days in the same way, and never the
   platform (refusals in a row, as above, still end the run, and each of those sites stays closed). It
   is noted for the host too (flow `site_refusal`, `core/src/site-refusals.ts`), so no other reader asks that website. Without the api key neither platform is asked, dry runs included. Hand
   checks (`check-fetch`, `check-harness`) and `packet-minutes.mjs` keep both rules, for `/AgendaCenter` pages only. A refusal
   found in the log later: `POST /admin/meetings/client-refusal` with its time in `at`. A 401 or 403
   on a robots.txt is a refusal on every platform, and each run prints how robots.txt answered. A meeting that keeps failing, or
   that CivicClerk keeps listing with no agenda (`no_agenda`) or not at all (`not_listed`; both logged with status `no_agenda`, not as failures), is
   asked for again after 1, 2, 4, 8, then 16 days (`--backoff`). `--count` lists what is due and
   asks no platform. The rules are in `core/src/agenda-reread.ts`.
   **Catch-up**: the window ends 42 days back, so the past meetings of a government listed for the
   first time were never read (12,433 on CivicClerk at 175 governments on 2026-12-24, listed after
   the first load of early December). When the daily load ends well, the same command now gives up
   to `CATCH_UP_MAX_MINUTES` (30) to `agenda-items-load.mjs --catch-up`, first `--platform escribe`,
   then `--platform civicclerk`: meetings since 2026-01-01, older than the window, with an agenda
   link and never asked about, the biggest governments first. For a large backlog run it by itself
   with `--max-minutes`; repeating it goes on where it stopped. All of a platform's cities are asked
   as one server (one request every 2 s), and the first refusal or the first "database is
   overloaded" ends it (exit 1). The client that refused is left out for 30 days, so the next run
   gets past it; a server error is tried on three days, any other answer counts as asked. Legistar
   has the same gap (3,656 meetings) and is left out: it refused us on 2026-12-23 (chief).
   The same scheduled session then runs `agenda-crosscheck.mjs` (item 10 below): a re-read makes a
   meeting's verdict stale, and nothing else compares new meetings with their agendas. None ran from
   2026-12-06 to 2026-12-23 and 5,334 meetings were waiting. Its last line is a report too.

   **Roll-call pass** (Legistar), for the roll calls the loader's cap leaves out:
   `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-rollcalls.mjs` with
   `[--max-minutes 50] [--state CO] [--since D] [--until D] [--limit N]`. One request per item at
   2 s on webapi.legistar.com (~1,700 an hour; ~15,000 were left after the first load). Its cursor
   is D1: `GET /admin/agenda-items/rollcalls` lists decided items with no votes and no settled
   `votes` read (detail `item`; an empty read counts once made `AGENDA_SETTLE_DAYS` after the
   meeting), so a pass stopped anywhere (Ctrl-C, `--max-minutes`, a runner timeout) restarts where
   it left off, from any machine. Failed reads are offered again after `ROLLCALL_RETRY_DAYS` and
   dropped after `ROLLCALL_MAX_FAILURES`. A wall or a robots.txt that disallows us stops the pass
   (exit 1); ten no-answers in a row stop it too. `--items FILE` (meeting_id, tenant, EventItemId
   per line) reads exactly those; with `--out DIR` it is a dry run (nothing posted; resumes over
   DIR).
