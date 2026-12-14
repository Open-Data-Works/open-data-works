# Explore exports: setup state

The Explore page (`/explore`) filters, live count and instant downloads (up to 2,000 rows) need
nothing beyond the deploy. **Emailed links for bigger results** need the api's `send_email` binding
(`EMAIL`, restricted to `exports@mail.opendataworks.org`), now enabled in `workers/api/wrangler.toml`.
Without the binding the form says "Emailed exports are unavailable right now" and nothing is stored or sent.

1. **Sending domain** `mail.opendataworks.org`: onboarded to Cloudflare Email Sending, SPF/DKIM/DMARC
   in the `opendataworks.org` zone (done 2026-12-14, status ready).
2. **Binding:** the `[[send_email]]` block in `workers/api/wrangler.toml`. CI deploys the api;
   `/v1/explore/options` then reports `emailed_exports: true`.
3. **Check after deploy:** request an export of more than 2,000 rows to an address you own and
   confirm the mail and link arrive. Not verified before merge.

Already in place: R2 bucket `civic-exports` (bound as `EXPORTS`), migration `0034_export_requests.sql`
(applied by CI), rate limiters `EXPLORE_LIMITER` and `EXPLORE_REQUEST_LIMITER` (created at deploy).
Optional: an R2 lifecycle rule on `civic-exports` deleting `requests/` objects after 8 days (the api already
deletes expired files hourly; the rule is a backstop).

Open question: nothing stops someone typing another person's address into the form (they receive one
neutral email with a link). Limits today: 3 requests per minute per client address, 200 per day overall,
50 waiting. A Turnstile check on the form would close it; it needs a site key (a new secret).
