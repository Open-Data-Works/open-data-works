// scripts/numbers-check.mjs draw --local: the blind check of a bundled card, with no api.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildScriptTree } from "./script-tree.js";

const API = resolve(__dirname, "../../../workers/api/src");
const tmp = mkdtempSync(join(tmpdir(), "numbers-check-"));
let tree: ReturnType<typeof buildScriptTree>;
beforeAll(() => {
  tree = buildScriptTree();
  cpSync(API, join(tree.scripts, "../workers/api/src"), { recursive: true });
}, 60_000);
afterAll(() => tree.cleanup());

const govs = join(tmp, "govs.csv");
writeFileSync(
  govs,
  `CENSUS_ID_PID6,UNIT_NAME,UNIT_TYPE,COUNTY_AREA_NAME,FIPS_STATE,FIPS_COUNTY,POPULATION,IS_ACTIVE
161174,CITY OF LOS ANGELES,2 - MUNICIPAL,"LOS ANGELES, CA",06,037,3898747,Y
160816,COUNTY OF PIMA,1 - COUNTY,PIMA,04,019,1043433,Y
`,
);
const states = join(tmp, "states.txt");
writeFileSync(states, "STATE|STATEFP|COUNTYFP\nCA|06|037\nAZ|04|019\n");
const raw = join(tmp, "official.csv");
writeFileSync(raw, "official\n");

const run = (...args: string[]) =>
  spawnSync(process.execPath, [join(tree.scripts, "numbers-check.mjs"), ...args], {
    encoding: "utf8",
    env: { ...process.env, HOME: tmp, GAPMAP_API_URL: "", ADMIN_SECRET: "" },
  });
const draw = (dataset: string, dir: string, reader: string) =>
  run(
    ...["draw", "--local", "--governments", govs, "--states", states, "--files", raw],
    ...["--seed", "20261223", "--datasets", dataset, "--dir", dir, "--reader", reader],
  );
interface Sampled {
  shown: string;
  question: { n: number };
}

describe("numbers-check.mjs draw --local", { timeout: 30_000 }, () => {
  const D = join(tmp, "d");
  const R = join(tmp, "r");

  it("fills the reader's folder and keeps our values out of it", () => {
    const r = draw("grants", D, R);
    expect(r.status).toBe(0);
    expect(readFileSync(join(R, "official.csv"), "utf8")).toBe("official\n");
    // The files are named, not linked: a link can name the record we matched.
    const readme = readFileSync(join(R, "README.md"), "utf8");
    expect(readme).toMatch(/Official files:\n- official\.csv\n$/);
    expect(readme).not.toContain("https://");
    expect(readFileSync(join(R, "questions.json"), "utf8")).toContain("LOS ANGELES");
    expect(existsSync(join(R, "ours"))).toBe(false);
  });

  it("compares the reader's answers, and will not draw over them", () => {
    const { sample } = JSON.parse(readFileSync(join(D, "ours/sample.json"), "utf8")) as {
      sample: Sampled[];
    };
    expect(sample.length).toBeGreaterThan(0);
    const answers = sample.map((s) => ({ n: s.question.n, answer: s.shown }));
    writeFileSync(join(R, "answers.json"), JSON.stringify(answers));
    const r = run("compare", "--dir", D, "--reader", R);
    expect(r.stdout).toContain(`all: ${sample.length} of ${sample.length}`);
    // Too few values for a record, however right they are.
    expect(r.status).toBe(1);
    expect(draw("grants", D, R).stderr).toContain("already holds answers");
  });

  it("refuses a dataset read from D1, and a reader folder that holds our values", () => {
    expect(draw("money", join(tmp, "d2"), join(tmp, "r2")).stderr).toContain("without --local");
    const clash = ["--files", `${raw},${raw}`, "--dir", join(tmp, "d4"), "--seed", "20261223"];
    expect(run("draw", "--local", "--datasets", "grants", ...clash).stderr).toContain("two files");
    expect(draw("grants", join(tmp, "r3/d"), join(tmp, "r3")).stderr).toContain("our values");
  });
});

describe("numbers-check.mjs draw-records", { timeout: 30_000 }, () => {
  const D = join(tmp, "rd");
  const R = join(tmp, "rr");
  const built = (name: string, governments: object, others: object) => {
    const path = join(tmp, name);
    writeFileSync(path, JSON.stringify({ governments, others }));
    return path;
  };
  const plant = (id: string, how = 0) => [id, "TEST WWTP", "", 1, 0, how];
  const before = built(
    "before.json",
    { "161174": [plant("CA0000001")] },
    { "160816": [plant("AZ0000001"), plant("AZ0000002")] },
  );
  const now = built(
    "now.json",
    { "161174": [plant("CA0000001")], "160816": [plant("AZ0000001", 2)] },
    { "160816": [plant("AZ0000002")] },
  );
  const drawRecords = (stored: string, dir = D, reader = R) =>
    run(
      ...["draw-records", "--dir", dir, "--reader", reader, "--seed", "20261228"],
      ...["--datasets", "sewage", "--stored", `wastewater=${stored}`, "--before", before],
      ...["--files", raw],
    );

  it("gives the reader one list and says nothing of its groups", () => {
    expect(drawRecords(now).stderr).toContain("is not the file pinned");
    const sha256 = createHash("sha256").update(readFileSync(now)).digest("hex");
    writeFileSync(
      join(tree.scripts, "../workers/api/src/data/wastewater-file.json"),
      JSON.stringify({ sha256 }),
    );
    const r = drawRecords(now);
    expect(r.stdout).toContain("3 records");
    expect(r.stdout).toContain("1 changed, 1 unmatched, 1 decoys");
    const list = readFileSync(join(R, "records.json"), "utf8");
    expect(Object.keys((JSON.parse(list) as object[])[0]!)).toEqual(["n", "permit"]);
    const readme = readFileSync(join(R, "README.md"), "utf8");
    expect(readme).not.toMatch(/https:|\bdecoy|\bchanged\b|\bunmatched\b/);
    expect(readme).toMatch(/Official files:\n- official\.csv\n$/);
  });

  it("fails when a changed record is read differently", () => {
    const { sample } = JSON.parse(readFileSync(join(D, "ours/records.json"), "utf8")) as {
      sample: { n: number; id: string; shown: string }[];
    };
    const answer = (wrong?: string) => {
      const rows = sample.map((s) => ({ n: s.n, answer: s.id === wrong ? "none" : s.shown }));
      writeFileSync(join(R, "answers.json"), JSON.stringify(rows));
      return run("compare-records", "--dir", D, "--reader", R);
    };
    expect(answer().status).toBe(0);
    const bad = answer("AZ0000001");
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain("wrong: ");
    expect(drawRecords(now).stderr).toContain("already holds answers");
  });
});
