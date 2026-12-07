# Lane A brief — websites (layers 0 and 1)

You are lane A (read `docs/lanes.md`, `docs/decisions.md`, `CLAUDE.md`, `AGENTS.md`,
`.claude/rules/`, and your card `roles/lane-a` on the Lanes Board). Layer 0 is the Census
registry of 38,736 general-purpose governments; layer 1 is each government's official website,
or a confirmed "none", with provenance. Skills: `ops-admin` (the admin console), `website-research`.
Branch: `claude/lane-a-websites` (the lead keeps `claude/usa-transparency-platform-142v9a`).

## First: migration 0005 (approved 2026-10-14)

Move layer 1's results off `governments` into a layer-1 table, so layer 0 and layer 1 never write
the same rows:

1. `migrations/0005_government_websites.sql`: `government_websites` — one row per government:
   `government_id TEXT PRIMARY KEY REFERENCES governments(id)`, `website_url`, `status`
   (today's `website_status` values), `candidate_id INTEGER REFERENCES website_candidates(id)`,
   `checked_at`, `updated_at`; indexes for the status and candidate lookups the code uses.
   Backfill it from `governments` in the same migration.
2. Move every read and write of `governments.website_url / website_status /
website_candidate_id / website_checked_at` to it: verification (`website-verify.ts`
   writeResults, re-check targets, external queue), `requeueCandidates`, the no-website status
   refresh (`website-absence.ts` `NONE_STATUS_SQL` and friends), status and coverage
   (`status.ts`, `scripts/status.mjs`), the research queue, directory and address-probe readers,
   ops queries (`ops/`), and the Census upsert (it must no longer touch website columns).
3. Keep the old columns in place but unwritten; a later cleanup migration drops them (it needs
   the user's approval).
4. Prove nothing moved: before and after the deploy, `scripts/status.mjs` must report the same
   coverage, and the tests run against real SQL (`core/src/__tests__/sqlite-d1.ts`).
5. Tell lane B (board request + send_message) when it lands, so it switches its read.

## Then

The handoff section for lane A in `docs/lanes.md`: research waves, the HTTP 520 question,
re-calibrating the "no pattern ⇒ no website" rule.
