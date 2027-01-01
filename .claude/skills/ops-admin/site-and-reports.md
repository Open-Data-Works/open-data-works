# Site analytics, visitor reports, trust pages

Part of the ops-admin skill. How to run a query, definitions and admin keys are in `SKILL.md`.

## Site analytics (beacon, events, daily email)

Code: `core/src/site-events.ts` (rules, storage, roll-up, report), `workers/api/src/routes/events.ts`
(`POST /v1/events`), `workers/site/public/analytics.js` (the beacon), cron in `workers/api/src/index.ts`.
The Privacy page lists exactly what is recorded; a core test fails if an event type is added without
its sentence there. Never add a cookie, an IP, a user agent or a full URL to an event.

- **Tables:** `site_events` (raw, 90 days) and `site_event_daily` (counts kept after). The 06:07 UTC
  cron rolls each older day up and deletes it (`cleanupSiteEvents`); a failure logs
  `error_kind: events_cleanup`.
- **Read:** queries `50-site-events`, `51-site-events-daily`, `52-site-searches` (table above).
- **Daily email:** from 13:00 UTC (retried each minute to 13:09) the cron mails yesterday's report to the
  verified Email Routing destination through the restricted `REPORT_EMAIL` binding. No events, no email.
  Every attempt is a `flow_runs` row, flow `analytics_report`, subject = the day: `sent`, `quiet`,
  `not_configured` (no destination wired), or `failed` (logged `error_kind: analytics_report`).
- **Nightly public files:** the report says how today's build went, read from the bucket
  (`nightlyResult`). `NOT FINISHED` (with the last error), `NOT BUILT TODAY` or packs not rebuilt send the
  email even on a day with no events, and log `error_kind: nightly_result`. A build that cannot read the
  list of removed names waits and asks again every minute, for up to 20 hours; it publishes nothing before.
- **Removed names:** the same daily run checks every name removed on request (`takedownsToCheck`). One
  that may show again is listed in the email, by meeting id only, even on a day with no events, and
  logged as `error_kind: takedown_check`. What to do: `nightly-export` skill.
- **Stored files:** `/health` lists each built file the api reads from R2 (`STORED_FILES` in
  `workers/api/src/bundled-files.ts`) as `ok`, `missing`, `different` or `unreadable`. Anything but `ok` hides
  that file's card. The deploy's smoke test warns and the daily email lists it (`error_kind: stored_file`).
  Right after a new pin deploys this is expected: run the loader's `store`
  (`load-wastewater.mjs store --dir DIR`). `unreadable` means R2 did not answer: look again.
- **Wiring:** the destination address is the GitHub secret `ANALYTICS_EMAIL_TO`; CI
  (`.github/scripts/wire-report-email.mjs`) fills `destination_address` and `REPORT_TO` at deploy, or
  removes the binding when the secret is unset. `REPORT_FROM` (wrangler.toml `[vars]`) must be an address
  on the zone that has Email Routing enabled. Check with: `11-recent` (?2 = `analytics_report`).

## Reports (the site's Report sheet; part of the routine)

A report asking us to remove a person's name comes first: use `POST /admin/takedowns` (`nightly-export` skill), and never repeat the name in `public_note`.

Visitors report something on a town page as missing, wrong, out of date, or "more data here we
could read" (Desk ruling odw-reports-and-sources-2026-12-20). Code: `core/src/reports.ts` (rules,
vocabularies, public view, triage), `workers/api/src/routes/reports.ts` (`POST /v1/reports`,
`GET /v1/reports`, `/admin/reports`), `workers/site/public/report.js` (the sheet). Tables
`reports` and `report_events` (every status change; migration 0036).

**Statuses** (`USER_REPORT_STATUSES`): `new` → `triaged` (seen; the first response) → `fixing` →
`fixed` | `no_change` | `duplicate`. The first move out of `new` sets `triaged_at`; entering a
resolved status sets `resolved_at`. Both are public as "days to first response / to resolve" on the
town page and on `/reports`, so triage promptly.

**Privacy.** `note` and `url` are the reporter's own words and may hold personal data: read them, never
copy them to the Desk, a commit, a PR or a public note. The public sees only kind, section, date,
status, response times and our `public_note`.

**Triage (each heartbeat or chief check-in, and at least daily):**

1. List new ones: query `80-reports-new` ('50'), or `GET /admin/reports?status=new`
   (`?status=open` for everything not resolved).
2. For each, set a status and, when it helps a reader, a short public note in our own words:
   `curl -s -X POST -H "Authorization: Bearer proxy-injected" -H "content-type: application/json" \
"$(cat ~/.config/gap-map/api_url)/admin/reports/<id>" -d '{"status":"triaged"}'`.
   Resolve with `{"status":"fixed","public_note":"Council meetings now read from CivicClerk."}`,
   `{"status":"no_change","public_note":"The website is right: …"}` or `{"status":"duplicate"}`.
   An empty `public_note` clears it.
3. Turn a real problem into work: a Desk task for the lane that owns it (website → lane A's
   candidate rule, never a direct `website_url` write; essentials or meetings → lane B), set the
   report `fixing`, and `fixed` once the fix passes its checks and is live.
4. Watch the backlog: `81-reports-open-by-age` (anything in `8-30 days` or `31+ days` is late) and
   `82-reports-response-times` ('90'), which match the medians on `/reports`.

A day's filings are capped (`REPORTS_DAILY_CAP`, the route answers 503 past it and logs
`error_kind: reports_cap`); a filled honeypot is answered 202 and stored nowhere
(`error_kind: report_honeypot`, info level). Filing failures log `error_kind: db`.

## Trust pages (receipts and status)

Plain HTML pages served by the api worker (`workers/api/src/routes/trust.ts`, queries in
`core/src/trust.ts`): `GET /status`, `GET /receipts/{meeting|agenda-item|vote}/<id>`,
`GET /receipts/evidence/<row_id>` (topic-pilot rows such as `dc-0001`) and
`GET /receipts/snapshot/<id>[?bytes=a-b]` (the stored bytes, served as inert text or PDF).

- **Not public until the principal says so.** The `TRUST_PAGES` var opens them only when it is
  exactly `public`; unset (the default) they need the admin key, and with no admin key listed they
  are 404. Never set `TRUST_PAGES = "public"` in `wrangler.toml` without the principal's go.
- **Pilot rows come from the repo, not D1.** After any change to a
  `docs/research/<pilot>/evidence.csv`, rebuild core and run
  `node projects/gap-map/scripts/trust-evidence.mjs`; the api test "pilot-evidence.json matches
  the CSVs" fails until you do. Never edit `pilot-evidence.json` by hand.
- **Numbers are never typed in.** The status page shows the counts the nightly build stored in its manifest
  (`nightlyCounts`) and the bundled evidence. It never reads D1 (a test fails if it does): it used to
  count whole tables on each open (outage of 2026-12-24). A new count goes into the nightly build.
