# Security policy

Open Data Works is a public dataset of U.S. local government websites, and the code that builds
and serves it (TypeScript on Cloudflare Workers, D1 and R2). It has one maintainer, so this
policy promises what one person can keep.

## Report a vulnerability

Email **contact@opendataworks.org** with the subject "Security". Please include:

- what you found and where (the page, route or file);
- the steps to reproduce it;
- what an attacker could do with it.

Please do not open a public GitHub issue for a vulnerability, and do not put personal data in
the report. If you are unsure whether something is a security problem, send it anyway.

## What to expect

Best effort, from one maintainer:

- A reply within 7 days to say the report arrived.
- A fix, or a clear "won't fix" with the reason, as soon as the maintainer can; serious problems
  first.
- Credit in the fix, if you want it.

There is no bug bounty.

## Scope

In scope:

- the public site at opendataworks.org and the API paths it forwards to (`/v1/*`): five read-only
  routes and `POST /v1/events`, the anonymous analytics beacon, which is the one public write path;
- the code in this repository;
- a way to read or change something the project does not publish, such as the admin routes, the
  private evidence copies or the database.

Out of scope:

- a wrong or outdated government website or other data error: open a **Correction** issue (see
  [`CONTRIBUTING.md`](CONTRIBUTING.md));
- findings that need a stolen account, a rooted device or physical access;
- denial-of-service tests, spam, or automated scanning at volume. The public routes are
  rate-limited on purpose.
- third-party sites that the directory links to. Tell their owners.

## What we do for you

If you test in good faith, stay in scope, avoid reading other people's data beyond what proves the
problem, and give us a reasonable time to fix it before you share it, we will not take action
against you.

## Supported versions

Only the current `main` branch and the live site are supported. There are no released versions
of the code to patch separately. The data releases (`release/v1/`) are files, not software.
