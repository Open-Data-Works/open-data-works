# The numbers block: blind check, 2026-12-23

**87 of 87 values right** (Wilson 95% interval 95.8% to 100%; the bar was 95% on at least 60). The
rows are in [`sample.json`](sample.json).

| Dataset | Kind              | Values | Right |
| ------- | ----------------- | ------ | ----- |
| money   | any               | 6      | 6     |
| money   | zero or missing   | 7      | 7     |
| money   | fiscal year end   | 8      | 8     |
| money   | estimated items   | 4      | 4     |
| jobs    | any               | 12     | 12    |
| permits | county            | 7      | 7     |
| permits | split place       | 4      | 4     |
| permits | place             | 4      | 4     |
| permits | unreported months | 4      | 4     |
| water   | violations        | 3      | 3     |
| water   | no violations     | 3      | 3     |
| water   | health-based      | 3      | 3     |
| water   | open              | 3      | 3     |
| water   | lead              | 7      | 7     |
| opioid  | total             | 12     | 12    |

## How

- **Draw:** governments per kind ordered by `((id * id % 1000003) * 20261223) % 2147483647` (jobs:
  20261224), first ones taken, on D1's rows of 2026-12-23. Which value was asked came from the kind,
  or from the same seed. Columbus OH (missing 2024 debt) and Wright County MN (area outside its
  cities) were added by hand because they are known hard cases.
- **Our side:** the page's own code (`governmentProfile`) on rows copied from D1.
- **Official side:** a second reader, on a different model, got only the questions and the
  publishers' files, downloaded again: Census finance 2022 and 2024, employment 2022, permits
  2025, EPA's SDWA download, the Minnesota and New York Attorney General files and the Ohio payment
  1 PDF. It wrote its own parsers and never saw our values or code. A script compared the answers
  (dollar totals of opioid payments within 50 cents, as the page rounds). With every answer
  changed on purpose, the script failed all 87.

## What it does not show

- The reader was told the rules for fiscal year ends (Census's survey-year definition), the basis
  tags and the five-year water window. It checked that we apply them, not that they are right.
  Year ends were not compared with published audits.
- EPA's current download is the same file we loaded (same sha256). EPA's web pages were not read.
- Water questions gave the system id, so the link between system and government was not tested here.
- The kinds are chosen to be hard, so this is not a rate for the whole country.
