// scripts/numbers-check.mjs draw --local: the blind check of a bundled card, with no api.
import { spawnSync } from "node:child_process";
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
