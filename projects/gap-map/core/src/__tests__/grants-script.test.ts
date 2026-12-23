// scripts/load-grants.mjs on small files: `build` writes the bundle the page reads.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GRANT_COLUMNS, type GrantBundle } from "../federal-grants.js";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
beforeAll(() => {
  tree = buildScriptTree();
}, 180_000);
afterAll(() => tree?.cleanup());
const dir = mkdtempSync(join(tmpdir(), "grants-"));
const file = (half: string) => join(dir, `usaspending_grants_fy2025_${half}.csv`);
const H1 = file("2024-10-01_2025-03-31");
const H2 = file("2025-04-01_2025-09-30");
const line = (key: string, date: string, amount: string, name: string, type: string) =>
  `${key},a-${key},${date},${amount},U1,"${name}",,55063,WI,14.218,"BLOCK GRANTS, CDBG",HUD,04,${type}\n`;
const run = (...args: string[]) =>
  spawnSync(process.execPath, [join(tree.scripts, "load-grants.mjs"), ...args, "--dir", dir], {
    encoding: "utf8",
  });

describe("load-grants.mjs build", { timeout: 30_000 }, () => {
  writeFileSync(
    H1,
    `\uFEFF${GRANT_COLUMNS.join()}\n${line("1", "2024-10-02", "10.00", "LA CROSSE, CITY OF", "C")}`,
  );
  writeFileSync(
    H2,
    `${GRANT_COLUMNS.join()}\n${line("2", "2025-09-02", "5.50", "CITY OF LA CROSSE", "M")}`,
  );
  writeFileSync(join(dir, "fetched.json"), '{"fetched_at":"2026-12-23T10:41:26Z"}');
  const govs = join(dir, "govs.csv");
  // A mailing address across the state line must not move the government.
  writeFileSync(
    govs,
    "CENSUS_ID_PID6,UNIT_NAME,UNIT_TYPE,STATE,FIPS_STATE,FIPS_COUNTY,IS_ACTIVE\n180000,CITY OF LA CROSSE,2 - MUNICIPAL,MN,55,063,Y\n",
  );
  const states = join(dir, "states.txt");
  writeFileSync(states, "STATE|STATEFP|COUNTYFP\nWI|55|063\n");
  const build = ["build", "--governments", govs, "--states", states];

  it("adds up both halves and records each file's hash", () => {
    const out = join(dir, "out.json");
    const r = run(...build, "--year", "2025", "--out", out);
    expect(r.status, r.stderr).toBe(0);
    const bundle = JSON.parse(readFileSync(out, "utf8")) as GrantBundle;
    expect(bundle).toMatchObject({
      source: "usaspending_grants",
      fiscal_year: 2025,
      fetched_at: "2026-12-23T10:41:26Z",
      matched: 2,
      programs: { "14.218": ["BLOCK GRANTS, CDBG", "HUD"] },
      governments: { "180000": [16, 2, [["14.218", 16]]] },
      in_parts: [],
    });
    expect(bundle.files.map((f) => f.sha256)).toEqual(
      [H1, H2].map((f) => createHash("sha256").update(readFileSync(f)).digest("hex")),
    );
  });

  it("refuses an unknown mode and a year it has no files for", () => {
    expect(run("load", "--year", "2025").status).toBe(2);
    expect(run(...build, "--year", "2024").status).not.toBe(0);
  });
});
