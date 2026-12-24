// scripts/load-nbi.mjs on small files: `build` writes the bundle the page reads, `store` uploads
// the raw file through the api's archive and gives the upload up when a part fails.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BridgeBundle } from "../nbi.js";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
const dir = mkdtempSync(join(tmpdir(), "nbi-"));
const raw = join(dir, "raw.csv");
const govs = join(dir, "govs.csv");
const places = join(dir, "places.txt");
const HEADER =
  "year,state_code_001,county_code_003,place_code_004,structure_number_008,owner_022,open_closed_posted_041,date_of_inspect_090,bridge_condition";

let api: Server;
let base = "";
let calls: { path: string; body: string }[] = [];
let mode: "ok" | "duplicate" | "bad_part" = "ok";

beforeAll(async () => {
  tree = buildScriptTree();
  writeFileSync(
    raw,
    `${HEADER}\n2025,36,103,68473,A,2,A,624,G\n2025,36,103,68473,A,3,K,1123,P\n2025,72,1,0,B,4,A,624,F\n`,
  );
  writeFileSync(`${raw}.json`, JSON.stringify({ fetched_at: "2026-12-23T09:23:36Z" }));
  writeFileSync(
    govs,
    `CENSUS_ID_PID6,UNIT_NAME,UNIT_TYPE,FIPS_STATE,FIPS_COUNTY,FIPS_PLACE,IS_ACTIVE
170437,COUNTY OF SUFFOLK,1 - COUNTY,36,103,99103,Y
171027,TOWN OF SOUTHAMPTON,3 - TOWNSHIP,36,103,68473,Y
999999,TOWN OF GONE,3 - TOWNSHIP,36,103,11111,N
`,
  );
  writeFileSync(
    places,
    "STATE|STATEFP|COUNTYFP|COUNTYNAME|PLACEFP|PLACENS|PLACENAME|TYPE|CLASSFP|FUNCSTAT\n",
  );
  api = createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString()));
    req.on("end", () => {
      const path = req.url ?? "";
      calls.push({ path, body });
      const step = /archive\/(\w+)/.exec(path)?.[1];
      const answers: Record<string, unknown> = {
        begin:
          mode === "duplicate"
            ? { duplicate: true, snapshotId: 7, r2Key: "k" }
            : { duplicate: false, r2Key: "k", uploadId: "u" },
        part: { partNumber: 1, etag: "e" },
        complete: { snapshotId: 8, r2Key: "k", bytes: 1 },
        abort: {},
      };
      if (step === "part" && mode === "bad_part") res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(answers[step ?? ""] ?? {}));
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
}, 180_000);
beforeEach(() => {
  calls = [];
  mode = "ok";
});
afterAll(() => {
  api.closeAllConnections();
  api.close();
  tree?.cleanup();
});

function run(...args: string[]): Promise<{ code: number | null; out: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "test-key" };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(tree.scripts, "load-nbi.mjs"), ...args], { env });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("close", (code) => done({ code, out }));
  });
}
const steps = () => calls.map((c) => /archive\/(\w+)/.exec(c.path)?.[1]);

describe("load-nbi.mjs build", { timeout: 30_000 }, () => {
  const inputs = ["--raw", raw, "--governments", govs, "--places", places];
  const build = ["build", "--year", "2025", ...inputs];
  it("writes the bundle with its provenance, and posts nothing", async () => {
    const out = join(dir, "bridges.json");
    const r = await run(...build, "--out", out);
    expect(r.code, r.out).toBe(0);
    const bundle = JSON.parse(readFileSync(out, "utf8")) as BridgeBundle;
    expect(bundle).toMatchObject({
      source: "fhwa_nbi",
      data_year: 2025,
      fetched_at: "2026-12-23T09:23:36Z",
      sha256: createHash("sha256").update(readFileSync(raw)).digest("hex"),
      bridges: 3,
      matched: 2,
      governments: {
        "170437": [1, 1, 0, 0, 0, 2024, 2024],
        "171027": [1, 0, 0, 1, 1, 2023, 2023],
      },
      held: [],
    });
    expect(calls).toEqual([]);
  });

  it("refuses a file of another year, and an unknown mode", async () => {
    const wrong = await run("build", "--year", "2024", ...inputs);
    expect(wrong.code).not.toBe(0);
    expect(wrong.out).toContain("not 2024");
    expect((await run("load", "--year", "2025", "--raw", raw)).code).toBe(2);
  });
});

describe("load-nbi.mjs store", { timeout: 30_000 }, () => {
  const store = () => run("store", "--year", "2025", "--raw", raw, "--api", base);

  it("uploads the raw bytes and registers them under fhwa_nbi", async () => {
    const r = await store();
    expect(r.out).toContain("stored: snapshot 8");
    expect(steps()).toEqual(["begin", "part", "complete"]);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({
      source: "fhwa_nbi",
      filename: "nbi_2025_local_owners.csv",
      fetched_at: "2026-12-23T09:23:36Z",
      content_type: "text/csv",
    });
    expect(calls[1]!.body).toBe(readFileSync(raw, "utf8"));
  });

  it("uploads nothing when the file is already stored", async () => {
    mode = "duplicate";
    expect((await store()).out).toContain("already stored: snapshot 7");
    expect(steps()).toEqual(["begin"]);
  });

  it("aborts the upload when a part fails", async () => {
    mode = "bad_part";
    expect((await store()).code).not.toBe(0);
    expect(steps()).toEqual(["begin", "part", "abort"]);
  });
});
