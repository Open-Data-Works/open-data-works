---
name: explore-exports
description: Explore and exports operator. ALWAYS invoke this skill when changing the /explore page, its filters (core/src/explore.ts), the emailed-export flow (core/src/explore-requests.ts, /v1/explore/*), or when asked why an export email did not arrive. Do not add a filter by writing SQL in a route or a list in explore.js — use this skill first so the filter is one registry entry, bound as a parameter, tested, and served to the page by /v1/explore/options.
---

# Explore and exports

## The golden path

- **Add a filter:** a registry entry in `core/src/explore.ts` (`EXPLORE_PARAMS`, the parser, `buildWhere`),
  with a case in `core/src/__tests__/explore.test.ts`. The page reads `/v1/explore/options`; `explore.js`
  never lists values. User values are always bound (`?N`), at most 100 per statement.
- **Wrong thing:** interpolating a request value into SQL, or an unbounded export. Instant downloads
  are capped (`EXPLORE_INSTANT_MAX`, 413 beyond); bigger results go by emailed link.

## Emailed exports (privacy ruling, 2026-12-14)

The address is stored only to send that one link: `export_requests.email` is cleared when the link is
sent or the request gives up, and the row is purged 30 days after creation (hourly, api cron). No
marketing, no other use. Never log the address, never return the download token to the requester (it
only goes in the email), never add a column for it elsewhere.

Flow: `POST /v1/explore/requests` → row `pending` → api cron (each minute) builds the file into R2
`civic-exports/requests/<id>.<ext>`, emails `/v1/explore/download/<id>` → `sent`; the link expires after
7 days. A request that fails 3 times is `failed`. Emailed exports are available only when the api has
the `EXPORTS` bucket and the `EMAIL` (send_email) binding; otherwise `/v1/explore/options` says
`emailed_exports: false` and the form says unavailable.

## Operating

- Waiting or failed requests (no addresses): `SELECT status, error_kind, COUNT(*) FROM export_requests GROUP BY 1, 2`.
- Setting up the sender: `docs/explore-exports.md`.
- Logs: `export request failed` / `export step failed` with `error_kind` (`build_failed`, `send_failed`,
  `explore_exports`), see `.claude/skills/query-worker-logs/SKILL.md`.
