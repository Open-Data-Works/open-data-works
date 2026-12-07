// scripts/lib/vendor-status.mjs statusFailure: what a non-200 vendor answer means for a pass. With
// --stop-on-5xx (agenda-rollcalls.mjs) the first 5xx stops the pass and the item is not posted,
// so it stays pending (tasks/odw-legistar-rollcalls-2026). Runs a fixture script as a child
// process, like admin-api-base.test.ts ; no network.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib");
const DIR = mkdtempSync(join(tmpdir(), "gapmap-statusfailure-"));
const FIXTURE = join(DIR, "fixture.mjs");
writeFileSync(
  FIXTURE,
  `import { statusFailure } from ${JSON.stringify(pathToFileURL(join(LIB, "vendor-status.mjs")).href)};
const [status, stop] = process.argv.slice(2);
process.stdout.write(JSON.stringify(statusFailure(Number(status), { stopOn5xx: stop === "1" })));
`,
);
afterAll(() => rmSync(DIR, { recursive: true, force: true }));

function run(status: number, stopOn5xx: boolean): unknown {
  const env = { ...process.env };
  delete env.HTTPS_PROXY;
  delete env.https_proxy;
  delete env.HTTP_PROXY;
  delete env.http_proxy;
  const r = spawnSync(process.execPath, [FIXTURE, String(status), stopOn5xx ? "1" : "0"], {
    encoding: "utf8",
    env,
    timeout: 20_000,
  });
  if (r.status !== 0) throw new Error(`fixture exit ${String(r.status)}: ${r.stderr}`);
  return JSON.parse(r.stdout) as unknown;
}

describe("statusFailure (scripts/lib/vendor-status.mjs)", () => {
  it("a 200 is no failure, with or without --stop-on-5xx", () => {
    expect(run(200, false)).toBeNull();
    expect(run(200, true)).toBeNull();
  });

  it("by default a 5xx is a per-item failure that is recorded and passed over", () => {
    expect(run(503, false)).toEqual({ failure: "http_503" });
    expect(run(500, false)).toEqual({ failure: "http_500" });
  });

  it("with --stop-on-5xx every 5xx stops the pass and is not posted", () => {
    for (const status of [500, 502, 503, 504]) {
      expect(run(status, true)).toEqual({ failure: `http_${status}`, fatal: true, noPost: true });
    }
  });

  it("--stop-on-5xx leaves other non-200 answers as per-item failures", () => {
    for (const status of [404, 410]) {
      expect(run(status, true)).toEqual({ failure: `http_${status}` });
    }
  });
});
