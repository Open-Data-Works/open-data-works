import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs scripts/load-state-files.mjs build on made-up files: no network, nothing posted.
const SCRIPT = new URL("../../../scripts/load-state-files.mjs", import.meta.url).pathname;
let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "state-files-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (...args: string[]) => {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      stdio: "pipe",
    });
    return { code: 0, out };
  } catch (e) {
    const x = e as { status: number; stdout: string; stderr: string };
    return { code: x.status, out: x.stdout + x.stderr };
  }
};

describe("load-state-files.mjs", () => {
  it("explains itself on a wrong call", () => {
    for (const args of [[], ["build", "--kind", "tax"], ["build", "--kind", "debt", "--raw", dir]])
      expect(run(...args)).toMatchObject({
        code: 2,
        out: expect.stringContaining("usage:") as string,
      });
  });

  it("builds nothing from a missing or changed file", () => {
    const gus = join(dir, "gus.csv");
    writeFileSync(
      gus,
      "CENSUS_ID_PID6,UNIT_NAME,UNIT_TYPE,FIPS_STATE,FIPS_COUNTY,FIPS_PLACE,COUNTY_AREA_NAME,IS_ACTIVE\n1,CITY OF ELM,2 - MUNICIPAL,06,001,1,ONE,Y\n",
    );
    const places = join(dir, "places.txt");
    writeFileSync(places, "STATE|STATEFP|COUNTYFP|COUNTYNAME|PLACEFP|PLACENS\n");
    const build = () =>
      run(
        "build",
        "--kind",
        "pensions",
        "--raw",
        dir,
        "--governments",
        gus,
        "--places",
        places,
        "--out",
        join(dir, "o.json"),
      );
    expect(build()).toMatchObject({
      code: 2,
      out: expect.stringContaining("run download first") as string,
    });
    writeFileSync(join(dir, "pa-2019.xlsx"), "changed");
    writeFileSync(
      join(dir, "files.json"),
      JSON.stringify({
        "pa-2019.xlsx": { sha256: createHash("sha256").update("first").digest("hex") },
      }),
    );
    expect(build()).toMatchObject({
      code: 2,
      out: expect.stringContaining("not the file that was") as string,
    });
  });

  it("ships empty bundles while the cards are drafts", () => {
    for (const f of ["property-tax", "pensions"]) {
      const path = new URL(`../../../workers/api/src/data/${f}.json`, import.meta.url).pathname;
      expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ files: {}, governments: {} });
    }
  });
});
