import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
  const r = await runNode([join(rig.SCRIPTS, "load-state-files.mjs"), ...args], rig.TREE, {
    ADMIN_SECRET: "test-key",
  });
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

  it("stores each raw file first and its every-column file under that snapshot, once", async () => {
    const [raw, rows] = [join(dir, "store"), join(dir, "store-rows")];
    for (const d of [raw, rows]) mkdirSync(d);
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    const names = [
      ...[2022, 2023, 2024, 2025, 2026].map((y) => `ny-${y}.xlsx`),
      ...[2021, 2022, 2023, 2024, 2025].flatMap((y) => [
        `tx-city-${y}.xlsx`,
        `tx-county-${y}.xlsx`,
      ]),
      "ia.zip",
      "ct.csv",
      "mn-2026.xlsx",
    ];
    const about = (name: string) => `${JSON.stringify({ raw: { sha256: sha(name) } })}\n`;
    for (const n of names) {
      writeFileSync(join(raw, n), n);
      writeFileSync(join(rows, `${n.replace(/\.\w+$/, "")}-rows-v1.jsonl`), about(n));
    }
    writeFileSync(
      join(raw, "files.json"),
      JSON.stringify(
        Object.fromEntries(
          names.map((n) => [
            n,
            { source_url: "https://x.example", fetched_at: "2026-12-24T05:24:00Z", sha256: sha(n) },
          ]),
        ),
      ),
    );
    type Begun = { source: string; filename: string; built_from?: number; build?: number };
    const begun: Begun[] = [];
    const snapshots = new Map<string, number>();
    let failOn = "tx-city-2023-rows-v1.jsonl";
    const api = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString();
        const answer = (x: object, status = 200) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(x));
        };
        const path = new URL(req.url ?? "/", "http://x").pathname.split("/").at(-1);
        if (path === "begin") {
          const b = JSON.parse(body) as Begun;
          if (b.filename === failOn) return answer({ error: "no" }, 400);
          const had = snapshots.get(b.filename);
          if (had) return answer({ duplicate: true, snapshotId: had, r2Key: b.filename });
          begun.push(b);
          return answer({ duplicate: false, r2Key: b.filename, uploadId: "u" });
        }
        if (path === "part") return answer({ partNumber: 1, etag: "e" });
        if (path !== "complete") return answer({});
        const { key } = JSON.parse(body) as { key: string };
        snapshots.set(key, 100 + snapshots.size);
        answer({ snapshotId: snapshots.get(key), r2Key: key });
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const store = () => run("store", "--kind", "tax", "--raw", raw, "--rows", rows, "--api", url);
    try {
      expect((await store()).code).not.toBe(0); // stopped half-way
      expect(snapshots.has("tx-city-2023.xlsx")).toBe(true);
      failOn = "";
      expect(await store()).toMatchObject({ code: 0 });
      expect(begun.map((b) => b.filename).sort()).toEqual(
        names.flatMap((n) => [n, `${n.replace(/\.\w+$/, "")}-rows-v1.jsonl`]).sort(),
      );
      for (const b of begun.filter((x) => x.source === "state_property_tax_rows")) {
        const from = names.find((n) => b.filename.startsWith(n.replace(/\.\w+$/, "-rows")))!;
        expect(b).toMatchObject({ built_from: snapshots.get(from), build: 1 });
        const at = (name: string) => begun.findIndex((x) => x.filename === name);
        expect(at(from)).toBeLessThan(at(b.filename));
      }
      // Every-column files of another download are refused.
      writeFileSync(join(rows, "ny-2022-rows-v1.jsonl"), about("another"));
      expect(await store()).toMatchObject({
        code: 2,
        out: expect.stringContaining("was not built from ny-2022.xlsx") as string,
      });
    } finally {
      api.closeAllConnections();
      api.close();
    }
  });
});
