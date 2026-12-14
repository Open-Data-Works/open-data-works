# Digital Public Good checklist

How Open Data Works (ODW) measures up against the
[Digital Public Goods Standard](https://github.com/DPGAlliance/DPG-Standard) of the Digital Public
Goods Alliance (DPGA), one indicator at a time, with evidence and gaps. **Written 2026-12-14. ODW
has not applied and is not a recognized digital public good.** This is a self-assessment by the
maintainer's tools, not a DPGA finding.

**Which standard this is.** The Standard has 9 indicators (indicator 9 has three parts, 9a to
9c). The repository's `standard.md` still says version 1.1.4, its README says 1.1.6 and its
changelog lists 1.1.7 (2025-06-26). The DPGA's September 2025 announcement adds a privacy and
data-security annex to indicators 7 and 9a. The DPGA site (digitalpublicgoods.net/standard) refuses
automated requests, so this page was written from the GitHub copy. Before applying, re-read the
current standard and the application form at <https://app.digitalpublicgoods.net/form>.

**What ODW is, for the DPGA's categories.** Open data (the directory and meetings index) and open
source software (the code that builds and serves them). It is not an AI model, so the AI-system
components added in 1.1.7 do not apply to it. ODW does use language models to read some documents
([`.claude/rules/ai-readers.md`](../.claude/rules/ai-readers.md)); those readings are not published
until they pass a hand check.

## Summary

| #   | Indicator                                 | Status | Main gap                                                                 |
| --- | ----------------------------------------- | ------ | ------------------------------------------------------------------------ |
| 1   | Relevance to the SDGs                     | Met    | Needs a short written SDG statement in the application                   |
| 2   | Approved open licenses                    | Partly | The v1 bulk files are not yet published for download                     |
| 3   | Clear ownership                           | Partly | No copyright notice or NOTICE file; no legal entity; no trademark policy |
| 4   | Platform independence                     | Partly | Code needs Cloudflare Workers, D1 and R2; no documented alternative      |
| 5   | Documentation                             | Partly | No step-by-step guide to run your own copy                               |
| 6   | Mechanism for extracting data             | Partly | The v1 bulk files are not yet published for download                     |
| 7   | Adherence to privacy and applicable laws  | Partly | Votes include elected officials' names; docs say "no personal data"      |
| 8   | Adherence to standards and best practices | Partly | Few formal standards named; accessibility not formally audited           |
| 9   | Do no harm by design                      | Partly | Harm assessment not written down in one place                            |
| 9a  | Data privacy and security                 | Partly | Same name issue as 7; security policy is new                             |
| 9b  | Inappropriate and illegal content         | Partly | No user content, but no written policy saying so                         |
| 9c  | Protection from harassment                | Partly | No user interaction; conduct process is by GitHub issue only             |

Indicators 7 to 9 must be answered by someone authorized to speak for the project (the Standard's
note); only the maintainer can do that.

## 1. Relevance to the Sustainable Development Goals

**Status: met.** ODW serves **SDG 16, "Peace, justice and strong institutions"**: target 16.6
(effective, accountable and transparent institutions at all levels) and 16.10 (public access to
information). It records where each local government publishes its own meetings, budget and
records, and measures how complete and accurate that record is.

Evidence:

- Purpose and scope: [`docs/adr/0024-reset-goal-1-directory.md`](adr/0024-reset-goal-1-directory.md),
  [`README.md`](../README.md).
- What is covered and measured: [`docs/data-card.md`](data-card.md),
  [`release/v1/TRUST.md`](../release/v1/TRUST.md).

Gap: the claim is ours; no outside evaluation of impact exists. The application will need a short
statement and examples of use, and ODW has no named users to cite yet.

## 2. Use of approved open licenses

**Status: met.**

| Part                 | License    | Accepted by the Standard as                          |
| -------------------- | ---------- | ---------------------------------------------------- |
| Source code          | Apache-2.0 | OSI-approved software license                        |
| Website list         | CC0 1.0    | Public-domain dedication; Open Definition conformant |
| All other data, docs | CC BY 4.0  | Creative Commons license; Open Definition conformant |

Evidence: [`LICENSE`](../LICENSE), [`DATA-LICENSE.md`](../DATA-LICENSE.md) (exact files and
columns), the license table in [`docs/data-card.md`](data-card.md), and the three SPDX ids in
[`/funding.json`](../projects/gap-map/workers/site/public/funding.json) and
[`CITATION.cff`](../CITATION.cff).

Gap: none found. Re-check the Open Definition license list at application time.

## 3. Clear ownership

**Status: partly.** The maintainer, Tuan Vu, is named in [`README.md`](../README.md),
[`GOVERNANCE.md`](../GOVERNANCE.md), [`CITATION.cff`](../CITATION.cff) and
[`/funding.json`](../projects/gap-map/workers/site/public/funding.json). The repository is at
`github.com/Open-Data-Works/open-data-works` and the domain is opendataworks.org. Contributions are
licensed like the rest of the project ([`CONTRIBUTING.md`](../CONTRIBUTING.md)).

Gaps:

- `LICENSE` is the unmodified Apache-2.0 text. There is no copyright notice, NOTICE file or
  source-file header naming the owner.
- No legal entity: the owner is an individual. A fiscal sponsor would not change who owns the work
  (see [`GOVERNANCE.md`](../GOVERNANCE.md)).
- No trademark or name-use policy for "Open Data Works".
- Ownership of third-party facts: the data states each value's source. Upstream terms are in
  [`DATA-LICENSE.md`](../DATA-LICENSE.md); the directory publishes URLs and metadata, not document
  text ([`docs/CRAWL-POLICY.md`](CRAWL-POLICY.md)).

## 4. Platform independence

**Status: partly.** The data does not depend on any platform: it is plain CSV and Parquet
([`release/v1/README.md`](../release/v1/README.md)). The code does: it runs on Cloudflare Workers
with D1 (SQLite) and R2 storage ([`docs/ARCHITECTURE.md`](ARCHITECTURE.md),
[`CLAUDE.md`](../CLAUDE.md)). Some readers use Workers AI, an optional extra
([`.claude/rules/ai-readers.md`](../.claude/rules/ai-readers.md)).

Gaps:

- Cloudflare is a mandatory dependency of the running service, and no open alternative is documented
  or tested. D1 is SQLite and the logic is in the `core` package, which would make a port possible,
  but nobody has done it.
- Say plainly in the application that the dependency is on the hosting platform, not on a closed
  component of the data.

## 5. Documentation

**Status: partly.**

- Software: [`README.md`](../README.md), [`AGENTS.md`](../AGENTS.md) (architecture and schema),
  [`docs/ARCHITECTURE.md`](ARCHITECTURE.md), [`CONTRIBUTING.md`](../CONTRIBUTING.md), the
  migrations in `projects/gap-map/migrations/`, and the architecture decisions in
  [`docs/adr/`](adr/).
- Data: [`docs/data-card.md`](data-card.md) (what it covers, method, known errors),
  [`release/v1/DATA-DICTIONARY.md`](../release/v1/DATA-DICTIONARY.md) (every column and publishing
  gate), [`release/v1/TRUST.md`](../release/v1/TRUST.md) (measured accuracy),
  [`release/v1/manifest-v1.json`](../release/v1/manifest-v1.json) (rows, bytes, checksums).
- Public API: `GET /v1/dictionary` and the Data page at <https://opendataworks.org/data>.

Gap: nothing yet lets "a technical person unfamiliar with the project launch and run the software".
`pnpm install` and the tests are documented; creating the Cloudflare resources, secrets and CI
deploy for a fresh copy is not.

## 6. Mechanism for extracting data and content

**Status: partly.** The release package is built to be extractable: every file is described as CSV
(UTF-8, RFC 4180) and Parquet with the same rows, plus checksums
([`release/v1/README.md`](../release/v1/README.md)). The public API returns one government's profile
and a zipped export of it (`/v1/governments/<id>/export`, [Data page](https://opendataworks.org/data)).
The website list is CC0, so it can be reused without asking. A daily D1 export exists for backup
(`civic-ledger-backups`, auto-deleted after 30 days).

Gaps:

- The v1 bulk files cannot be downloaded yet: there is no GitHub release or tag, `release/v1/` holds
  the manifest and documents but not the data files, its README says the download link is "added at
  publish", and the Data page's bulk section says "Coming soon". Until then, bulk extraction is
  not available to outsiders. Publish v1, then mark this indicator met.
- Per-government exports cover one government at a time.

## 7. Adherence to privacy and applicable laws

**Status: partly.**

Evidence:

- The directory holds organization websites and page addresses, not people
  ([`CONTRIBUTING.md`](../CONTRIBUTING.md), "What we never publish").
- Officials appear as office titles only, never names (About page; the
  [public-site skill](../.claude/skills/public-site/SKILL.md)).
- The site sets no cookies, has no accounts and records anonymous usage with a redaction step for
  searches that look personal ([Privacy page](https://opendataworks.org/privacy)). It honors Do Not
  Track and Global Privacy Control.
- Fetching follows [`docs/CRAWL-POLICY.md`](CRAWL-POLICY.md): honest User-Agent, robots.txt, no
  work-arounds, stop on any block.

Gaps:

- **The v1 `odw-votes` file has a `person_name` column**
  ([`DATA-DICTIONARY.md`](../release/v1/DATA-DICTIONARY.md)): the name of each member who voted on
  an agenda item. These are recorded votes of public officials in public meetings, but that
  conflicts with "no personal data" in [`docs/data-card.md`](data-card.md) ("Intended use") and
  [`CONTRIBUTING.md`](../CONTRIBUTING.md). One of them has to change before a DPGA application:
  either the statements, or what is published. **This is the principal's decision** (the Desk
  ruling `odw-no-private-names` and the privacy rules are theirs).
- No written legal review of U.S. state public-records or privacy law. Nothing here is legal advice.
- The DPGA's September 2025 privacy annex has not been read line by line against ODW.

## 8. Adherence to standards and best practices

**Status: partly.**

- Government identity uses Census of Governments ids and FIPS state codes
  ([`packages/fips`](../packages/fips), ADR [0019](adr/0019-census-government-units-denominator.md)).
- Licenses are SPDX ids; the citation file is [`CITATION.cff`](../CITATION.cff); funding is declared
  in the [funding.json](https://fundingjson.org) format.
- Fetching follows robots.txt ([`packages/robots`](../packages/robots)).
- Source files are kept byte for byte and every value points at its snapshot
  ([`.claude/rules/sources.md`](../.claude/rules/sources.md)); accuracy is reported as sample size
  with a Wilson 95% interval ([`TRUST.md`](../release/v1/TRUST.md)).
- Structured logging ([ADR 0005](adr/0005-structured-logging.md)), a CI gate for lint, types and
  tests ([ADR 0003](adr/0003-pre-commit-enforcement.md)).
- Accessibility: the [Accessibility page](https://opendataworks.org/accessibility) lists what is
  done and says it has not had a formal audit.

Gaps: no formal accessibility audit (WCAG conformance is not claimed); no DCAT or schema.org
metadata for the datasets; no W3C-style standard for the data model beyond the data dictionary.

## 9. Do no harm by design

**Status: partly.** Design choices that reduce harm, each already in the repo:

- Wrong data is treated as a harm: a website only changes after a checked candidate is accepted,
  "none" is claimed carefully (About page, "Say 'none' carefully"), and known errors are listed in
  [`docs/data-card.md`](data-card.md) and [`TRUST.md`](../release/v1/TRUST.md).
- Crawling is polite and stops when blocked ([`docs/CRAWL-POLICY.md`](CRAWL-POLICY.md)); a site owner
  can ask us to stop.
- Model-read values are extractive, cited and hand-checked before publication
  ([`.claude/rules/ai-readers.md`](../.claude/rules/ai-readers.md)).
- The data card says it is not for emergency use or legal service of notices.

Gap: no single written assessment of who could be harmed (for example a wrong website sending
residents to a look-alike site, or the name issue in indicator 7) and what prevents it.

### 9a. Data privacy and security

**Status: partly.** The data card and this page's indicator 7 cover what personal data exists
(office titles; the voter names noted above). The public site never binds the database: only the
api worker does, and the site forwards five allow-listed read routes and one write path, the anonymous analytics beacon (`POST /v1/events`), all rate-limited
([`workers/site/src/index.ts`](../projects/gap-map/workers/site/src/index.ts)). Secrets are not in
git (`CLAUDE.md`, "Critical rules"). Vulnerabilities are reported through
[`SECURITY.md`](../SECURITY.md) (new, 2026-12-14).

Gaps: the voter-name question; no penetration test or outside security review; the security policy
is untested in practice.

### 9b. Inappropriate and illegal content

**Status: partly.** ODW accepts no user-submitted content: it publishes URLs and metadata it
collected, not page text ([`docs/CRAWL-POLICY.md`](CRAWL-POLICY.md)), and corrections arrive as
GitHub issues that the maintainer turns into checked candidates
([`CONTRIBUTING.md`](../CONTRIBUTING.md)). The site has no comments or uploads.

Gap: there is no written policy for illegal or inappropriate content (for example, a source page
that turns out to hold it, or a link that becomes one after a domain changes hands) and how it is
reported and removed. Write a short one, and say how a link can be removed (issue or the contact
address).

### 9c. Protection from harassment

**Status: partly.** The site has no accounts, messaging or comments, so users do not interact with
each other. Contributors interact in GitHub issues and pull requests under the
[code of conduct](../CODE_OF_CONDUCT.md); a private report goes by a GitHub issue that asks for
private contact.

Gaps: the conduct process says to open an issue "that says only that you need to reach the
maintainer privately", which is clumsy now that a contact address exists; there is one maintainer,
so no one else can handle a report about them. The site has no accounts and asks for no
age; say so in the application.

## Before applying

1. Decide the voter-name question (indicator 7 and 9a) and make the data and the statements agree.
2. Add a copyright notice or NOTICE file and a name-use policy (indicator 3).
3. Write a "run your own copy" guide, or say honestly that none exists (indicators 4 and 5).
4. Write the short content policy and harm assessment (indicator 9 and 9b).
5. Point the code-of-conduct reporting at the contact address and add a second maintainer
   ([`GOVERNANCE.md`](../GOVERNANCE.md)) (indicator 9c).
6. Re-read the current Standard and form, then submit through
   <https://app.digitalpublicgoods.net/form>.
