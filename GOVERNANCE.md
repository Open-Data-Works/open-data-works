# Governance

Open Data Works has **one maintainer today**: Tuan Vu, who works with AI tools. This page says how
decisions are made now and how a second maintainer would join. It describes what is true today,
not an organization we hope to become.

## Who decides

The maintainer decides everything: what the project collects, how it is licensed, what is
published and what is merged. There is no board and no members' vote.

## How decisions are made

- **Everyday changes** are pull requests. CI (`pnpm turbo run lint type-check test`) must pass; the
  same check runs as a pre-commit hook. The maintainer merges.
- **Larger or hard-to-reverse choices** (the data model, a new source, a license, a privacy rule)
  are written down in [`docs/adr/`](docs/adr/) with the reason, so anyone can read why. Open an
  issue first if you want to argue for or against one.
- **Data corrections** follow [`CONTRIBUTING.md`](CONTRIBUTING.md): a proposed value is a
  candidate with its source, checked the same way as every other source. It never changes a
  government's website because it "looks right".
- **Fetching and privacy rules** are fixed in [`docs/CRAWL-POLICY.md`](docs/CRAWL-POLICY.md) and
  [`CONTRIBUTING.md`](CONTRIBUTING.md). A request from a site owner to stop fetching is honored.
- **AI tools.** Much of the code is written with AI tools under the maintainer's direction. It goes
  through the same tests, review and rules as any other change. The maintainer is responsible for
  what is merged.
- **Conduct** follows the [code of conduct](CODE_OF_CONDUCT.md). **Security** reports follow
  [`SECURITY.md`](SECURITY.md).

## Licenses stay open

Code is Apache-2.0, the website list is CC0 1.0 and other data is CC BY 4.0
([`DATA-LICENSE.md`](DATA-LICENSE.md)). Anyone can copy and continue the project under those
licenses. Relicensing already published data to something less open is not something the
maintainer will do.

## Adding a second maintainer

A single maintainer is a risk, and we want a second one. There is no fixed headcount or
timetable. This is how it would work:

1. **Contribute.** Someone makes a run of accepted contributions (corrections, code, review or
   documentation) over a few months, shows they follow the rules above, and says they want to
   help maintain the project.
2. **Talk.** The maintainer and the candidate agree in a public issue what the candidate would
   own (for example one data source, or review of one part of the code), and how much time they
   can give.
3. **Grant.** The maintainer gives write access to the repository for that scope. Access to
   Cloudflare resources and the contact mailbox is a separate, later step and is given only for
   a stated need.
4. **Record.** The new maintainer is added to this file and to `CITATION.cff` in a pull request.

With two maintainers, a change to a license, the privacy rules or this file needs both to agree.
Either may merge an ordinary pull request that the other has reviewed. The same steps apply to a
third.

## Continuity

If the maintainer stops, the open licenses let anyone fork the code. The data licenses let anyone
copy the data too, but the v1 bulk files are not yet published for download, so today that depends
on the maintainer releasing them (`release/v1/` holds the manifest and documents, with checksums). The project does not yet have a successor, a written
hand-over of its Cloudflare account, or a fiscal sponsor. Naming a second maintainer or a
sponsor is the main thing that would change that.

## Funding

There is no funding channel yet. See the "Support this work" section on
<https://opendataworks.org/about> and the machine-readable <https://opendataworks.org/funding.json>.
Money would not change who decides. A fiscal sponsor would hold funds; it would not own the
project or its data.
