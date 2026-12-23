# Contributing

Open Data Works is a dataset of U.S. local government websites and where each government
publishes its meetings, budget, ordinances, elections, permits, public records and notices. It
has one maintainer, who works with AI tools, so the most useful contributions are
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
personal information appears in the data, say so there without repeating it.

## Ask a question about the data

Open an issue with the **Data question** template. The data card (`docs/data-card.md`) and each
release's manifest (`release/v1/manifest-v1.json`: rows, bytes and checksums per file) answer many questions already.

## What to expect

Best effort, from one maintainer:

- Issues are reviewed by the maintainer.
- Accepted corrections land in the next release.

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

Personal data we would have to go and collect. The dataset holds organization websites and page
addresses; no emails or phone numbers of officials or staff. The files about people name them in
public office only: the officials files and the government pages (name, office, term) and the votes
file (the members who cast recorded votes), as the government published them. Agenda items and
meeting names are shown exactly as the government published them, so some name private people; a name
is removed on request. Never commit a private person's name: tests use invented ones and reports use
item ids. Please leave personal details out of issues too. See
[`docs/CONTENT-POLICY.md`](docs/CONTENT-POLICY.md).

## Licenses

By contributing you agree that your contribution is licensed like the rest of the project: code
under Apache-2.0 (`LICENSE`); the website list under CC0 1.0 and all other data under CC BY 4.0
(`DATA-LICENSE.md`).

## Conduct

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Contact

Use [GitHub issues](https://github.com/Open-Data-Works/open-data-works/issues) for everything. If
something should not be public (personal information, a conduct report), open an issue that says
only that you need to reach the maintainer privately, without the details.
