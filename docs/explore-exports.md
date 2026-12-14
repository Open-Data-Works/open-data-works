# Explore exports: what the principal must do once

The Explore page (`/explore`) works without any of this: filters, the live count and instant
downloads (up to 2,000 rows) need nothing new. **Emailed links for bigger results stay off** ("Emailed
exports are unavailable right now") until the api has a `send_email` binding. Nothing is stored or
sent while it is off.

1. **Sending domain.** In the Cloudflare dashboard, onboard `mail.opendataworks.org` to Email Service
   (Email Sending) and add the DNS records it asks for (SPF, DKIM, DMARC) in the `opendataworks.org` zone.
2. **Binding.** In `projects/gap-map/workers/api/wrangler.toml`, uncomment the `[[send_email]]` block
   (name `EMAIL`, `allowed_sender_addresses = ["exports@mail.opendataworks.org"]`). The binding is
   restricted to that sender. Merge; CI deploys the api; `/v1/explore/options` then reports
   `emailed_exports: true`.
3. **Check.** Request a large export (for example `/explore?state=TX`... more than 2,000 rows) to an address you
   own and confirm the mail and link arrive. Not verified before merge: no sending domain existed to test against.

Already in place: R2 bucket `civic-exports` (bound as `EXPORTS`), migration `0034_export_requests.sql`
(applied by CI), rate limiters `EXPLORE_LIMITER` and `EXPLORE_REQUEST_LIMITER` (created at deploy).
Optional: an R2 lifecycle rule on `civic-exports` deleting `requests/` objects after 8 days (the api already
deletes expired files hourly; the rule is a backstop).

Open question: nothing stops someone typing another person's address into the form (they receive one
neutral email with a link). Limits today: 3 requests per minute per client address, 200 per day overall,
50 waiting. A Turnstile check on the form would close it; it needs a site key (a new secret).
