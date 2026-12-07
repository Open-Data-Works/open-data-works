<!-- Draft for the v1 release. The support promise and the contact address are decided by the
maintainer before the repository goes public (docs/release-checklist.md). -->

# Contributing

Open Data Works is a dataset of U.S. local government websites and where each government
publishes its meetings, budget, ordinances, elections, permits, public records and notices. It
is maintained by one person with AI assistance, so the most useful contributions are
corrections and clear questions.

## Report a correction

Open an issue with the **Correction** template. Tell us the government, what is wrong and the
right URL or fact, and how you know.

What happens next: we enter your URL as a candidate and check it the same way as every other
source (the page must load and name the government). If it passes, it replaces the old value in
the next release, and the issue is closed with a note. We never change a row because a URL
"looks right"; every value in the data traces back to a checked source.

Government staff are welcome to correct their own entry the same way.

## Report a data problem

Open an issue with the **Data problem** template for problems with the files as a whole:
duplicate or missing rows, counts that do not match the manifest, a file that will not load. If
personal information appears in the data, say so there without repeating it, or write to the
contact address below.

## Ask a question about the data

Open an issue with the **Data question** template. The data card (`docs/data-card.md`) and each
release's `manifest.json` (columns, counts, checksums) answer many questions already.

## What we promise

Best effort, from a small team:

- Issues are triaged weekly.
- We reply within 7 days.
- Accepted corrections land in the next quarterly release.

## Contribute code

The code is TypeScript on Cloudflare Workers, D1 and R2. To work on it:

```bash
pnpm install
pnpm turbo run lint type-check test
```

- Branch from `main` and open a pull request. The same check runs in CI and as a pre-commit hook;
  it must pass.
- Add a test with every change in behavior.
- Read `AGENTS.md` for the architecture and `.claude/rules/` for the conventions (sources are
  stored raw before they are parsed; nothing writes a government's website directly).
- Larger changes: open an issue first so we can agree on the approach.

## What we never publish

No personal data: no names, emails or phone numbers of officials or staff. The dataset holds
organization websites and page addresses only. Please leave personal details out of issues too.

## Licenses

By contributing you agree that your contribution is licensed like the rest of the project: code
under Apache-2.0 (`LICENSE`); the website list under CC0 1.0 and all other data under CC BY 4.0
(`DATA-LICENSE.md`).

## Conduct

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Contact

Email [contact@opendataworks.org](mailto:contact@opendataworks.org) for anything you'd rather not
raise in a public issue, including private conduct reports.
