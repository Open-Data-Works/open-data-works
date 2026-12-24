import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runNode, scriptRig } from "./script-run.js";

// Runs scripts/load-state-files.mjs build on made-up files: no network, nothing posted.
const rig = scriptRig();
let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "state-files-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = async (...args: string[]) => {
  const r = await runNode([join(rig.SCRIPTS, "load-state-files.mjs"), ...args], rig.TREE);
  return { code: r.code, out: r.stdout + r.stderr };
};

describe("load-state-files.mjs", { timeout: 30_000 }, () => {
  it("explains itself on a wrong call", async () => {
    for (const args of [[], ["build", "--kind", "tax"], ["build", "--kind", "debt", "--raw", dir]])
      expect(await run(...args)).toMatchObject({
        code: 2,
        out: expect.stringContaining("usage:") as string,
      });
  });

  it("builds nothing from a missing or changed file", async () => {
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
        "tax",
        "--raw",
        dir,
        "--rows",
        join(dir, "rows"),
        "--governments",
        gus,
        "--places",
        places,
        "--out",
        join(dir, "o.json"),
      );
    expect(await build()).toMatchObject({
      code: 2,
      out: expect.stringContaining("run download first") as string,
    });
    writeFileSync(join(dir, "ny-2022.xlsx"), "changed");
    writeFileSync(
      join(dir, "files.json"),
      JSON.stringify({
        "ny-2022.xlsx": { sha256: createHash("sha256").update("first").digest("hex") },
      }),
    );
    expect(await build()).toMatchObject({
      code: 2,
      out: expect.stringContaining("not the file that was") as string,
    });
  });
});
