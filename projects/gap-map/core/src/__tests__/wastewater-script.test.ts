// scripts/load-wastewater.mjs on a small zip: `build` writes the bundle the page reads.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WASTEWATER_FILES, type WastewaterBundle } from "../epa-wastewater.js";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
beforeAll(() => {
  tree = buildScriptTree();
}, 180_000);
afterAll(() => tree?.cleanup());
const dir = mkdtempSync(join(tmpdir(), "wastewater-"));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [join(tree.scripts, "load-wastewater.mjs"), ...args], {
    encoding: "utf8",
  });

describe("load-wastewater.mjs build", () => {
  const raw = join(dir, "raw");
  mkdirSync(raw);
  const rows: Record<keyof typeof WASTEWATER_FILES, string> = {
    sics: "WI0000001,4952,Y",
    permits: 'WI0000001,0,POTW,NPD,EFF,"LA CROSSE, CITY OF"',
    facilities: 'WI0000001,CTG,"LA CROSSE WWTP",WI063,WI',
    history: "WI0000001,20264,3,0",
  };
  for (const [k, f] of Object.entries(WASTEWATER_FILES))
    writeFileSync(
      join(raw, f.name),
      `${f.columns.join()}\n${rows[k as keyof typeof WASTEWATER_FILES]}\n`,
    );
  const names = Object.values(WASTEWATER_FILES).map((f) => join(raw, f.name));
  spawnSync("touch", ["-t", "202612201200", ...names]);
  const zipped = spawnSync("python3", [
    "-c",
    "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\n[z.write(f,f.split('/')[-1]) for f in sys.argv[2:]]",
    join(dir, "npdes_downloads.zip"),
    ...names,
  ]);
  writeFileSync(join(dir, "fetched.json"), '{"fetched_at":"2026-12-23T08:56:00Z"}');
  writeFileSync(
    join(dir, "govs.csv"),
    "CENSUS_ID_PID6,UNIT_NAME,UNIT_TYPE,FIPS_STATE,FIPS_COUNTY,FIPS_PLACE,CITY,IS_ACTIVE\n180000,CITY OF LA CROSSE,2 - MUNICIPAL,55,063,40775,LA CROSSE,Y\n",
  );
  writeFileSync(
    join(dir, "states.txt"),
    "STATE|STATEFP|COUNTYFP|COUNTYNAME|PLACEFP\nWI|55|063|La Crosse County|40775\n",
  );

  it("reads the zip, picks the settled quarters and matches the holder", () => {
    expect(zipped.status, String(zipped.stderr)).toBe(0);
    const pinPath = join(dir, "pin.json");
    const files = ["--governments", join(dir, "govs.csv"), "--states", join(dir, "states.txt")];
    const r = run("build", "--dir", dir, ...files, "--pin", pinPath);
    expect(r.status, r.stderr).toBe(0);
    const bundle = JSON.parse(
      readFileSync(join(dir, "wastewater.json"), "utf8"),
    ) as WastewaterBundle;
    expect(bundle).toMatchObject({
      source: "epa_npdes",
      file_date: "2026-12-20",
      governments: { "180000": [["WI0000001", "LA CROSSE WWTP", "LA CROSSE, CITY OF", 1, 0, 0]] },
      others: {},
    });
    const built = readFileSync(join(dir, "wastewater.json"));
    const sha256 = createHash("sha256").update(built).digest("hex");
    expect(JSON.parse(readFileSync(pinPath, "utf8"))).toMatchObject({
      r2_key: `sources/epa_npdes_built/2026-12-23/wastewater-${sha256.slice(0, 12)}.json`,
      sha256,
      bytes: built.length,
      source_sha256: bundle.sha256,
      counts: { governments: 1, plants: 1, plants_over_limit: 1, unmatched_permits: 0 },
    });
    expect([bundle.quarters.length, bundle.quarters[11]]).toEqual([12, "20264"]);
  });

  it("stores nothing when the built file is not the pinned one", () => {
    writeFileSync(join(dir, "other-pin.json"), JSON.stringify({ sha256: "0".repeat(64) }));
    const r = run("store", "--dir", dir, "--pin", join(dir, "other-pin.json"));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("is not the file pinned");
  });

  it("refuses an unknown mode", () => {
    expect(run("load", "--dir", dir).status).toBe(2);
  });
});
