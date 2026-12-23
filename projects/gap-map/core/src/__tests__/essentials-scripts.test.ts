// End-to-end checks of the lane-B scripts' hang protection (scripts/essentials-verify.mjs,
// scripts/essentials-wave.mjs) and the meetings loader's http fallback (scripts/meetings-load.mjs):
// run as child processes against a local server or stub children,
// no network and no admin key. The scripts import core's dist; turbo's `test` builds only the
// packages core depends on (^build), not core itself, so this file builds core into a temporary
// copy of the tree (never core/dist itself, which other packages' tests may be reading).
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { detectCrawl } from "../essentials-crawl.js";
import { checkPage } from "../essentials-verify.js";
import {
  RUN_MARKER_FLOW,
  endRunMarker,
  holdRunMarker,
  parseRunMarker,
  type RunMarkerInput,
} from "../run-marker.js";
import { migratedD1 } from "./sqlite-d1.js";

const CORE = resolve(__dirname, "../..");
/** <tmp>/scripts (a copy of projects/gap-map/scripts) next to <tmp>/core/dist (built here). */
const TREE = mkdtempSync(join(tmpdir(), "gapmap-scripts-"));
const SCRIPTS = join(TREE, "scripts");

beforeAll(() => {
  cpSync(resolve(CORE, "../scripts"), SCRIPTS, { recursive: true });
  cpSync(join(CORE, "package.json"), join(TREE, "core/package.json"));
  symlinkSync(join(CORE, "node_modules"), join(TREE, "core/node_modules"), "dir");
  const tsc = spawnSync(
    join(CORE, "node_modules/.bin/tsc"),
    ["--project", "tsconfig.json", "--outDir", join(TREE, "core/dist")],
    { cwd: CORE, encoding: "utf8" },
  );
  if (tsc.status !== 0) throw new Error(`core build failed: ${tsc.stdout}${tsc.stderr}`);
}, 120_000);

afterAll(() => rmSync(TREE, { recursive: true, force: true }));

/** The environment without the egress proxy, so fetches reach 127.0.0.1 directly. */
function localEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  return env;
}

function runNode(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; stdout: string; stderr: string; ms: number }> {
  const t0 = Date.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...localEnv(), ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("close", (code) => done({ code, stdout, stderr, ms: Date.now() - t0 }));
  });
}

/**
 * Answers a script's run marker calls as the api does, on one real database for all these tests: a
 * script that ends without giving the marker back stops the next one here.
 */
let markers: Awaited<ReturnType<typeof migratedD1>>;
beforeAll(async () => {
  markers = await migratedD1();
});
function answersRunMarker(req: IncomingMessage, res: ServerResponse): boolean {
  if (!req.url?.startsWith("/admin/run-marker")) return false;
  const { db } = markers;
  let text = "";
  req.on("data", (d: Buffer) => (text += d.toString()));
  req.on("end", () => {
    const input = parseRunMarker(JSON.parse(text)) as RunMarkerInput;
    void (
      req.url!.endsWith("/end")
        ? endRunMarker(db, input.runId, new Date())
        : holdRunMarker(db, input, new Date())
    ).then((answer) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(answer));
    });
  });
  return true;
}

describe("essentials-verify.mjs dry run", () => {
  let server: Server;
  let port = 0;
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? "");
      if (req.url === "/robots.txt") {
        // The rule that froze verify for hours as a regex; and a crawl delay longer than the
        // per-location deadline the test passes.
        const slow = req.headers.host?.startsWith("127.0.0.99");
        res.end(
          `User-agent: *\nDisallow: ${"*".repeat(88)}/life/outdoor-sports$\n${slow ? "Crawl-delay: 20\n" : ""}`,
        );
        return;
      }
      if (req.url === "/never") return; // headers never come
      res.setHeader("content-type", "text/html");
      res.end(`<html><head><title>Agendas</title></head><body>${req.url}</body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, "0.0.0.0", r)); // 127.0.0.x: many hosts
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it("bounds every location: hostile robots rule, no answer, deadline, skipped id", async () => {
    const dir = mkdtempSync(join(tmpdir(), "verify-"));
    const a = `http://127.0.0.1:${port}`;
    const b = `http://localhost:${port}`;
    const rows = [
      [1, `${a}/weather-news/weather-reports.html`], // host a: fetched 2 s after its robots.txt
      [2, `http://127.0.0.99:${port}/second`], // waits the 20 s crawl delay > 6 s deadline
      [3, `${b}/never`], // host b: the request times out
      [4, `${b}/skipped`], // skipped by id: never fetched, reported no_answer
      [5, `${b}/held`], // held by id: never fetched, not reported
    ];
    writeFileSync(
      join(dir, "locs.tsv"),
      rows.map(([id, url]) => `${id}\tg${id}\t9\tmeetings\t${url}`).join("\n"),
    );
    const out = join(dir, "out.json");
    const r = await runNode(
      [
        join(SCRIPTS, "essentials-verify.mjs"),
        ...[
          "--locations",
          join(dir, "locs.tsv"),
          "--out",
          out,
          "--skip-ids",
          "4",
          "--hold-ids",
          "5",
        ],
        ...["--request-timeout", "1", "--location-deadline", "6"],
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(r.ms).toBeLessThan(15_000);
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: { location_id: number; access: string; body: string }[];
    };
    const access = Object.fromEntries(reports.map((x) => [x.location_id, x.access]));
    expect(access).toEqual({ 1: "ok", 2: "no_answer", 3: "no_answer", 4: "no_answer" });
    expect(reports.find((x) => x.location_id === 1)?.body).toContain("/weather-news/");
    expect(hits).not.toContain("/skipped");
    expect(hits).not.toContain("/held");
    expect(hits).not.toContain("/second");
  }, 30_000);

  it("skipped ids do not dilute the outage check", async () => {
    // 12 hosts that never answer + 3 skipped: an outage (12 of 12 fetches), so the 12 are not
    // charged an attempt; the skipped are reported all the same.
    const dir = mkdtempSync(join(tmpdir(), "verify-"));
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => [i + 1, `http://127.0.0.${i + 2}:${port}/never`]),
      ...[13, 14, 15].map((id) => [id, `http://127.0.0.1:${port}/skipped${id}`]),
    ];
    writeFileSync(
      join(dir, "locs.tsv"),
      rows.map(([id, url]) => `${id}\tg${id}\t9\tmeetings\t${url}`).join("\n"),
    );
    const out = join(dir, "out.json");
    const r = await runNode(
      [
        join(SCRIPTS, "essentials-verify.mjs"),
        ...["--locations", join(dir, "locs.tsv"), "--out", out, "--skip-ids", "13,14,15"],
        ...["--request-timeout", "1", "--location-deadline", "3", "--concurrency", "12"],
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain("treated as an outage");
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: { location_id: number; access: string }[];
    };
    expect(reports.map((x) => [x.location_id, x.access])).toEqual([
      [13, "no_answer"],
      [14, "no_answer"],
      [15, "no_answer"],
    ]);
  }, 30_000);
});

describe("essentials-wave.mjs watchdog", () => {
  /**
   * A stub verify pass over a queue kept in done.json: takes the ids not yet judged (minus
   * --hold-ids, or only --only-ids), in chunks of --concurrency; a chunk holding a STUB_STUCK id
   * reports the chunk in flight and blocks its event loop for good. A pass that ends marks what it
   * checked (and --skip-ids, recorded no_answer) as done.
   */
  const STUB = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const ids = (name) => (opt(name) ?? "").split(",").filter(Boolean).map(Number);
const done = existsSync("done.json") ? JSON.parse(readFileSync("done.json", "utf8")) : [];
const skip = ids("--skip-ids"), hold = ids("--hold-ids"), only = ids("--only-ids");
const stuck = JSON.parse(process.env.STUB_STUCK);
const work = (only.length ? only : JSON.parse(process.env.STUB_IDS)).filter(
  (id) => !done.includes(id) && !skip.includes(id) && !hold.includes(id));
const conc = Number(opt("--concurrency"));
for (let i = 0; i < work.length; i += conc) {
  const chunk = work.slice(i, i + conc);
  if (chunk.some((id) => stuck.includes(id))) {
    process.send({ beat: Date.now(), inflight: chunk });
    setTimeout(() => { for (;;) {} }, 100);
    await new Promise(() => {});
  }
}
writeFileSync("done.json", JSON.stringify([...done, ...work, ...skip]));
process.stdout.write(JSON.stringify({ checked: work.length, skipped: skip.length }) + "\\n");
`;

  /** A stub stale sweep: records its argv, prints its totals. */
  const STALE_STUB = `
import { writeFileSync } from "node:fs";
writeFileSync("stale-args.json", JSON.stringify(process.argv.slice(2)));
process.stdout.write(JSON.stringify({ stale_governments: 2, stale_cells: 14, calls: 1 }) + "\\n");
`;

  async function wave(env: Record<string, string>, stub = STUB) {
    const dir = mkdtempSync(join(tmpdir(), "wave-"));
    writeFileSync(join(dir, "stub.mjs"), stub);
    writeFileSync(join(dir, "stale.mjs"), STALE_STUB);
    Object.assign(process.env, env);
    try {
      const r = await runNode(
        [
          join(SCRIPTS, "essentials-wave.mjs"),
          ...["--verify-script", join(dir, "stub.mjs"), "--round-passes", "0"],
          ...["--stale-script", join(dir, "stale.mjs")],
          ...["--states", "AA,BB", "--stall-secs", "1", "--concurrency", "3"],
        ],
        dir,
      );
      const lines = r.stdout
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      return { ...r, lines };
    } finally {
      for (const k of Object.keys(env)) delete process.env[k];
    }
  }

  it("kills a blocked pass, then probes what was in flight one at a time", async () => {
    const r = await wave({ STUB_IDS: "[1,2,3,4,5,6]", STUB_STUCK: "[2]" });
    expect(r.code, r.stderr).toBe(0);
    const passes = r.lines.filter(
      (l) => l["unit"] === "AA" && String(l["step"]).startsWith("verify"),
    );
    expect(passes.map((l) => [l["step"], l["totals"]])).toEqual([
      ["verify", { error: "stalled", inflight: [1, 2, 3] }], // 2 blocks; 1 and 3 are bystanders
      ["verify", { checked: 3, skipped: 0 }], // rerun without them
      ["verify-probe", { error: "stalled", inflight: [2] }], // alone, 2 is named exactly
      ["verify-probe", { checked: 2, skipped: 1 }], // only 2 recorded no_answer; 1 and 3 checked
      ["verify", { checked: 0, skipped: 0 }],
    ]);
    const done = r.lines.find((l) => l["unit"] === "AA" && l["step"] === "unit done");
    expect(done?.["reasons"]).toMatchObject({ verify: "done" });
    expect(r.lines.at(-1)).toMatchObject({ step: "all units done" });
  }, 60_000);

  it("runs the stale sweep once, before the first unit", async () => {
    const r = await wave({ STUB_IDS: "[1]", STUB_STUCK: "[]" });
    expect(r.code, r.stderr).toBe(0);
    expect(r.lines[0]).toMatchObject({
      unit: "all",
      step: "stale",
      totals: { stale_governments: 2, stale_cells: 14, calls: 1 },
    });
    expect(r.lines.filter((l) => l["step"] === "stale")).toHaveLength(1);
  }, 30_000);

  it("leaves a slow pass alone while it keeps beating", async () => {
    // Waits (asynchronously) 2.5 s, longer than --stall-secs 1, beating every 200 ms.
    const dir = mkdtempSync(join(tmpdir(), "wave-"));
    const retry = pathToFileURL(join(SCRIPTS, "lib/retry.mjs")).href;
    writeFileSync(
      join(dir, "stub.mjs"),
      `import { startHeartbeat } from ${JSON.stringify(retry)};
startHeartbeat(() => ({ inflight: [] }), 200);
await new Promise((r) => setTimeout(r, 2500));
process.stdout.write(JSON.stringify({ checked: 0 }) + "\\n");`,
    );
    writeFileSync(join(dir, "stale.mjs"), STALE_STUB);
    const r = await runNode(
      [
        join(SCRIPTS, "essentials-wave.mjs"),
        ...["--verify-script", join(dir, "stub.mjs"), "--round-passes", "0"],
        ...["--stale-script", join(dir, "stale.mjs")],
        ...["--states", "AA", "--stall-secs", "1"],
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const passes = r.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l["step"] === "verify");
    expect(passes.map((l) => l["totals"])).toEqual([{ checked: 0 }]);
  }, 30_000);

  it("ends the step as stalled when nothing new is in flight, and moves on", async () => {
    // Blocks with 7 in flight whatever it is told: held after the first stall, and the second
    // has nothing new to leave out — the step ends and the next unit runs.
    const r = await wave(
      {},
      `process.send({ beat: Date.now(), inflight: [7] }); setTimeout(() => { for (;;) {} }, 100);`,
    );
    expect(r.code, r.stderr).toBe(0);
    const units = r.lines.filter((l) => l["step"] === "unit done");
    expect(
      units.map((l) => [l["unit"], (l["reasons"] as Record<string, string>)["verify"]]),
    ).toEqual([
      ["AA", "stalled"],
      ["BB", "stalled"],
    ]);
  }, 60_000);
});

describe("meetings-load.mjs dry run: AgendaCenter over http", () => {
  const fixture = readFileSync(
    resolve(__dirname, "fixtures/meetings/agendacenter-ankeny-update-category-list.html"),
    "utf8",
  );
  let site: Server; // http only, like Green River WY: an https request to it fails the handshake
  let moved: Server; // http redirects to https, which fails: Deerfield NH's expired certificate
  let sitePort = 0;
  let movedPort = 0;
  const seen: { url: string; cookie: string | undefined; authorization: string | undefined }[] = [];

  beforeAll(async () => {
    site = createServer((req, res) => {
      seen.push({
        url: req.url ?? "",
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
      });
      if (req.url === "/robots.txt") {
        res.setHeader("set-cookie", "session=1; Path=/");
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end(fixture);
    });
    moved = createServer((req, res) => {
      if (req.url === "/robots.txt") {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.statusCode = 302;
      res.setHeader("location", `https://127.0.0.1:${movedPort}/AgendaCenter`);
      res.end();
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => moved.listen(0, "127.0.0.1", r));
    sitePort = (site.address() as AddressInfo).port;
    movedPort = (moved.address() as AddressInfo).port;
  });

  afterAll(() => {
    for (const s of [site, moved]) {
      s.closeAllConnections();
      s.close();
    }
  });

  it("reads a site whose https gives no answer over http, never into a broken https redirect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetings-"));
    writeFileSync(
      join(dir, "sources.tsv"),
      [
        `1\tagendacenter\thttps://127.0.0.1:${sitePort}`,
        `2\tagendacenter\thttps://127.0.0.1:${movedPort}`,
      ].join("\n"),
    );
    const out = join(dir, "out");
    const r = await runNode(
      [join(SCRIPTS, "meetings-load.mjs"), "--sources", join(dir, "sources.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { totals, summary } = JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as {
      totals: Record<string, number>;
      summary: { id: number; url: string; outcome: string; meetings?: number; reason?: string }[];
    };
    expect(summary).toEqual([
      expect.objectContaining({
        id: 1,
        url: `http://127.0.0.1:${sitePort}/AgendaCenter`,
        outcome: "loaded",
        meetings: 5,
      }),
      expect.objectContaining({
        id: 2,
        url: `http://127.0.0.1:${movedPort}/AgendaCenter`,
        outcome: "fetch_failed",
        reason: "no_answer",
      }),
    ]);
    expect(totals).toMatchObject({ httpFallbacks: 2, responses: 1, noAnswer: 1 });
    // Over http: robots.txt first, then the page, with no cookie (one was set) or credential.
    expect(seen.map((s) => s.url)).toEqual(["/robots.txt", "/AgendaCenter"]);
    for (const s of seen) {
      expect(s.cookie).toBeUndefined();
      expect(s.authorization).toBeUndefined();
    }
  }, 60_000);
});

describe("meetings-load.mjs: a redirect is asked for only by its own robots.txt", () => {
  const seen: string[] = [];
  const servers: Server[] = [];
  /** Redirects /AgendaCenter to `target`; its robots.txt closes /AgendaCenter/closed. */
  const site = async (target: () => string) => {
    const server = createServer((req, res) => {
      const port = (server.address() as AddressInfo).port;
      seen.push(`${port}${req.url}`);
      if (req.url === "/robots.txt") {
        res.setHeader("content-type", "text/plain");
        res.end("User-agent: *\nDisallow: /AgendaCenter/closed\n");
        return;
      }
      res.statusCode = req.url === "/blocked" ? 403 : 302;
      if (res.statusCode === 302) res.setHeader("location", target());
      res.end();
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  };
  afterAll(() => {
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
  });

  it("asks neither another site nor a closed page of its own", async () => {
    const other = await site(() => "/never");
    const away = await site(() => `http://localhost:${other}/AgendaCenter`);
    const closed = await site(() => "/AgendaCenter/closed");
    const walled = await site(() => "/blocked");
    const dir = mkdtempSync(join(tmpdir(), "meetings-"));
    writeFileSync(
      join(dir, "sources.tsv"),
      [away, closed, walled]
        .map((p, i) => `${i + 1}\tagendacenter\thttps://127.0.0.1:${p}`)
        .join("\n"),
    );
    const out = join(dir, "out");
    const r = await runNode(
      [join(SCRIPTS, "meetings-load.mjs"), "--sources", join(dir, "sources.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { summary } = JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as {
      summary: { id: number; reason?: string }[];
    };
    expect(summary.map((s) => [s.id, s.reason])).toEqual([
      [1, "redirected_off_tenant"],
      [2, "robots"],
      [3, "wall_403"], // its own block page: a refusal, not a page elsewhere
    ]);
    expect(seen).toEqual([
      `${away}/robots.txt`,
      `${away}/AgendaCenter`,
      `${closed}/robots.txt`,
      `${closed}/AgendaCenter`,
      `${walled}/robots.txt`,
      `${walled}/AgendaCenter`,
      `${walled}/blocked`,
    ]);
  }, 60_000);
});

describe("meetings-load.mjs --hosts: several hosts at once, one request at a time per host", () => {
  const fixture = readFileSync(
    resolve(__dirname, "fixtures/meetings/agendacenter-ankeny-update-category-list.html"),
    "utf8",
  );
  const sites: Server[] = [];
  const ports: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  /** Per site: requests answered, and the most it was ever asked at once. */
  const perSite: { hits: string[]; busy: number; maxBusy: number; at: number[] }[] = [];

  beforeAll(async () => {
    for (let i = 0; i < 3; i++) {
      const me = { hits: [] as string[], busy: 0, maxBusy: 0, at: [] as number[] };
      perSite.push(me);
      const site = createServer((req, res) => {
        me.hits.push(req.url ?? "");
        me.at.push(Date.now());
        me.busy++;
        me.maxBusy = Math.max(me.maxBusy, me.busy);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        // A slow answer, so overlapping requests would be seen.
        setTimeout(() => {
          me.busy--;
          inFlight--;
          if (req.url === "/robots.txt") {
            res.statusCode = 404;
            res.end();
            return;
          }
          res.setHeader("content-type", "text/html");
          res.end(fixture);
        }, 300);
      });
      await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
      sites.push(site);
      ports.push((site.address() as AddressInfo).port);
    }
  });

  afterAll(() => {
    for (const s of sites) {
      s.closeAllConnections();
      s.close();
    }
  });

  it("refuses a --hosts that is not 1 to 32", async () => {
    for (const bad of ["0", "-2", "1.5", "x", "33"]) {
      const r = await runNode(
        [join(SCRIPTS, "meetings-load.mjs"), "--sources", "none.tsv", "--out", "o", "--hosts", bad],
        tmpdir(),
      );
      expect(r.code, bad).toBe(2);
      expect(r.stderr).toContain("--hosts");
    }
  });

  it("loads every source, sites side by side, each site's requests one at a time and 2 s apart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetings-hosts-"));
    // Two sources a site; listed interleaved so grouping by host is what keeps them apart.
    const lines: string[] = [];
    for (let n = 0; n < 2; n++)
      ports.forEach((p, i) => lines.push(`${1 + i + 3 * n}\tagendacenter\thttps://127.0.0.1:${p}`));
    writeFileSync(join(dir, "sources.tsv"), lines.join("\n"));
    const out = join(dir, "out");
    const r = await runNode(
      [
        join(SCRIPTS, "meetings-load.mjs"),
        "--sources",
        join(dir, "sources.tsv"),
        "--out",
        out,
        "--hosts",
        "3",
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain("sources 6 on 3 hosts, 3 at a time");
    const { totals, summary } = JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as {
      totals: Record<string, number>;
      summary: { id: number; outcome: string; meetings?: number }[];
    };
    expect(summary.map((x) => x.id).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    for (const x of summary) expect(x).toMatchObject({ outcome: "loaded", meetings: 5 });
    expect(totals).toMatchObject({ sources: 6, responses: 6, failures: 0 });
    // Sites were read at the same time, never one site twice at once.
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    for (const site of perSite) {
      expect(site.maxBusy).toBe(1);
      // robots.txt once, then both pages, at least the 2 s floor apart (start to start).
      expect(site.hits).toEqual(["/robots.txt", "/AgendaCenter", "/AgendaCenter"]);
      for (let k = 1; k < site.at.length; k++)
        expect(site.at[k]! - site.at[k - 1]!).toBeGreaterThanOrEqual(1_900);
    }
  }, 60_000);
});

describe("meetings-load.mjs: what a sweep marks, source by source", () => {
  let api: Server;
  let port = 0;
  /** An api from before dry runs: it sweeps whatever it is asked. */
  let old = false;
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  const preload = join(TREE, "fake-civicclerk.mjs");
  const dir = mkdtempSync(join(tmpdir(), "meetings-sweep-"));
  const sweeps = join(dir, "sweeps.jsonl");

  beforeAll(async () => {
    writeFileSync(
      preload,
      `const real = globalThis.fetch;
       const timer = globalThis.setTimeout;
       globalThis.setTimeout = (fn, ms, ...a) => timer(fn, ms <= 2000 ? 0 : ms, ...a);
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         if (process.env.FAKE_OFFLINE) throw new Error("asked " + u.href);
         return u.pathname === "/robots.txt" ? new Response("", { status: 404 }) : Response.json({ value: [] });
       };`,
    );
    writeFileSync(
      join(dir, "sources.tsv"),
      ["1\tcivicclerk\taa", "2\tcivicclerk\tbb", "3\tcivicclerk\tcc"].join("\n"),
    );
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let text = "";
      req.on("data", (d: Buffer) => (text += d.toString()));
      req.on("end", () => {
        const body = JSON.parse(text) as Record<string, unknown>;
        asked.push({ path: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        const id = body.meeting_source_id;
        if (id === 4) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "meeting source 4 is shared by several governments" }));
          return;
        }
        if (id === 5) {
          res.end(
            JSON.stringify({ outcome: "swept", withdrawn: 2, undetailed: 0, heldUndetailed: 39 }),
          );
          return;
        }
        const dry = body.dry_run === true && !old;
        const answer = (req.url ?? "").endsWith("/responses")
          ? {
              outcome: "loaded",
              loadedAt: "2026-12-22T10:00:00.000Z",
              snapshotId: 9,
              nextUrl: null,
              listedIds: ["1"],
            }
          : id === 2
            ? { outcome: "skipped", reason: "suspicious", withdrawn: 0, unseen: 189, listed: 420 }
            : id === 3
              ? { outcome: dry ? "would_sweep" : "swept", withdrawn: 0, unseen: 0, undetailed: 0 }
              : dry
                ? { outcome: "would_sweep", withdrawn: 0, unseen: 4, undetailed: 3 }
                : { outcome: "swept", withdrawn: 4, undetailed: 3 };
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    old = false;
    asked.length = 0;
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const load = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    runNode([join(SCRIPTS, "meetings-load.mjs"), ...args], dir, {
      ADMIN_SECRET: "test",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
      ...env,
    });
  const completes = () => asked.filter((a) => a.path.endsWith("/complete")).map((a) => a.body);

  it("a dry run marks nothing and saves the sweeps; they are applied later without a fetch", async () => {
    const r = await load(["--sources", "sources.tsv", "--sweep-dry-run", sweeps]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("sweep 1 civicclerk aa: would mark 4 (3 with no details row)\n");
    expect(r.stdout).toContain(
      "sweep 2 civicclerk bb: held by the 25% rule, 189 of 609 not listed\n",
    );
    expect(r.stdout).not.toContain("sweep 3");
    expect(r.stdout).toMatch(/"withdrawn":0,"suspicious":1,"wouldWithdraw":4/);
    expect(completes().map((b) => b.dry_run)).toEqual([true, true, true]);
    expect(readFileSync(sweeps, "utf8").trimEnd().split("\n")).toHaveLength(3);

    asked.length = 0;
    const done = await load(["--apply-sweeps", sweeps], { FAKE_OFFLINE: "1" });
    expect(done.code, done.stderr).toBe(0);
    expect(done.stdout).toContain("sweep 1 civicclerk aa: marked 4 (3 with no details row)\n");
    expect(done.stdout).toContain("sweep 2 civicclerk bb: held by the 25% rule");
    expect(asked.every((a) => a.path.endsWith("/complete") && !("dry_run" in a.body))).toBe(true);
    expect(completes()[0]).toMatchObject({ meeting_source_id: 1, snapshot_id: 9 });
  }, 60_000);

  it("applies the rest when one saved sweep is refused, and exits 1", async () => {
    const line = (id: number) =>
      JSON.stringify({ platform: "civicclerk", tenant: "t", body: { meeting_source_id: id } });
    const file = join(dir, "refused.jsonl");
    writeFileSync(file, `${[1, 4, 1].map(line).join("\n")}\n`);
    const r = await load(["--apply-sweeps", file], { FAKE_OFFLINE: "1" });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/source 4 .*shared/);
    expect(completes().map((b) => b.meeting_source_id)).toEqual([1, 4, 1]);
    expect(r.stdout).toMatch(/^done .*"failures":1.*"withdrawn":8/m);
  }, 60_000);

  it("says when only the meetings with no details row are held", async () => {
    const file = join(dir, "part.jsonl");
    writeFileSync(
      file,
      JSON.stringify({ platform: "civicclerk", tenant: "dd", body: { meeting_source_id: 5 } }),
    );
    const r = await load(["--apply-sweeps", file]);
    expect(r.stdout).toContain("sweep 5 civicclerk dd: marked 2 (0 with no details row)\n");
    expect(r.stdout).toContain(
      "sweep 5 civicclerk dd: held by the 25% rule, 39 with no details row\n",
    );
  }, 60_000);

  it("refuses a sweep option without its file, before asking anything", async () => {
    for (const args of [
      ["--sources", "sources.tsv", "--sweep-dry-run"],
      ["--sources", "sources.tsv", "--sweep-dry-run", "--platform", "civicclerk"],
      ["--sources", "sources.tsv", "--apply-sweeps"],
    ]) {
      const r = await load(args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.stderr).toMatch(/needs a FILE/);
    }
    expect(asked).toEqual([]);
  }, 60_000);

  it("stops at once when the api does not know dry runs", async () => {
    old = true;
    const r = await load(["--sources", "sources.tsv", "--sweep-dry-run", join(dir, "x.jsonl")]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/api does not know dry runs/);
    expect(completes()).toHaveLength(1);
  }, 60_000);
});

describe("meetings-load.mjs: held meetings are looked up one by one", () => {
  const dir = mkdtempSync(join(tmpdir(), "meetings-lookup-"));
  const preload = join(TREE, "fake-lookups.mjs");
  let api: Server;
  let port = 0;
  const asked: Record<string, unknown>[] = [];
  /** Per source: what the api holds. */
  const held: Record<number, object> = {};
  /** The api does not take the answers. */
  let refuse = false;
  const needs = { outcome: "needs_lookup", withdrawn: 0, lookupIds: ["50", "51", "52", "53"] };

  beforeAll(async () => {
    // Every portal request is written to asked.txt. A tenant's name says how it answers.
    writeFileSync(
      preload,
      `import { appendFileSync } from "node:fs";
       const real = globalThis.fetch;
       const timer = globalThis.setTimeout;
       globalThis.setTimeout = (fn, ms, ...a) => timer(fn, ms <= 2000 ? 0 : ms, ...a);
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         const id = u.pathname.split("/").pop();
         const legistar = u.hostname === "webapi.legistar.com";
         const tenant =
           legistar && id !== "robots.txt" ? u.pathname.split("/")[2] : u.hostname.split(".")[0];
         appendFileSync(${JSON.stringify(join(dir, "asked.txt"))}, tenant + " " + id + "\\n");
         if (id === "robots.txt")
           return tenant === "norobots"
             ? new Response("User-agent: *\\nDisallow: /v1/Events/", { status: 200 })
             : new Response("", { status: 404 });
         if (id === "Events") return Response.json({ value: [] });
         if (tenant === "slow") await new Promise((r) => timer(r, 700));
         if (tenant.startsWith("shut") || (tenant === "wall" && id === "51")) return new Response("no", { status: 403 });
         if (tenant === "error" && id === "51") return new Response("no", { status: 500 });
         const listed = Number(id) < 10;
         if (listed ? tenant === "badcontrol" : !(tenant === "oneopen" && id === "52"))
           return new Response("", { status: 404 });
         return Response.json({ [legistar ? "EventId" : "id"]: Number(id) });
       };`,
    );
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let text = "";
      req.on("data", (d: Buffer) => (text += d.toString()));
      req.on("end", () => {
        const body = JSON.parse(text) as Record<string, unknown>;
        res.setHeader("content-type", "application/json");
        if ((req.url ?? "").endsWith("/responses")) {
          const loadedAt = "2026-12-22T10:00:00.000Z";
          const listedIds = ["1", "2", "3"];
          res.end(JSON.stringify({ outcome: "loaded", loadedAt, snapshotId: 9, listedIds }));
          return;
        }
        asked.push(body);
        const lookup = body.lookup as { status: number }[] | undefined;
        const gone = lookup?.filter((a) => a.status === 404).length ?? 0;
        if (lookup && refuse) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "the lookup does not cover every held meeting" }));
          return;
        }
        const answer = lookup
          ? {
              ...{ outcome: "swept", withdrawn: gone, undetailed: 0, lookedUp: 4, gone },
              ...{ open: 4 - gone, kept: 2, refused: 0 },
            }
          : body.can_look_up === true
            ? (held[body.meeting_source_id as number] ?? needs)
            : { outcome: "skipped", reason: "suspicious", withdrawn: 0, unseen: 4, listed: 3 };
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    asked.length = 0;
    writeFileSync(join(dir, "asked.txt"), "");
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const load = (args: string[]) =>
    runNode([join(SCRIPTS, "meetings-load.mjs"), ...args], dir, {
      ADMIN_SECRET: "test",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
    });
  let platform = "civicclerk";
  const apply = (tenants: string[], ...more: string[]) => {
    const file = join(dir, "sweeps.jsonl");
    const line = (tenant: string, i: number) =>
      JSON.stringify({
        ...{ platform, tenant },
        body: {
          meeting_source_id: i + 1,
          listed_ids: ["1", "2", "3"],
          snapshot_id: 9,
          loaded_through: day,
        },
      });
    if (!more.includes("--resume")) rmSync(`${file}.done`, { force: true });
    writeFileSync(file, tenants.map(line).join("\n"));
    return load(["--apply-sweeps", file, ...more]);
  };
  let day = "2026-12-22";
  const portal = () => readFileSync(join(dir, "asked.txt"), "utf8").split("\n").filter(Boolean);
  const totalsOf = (stdout: string) =>
    JSON.parse(/^done (.*)$/m.exec(stdout)![1]!) as Record<string, unknown>;

  it("applies a saved sweep: asks for each, controls among them, and posts the answers", async () => {
    const r = await apply(["allgone", "oneopen"]);
    expect(r.code, r.stderr).toBe(0);
    expect(portal().slice(0, 8)).toEqual(
      ["robots.txt", "1", "50", "51", "2", "52", "53", "3"].map((x) => `allgone ${x}`),
    );
    expect(asked).toHaveLength(4);
    const lookup = asked[1]!.lookup as Record<string, unknown>[];
    expect(lookup).toHaveLength(7);
    expect(lookup[1]).toMatchObject({
      id: "50",
      url: "https://allgone.api.civicclerk.com/v1/Events/50",
      status: 404,
      body: "",
    });
    expect(lookup[0]).toMatchObject({ id: "1", status: 200, body: '{"id":1}' });
    expect(r.stdout).toContain(
      "sweep 1 civicclerk allgone: looked up 4: 4 gone, 0 still open; " +
        "2 past ones with an agenda or minutes kept\n",
    );
    expect(r.stdout).toContain("sweep 2 civicclerk oneopen: looked up 4: 3 gone, 1 still open");
    expect(totalsOf(r.stdout)).toMatchObject({
      ...{ lookedUp: 8, gone: 7, open: 1, kept: 4, withdrawn: 7, suspicious: 0, left: 0 },
    });
  }, 60_000);

  it("asks Legistar at its shared host, one robots file for all its clients", async () => {
    platform = "legistar";
    const r = await apply(["allgone", "oneopen"]);
    platform = "civicclerk";
    expect(r.code, r.stderr).toBe(0);
    const ids = ["1", "50", "51", "2", "52", "53", "3"];
    expect(portal()).toEqual([
      "webapi robots.txt",
      ...ids.map((x) => `allgone ${x}`),
      ...ids.map((x) => `oneopen ${x}`),
    ]);
    const lookup = asked[1]!.lookup as Record<string, unknown>[];
    expect(lookup[1]).toMatchObject({
      url: "https://webapi.legistar.com/v1/allgone/events/50",
      status: 404,
    });
    expect(totalsOf(r.stdout)).toMatchObject({ lookedUp: 8, gone: 7, open: 1, suspicious: 0 });
  }, 60_000);

  it("stops at a wall, an error, a robots rule or a control that does not open, and goes on", async () => {
    const r = await apply(["wall", "error", "norobots", "badcontrol", "allgone"]);
    expect(r.code, r.stderr).toBe(0);
    const why = ["wall_403", "http_500", "robots", "a listed meeting did not open (http_404)"];
    for (const [i, w] of why.entries())
      expect(r.stdout).toMatch(
        new RegExp(
          `sweep ${i + 1} .*: lookup of 4 meetings stopped: ${w.replace(/[()]/g, "\\$&")}`,
        ),
      );
    // Never asked again, and nothing after it on that portal.
    expect(portal().filter((l) => l.startsWith("wall"))).toEqual(
      ["robots.txt", "1", "50", "51"].map((x) => `wall ${x}`),
    );
    expect(portal().filter((l) => l.startsWith("norobots"))).toEqual(["norobots robots.txt"]);
    expect(portal().filter((l) => l.startsWith("badcontrol"))).toHaveLength(2);
    // Each is then posted plain, so the api holds it as before.
    expect(
      asked.filter((b) => !b.can_look_up && !b.lookup).map((b) => b.meeting_source_id),
    ).toEqual([1, 2, 3, 4]);
    expect(totalsOf(r.stdout)).toMatchObject({ suspicious: 4, gone: 4, failures: 0 });
  }, 60_000);

  it("settles no lookup when the platform refuses us: every source stays due", async () => {
    const r = await apply(["shuta", "shutb", "shutc", "allgone"]);
    expect(r.code, r.stderr).toBe(1);
    expect(new Set(portal().map((l) => l.split(" ")[0]))).toEqual(
      new Set(["shuta", "shutb", "shutc"]),
    );
    // Only the questions were posted, then one record for the platform: nothing held, nothing marked.
    expect(asked.filter((b) => b.meeting_source_id).every((b) => b.can_look_up === true)).toBe(
      true,
    );
    expect(asked.at(-1)).toMatchObject({ platform: "civicclerk", script: "meetings-load.mjs" });
    expect(r.stdout).toContain("4 sweeps not applied, out of time or refused: run it again");
    expect(totalsOf(r.stdout)).toMatchObject({ left: 4, suspicious: 0, refusedBy: ["civicclerk"] });
  }, 60_000);

  it("asks for nothing when the api holds too many or the source was asked again since", async () => {
    held[1] = {
      ...{ outcome: "skipped", reason: "suspicious", withdrawn: 0, unseen: 301, listed: 9 },
      overLookupCap: 301,
    };
    held[2] = { outcome: "skipped", reason: "newer_load", withdrawn: 0 };
    const r = await apply(["allgone", "allgone"]);
    delete held[1];
    delete held[2];
    expect(r.stdout).toContain("held by the 25% rule, 301 of 310 not listed\n");
    expect(r.stdout).toContain("301 are too many to look up\n");
    expect(r.stdout).toContain("not applied: the source was asked again since\n");
    expect(portal()).toEqual([]);
    expect(asked).toHaveLength(2);
  }, 60_000);

  it("posts the sweep plain when the api does not take the answers", async () => {
    refuse = true;
    const r = await apply(["allgone"]);
    refuse = false;
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/the api did not take the lookup: .*cover every held/);
    expect(asked).toHaveLength(3);
    expect(totalsOf(r.stdout)).toMatchObject({ suspicious: 1, gone: 0, failures: 0 });
  }, 60_000);

  it("resumes: neither a settled source nor one behind a wall is asked again", async () => {
    await apply(["wall", "allgone"]);
    writeFileSync(join(dir, "asked.txt"), "");
    asked.length = 0;
    const r = await apply(["wall", "allgone", "oneopen"], "--resume");
    expect(r.code, r.stderr).toBe(0);
    expect(new Set(portal().map((l) => l.split(" ")[0]))).toEqual(new Set(["oneopen"]));
    expect(asked.every((b) => b.meeting_source_id === 3)).toBe(true);
    expect(r.stdout).toContain("skipped 2 sweeps");
    // The next week's sweep of an unchanged listing has the same snapshot, and is not skipped.
    day = "2026-12-29";
    asked.length = 0;
    await apply(["allgone"], "--resume");
    day = "2026-12-22";
    expect(asked).toHaveLength(2);
  }, 60_000);

  it("posts nothing when time runs out, and says to run it again", async () => {
    const r = await apply(["slow", "allgone"], "--max-minutes", "0.02");
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("out of time to look up 4 meetings: nothing marked, run it again");
    expect(r.stdout).toContain("2 sweeps not applied, out of time: run it again\n");
    expect(asked).toEqual([expect.objectContaining({ meeting_source_id: 1, can_look_up: true })]);
    expect(totalsOf(r.stdout)).toMatchObject({ left: 2, gone: 0, withdrawn: 0 });
  }, 60_000);

  it("does the same in a live load; a source out of time is left, not read whole", async () => {
    writeFileSync(join(dir, "s.tsv"), "1\tcivicclerk\tallgone\n2\tcivicclerk\tslow");
    const r = await load(["--sources", "s.tsv"]);
    expect(r.code, r.stderr).toBe(0);
    expect(totalsOf(r.stdout)).toMatchObject({ complete: 2, gone: 8, left: 0 });
    asked.length = 0;
    writeFileSync(join(dir, "s.tsv"), "2\tcivicclerk\tslow");
    const cut = await load(["--sources", "s.tsv", "--max-minutes", "0.02"]);
    expect(totalsOf(cut.stdout)).toMatchObject({ complete: 0, gone: 0, left: 1 });
    expect(asked).toHaveLength(1);
    // A dry run says it is held, and looks nothing up.
    writeFileSync(join(dir, "asked.txt"), "");
    await load(["--sources", "s.tsv", "--sweep-dry-run", join(dir, "dry.jsonl")]);
    expect(portal()).toEqual(["slow robots.txt", "slow Events"]);
  }, 60_000);
});

describe("essentials-crawl.mjs dry run: challenge pages behind a 5xx or 3xx", () => {
  let site: Server;
  let port = 0;
  // Bodies as served in Nov 2026 (trimmed): each was crawled as `partial` before the fix.
  const walls: Record<string, [number, string]> = {
    "/sucuri/": [
      307,
      `<html><title>You are being redirected...</title><noscript>Javascript is required.</noscript><script>var s={},sucuri_cloudproxy_js='';</script></html>`,
    ],
    "/wordfence/": [
      503,
      `<!DOCTYPE html><html><head><title>Your access to this site has been limited by the site owner</title></head><body>Wordfence</body></html>`,
    ],
    "/humans/": [
      409,
      `<script>document.cookie = "humans_21909=1"; document.location.reload(true)</script>`,
    ],
    // A real outage page is not a wall: it stays partial so a later crawl can retry it.
    "/down/": [503, `<html><title>Maintenance</title><body>Back soon</body></html>`],
  };

  beforeAll(async () => {
    site = createServer((req, res) => {
      const page = walls[req.url ?? ""];
      res.statusCode = page ? page[0] : 404;
      res.setHeader("content-type", "text/html");
      res.end(page ? page[1] : "not found");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    port = (site.address() as AddressInfo).port;
  });

  afterAll(() => {
    site.closeAllConnections();
    site.close();
  });

  it("records Sucuri, Wordfence and cookie-reload walls as blocked_waf, an outage as partial", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crawl-"));
    const base = `http://127.0.0.1:${port}`;
    const paths = Object.keys(walls);
    writeFileSync(
      join(dir, "sites.tsv"),
      paths.map((p, i) => `g${i}\t${i + 1}\t${base}${p}\n`).join(""),
    );
    const out = join(dir, "crawl.json");
    const r = await runNode(
      [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: { government_id: string; site_access: string }[];
    };
    const access = Object.fromEntries(reports.map((x) => [x.government_id, x.site_access]));
    expect(access).toEqual({
      g0: "blocked_waf",
      g1: "blocked_waf",
      g2: "blocked_waf",
      g3: "partial",
    });
  }, 60_000);
});

describe("essentials-crawl.mjs dry run: false walls (tasks/odw-wall-vendors)", () => {
  // One server per site: each case needs its own robots.txt. Bodies as served in Nov 2026
  // (trimmed); the first five were all recorded blocked_waf before the fix.
  const pad = "<p>County news, agendas, departments and services.</p>".repeat(300); // a real home
  const home = (extra: string) =>
    `<!DOCTYPE html><html><head><title>County - Home</title>${extra}</head><body>${pad}</body></html>`;
  type Page = [number, string, string];
  const sites: Record<string, Record<string, Page>> = {
    revize: {
      "/": [200, "text/html", home(`<script>RZ.webspace_config.form_captcha = "yes";</script>`)],
    },
    recaptcha: {
      "/": [
        200,
        "text/html",
        home(`<script src="https://www.google.com/recaptcha/api.js"></script>`),
      ],
    },
    "robots-names-captcha": {
      "/robots.txt": [
        200,
        "text/plain",
        "User-agent: *\nDisallow: /DesktopModules/ImageChallenge.captcha.aspx\n",
      ],
      "/": [200, "text/html", home("")],
    },
    "robots-is-the-home-page": {
      "/robots.txt": [
        200,
        "text/html",
        home(`<script>RZ.webspace_config.form_captcha = "yes";</script>`),
      ],
      "/": [200, "text/html", home("")],
    },
    // RFC 9309: a 4xx robots.txt is "unavailable", the site may be crawled (S3's 403 for a missing key).
    "robots-s3-403": {
      "/robots.txt": [
        403,
        "application/xml",
        '<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>',
      ],
      "/": [200, "text/html", home("")],
    },
    // Real walls stay walls.
    "robots-cloudflare": {
      "/robots.txt": [
        403,
        "text/html",
        "<html><head><title>Attention Required! | Cloudflare</title></head></html>",
      ],
      "/": [200, "text/html", home("")],
    },
    siteground: {
      "/": [
        202,
        "text/html",
        `<html><head><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2F"></head></html>`,
      ],
    },
    "small-captcha": {
      "/": [
        200,
        "text/html",
        `<html><title>Security check</title><div class="g-recaptcha"></div></html>`,
      ],
    },
    ddosnull: {
      "/": [
        200,
        "text/html",
        `<html><head><link rel="stylesheet" href="https://app.ddosnull.com/static/analyzer/altcha.css"><title>Verifying Your Browser</title></head></html>`,
      ],
    },
    "home-403": { "/": [403, "text/html", "<html><title>Forbidden</title></html>"] },
  };
  const servers: Server[] = [];
  const ports: Record<string, number> = {};

  beforeAll(async () => {
    for (const [name, pages] of Object.entries(sites)) {
      const server = createServer((req, res) => {
        const page = pages[req.url ?? ""];
        res.statusCode = page ? page[0] : 404;
        res.setHeader("content-type", page ? page[1] : "text/plain");
        res.end(page ? page[2] : "not found");
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      servers.push(server);
      ports[name] = (server.address() as AddressInfo).port;
    }
  });

  afterAll(() => {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  });

  it("reads homes that only mention a captcha; keeps real challenge pages blocked_waf", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crawl-"));
    const names = Object.keys(sites);
    writeFileSync(
      join(dir, "sites.tsv"),
      names.map((n, i) => `${n}\t${i + 1}\thttp://127.0.0.1:${ports[n]}/\n`).join(""),
    );
    const out = join(dir, "crawl.json");
    const r = await runNode(
      [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: { government_id: string; site_access: string }[];
    };
    const access = Object.fromEntries(reports.map((x) => [x.government_id, x.site_access]));
    expect(access).toEqual({
      revize: "ok",
      recaptcha: "ok",
      "robots-names-captcha": "ok",
      "robots-is-the-home-page": "ok",
      "robots-s3-403": "ok",
      "robots-cloudflare": "blocked_waf",
      siteground: "blocked_waf",
      "small-captcha": "blocked_waf",
      ddosnull: "blocked_waf",
      "home-403": "blocked_waf",
    });
  }, 90_000);
});

describe("essentials-crawl.mjs dry run: frames and a CDATA sitemap", () => {
  let site: Server;
  let port = 0;
  const seen: string[] = [];
  const pages: Record<string, [string, string]> = {
    "/robots.txt": ["text/plain", "User-agent: *\nDisallow: /private/\nSitemap: /gone.xml\n"],
    "/": [
      "text/html",
      `<frameset cols="20%,*"><frame src="/nav.html"><frame src="/main.html"></frameset>`,
    ],
    "/nav.html": [
      "text/html",
      `<a href="/government.html">Government</a><a href="/private/x">Private</a>`,
    ],
    "/main.html": ["text/html", "<p>Welcome</p>"],
    "/government.html": ["text/html", `<a href="/agendas.html">Agendas &amp; Minutes</a>`],
    // All in One SEO: an index whose locs are CDATA, pages second.
    "/sitemap.xml": [
      "application/xml",
      `<sitemapindex><sitemap><loc><![CDATA[http://127.0.0.1:PORT/post-sitemap.xml]]></loc></sitemap><sitemap><loc><![CDATA[http://127.0.0.1:PORT/page-sitemap.xml]]></loc></sitemap></sitemapindex>`,
    ],
    "/page-sitemap.xml": [
      "application/xml",
      `<urlset><url><loc><![CDATA[http://127.0.0.1:PORT/budget/]]></loc></url></urlset>`,
    ],
    "/post-sitemap.xml": [
      "application/xml",
      `<urlset><url><loc><![CDATA[http://127.0.0.1:PORT/news/1]]></loc></url></urlset>`,
    ],
  };

  beforeAll(async () => {
    site = createServer((req, res) => {
      const url = req.url ?? "";
      seen.push(url);
      const page = pages[url];
      if (!page) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", page[0]);
      res.end(page[1].replaceAll("PORT", String(port)));
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    port = (site.address() as AddressInfo).port;
  });

  afterAll(() => {
    site.closeAllConnections();
    site.close();
  });

  it("reads a frameset's frames, finds hubs in them, and reads the usual sitemap behind a gone one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crawl-"));
    writeFileSync(join(dir, "sites.tsv"), `g1\t7\thttp://127.0.0.1:${port}/\n`);
    const out = join(dir, "crawl.json");
    const r = await runNode(
      [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: { site_access: string; pages: { url: string }[]; sitemap_urls: string[] | null }[];
    };
    const base = `http://127.0.0.1:${port}`;
    expect(reports[0]!.site_access).toBe("ok");
    expect(reports[0]!.pages.map((p) => p.url)).toEqual([
      `${base}/`,
      `${base}/nav.html`,
      `${base}/main.html`,
      `${base}/government.html`,
    ]);
    // The page sitemap is read before the post sitemap; both fit in the fetch budget.
    expect(reports[0]!.sitemap_urls).toEqual([`${base}/budget/`, `${base}/news/1`]);
    expect(seen).not.toContain("/private/x");
    expect(seen.indexOf("/page-sitemap.xml")).toBeLessThan(seen.indexOf("/post-sitemap.xml"));
  }, 60_000);
});

describe("budget probes and homepage echoes (tasks/odw-build-budget-probes)", () => {
  let site: Server;
  let port = 0;
  const seen: string[] = [];
  const HOME_PAGE = `<html><head><title>Marlboro</title><script>RZ.a=1</script></head><body>
    <a href="/agendas">Agendas &amp; Minutes</a><h1>Welcome to Marlboro</h1>
    <p>Lunch specials and budget options downtown.</p></body></html>`;
  const pages: Record<string, [string, string]> = {
    "/robots.txt": ["text/plain", "User-agent: *\nDisallow: /finance\n"],
    "/": ["text/html", HOME_PAGE],
    // Oswego NY: the homepage again, other editor scripts.
    "/budget": ["text/html", HOME_PAGE.replace("RZ.a=1", "RZ.b=2")],
    "/transparency": [
      "text/html",
      "<title>Government Transparency</title><h1>Government Transparency</h1><p>Budgets</p>",
    ],
    "/agendas": ["text/html", "<title>Agendas</title><h1>Agendas and Minutes</h1>"],
  };

  /** Two more sites on other loopback hosts: one walls a hub, one links its budget. */
  const walledSeen: string[] = [];
  const linkedSeen: string[] = [];
  const walled: Record<string, [string, string]> = {
    "/robots.txt": ["text/plain", "User-agent: *\n"],
    "/": ["text/html", `<a href="/government">Government</a><h1>Walled</h1>`],
  };
  const linked: Record<string, [string, string]> = {
    "/robots.txt": ["text/plain", "User-agent: *\n"],
    "/": ["text/html", `<a href="/annual-budget">Annual Budget</a><h1>Linked</h1>`],
  };

  beforeAll(async () => {
    site = createServer((req, res) => {
      const url = req.url ?? "";
      const host = (req.headers.host ?? "").split(":")[0];
      if (host === "127.0.0.2" && url === "/government") {
        walledSeen.push(url);
        res.statusCode = 429; // the wall comes down on the hub
        res.end("slow down");
        return;
      }
      const map = host === "127.0.0.2" ? walled : host === "127.0.0.3" ? linked : pages;
      (host === "127.0.0.2" ? walledSeen : host === "127.0.0.3" ? linkedSeen : seen).push(url);
      const page = map[url];
      if (!page) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", page[0]);
      res.end(page[1]);
    });
    await new Promise<void>((r) => site.listen(0, "0.0.0.0", r)); // 127.0.0.x: three sites
    port = (site.address() as AddressInfo).port;
  });

  afterAll(() => {
    site.closeAllConnections();
    site.close();
  });

  it("crawl probes /budget, /finance, /transparency when nothing names the budget, within robots.txt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crawl-"));
    const base = `http://127.0.0.1:${port}`;
    writeFileSync(join(dir, "sites.tsv"), `g1\t7\t${base}/\n`);
    const out = join(dir, "crawl.json");
    const r = await runNode(
      [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: {
        site_access: string;
        pages: { url: string; final_url: string; status: number; body: string }[];
        sitemap_urls: string[] | null;
      }[];
    };
    const report = reports[0]!;
    expect(report.site_access).toBe("ok");
    expect(report.pages.map((p) => p.url)).toEqual([
      `${base}/`,
      `${base}/budget`,
      `${base}/transparency`,
    ]);
    expect(seen).not.toContain("/finance"); // robots.txt says no
    // The api's detector: the echo is skipped, the transparency page is the budget's guess.
    const best = detectCrawl(
      `${base}/`,
      report.pages.map((p) => ({ ...p, finalUrl: p.final_url })),
      report.sitemap_urls,
    );
    expect(best.budget_finance).toMatchObject({ url: `${base}/transparency`, method: "url_path" });
  }, 60_000);

  it("crawl asks nothing more after a wall, and does not probe when a link names the budget", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crawl-"));
    writeFileSync(
      join(dir, "sites.tsv"),
      `g2\t8\thttp://127.0.0.2:${port}/\ng3\t9\thttp://127.0.0.3:${port}/\n`,
    );
    const out = join(dir, "crawl.json");
    const r = await runNode(
      [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(walledSeen).toEqual(["/robots.txt", "/", "/government"]);
    expect(linkedSeen).not.toContain("/budget");
    expect(linkedSeen).not.toContain("/finance");
    expect(linkedSeen).not.toContain("/transparency");
  }, 60_000);

  it("verify reports whether an own-site page only served the homepage", async () => {
    const dir = mkdtempSync(join(tmpdir(), "verify-"));
    const base = `http://127.0.0.1:${port}`;
    writeFileSync(
      join(dir, "locs.tsv"),
      [
        `1\tg1\t7\tbudget_finance\t${base}/budget\t${base}/`,
        `2\tg1\t7\tmeetings\t${base}/agendas\t${base}/`,
        `3\tg1\t7\tmeetings\t${base}/agendas?x=1`, // no website: nothing compared
      ].join("\n"),
    );
    const out = join(dir, "out.json");
    const r = await runNode(
      [join(SCRIPTS, "essentials-verify.mjs"), "--locations", join(dir, "locs.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: { location_id: number; home_echo?: boolean }[];
    };
    const echo = Object.fromEntries(reports.map((x) => [x.location_id, x.home_echo]));
    expect(echo).toEqual({ 1: true, 2: false, 3: undefined });
  }, 60_000);
});

/** Whether this machine has the headless browser the verify script renders with. */
function hasBrowser(): boolean {
  try {
    const { chromium } = createRequire(__filename)("playwright") as {
      chromium: { executablePath: () => string };
    };
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

describe("verify renders a budget page before a guard rejects it (tasks/odw-budget-rendered-check)", () => {
  let site: Server;
  let port = 0;
  const seen: string[] = [];
  const times: [string, number][] = [];
  const office = (content: string) =>
    `<html><head><title>Treasurer | City of Rome</title></head><body><h1>Treasurer</h1>
    <p>${"The treasurer collects taxes and manages the city's budget and purchasing. ".repeat(4)}</p>
    <div id="books"></div>${content}</body></html>`;
  // Rome NY: the budget table is filled in by script. The second page's data call is disallowed.
  const pages: Record<string, [string, string]> = {
    "/robots.txt": ["text/plain", "User-agent: *\nDisallow: /api/\nDisallow: /private/\n"],
    // A disallowed script: never fetched, so the link it would add never appears.
    "/clerk": ["text/html", office(`<script src="/private/books.js"></script>`)],
    "/private/books.js": [
      "text/javascript",
      `document.getElementById("books").innerHTML = '<a href="/files/budget-private.pdf">Budget 2026</a>';`,
    ],
    "/treasurer": [
      "text/html",
      office(`<script>document.getElementById("books").innerHTML =
        '<a href="/files/FINAL-BUDGET-BOOK-2026.pdf">Budget 2026</a>';</script>`),
    ],
    "/auditor": [
      "text/html",
      office(`<script>fetch("/api/books").then(r => r.text()).then(t => {
        document.getElementById("books").innerHTML = t; });</script>`),
    ],
    "/api/books": ["text/html", `<a href="/files/budget-2026.pdf">Budget 2026</a>`],
    // A script on another origin whose robots.txt gives no answer (nothing listens on port 1):
    // not fetched, and the view goes on. The page's own site silent is tested below.
    "/vendor": [
      "text/html",
      office(`<script src="http://127.0.0.1:1/table.js"></script><script>
        document.getElementById("books").innerHTML = '<a href="/files/budget-own.pdf">Budget 2026</a>';</script>`),
    ],
    // A script that navigates the page away (a challenge's reload): the view ends on the page.
    "/moving": ["text/html", office(`<script>location.href = "/elsewhere";</script>`)],
    "/elsewhere": ["text/html", `<title>Elsewhere</title><a href="/files/budget.pdf">Budget</a>`],
    "/budget": [
      "text/html",
      `<title>Budget</title><h1>Budget</h1><p>${"Adopted budget. ".repeat(10)}</p>`,
    ],
  };

  beforeAll(async () => {
    site = createServer((req, res) => {
      const url = req.url ?? "";
      seen.push(url);
      times.push([url, Date.now()]);
      const page = pages[url];
      if (!page) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", page[0]);
      res.end(page[1]);
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    port = (site.address() as AddressInfo).port;
  });

  afterAll(() => {
    site.closeAllConnections();
    site.close();
  });

  const run = async (extra: string[] = [], env: NodeJS.ProcessEnv = {}) => {
    const dir = mkdtempSync(join(tmpdir(), "verify-render-"));
    const base = `http://127.0.0.1:${port}`;
    writeFileSync(
      join(dir, "locs.tsv"),
      [
        `1\tg1\t7\tbudget_finance\t${base}/treasurer`,
        `2\tg1\t7\tbudget_finance\t${base}/auditor`,
        `3\tg1\t7\tbudget_finance\t${base}/budget`,
        `4\tg1\t7\tbudget_finance\t${base}/clerk`,
        `5\tg1\t7\tbudget_finance\t${base}/vendor`,
        `6\tg1\t7\tbudget_finance\t${base}/moving`,
      ].join("\n"),
    );
    const out = join(dir, "out.json");
    const r = await runNode(
      [
        join(SCRIPTS, "essentials-verify.mjs"),
        "--locations",
        join(dir, "locs.tsv"),
        "--out",
        out,
        ...extra,
      ],
      dir,
      env,
    );
    const reports =
      r.code === 0 || existsSync(out)
        ? (
            JSON.parse(readFileSync(out, "utf8")) as {
              reports: { location_id: number; access: string; rendered_body?: string }[];
            }
          ).reports
        : [];
    return { ...r, byId: Object.fromEntries(reports.map((x) => [x.location_id, x])) };
  };

  it.runIf(hasBrowser())(
    "renders only the would-be rejects, honours robots.txt in the browser, and the render confirms",
    async () => {
      seen.length = 0;
      times.length = 0;
      const r = await run();
      expect(r.code, r.stderr).toBe(0);
      // A page the guard does not touch is never rendered.
      expect(r.byId[3]?.rendered_body).toBeUndefined();
      const rome = r.byId[1]?.rendered_body ?? "";
      expect(rome).toContain("FINAL-BUDGET-BOOK-2026.pdf");
      expect(rome).not.toContain("<script"); // scripts stripped from the copy
      // The disallowed data call was never made, so that page has no budget link rendered.
      expect(seen).not.toContain("/api/books");
      expect(r.byId[2]?.rendered_body ?? "").not.toContain("budget-2026.pdf");
      // Nothing beyond the pages, their robots.txt and what the scripts asked for.
      expect(seen.filter((u) => u.startsWith("/files/"))).toEqual([]);
      expect(seen).not.toContain("/private/books.js");
      // Another origin's silent robots.txt: that script is skipped, the page still renders.
      expect(r.byId[5]?.rendered_body ?? "").toContain("budget-own.pdf");
      // No navigation after the page itself.
      expect(seen).not.toContain("/elsewhere");
      expect(r.byId[6]?.access).toBe("ok");
      expect(r.byId[6]?.rendered_body).toBeUndefined(); // judged on its HTML
      expect(r.byId[4]?.rendered_body ?? "").not.toContain("budget-private.pdf");
      // One render per host at a time, each after the host's delay: every render's page request
      // comes at least 2 s after the previous request to the host.
      const pageAsks = times.filter(([u]) =>
        ["/treasurer", "/auditor", "/clerk", "/vendor", "/moving"].includes(u),
      );
      expect(pageAsks.length).toBe(10); // fetched once, rendered once
      for (let i = 1; i < pageAsks.length; i++)
        expect(pageAsks[i]![1] - pageAsks[i - 1]![1], pageAsks[i]![0]).toBeGreaterThanOrEqual(
          1_900,
        );
      // The api would confirm Rome and still reject the auditor page.
      const judge = (id: number, url: string) =>
        checkPage({
          category: "budget_finance",
          url,
          access: "ok",
          status: 200,
          contentType: "text/html",
          body: pages[new URL(url).pathname]![1],
          renderedBody: r.byId[id]?.rendered_body,
        }).verdict;
      expect(judge(1, `http://127.0.0.1:${port}/treasurer`)).toBe("confirmed");
      expect(judge(2, `http://127.0.0.1:${port}/auditor`)).toBe("rejected");
    },
    240_000,
  );

  it.runIf(hasBrowser())(
    "reads robots.txt before a redirect's next address too",
    async () => {
      // Every way a page asks (script, data call, frame) redirects to `other`; it gets no worker.
      const asked: string[] = [];
      let elsewhere = "";
      const other = createServer((req, res) => {
        asked.push(req.url ?? "");
        res.setHeader("access-control-allow-origin", "*");
        res.setHeader("content-type", req.url === "/moved" ? "text/html" : "text/javascript");
        res.end(req.url === "/moved" ? office("moved here") : `document.title += " [far script]"`);
      });
      const first = createServer((req, res) => {
        const url = req.url ?? "";
        if (url.startsWith("/go/")) {
          res.writeHead(302, { location: `${elsewhere}/${url.slice(4)}` });
          return void res.end();
        }
        res.setHeader("content-type", "text/html");
        res.end(
          office(`<script src="/go/script"></script><iframe src="/go/frame"></iframe><script>
          fetch("/go/data").catch(() => {});
            for (const w of ["Worker", "SharedWorker"]) if (self[w]) new self[w]("/go/" + w);</script>
            <script type="speculationrules">{"prefetch":[{"source":"list","eagerness":"immediate",
              "urls":["/go/ahead"]}],"prerender":[{"source":"list","eagerness":"immediate",
              "urls":["/go/ahead2"]}]}</script>`),
        );
      });
      for (const s of [other, first]) await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
      const portOf = (s: Server) => (s.address() as AddressInfo).port;
      elsewhere = `http://localhost:${portOf(other)}`;
      const lib = pathToFileURL(join(SCRIPTS, "lib/render.mjs")).href;
      /** The rendered copy (or the error), with `other`'s robots.txt as given. */
      const view = async (path: string, robots: object) => {
        asked.length = 0;
        const r = await runNode(
          [
            "--input-type=module",
            "-e",
            `import { renderer } from ${JSON.stringify(lib)};
           const open = { rules: [], delayMs: 2000 };
           const { render, shutdown } = renderer({ robotsFor: async (origin) =>
             origin === ${JSON.stringify(elsewhere)} ? { ...open, ...${JSON.stringify(robots)} } : open });
           const out = await render("http://127.0.0.1:${portOf(first)}${path}",
             { delayMs: 0, timeoutMs: 30000 }).catch((e) => "failed: " + e.message);
           await shutdown();
           console.log(JSON.stringify(out));`,
          ],
          TREE,
        );
        expect(r.code, r.stderr).toBe(0);
        return JSON.parse(r.stdout) as string | null;
      };
      const closed = { rules: [{ allow: false, path: "/" }] };
      try {
        expect(await view("/page", {})).toContain("[far script]");
        expect([...asked].sort()).toEqual(["/data", "/frame", "/script"]);
        expect(await view("/page", closed)).toContain("Treasurer");
        expect(asked).toEqual([]);
        expect(await view("/page", { unreachable: true })).toContain("Treasurer");
        expect(asked).toEqual([]);
        // The page itself moves: read where robots.txt allows it, no copy where not.
        expect(await view("/go/moved", {})).toContain("moved here");
        expect(await view("/go/moved", closed)).toBeNull();
        // Its new site's robots.txt silent: nothing is known, which is no verdict on the page.
        expect(await view("/go/moved", { unreachable: true })).toMatch(/^failed: a robots.txt/);
        expect(asked).toEqual([]);
      } finally {
        for (const s of [other, first]) {
          s.closeAllConnections();
          s.close();
        }
      }
    },
    120_000,
  );

  it("never asks analytics or tag hosts", async () => {
    const hosts = [
      "www.google-analytics.com",
      "www.googletagmanager.com",
      "stats.wp.com",
      "c0.wp.com",
      "romeny.gov",
      "ajax.googleapis.com",
      "notgoogle-analytics.com",
    ];
    const lib = pathToFileURL(join(SCRIPTS, "lib/render.mjs")).href;
    const r = await runNode(
      [
        "--input-type=module",
        "-e",
        `import { TRACKER_HOST_RE as re } from ${JSON.stringify(lib)};
         console.log(JSON.stringify(${JSON.stringify(hosts)}.map((h) => re.test(h))));`,
      ],
      TREE,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([true, true, true, false, false, false, false]);
  });

  it("holds a would-be reject in a dry run when no browser can start, and exits 1", async () => {
    const r = await run([], { NODE_PATH: join(tmpdir(), "no-such-node-path") });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/held 5 that needed a browser/);
    // Only the page the guards leave alone is reported; the others stay pending.
    expect(Object.keys(r.byId)).toEqual(["3"]);
  }, 60_000);

  it("stops a posting pass before fetching anything when no browser can start", async () => {
    seen.length = 0;
    const dir = mkdtempSync(join(tmpdir(), "verify-post-"));
    const r = await runNode(
      [join(SCRIPTS, "essentials-verify.mjs"), "--api", "http://127.0.0.1:9", "--limit", "5"],
      dir,
      { NODE_PATH: join(tmpdir(), "no-such-node-path"), ADMIN_SECRET: "x" },
    );
    expect(r.code).toBe(1);
    expect(r.stdout).toBe(""); // no totals line: the wave ends the step on the exit code
    expect(r.stderr).toMatch(/playwright is not installed.*--no-render/);
    expect(seen).toEqual([]);
  }, 60_000);

  it("judges on the HTML alone with --no-render", async () => {
    const r = await run(["--no-render"], { NODE_PATH: join(tmpdir(), "no-such-node-path") });
    expect(r.code, r.stderr).toBe(0);
    expect(Object.keys(r.byId).sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(r.byId[1]?.rendered_body).toBeUndefined();
  }, 60_000);
});

describe("check-fetch.mjs: hand-check fetches obey robots.txt first", () => {
  let site: Server;
  let port = 0;
  const seen: { url: string; cookie: string | undefined }[] = [];

  beforeAll(async () => {
    site = createServer((req, res) => {
      seen.push({ url: req.url ?? "", cookie: req.headers.cookie });
      if (req.url === "/robots.txt") {
        res.setHeader("set-cookie", "s=1; Path=/");
        res.end("User-agent: *\nDisallow: /meetings/\n");
        return;
      }
      if (req.url === "/moved") {
        res.statusCode = 302;
        res.setHeader("location", "/meetings/agenda.pdf");
        res.end();
        return;
      }
      if (req.url === "/walled") {
        res.statusCode = 403;
        res.end("Access denied");
        return;
      }
      if (req.url === "/video.mp4") {
        res.setHeader("content-type", "video/mp4");
        res.end(Buffer.alloc(200_000, 7));
        return;
      }
      if (req.url === "/minutes.docx") {
        res.setHeader(
          "content-type",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        );
        res.end(Buffer.from("PK\u0003\u0004 minutes"));
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end("<html><body>Agenda 1. Call to order</body></html>");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    port = (site.address() as AddressInfo).port;
  });

  afterAll(() => {
    site.closeAllConnections();
    site.close();
  });

  it("never requests a disallowed URL, directly or through a redirect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-fetch-"));
    const base = `http://127.0.0.1:${port}`;
    const r = await runNode(
      [
        join(SCRIPTS, "check-fetch.mjs"),
        "--stops",
        join(dir, "stops"),
        "--out",
        join(dir, "out"),
        `${base}/agenda`,
        `${base}/meetings/agenda.pdf`,
        `${base}/moved`,
        `${base}/walled`,
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const results = JSON.parse(readFileSync(join(dir, "out", "fetch.json"), "utf8")) as {
      url: string;
      outcome: string;
      file?: string;
    }[];
    expect(results.map((x) => x.outcome)).toEqual(["fetched", "robots", "robots", "wall_403"]);
    expect(readFileSync(join(dir, "out", results[0]!.file!), "utf8")).toContain("Call to order");
    // robots.txt first, once; the disallowed path is never requested; no cookie is sent back.
    expect(seen.map((s) => s.url)).toEqual(["/robots.txt", "/agenda", "/moved", "/walled"]);
    expect(seen.every((s) => s.cookie === undefined)).toBe(true);

    // The host refused /walled: a later command does not ask it again, robots.txt included.
    seen.length = 0;
    const again = await runNode(
      [
        join(SCRIPTS, "check-fetch.mjs"),
        "--stops",
        join(dir, "stops"),
        "--out",
        join(dir, "again"),
        `${base}/agenda`,
      ],
      dir,
    );
    expect(again.code, again.stderr).toBe(0);
    expect(again.stdout).toContain("host_stopped");
    expect(seen).toEqual([]);
  }, 60_000);

  it("stops reading an answer past --max-bytes and saves a Word file as .docx", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-fetch-"));
    const base = `http://127.0.0.1:${port}`;
    const r = await runNode(
      [
        join(SCRIPTS, "check-fetch.mjs"),
        "--stops",
        join(dir, "stops"),
        "--out",
        join(dir, "out"),
        "--max-bytes",
        "100000",
        `${base}/video.mp4`,
        `${base}/minutes.docx`,
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const results = JSON.parse(readFileSync(join(dir, "out", "fetch.json"), "utf8")) as {
      outcome: string;
      file?: string;
    }[];
    expect(results.map((x) => x.outcome)).toEqual(["too_large", "fetched"]);
    expect(results[1]!.file).toMatch(/\.docx$/);
    // The content type is kept, so an archive can store the file under the right extension.
    expect((results[1] as { contentType?: string }).contentType).toMatch(/wordprocessingml/);
  }, 60_000);
});

describe("check-fetch.mjs --min-delay-ms", () => {
  it("spaces requests to one host by at least the asked delay", async () => {
    const times: number[] = [];
    const site = createServer((req, res) => {
      if (req.url !== "/robots.txt") times.push(Date.now());
      res.setHeader("content-type", "application/json");
      res.end(req.url === "/robots.txt" ? "" : "{}");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    const dir = mkdtempSync(join(tmpdir(), "check-fetch-"));
    const r = await runNode(
      [
        join(SCRIPTS, "check-fetch.mjs"),
        "--stops",
        join(dir, "stops"),
        "--out",
        join(dir, "out"),
        "--min-delay-ms",
        "3500",
        `${base}/a`,
        `${base}/b`,
      ],
      dir,
    );
    site.closeAllConnections();
    site.close();
    expect(r.code, r.stderr).toBe(0);
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(3400);
  }, 60_000);
});

describe("agenda-items-load.mjs: a PDF's redirect is asked for only by its own robots.txt", () => {
  it("asks neither another site nor a closed page of its own, and follows an allowed one", async () => {
    const seen: string[] = [];
    const posted: { meeting_id: number; failure?: string }[] = [];
    const site = createServer((req, res) => {
      seen.push(`${req.headers.host!.split(":")[0]}${req.url}`);
      if (req.url === "/robots.txt")
        return void res.end("User-agent: *\nDisallow: /AgendaCenter/closed\n");
      const to = {
        "/AgendaCenter/1": `http://127.0.0.2:${sitePort}/AgendaCenter/file`,
        "/AgendaCenter/2": "/AgendaCenter/closed",
        "/AgendaCenter/3": "/AgendaCenter/gone",
      }[req.url!];
      res.writeHead(to ? 302 : 404, to ? { location: to } : {});
      res.end();
    });
    await new Promise<void>((r) => site.listen(0, "0.0.0.0", r));
    const sitePort = (site.address() as AddressInfo).port;
    const api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.method === "POST") posted.push(JSON.parse(body) as (typeof posted)[number]);
        const items = [1, 2, 3].map((id) => ({
          meetingId: id,
          governmentId: "1",
          platform: "agendacenter",
          tenant: `https://127.0.0.1:${sitePort}`,
          vendorEventId: String(id),
          meetingDate: "2026-12-01",
          agendaUrl: `http://127.0.0.1:${sitePort}/AgendaCenter/${id}`,
          itemsLoadedAt: null,
        }));
        res.end(JSON.stringify(req.method === "POST" ? {} : { items, next_after_id: null }));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    try {
      const r = await runNode(
        [
          join(SCRIPTS, "agenda-items-load.mjs"),
          ...["--api", `http://127.0.0.1:${(api.address() as AddressInfo).port}`],
          ...["--platform", "agendacenter"],
        ],
        TREE,
        { ADMIN_SECRET: "test" },
      );
      expect(r.stdout, r.stderr).toContain('"redirected_off_tenant":1');
      expect(r.stdout).toContain('"robots":1');
      expect(r.stdout).toContain('"http_404":1');
      expect(seen).toEqual(
        ["robots.txt", ...["1", "2", "3", "gone"].map((p) => `AgendaCenter/${p}`)].map(
          (p) => `127.0.0.1/${p}`,
        ),
      );
    } finally {
      for (const s of [site, api]) {
        s.closeAllConnections();
        s.close();
      }
    }
  }, 60_000);
});

describe("agenda-items-load.mjs resume options (matcher-v2)", () => {
  let api: Server;
  let port = 0;
  const asked: string[] = [];

  beforeAll(async () => {
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      asked.push(req.url ?? "");
      res.setHeader("content-type", "application/json");
      const afterId = Number(new URL(req.url ?? "/", "http://x").searchParams.get("after_id"));
      // One page past --after-id: two meetings already re-read, one read before the cut.
      const items =
        afterId === 500
          ? [
              {
                meetingId: 501,
                platform: "legistar",
                tenant: "t",
                vendorEventId: "1",
                itemsLoadedAt: "2026-12-02T16:00:00.000Z",
              },
              {
                meetingId: 502,
                platform: "legistar",
                tenant: "t",
                vendorEventId: "2",
                itemsLoadedAt: "2026-12-02T15:45:00.000Z",
              },
              {
                meetingId: 503,
                platform: "legistar",
                tenant: "t",
                vendorEventId: "3",
                itemsLoadedAt: "2026-12-02T09:00:00.000Z",
              },
            ]
          : [];
      res.end(JSON.stringify({ items, next_after_id: null }));
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });

  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });

  it("starts past --after-id and skips meetings read since --not-read-since; --max-minutes stops before any fetch", async () => {
    const r = await runNode(
      [
        join(SCRIPTS, "agenda-items-load.mjs"),
        ...["--api", `http://127.0.0.1:${port}`, "--platform", "legistar"],
        ...["--after-id", "500", "--not-read-since", "2026-12-02T15:45:00Z"],
        // Any time is up at once: nothing is fetched from webapi.legistar.com in a test.
        ...["--max-minutes", "0.0001"],
      ],
      TREE,
      { ADMIN_SECRET: "test" },
    );
    expect(r.stderr).not.toMatch(/Error/);
    expect(asked[0]).toMatch(/after_id=500/);
    // 501 and 502 were read at or after the cut; only 503 is left, and it is not started.
    expect(r.stdout).toMatch(/^meetings 1 on 1 hosts/m);
    expect(r.stdout).toMatch(/stopped after .* with 1 meetings left/);
    expect(r.stdout).toMatch(/"meetings":0/);
  }, 60_000);

  it("refuses a bad --not-read-since", async () => {
    const r = await runNode(
      [
        join(SCRIPTS, "agenda-items-load.mjs"),
        "--api",
        "http://127.0.0.1:9",
        "--not-read-since",
        "yesterday",
      ],
      TREE,
      { ADMIN_SECRET: "test" },
    );
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--not-read-since/);
  });
});

describe("meetings-reload.mjs, with meetings-load.mjs --due under it", () => {
  let api: Server;
  let port = 0;
  let busy = false;
  let due: Record<string, unknown>[] = [];
  const posted: { path: string; body: Record<string, unknown> }[] = [];
  const preload = join(TREE, "fake-reload.mjs");
  const log = join(TREE, "reload.log");
  const source = (id: number, tenant: string, more: Record<string, unknown> = {}) => ({
    id,
    platform: "civicclerk",
    tenant,
    lastComplete: "2026-12-10",
    since: "2026-11-22",
    full: false,
    failing: false,
    ...more,
  });

  beforeAll(async () => {
    // Every city lists two pages of one meeting; "broken" answers its second page with a 500, and
    // the cities in FAKE_REFUSING refuse.
    writeFileSync(
      preload,
      `import { appendFileSync } from "node:fs";
       const real = globalThis.fetch;
       const timer = globalThis.setTimeout;
       globalThis.setTimeout = (fn, ms, ...a) => timer(fn, ms <= 2000 ? 0 : ms, ...a);
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         appendFileSync(process.env.FAKE_LOG, u.href + "\\n");
         const denied = () => new Response("<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD></HTML>", { status: 403 });
         const oneHost = u.hostname === "webapi.legistar.com";
         if (oneHost && process.env.FAKE_REFUSING === "robots") return denied();
         if (u.hostname.startsWith("private") && u.pathname === "/robots.txt") return new Response("no", { status: 403 });
         if (u.pathname === "/robots.txt") return new Response("", { status: 404 });
         const city = oneHost ? u.pathname.split("/")[2] : u.hostname.split(".")[0];
         if (oneHost && !process.env.FAKE_REFUSING.split(",").includes(city)) return Response.json([]);
         if (process.env.FAKE_REFUSING.split(",").includes(city)) return new Response("Access Denied", { status: 403 });
         if (city === "endless" && u.href.includes("2025-12-22")) {
           const more = new URL(u);
           more.searchParams.set("$skip", String(Number(u.searchParams.get("$skip") ?? 0) + 15));
           return Response.json({ value: [], "@odata.nextLink": more.href });
         }
         const second = u.searchParams.has("$skip");
         if (second && city === "broken") return new Response("oops", { status: 500 });
         const next = new URL(u);
         next.searchParams.set("$skip", "15");
         return Response.json({ value: [], ...(second ? {} : { "@odata.nextLink": next.href }) });
       };`,
    );
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let text = "";
      req.on("data", (d: Buffer) => (text += d.toString()));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        const path = req.url ?? "";
        const answer = () => {
          if (path.includes("/busy"))
            return { busy, last: busy ? { ranAt: "2026-12-22T19:17:00.000Z" } : null, minutes: 5 };
          if (path.includes("/late")) return { sources: 9, late: 4 };
          if (path.includes("/due")) return { items: due, next_after_id: null };
          posted.push({ path, body: JSON.parse(text) as Record<string, unknown> });
          return path.endsWith("/responses")
            ? {
                outcome: "loaded",
                loadedAt: "2026-12-22T10:00:00.000Z",
                snapshotId: 9,
                nextUrl: null,
                listedIds: [String(posted.length)],
              }
            : posted.at(-1)!.body.dry_run === true
              ? { outcome: "would_sweep", withdrawn: 0, unseen: 1, undetailed: 0 }
              : { outcome: "swept", withdrawn: 1, undetailed: 0 };
        };
        res.end(JSON.stringify(answer()));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    busy = false;
    due = [];
    posted.length = 0;
    writeFileSync(log, "");
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });
  const reload = (more: string[] = [], refusing = "") =>
    runNode([join(SCRIPTS, "meetings-reload.mjs"), ...more], TREE, {
      ...process.env,
      NODE_OPTIONS: `--import ${preload}`,
      NODE_USE_ENV_PROXY: "0",
      ADMIN_SECRET: "x",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      FAKE_LOG: log,
      FAKE_REFUSING: refusing,
    });
  const completes = () => posted.filter((p) => p.path.endsWith("/complete")).map((p) => p.body);
  const last = (stdout: string) => stdout.trim().split("\n").at(-1)!;

  it("reads each due source from its own day, the oldest first, and sweeps by all its pages' ids", async () => {
    due = [
      source(1, "newer"),
      source(2, "older", { lastComplete: "2026-12-09", since: "2025-12-22" }),
    ];
    const r = await reload();
    expect(r.stderr).not.toContain("Error");
    expect(r.code).toBe(0);
    expect(completes()).toMatchObject([
      { meeting_source_id: 2, since: "2025-12-22", listed_ids: ["1", "2"] },
      { meeting_source_id: 1, since: "2026-11-22", listed_ids: ["4", "5"] },
    ]);
    const asked = readFileSync(log, "utf8");
    expect(asked).toMatch(/older\.\S*2025-12-22/);
    expect(last(r.stdout)).toMatch(
      /^Meetings reload \S+: 2 due, 2 read whole, 0 left \|.* 2 withdrawn/,
    );
  });

  it("never sweeps a source whose later page failed: a part of the listing is not the listing", async () => {
    due = [source(1, "broken"), source(2, "fine")];
    const r = await reload();
    expect(completes().map((b) => b.meeting_source_id)).toEqual([2]);
    expect(last(r.stdout)).toContain("2 due, 1 read whole, 0 left");
  });

  it("resumes a sweep's dry run: keeps FILE and skips the sources saved in it", async () => {
    const file = join(TREE, "resumed-sweeps.jsonl");
    const ids = () =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(
          (l) => (JSON.parse(l) as { body: { meeting_source_id: number } }).body.meeting_source_id,
        );
    // "broken" is not read whole, so nothing is saved for it and it is asked again.
    due = [source(1, "one"), source(2, "broken")];
    await reload(["--sweep-dry-run", file]);
    expect(ids()).toEqual([1]);
    expect(completes()).toMatchObject([{ meeting_source_id: 1, dry_run: true }]);
    writeFileSync(log, "");
    due = [source(1, "one"), source(2, "broken"), source(3, "three")];
    const r = await reload(["--sweep-dry-run", file]);
    expect(ids()).toEqual([1, 3]);
    expect(readFileSync(log, "utf8")).not.toContain("one.");
    expect(last(r.stdout)).toContain("2 due, 1 read whole, 0 left");
  });

  it("sends no sweep of a listing longer than a load reads, and says so", async () => {
    due = [source(1, "endless", { since: "2025-12-22", full: true })];
    const r = await reload();
    expect(completes()).toEqual([]);
    expect(last(r.stdout)).toMatch(
      /^PROBLEM \(1 listings longer than a load reads\).* 0 read whole/,
    );
  });

  it("stops at three clients refusing in a row, not counting those that refused before", async () => {
    const cities = ["a", "b", "c", "d", "e", "f"];
    due = cities.map((c, i) => source(i + 1, c, { failing: true }));
    const known = await reload([], cities.join(","));
    expect(last(known.stdout)).not.toContain("refused");
    // Nothing answered after them, so nothing is recorded against them either.
    expect(posted).toEqual([]);
    due = [...cities.map((c, i) => source(i + 1, c)), source(9, "waiting")];
    writeFileSync(log, "");
    const r = await reload([], cities.join(","));
    expect(r.code).toBe(1);
    expect(last(r.stdout)).toMatch(/^PROBLEM \(civicclerk refused us; stopped asking/);
    expect(last(r.stdout)).toContain("7 due, 0 read whole, 7 left");
    expect(readFileSync(log, "utf8")).not.toContain("//d.");
    expect(posted).toEqual([
      {
        path: "/admin/meetings/platform-refusal",
        body: {
          platform: "civicclerk",
          script: "meetings-load.mjs",
          // The two oldest, then the one read most recently after the last ("waiting").
          refusals: ["a", "b", "f"].map((tenant) => ({ tenant, reason: "wall_403" })),
        },
      },
    ]);
  });

  it("a refused robots.txt and three refusing clients stop Legistar, and the others go on", async () => {
    due = [
      ...["a", "b", "c", "d"].map((c, i) => source(i + 1, c, { platform: "legistar" })),
      source(9, "fine"),
    ];
    const r = await reload([], "robots");
    expect(r.code).toBe(1);
    const asked = readFileSync(log, "utf8").trim().split("\n");
    expect(asked.filter((l) => l.includes("legistar"))).toHaveLength(4);
    expect(r.stdout).toMatch(
      /^PROBLEM legistar refused us \(a wall_403, b wall_403, c wall_403\)/m,
    );
    expect(r.stdout).toMatch(/^robots.txt answers .*"legistar 403":1/m);
    expect(last(r.stdout)).toContain("5 due, 1 read whole, 4 left");
    // No legistar source is posted about: no failure, no sweep.
    expect(posted.filter((p) => Number(p.body.meeting_source_id) < 9)).toEqual([]);
    expect(posted.filter((p) => p.path.endsWith("/platform-refusal"))).toHaveLength(1);
  });

  it("asks nothing of a vendor's host whose robots.txt is a 403; an AgendaCenter is read and named", async () => {
    due = [
      source(1, "private"),
      source(2, "fine", { lastComplete: "2026-12-11" }),
      source(3, "https://private.example.gov", { platform: "agendacenter" }),
    ];
    const r = await reload();
    const asked = readFileSync(log, "utf8").trim().split("\n");
    expect(asked.filter((l) => l.includes("//private.api"))).toHaveLength(1);
    expect(posted.filter((p) => p.body.failure)).toMatchObject([
      { body: { meeting_source_id: 1, failure: "wall_403" } },
    ]);
    expect(asked.filter((l) => l.includes("//private.example.gov")).length).toBeGreaterThan(1);
    expect(r.stdout).toContain(
      "robots.txt refused, page served (1): https://private.example.gov 403",
    );
  });

  it("records one city's own refusal once another city answers", async () => {
    due = [source(1, "shut", { lastComplete: "2026-12-01" }), source(2, "fine")];
    const r = await reload([], "shut");
    expect(last(r.stdout)).toContain("2 due, 1 read whole, 0 left");
    expect(posted.filter((p) => p.body.failure)).toMatchObject([
      { body: { meeting_source_id: 1, failure: "wall_403" } },
    ]);
    expect(posted.some((p) => p.path.endsWith("/platform-refusal"))).toBe(false);
  });

  it("starts no source after its minutes, and leaves the rest due", async () => {
    due = [source(1, "one"), source(2, "two")];
    const r = await reload(["--max-minutes", "0.000001"]);
    expect(last(r.stdout)).toContain("2 due, 0 read whole, 2 left");
    expect(r.code).toBe(1); // a source of 2026-12-10 still waits
    expect(readFileSync(log, "utf8")).toBe("");
  });

  it("does not start beside another load, and --count asks no platform", async () => {
    due = [source(1, "one", { full: true })];
    const count = await reload(["--count"]);
    expect(count.stdout).toBe('due {"civicclerk":{"sources":1,"full":1,"oldest":"2026-12-10"}}\n');
    busy = true;
    expect((await reload()).code).toBe(3);
    expect((await reload(["--sweep-dry-run"])).code).toBe(2);
    expect((await reload(["--platform", "x"])).code).toBe(2);
    expect(readFileSync(log, "utf8")).toBe("");
    expect(posted).toEqual([]);
  });
});

describe("agenda-reread.mjs, with agenda-items-load.mjs and agenda-name-screen.mjs under it", () => {
  let api: Server;
  let port = 0;
  let busy = false;
  /** Clients per meeting id order; what the stand-in Legistar answers each. */
  let clients: string[] = [];
  let refusing: string[] = [];
  /** Meeting dates, in the clients' order; all the same day unless a test says otherwise. */
  let dates: string[] = [];
  /** Meetings whose agenda the api could not read (parse_failed). */
  let unreadable: number[] = [];
  const asked: string[] = [];
  const posted: { failure?: string; meeting_id?: number }[] = [];
  const log = join(TREE, "legistar.log");
  /** Loaded first in every child: Legistar is a stand-in, and its 2 s politeness passes at once. */
  const preload = join(TREE, "fake-legistar.mjs");

  beforeAll(async () => {
    writeFileSync(
      preload,
      `import { appendFileSync, existsSync } from "node:fs";
       const real = globalThis.fetch;
       const timer = globalThis.setTimeout;
       globalThis.setTimeout = (fn, ms, ...a) => {
         if (process.env.FAKE_DOWN && ms > 1000 && ms <= 2000) appendFileSync(process.env.FAKE_LOG, "wait " + ms + "\\n");
         return timer(fn, ms <= 2000 ? 0 : ms, ...a);
       };
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         appendFileSync(process.env.FAKE_LOG, u.href + "\\n");
         if (process.env.FAKE_DOWN) throw new Error("no answer");
         if (u.pathname === "/robots.txt")
           return process.env.FAKE_REFUSING === "robots"
             ? new Response("slow down", { status: 429 })
             : new Response("", { status: 404 });
         while (process.env.FAKE_GATE && !existsSync(process.env.FAKE_GATE)) await new Promise((r) => timer(r, 20));
         const listed = /startDateTime ge/.test(u.searchParams.get("$filter") ?? "");
         if (listed && !process.env.FAKE_REFUSING.split(",").includes(u.hostname.split(".")[0]))
         {
           const [from, to] = u.searchParams.get("$filter").match(/\\d{4}-\\d\\d-\\d\\d/g);
           const all = JSON.parse(process.env.FAKE_EVENTS || "[]");
           return Response.json({ value: all.filter((e) => e.startDateTime >= from && (!to || e.startDateTime < to)) });
         }
         const client = u.hostname === "webapi.legistar.com" ? u.pathname.split("/")[2] : u.hostname.split(".")[0];
         return process.env.FAKE_REFUSING.split(",").includes(client)
           ? new Response("Access Denied", { status: 403 })
           : Response.json([]);
       };`,
    );
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      const url = new URL(req.url ?? "/", "http://x");
      asked.push(`${req.method} ${url.pathname}${url.search}`);
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        const answer = (): unknown => {
          if (url.pathname.endsWith("/busy"))
            return {
              busy,
              last: busy ? { method: "reshape", ranAt: "2026-12-22T19:17:00.000Z" } : null,
              minutes: 5,
            };
          if (url.pathname.endsWith("/meetings"))
            return {
              items: clients.map((client, i) => ({
                meetingId: i + 1,
                governmentId: client,
                platform: client.includes(":") ? client.split(":")[0] : "legistar",
                tenant: client.split(":").at(-1),
                vendorEventId: String(i + 1),
                meetingDate: dates[i] ?? "2099-01-01",
                itemsLoadedAt: null,
              })),
              next_after_id: null,
            };
          if (url.pathname.endsWith("/rollcalls"))
            return {
              items: clients.map((tenant, i) => ({
                meetingId: i + 1,
                tenant,
                vendorItemId: String(i + 1),
              })),
              next_after_id: null,
            };
          if (url.pathname.endsWith("/responses")) {
            const post = JSON.parse(body) as (typeof posted)[number];
            posted.push(post);
            if (unreadable.includes(post.meeting_id!)) return { outcome: "parse_failed" };
            return { outcome: "loaded", items: 2, inserted: 1 };
          }
          return req.method === "POST"
            ? { screened: 1, flagged: 0, skipped: 0, nextAfterId: null }
            : { pending: 0 };
        };
        res.end(JSON.stringify(answer()));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });

  beforeEach(() => {
    busy = false;
    dates = [];
    unreadable = [];
    asked.length = 0;
    posted.length = 0;
    writeFileSync(log, "");
  });

  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });

  const childEnv = () => ({
    ADMIN_SECRET: "test",
    GAPMAP_API_URL: `http://127.0.0.1:${port}`,
    NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
    FAKE_LOG: log,
    FAKE_REFUSING: refusing.join(","),
  });
  const reread = (...more: string[]) =>
    runNode([join(SCRIPTS, "agenda-reread.mjs"), ...more], TREE, childEnv());
  const legistarAsked = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.includes("/v1/"));
  const lastLine = (out: string) => out.trimEnd().split("\n").at(-1);

  it("reads what is due, screens the names and ends on one line", async () => {
    clients = ["a", "a", "b"];
    refusing = [];
    const r = await reread();
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(lastLine(r.stdout)).toMatch(
      /^Re-read \d{4}-\d\d-\d\d: 3 due, 3 read, 0 left \| 6 items, 3 new \| 0 roll calls \| failed: none \| screen: 1 titles, 0 pending \| 0 min$/,
    );
    const list = asked.find((a) => a.includes("/meetings?"))!;
    expect(list).toMatch(/pending=1/);
    expect(list).toMatch(/backoff=1/);
    expect(list).toMatch(/span=50000/);
    expect(legistarAsked()).toHaveLength(3);
  }, 60_000);

  it("stops asking Legistar after three clients in a row refuse, and still screens", async () => {
    clients = ["a", "b", "b", "c", "d", "e", "f", "g", "h"];
    refusing = clients;
    const r = await reread();
    expect(r.code).toBe(1);
    expect(legistarAsked()).toHaveLength(3);
    // No meeting is blamed: one record, for the platform.
    expect(posted).toEqual([]);
    expect(asked.filter((a) => a === "POST /admin/meetings/platform-refusal")).toHaveLength(1);
    expect(r.stdout).toMatch(
      /^PROBLEM legistar refused us \(a wall_403, b wall_403, c wall_403\)/m,
    );
    expect(lastLine(r.stdout)).toMatch(
      /^PROBLEM \(legistar refused us; stopped asking\) .*: 9 due, 0 read, 9 left/,
    );
    expect(asked).toContain("POST /admin/agenda-items/name-screen");
  }, 60_000);

  it("goes on past one city that refuses", async () => {
    clients = [...Array<string>(8).fill("shut"), "b", "c"];
    refusing = ["shut"];
    const r = await reread();
    expect(legistarAsked()).toHaveLength(10);
    expect(lastLine(r.stdout)).toMatch(/10 due, 2 read, 0 left/);
    expect(r.stdout).not.toMatch(/refused us/);
    // Its first refusal waits for another city's answer; then all of them are its own.
    expect(posted.filter((p) => p.failure)).toHaveLength(8);
  }, 60_000);

  it("agenda-rollcalls.mjs: a refusing platform stops it with every item still pending", async () => {
    const pass = () => runNode([join(SCRIPTS, "agenda-rollcalls.mjs")], TREE, childEnv());
    clients = ["a", "a", "b", "c", "d"];
    refusing = clients;
    const r = await pass();
    expect(r.code).toBe(1);
    expect(legistarAsked()).toHaveLength(3);
    expect(posted).toEqual([]);
    expect(r.stdout).toMatch(/^PROBLEM legistar refused us/m);
    expect(asked.filter((a) => a === "POST /admin/meetings/platform-refusal")).toHaveLength(1);
    // One client's own refusal is recorded once another answers, and the pass goes on.
    clients = ["a", "b", "a"];
    refusing = ["a"];
    const one = await pass();
    expect(one.code).toBe(0);
    expect(posted.filter((p) => p.failure).map((p) => p.meeting_id)).toEqual([1]);
  }, 60_000);

  it("counts a refused robots.txt: no meeting is asked for and nothing is recorded", async () => {
    clients = ["a", "b", "c", "d", "e", "f", "g"];
    refusing = ["robots"];
    const r = await reread();
    expect(r.code).toBe(1);
    expect(legistarAsked()).toHaveLength(0);
    expect(posted).toHaveLength(0);
    expect(lastLine(r.stdout)).toMatch(/legistar refused us.*7 due, 0 read, \d left/);
  }, 60_000);

  it("asks one city's refused robots.txt once, and leaves its other meetings", async () => {
    clients = Array<string>(6).fill("a");
    refusing = ["robots"];
    const r = await reread();
    expect(readFileSync(log, "utf8").trimEnd().split("\n")).toHaveLength(1);
    expect(lastLine(r.stdout)).toMatch(/6 due, 0 read, 5 left/);
  }, 60_000);

  it("records a refused CivicClerk listing as its meetings' failure, never as no agenda", async () => {
    clients = ["civicclerk:shut", "civicclerk:shut", "civicclerk:fine", "a"];
    refusing = ["shut"];
    const r = await reread();
    expect(posted.filter((p) => p.failure).map((p) => [p.meeting_id, p.failure])).toEqual([
      [1, "wall_403"],
      [2, "wall_403"],
    ]);
    expect(lastLine(r.stdout)).toMatch(/4 due, 1 read, 0 left .* failed: wall_403 2/);
  }, 60_000);

  const fetched = () => readFileSync(log, "utf8").trimEnd().split("\n");
  const events = (n: number) =>
    JSON.stringify(
      Array.from({ length: n }, (_, i) => ({
        id: i + 1,
        agendaId: 100 + i + 1,
        startDateTime: `${dates[i]}T18:00:00Z`,
      })),
    );

  it("asks a CivicClerk city for its listing right before its own meetings, only for their dates", async () => {
    clients = ["civicclerk:x", "civicclerk:x", "civicclerk:y"];
    dates = ["2026-12-01", "2026-12-03", "2026-12-02"];
    refusing = [];
    const r = await runNode([join(SCRIPTS, "agenda-reread.mjs")], TREE, {
      ...childEnv(),
      FAKE_EVENTS: events(3),
    });
    expect(lastLine(r.stdout)).toMatch(/3 due, 3 read, 0 left/);
    const listings = fetched().filter((l) => l.includes("/v1/Events"));
    expect(listings).toHaveLength(2);
    const x = new URL(listings.find((l) => l.includes("//x."))!).searchParams.get("$filter");
    expect(x).toBe(
      "startDateTime ge 2026-11-30T00:00:00Z and startDateTime lt 2026-12-05T00:00:00Z",
    );
    for (const id of [101, 102])
      expect(fetched()).toContain(`https://x.api.civicclerk.com/v1/Meetings/${id}`);
  }, 60_000);

  it("finds a CivicClerk meeting its city moved since, with one listing of the whole window", async () => {
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    clients = ["civicclerk:x", "civicclerk:x"];
    dates = [day(20), day(30)];
    const moved = events(2);
    // The index still has the old dates; a third meeting is on the portal no more.
    clients.push("civicclerk:x");
    dates = [day(33), day(33), day(33)];
    refusing = [];
    const r = await runNode([join(SCRIPTS, "agenda-reread.mjs")], TREE, {
      ...childEnv(),
      FAKE_EVENTS: moved,
    });
    expect(lastLine(r.stdout)).toMatch(/3 due, 2 read, 0 left .*no agenda 1/);
    // Recorded, so the next runs widen the gap; the report counts no failure.
    expect(posted.filter((p) => p.failure).map((p) => [p.meeting_id, p.failure])).toEqual([
      [3, "not_listed"],
    ]);
    expect(fetched().filter((l) => l.includes("/v1/Events"))).toHaveLength(2);
  }, 60_000);

  it("records a meeting with no agenda only once it has settled", async () => {
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    clients = ["civicclerk:x", "civicclerk:x"];
    dates = [day(20), day(5)];
    refusing = [];
    const r = await runNode([join(SCRIPTS, "agenda-reread.mjs")], TREE, {
      ...childEnv(),
      FAKE_EVENTS: events(2).replaceAll(/"agendaId":\d+/g, '"agendaId":0'),
    });
    expect(lastLine(r.stdout)).toMatch(/2 due, 0 read, 0 left .*no agenda 2/);
    // An agenda not out yet for a recent meeting says nothing.
    expect(posted.map((p) => [p.meeting_id, p.failure])).toEqual([[1, "no_agenda"]]);
  }, 60_000);

  it("lists no CivicClerk city it does not get to", async () => {
    clients = ["civicclerk:x", "civicclerk:y"];
    refusing = [];
    const r = await reread("--max-minutes", "0.00001");
    expect(readFileSync(log, "utf8")).toBe("");
    expect(lastLine(r.stdout)).toMatch(/2 due, 0 read, 2 left/);
  }, 60_000);

  it("reads the oldest meetings first, and Legistar from the start", async () => {
    clients = ["escribe:p", "escribe:q", "escribe:p", "escribe:r", "a", "b"];
    dates = ["2026-12-09", "2026-12-01", "2026-12-02", "2026-12-08", "2026-12-07", "2026-12-06"];
    refusing = [];
    const r = await reread();
    expect(r.code).toBe(0);
    const order = posted.map((p) => p.meeting_id!);
    expect(order.indexOf(6)).toBeLessThan(order.indexOf(5));
    expect(order.indexOf(6)).toBeLessThan(3);
    expect(order.at(-1)).not.toBe(2);
    expect(order.indexOf(3)).toBeLessThan(order.indexOf(1));
    expect(order.indexOf(2)).toBeLessThan(order.indexOf(1));
  }, 60_000);

  it("--first-only: newest first, and no more of a government once an agenda was read", async () => {
    clients = ["escribe:p", "escribe:p", "escribe:p", "escribe:q", "escribe:q"];
    dates = ["2026-01-01", "2026-03-01", "2026-02-01", "2026-01-05", "2026-01-06"];
    refusing = [];
    unreadable = [2];
    const load = (...more: string[]) =>
      runNode(
        [
          join(SCRIPTS, "agenda-items-load.mjs"),
          ...["--api", `http://127.0.0.1:${port}`, "--pending", "--first-only"],
          ...["--max-population", "9999", ...more],
        ],
        TREE,
        childEnv(),
      );
    const r = await load();
    expect(r.stderr).toBe("");
    // p: March could not be read, February could; January is not asked for. q: its newest only.
    const order = posted.map((p) => p.meeting_id!);
    expect(order.filter((id) => id < 4)).toEqual([2, 3]);
    expect(order.filter((id) => id > 3)).toEqual([5]);
    expect(r.stdout).toMatch(/"notNeeded":2/);
    const list = asked.find((a) => a.includes("/meetings?"))!;
    expect(list).toMatch(/without_items=1/);
    expect(list).toMatch(/max_population=9999/);
    expect(list).not.toMatch(/parser=/);
    // --limit takes the newest of all, not the first listed.
    posted.length = 0;
    unreadable = [];
    await load("--limit", "1");
    expect(posted.map((p) => p.meeting_id)).toEqual([2]);
    // AgendaCenter with the rule reader names its parser, so what it refused is left out.
    clients = [];
    asked.length = 0;
    await load("--platform", "agendacenter");
    expect(asked.find((a) => a.includes("/meetings?"))).toMatch(/parser=agenda-pdf%2F/);
    asked.length = 0;
    await load("--platform", "agendacenter", "--reader", "ai", "--budget-usd", "1");
    expect(asked.find((a) => a.includes("/meetings?"))).not.toMatch(/parser=/);
    expect((await load("--oldest-first")).code).toBe(2);
  }, 60_000);

  it("keeps its pace from one city to the next when no robots.txt answers", async () => {
    clients = ["escribe:p", "escribe:q", "escribe:r"];
    refusing = [];
    const r = await runNode(
      [
        join(SCRIPTS, "agenda-items-load.mjs"),
        ...["--api", `http://127.0.0.1:${port}`, "--oldest-first", "--hosts", "1"],
      ],
      TREE,
      { ...childEnv(), FAKE_DOWN: "1" },
    );
    expect(r.stdout).toMatch(/"noAnswer":3/);
    // The stand-in passes a wait at once but logs it: one between each two cities.
    expect(fetched().filter((l) => l.startsWith("wait "))).toHaveLength(2);
  }, 60_000);

  it("refuses a --progress-minutes no timer can hold", async () => {
    const r = await runNode(
      [
        join(SCRIPTS, "agenda-items-load.mjs"),
        ...["--api", "http://127.0.0.1:9", "--progress-minutes", "40000"],
      ],
      TREE,
      { ADMIN_SECRET: "test" },
    );
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--progress-minutes/);
  });

  it("prints the loader's lines as they come, with progress while it waits", async () => {
    clients = ["a"];
    refusing = [];
    const gate = join(TREE, "gate");
    rmSync(gate, { force: true });
    // Legistar does not answer until the test has seen the line, which only a live stream shows.
    const child = spawn(
      process.execPath,
      [join(SCRIPTS, "agenda-reread.mjs"), "--progress-minutes", "0.001"],
      { cwd: TREE, env: { ...localEnv(), ...childEnv(), FAKE_GATE: gate } },
    );
    let out = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      if (/^progress .*0 of 1 done.*legistar 0\/1/m.test(out)) writeFileSync(gate, "");
    });
    const code = await new Promise((r) => child.on("close", r));
    expect(code).toBe(0);
    expect(out).toMatch(/^progress \d+ min: 0 of 1 done, 0 failed \(legistar 0\/1\)$/m);
    expect(lastLine(out)).toMatch(/^Re-read .*1 due, 1 read/);
  }, 60_000);

  it("stops one platform whose clients have a host each, and goes on with the other", async () => {
    const cities = Array.from({ length: 20 }, (_, i) => `city${i}`);
    clients = [...cities.map((c) => `escribe:${c}`), "a", "b"];
    refusing = cities;
    const r = await reread();
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/^PROBLEM escribe refused us/m);
    const pages = readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.includes("escribemeetings") && !l.endsWith("/robots.txt"));
    // Three queues run side by side: at most two requests were already out when the third came back.
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(pages.length).toBeLessThanOrEqual(5);
    expect(legistarAsked()).toHaveLength(2);
  }, 60_000);

  it("meetings-discover.mjs ends the run when its listing load was refused", async () => {
    const state = join(TREE, "discover-load.json");
    const at = "2026-12-22T00:00:00.000Z";
    writeFileSync(
      state,
      JSON.stringify({
        version: 1,
        scope: "no_source",
        unread_platforms: {},
        chunks: [
          {
            from: null,
            next: "next-government",
            stage: "screen",
            started_at: at,
            finished: { load: at, agenda: at },
            counts: { load: { listed: 9, refusedBy: ["civicclerk"] }, agenda: { meetings: 0 } },
            sources: [],
          },
        ],
      }),
    );
    const r = await runNode(
      [
        join(SCRIPTS, "meetings-discover.mjs"),
        ...["--state", state, "--session", "https://session.example/", "--chunks", "5"],
      ],
      TREE,
      childEnv(),
    );
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("civicclerk refused us; ended the run");
    expect((JSON.parse(readFileSync(state, "utf8")) as { chunks: unknown[] }).chunks).toHaveLength(
      1,
    );
  }, 60_000);

  it("meetings-discover.mjs still screens after a refusal, then ends the run", async () => {
    clients = ["a", "b", "c", "d", "e", "f"];
    refusing = clients;
    const state = join(TREE, "discover.json");
    const at = "2026-12-22T00:00:00.000Z";
    writeFileSync(
      state,
      JSON.stringify({
        version: 1,
        scope: "no_source",
        unread_platforms: {},
        chunks: [
          {
            from: null,
            next: "next-government",
            stage: "agenda",
            started_at: at,
            finished: { load: at },
            counts: {},
            sources: clients.map((tenant) => ({ platform: "legistar", tenant })),
          },
        ],
      }),
    );
    const r = await runNode(
      [
        join(SCRIPTS, "meetings-discover.mjs"),
        ...["--state", state, "--session", "https://session.example/", "--chunks", "5"],
      ],
      TREE,
      childEnv(),
    );
    expect(r.stderr).toMatch(/legistar refused us; ended the run/);
    expect(r.code).toBe(1);
    expect(asked).toContain("POST /admin/agenda-items/name-screen");
    const saved = JSON.parse(readFileSync(state, "utf8")) as {
      chunks: { stage: string; counts: { agenda: { left: number } } }[];
    };
    expect(saved.chunks).toHaveLength(1);
    expect(saved.chunks[0]!.stage).toBe("done");
    expect(saved.chunks[0]!.counts.agenda.left).toBe(6);
  }, 60_000);

  it("does not start while another load or reshape is writing", async () => {
    busy = true;
    clients = ["a"];
    const r = await reread();
    expect(r.code).toBe(3);
    expect(r.stderr).toMatch(/not started.*reshape/);
    expect(asked).toEqual(["GET /admin/agenda-items/busy"]);
  }, 60_000);

  it("--count lists what is due and asks no platform", async () => {
    clients = ["a", "b"];
    refusing = [];
    const r = await reread("--count");
    expect(r.stdout).toMatch(/^due .* \{"legistar":2\}$/m);
    expect(asked).toHaveLength(1);
    expect(legistarAsked()).toHaveLength(0);
  }, 60_000);
});

describe("verify-external.mjs: robots.txt first, on every hop; blocked pages never fetched", () => {
  const servers: Server[] = [];
  const hits: Record<string, { url: string; ua: string | undefined }[]> = {
    a: [],
    b: [],
    c: [],
    d: [],
    e: [],
    f: [],
    g: [],
  };
  const reports: Record<string, unknown>[] = [];
  let apiPort = 0;
  const base: Record<string, string> = {};

  const listen = async (
    name: string,
    handler: (url: string) => [number, string, string?] | "hang up",
  ) => {
    const srv = createServer((req, res) => {
      hits[name]?.push({ url: req.url ?? "", ua: req.headers["user-agent"] });
      const answer = handler(req.url ?? "");
      if (answer === "hang up") {
        req.socket.destroy();
        return;
      }
      const [status, body, location] = answer;
      res.statusCode = status;
      if (location) res.setHeader("location", location);
      res.end(body);
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    servers.push(srv);
    return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  };

  beforeAll(async () => {
    base["b"] = await listen("b", (url) =>
      url === "/robots.txt" ? [503, "down"] : [200, "<title>B</title>"],
    );
    base["c"] = await listen("c", (url) =>
      url === "/robots.txt"
        ? [200, "User-agent: *\nCrawl-delay: 120\n"]
        : [200, "<title>C</title>"],
    );
    // e's robots.txt disallows everything; d's robots.txt redirects there (apex → www.).
    base["e"] = await listen("e", (url) =>
      url === "/robots.txt" ? [200, "User-agent: *\nDisallow: /\n"] : [200, "<title>E</title>"],
    );
    base["d"] = await listen("d", (url) =>
      url === "/robots.txt" ? [301, "", `${base["e"]}/robots.txt`] : [200, "<title>D</title>"],
    );
    base["f"] = await listen("f", (url) =>
      url === "/robots.txt" ? [429, "slow down"] : [200, "<title>F</title>"],
    );
    let gRobots = 0;
    base["g"] = await listen("g", (url) =>
      url === "/robots.txt" && gRobots++ === 0 ? "hang up" : [200, "<title>G</title>"],
    );
    base["a"] = await listen("a", (url) => {
      if (url === "/robots.txt") return [200, "User-agent: *\nDisallow: /private/\n"];
      if (url === "/moved") return [302, "", "/private/y"];
      if (url === "/cross") return [301, "", `${base["b"]}/home`];
      return [200, "<title>Township of A</title>"];
    });
    const items = [
      { id: 1, url: `${base["a"]}/home` },
      { id: 2, url: `${base["a"]}/private/x` },
      { id: 3, url: `${base["a"]}/moved` },
      { id: 4, url: `${base["a"]}/cross` },
      { id: 5, url: "http://127.0.0.1:9/" }, // nothing listens: no answer
      { id: 6, url: `${base["c"]}/` },
      { id: 7, url: `${base["d"]}/` }, // robots.txt redirects to a file that disallows all
      { id: 8, url: `${base["f"]}/` }, // robots.txt answers 429
      { id: 9, url: `${base["g"]}/one` }, // robots.txt hangs up once: no answer
      { id: 10, url: `${base["g"]}/two` }, // asked again, not taken from the first failure
    ].map((i) => ({ ...i, fetch_url: i.url, source: "census", government: "X", state: "IN" }));
    const api = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/admin/websites/external-queue")) {
        const after = Number(new URL(req.url, "http://x").searchParams.get("after"));
        res.end(
          JSON.stringify(after === 0 ? { items, next_after: 10 } : { items: [], next_after: null }),
        );
        return;
      }
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        const r = JSON.parse(body) as { pages: unknown[] };
        reports.push(r);
        res.end(JSON.stringify({ checked: r.pages.length, websitesFound: 0, verdicts: {} }));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    servers.push(api);
    apiPort = (api.address() as AddressInfo).port;
  });

  afterAll(() => {
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
  });

  it("reports disallowed, unreachable-robots and crawl-delay pages as blocked_by_robots", async () => {
    const r = await runNode(
      [
        join(SCRIPTS, "verify-external.mjs"),
        ...["--api", `http://127.0.0.1:${apiPort}`, "--concurrency", "1"],
      ],
      TREE,
      { ADMIN_SECRET: "test" },
    );
    expect(r.code, r.stderr).toBe(0);
    // Disallowed URLs, directly or as a redirect hop, are never requested; robots.txt comes first.
    expect(hits["a"]!.map((h) => h.url)).toEqual(["/robots.txt", "/home", "/moved", "/cross"]);
    expect(hits["b"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
    expect(hits["c"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
    expect(hits["d"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
    expect(hits["e"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
    expect(hits["f"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
    expect(hits["g"]!.map((h) => h.url)).toEqual(["/robots.txt", "/robots.txt", "/two"]);
    // Our real User-Agent, never a browser's.
    const uas = new Set(Object.values(hits).flatMap((h) => h.map((x) => x.ua)));
    expect([...uas]).toEqual(["CivicLedger/1.0 opendataworks.org"]);
    const all = <T>(k: string) => reports.flatMap((x) => (x[k] as T[] | undefined) ?? []);
    expect(all<{ candidate_id: number; status: number }>("pages")).toEqual([
      expect.objectContaining({ candidate_id: 1, status: 200, final_url: `${base["a"]}/home` }),
      expect.objectContaining({ candidate_id: 10, status: 200, final_url: `${base["g"]}/two` }),
    ]);
    expect(all<number>("no_answer")).toEqual([5, 9]);
    expect(all("blocked_by_robots")).toEqual([
      { candidate_id: 2, reason: "disallowed", blocked_url: `${base["a"]}/private/x` },
      { candidate_id: 3, reason: "disallowed", blocked_url: `${base["a"]}/private/y` },
      { candidate_id: 4, reason: "robots_unreachable", blocked_url: `${base["b"]}/home` },
      { candidate_id: 6, reason: "crawl_delay", blocked_url: `${base["c"]}/` },
      { candidate_id: 7, reason: "disallowed", blocked_url: `${base["d"]}/` },
      { candidate_id: 8, reason: "robots_unreachable", blocked_url: `${base["f"]}/` },
    ]);
    expect(r.stdout).toMatch(/"blockedByRobots":6/);
  }, 60_000);
});

describe("verify-external.mjs --ids: only the listed candidates, walk stops past the last", () => {
  const servers: Server[] = [];
  const siteHits: string[] = [];
  const queueAfters: number[] = [];
  const reports: { pages: { candidate_id: number }[] }[] = [];
  let apiPort = 0;

  beforeAll(async () => {
    const site = createServer((req, res) => {
      siteHits.push(req.url ?? "");
      res.statusCode = req.url === "/robots.txt" ? 404 : 200;
      res.end("<title>Township</title>");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    servers.push(site);
    const siteBase = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    // Queue ids 3..14, served six per page in id order like GET /admin/websites/external-queue.
    const queue = Array.from({ length: 12 }, (_, i) => i + 3).map((id) => ({
      id,
      url: `${siteBase}/c${id}`,
      fetch_url: `${siteBase}/c${id}`,
      source: "census",
      government: "X",
      state: "MN",
    }));
    const api = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/admin/websites/external-queue")) {
        const after = Number(new URL(req.url, "http://x").searchParams.get("after"));
        queueAfters.push(after);
        const items = queue.filter((q) => q.id > after).slice(0, 6);
        res.end(JSON.stringify({ items, next_after: items.at(-1)?.id ?? null }));
        return;
      }
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        const r = JSON.parse(body) as { pages: { candidate_id: number }[] };
        reports.push(r);
        res.end(JSON.stringify({ checked: r.pages.length, websitesFound: 0, verdicts: {} }));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    servers.push(api);
    apiPort = (api.address() as AddressInfo).port;
  });

  afterAll(() => {
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
  });

  const run = (ids: string) =>
    runNode(
      [
        join(SCRIPTS, "verify-external.mjs"),
        ...["--api", `http://127.0.0.1:${apiPort}`, "--ids", ids],
      ],
      TREE,
      { ADMIN_SECRET: "test" },
    );
  const reset = () => {
    siteHits.length = 0;
    queueAfters.length = 0;
    reports.length = 0;
  };

  it("fetches only the listed ids, starts just below the lowest and stops past the highest", async () => {
    reset();
    const r = await run("7, 5,5");
    expect(r.code, r.stderr).toBe(0);
    expect(queueAfters).toEqual([4]); // ids 5..10 come back: 7 is covered, no second page
    expect(siteHits.filter((u) => u !== "/robots.txt")).toEqual(["/c5", "/c7"]);
    expect(reports.flatMap((x) => x.pages.map((p) => p.candidate_id))).toEqual([5, 7]);
    expect(r.stdout).not.toMatch(/not in the external queue/);
  }, 30_000);

  it("names listed ids the queue does not hold, and fetches nothing for them", async () => {
    reset();
    const r = await run("12,40");
    expect(r.code, r.stderr).toBe(0);
    expect(siteHits.filter((u) => u !== "/robots.txt")).toEqual(["/c12"]);
    expect(r.stdout).toMatch(/not in the external queue: 40/);
  }, 30_000);

  it.each(["", "5,x", "0", "-3", "1.5"])("rejects --ids %j before any request", async (ids) => {
    reset();
    const r = await run(ids);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--ids/);
    expect(queueAfters).toEqual([]);
  });

  // A narrowing option that fails must stop the run, never widen it to the whole queue.
  it.each([[["--ids"]], [["--ids=5,7"]], [["--ids", "5", "--limit", "1"]]])(
    "exits 2 on %j before any request",
    async (extra) => {
      reset();
      const r = await runNode(
        [join(SCRIPTS, "verify-external.mjs"), "--api", `http://127.0.0.1:${apiPort}`, ...extra],
        TREE,
        { ADMIN_SECRET: "test" },
      );
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/--ids/);
      expect(queueAfters).toEqual([]);
    },
  );
});

describe("datacenter-snapshots.mjs: archive only files whose sha256 matches", () => {
  let api: Server;
  let port = 0;
  const calls: string[] = [];
  const parts = new Map<string, Buffer[]>();
  const stored = new Map<string, Buffer>();
  const begun: Record<string, unknown>[] = [];

  beforeAll(async () => {
    api = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      calls.push(`${req.method} ${url.pathname}`);
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        res.setHeader("content-type", "application/json");
        if (url.pathname === "/admin/research-archive/begin") {
          const b = JSON.parse(body.toString()) as Record<string, unknown>;
          if (String(b.filename).startsWith("dddd")) {
            res.statusCode = 409;
            res.end(JSON.stringify({ error: "already stored" }));
            return;
          }
          begun.push(b);
          const key = `sources/${String(b.source)}/${String(b.fetched_at).slice(0, 10)}/${String(b.filename)}`;
          parts.set(key, []);
          res.end(JSON.stringify({ duplicate: false, r2Key: key, uploadId: "u1" }));
        } else if (url.pathname === "/admin/research-archive/part") {
          const key = url.searchParams.get("key")!;
          parts.get(key)!.push(body);
          const n = Number(url.searchParams.get("part"));
          res.end(JSON.stringify({ partNumber: n, etag: `e${n}` }));
        } else if (url.pathname === "/admin/research-archive/complete") {
          const b = JSON.parse(body.toString()) as { key: string };
          stored.set(b.key, Buffer.concat(parts.get(b.key)!));
          res.end(JSON.stringify({ snapshotId: 40 + stored.size, r2Key: b.key, bytes: 0 }));
        } else {
          res.statusCode = 404;
          res.end("{}");
        }
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });

  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });

  it("verifies, uploads matches in parts, lists mismatches, and skips stored files on a re-run", async () => {
    const { createHash } = await import("node:crypto");
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    const dir = mkdtempSync(join(tmpdir(), "dc-snapshots-"));
    const pdf = Buffer.from("%PDF-1.7 minutes, data center moratorium, 25 bytes+");
    const json = Buffer.from('{"MatterId":1}');
    const changed = Buffer.from("%PDF the agenda as it is now");
    const refused = Buffer.from("%PDF the api refuses this one");
    const id = (b: Buffer) => sha(b).slice(0, 16);
    const csv = [
      "snapshot_id,source_file,sha256,bytes,fetched_at,text_method",
      `${id(pdf)},"https://a.example/v1/File(fileId=1,plainText=false)",${sha(pdf)},${pdf.length},2026-12-02T18:00:00Z,pdftotext`,
      `${id(json)},https://webapi.example/v1/x/matters/1,${sha(json)},${json.length},2026-12-02T18:00:00Z,json`,
      `aaaaaaaaaaaaaaaa,https://b.example/agenda.pdf,${"a".repeat(64)},9,2026-12-02T18:00:00Z,pdftotext`,
      `bbbbbbbbbbbbbbbb,https://c.example/walled.pdf,${"b".repeat(64)},9,2026-12-02T18:00:00Z,pdftotext`,
      `cccccccccccccccc,https://d.example/never.pdf,${"c".repeat(64)},9,2026-12-02T18:00:00Z,pdftotext`,
      `dddddddddddddddd,https://e.example/refused.pdf,${sha(refused)},${refused.length},2026-12-02T18:00:00Z,pdftotext`,
    ].join("\n");
    writeFileSync(join(dir, "snapshots.csv"), `${csv}\n`);
    const fetchDir = join(dir, "fetch");
    cpSync(dir, fetchDir, { recursive: true, filter: () => false });
    spawnSync("mkdir", ["-p", fetchDir]);
    writeFileSync(join(fetchDir, "0.pdf"), pdf);
    writeFileSync(join(fetchDir, "1.json"), json);
    writeFileSync(join(fetchDir, "2.pdf"), changed);
    writeFileSync(join(fetchDir, "3.pdf"), refused);
    writeFileSync(
      join(fetchDir, "fetch.json"),
      JSON.stringify([
        {
          url: "https://a.example/v1/File(fileId=1,plainText=false)",
          outcome: "fetched",
          file: "0.pdf",
          contentType: "application/pdf",
        },
        {
          url: "https://webapi.example/v1/x/matters/1",
          outcome: "fetched",
          file: "1.json",
          contentType: "application/json; charset=utf-8",
        },
        {
          url: "https://b.example/agenda.pdf",
          outcome: "fetched",
          file: "2.pdf",
          contentType: "application/pdf",
        },
        { url: "https://c.example/walled.pdf", outcome: "wall_403" },
        {
          url: "https://e.example/refused.pdf",
          outcome: "fetched",
          file: "3.pdf",
          contentType: "application/pdf",
          fetchedAt: "2026-12-01T10:00:00.000Z",
        },
      ]),
    );
    const script = join(SCRIPTS, "datacenter-snapshots.mjs");
    const common = ["--pilot", dir, "--api", `http://127.0.0.1:${port}`];
    const verify = await runNode([script, "verify", fetchDir, ...common], dir);
    expect(verify.code, verify.stderr).toBe(0);
    expect(calls).toEqual([]); // verify never calls the api
    const small = await runNode(
      [script, "upload", fetchDir, ...common, "--max-file-bytes", "1"],
      dir,
      { ADMIN_SECRET: "test-key" },
    );
    expect(small.code, small.stderr).toBe(0);
    expect(calls).toEqual([]); // every file is over 1 byte: nothing is sent
    expect(small.stdout).toContain("stored=0/6");
    expect(readFileSync(join(dir, "archive.csv"), "utf8")).toContain(
      `,${sha(json)},${json.length},`,
    );
    expect(
      readFileSync(join(dir, "archive.csv"), "utf8").match(/,not stored: size\n/g),
    ).toHaveLength(3); // the three matches, each kept with its sha and bytes
    const named = await runNode(
      [script, "verify", fetchDir, ...common, "--max-file-bytes", "1", "--include", id(json)],
      dir,
    );
    expect(named.code, named.stderr).toBe(0);
    expect(
      readFileSync(join(dir, "archive.csv"), "utf8").match(/,not stored: size\n/g),
    ).toHaveLength(2); // --include keeps the named file in
    const up = await runNode([script, "upload", fetchDir, ...common, "--part-bytes", "8"], dir, {
      ADMIN_SECRET: "test-key",
    });
    expect(up.code, up.stderr).toBe(0);
    expect(up.stdout).toContain('{"match":3,"mismatch":1,"wall_403":1,"not_fetched":1} stored=2/6');

    // Only the two matching files were sent, byte for byte, the PDF in 8-byte parts.
    const day = new Date().toISOString().slice(0, 10);
    expect([...stored.keys()].sort()).toEqual(
      [
        `sources/datacenter_research/${day}/${id(json)}.json`,
        `sources/datacenter_research/${day}/${id(pdf)}.pdf`,
      ].sort(),
    );
    expect(stored.get(`sources/datacenter_research/${day}/${id(pdf)}.pdf`)).toEqual(pdf);
    expect(calls.filter((c) => c.endsWith("/part"))).toHaveLength(
      Math.ceil(pdf.length / 8) + Math.ceil(json.length / 8),
    );
    expect(begun.map((b) => b.source_url)).toContain(
      "https://a.example/v1/File(fileId=1,plainText=false)",
    );
    expect(begun.every((b) => b.source === "datacenter_research")).toBe(true);

    const archive = readFileSync(join(dir, "archive.csv"), "utf8").trim().split("\n");
    expect(archive[0]).toBe(
      "snapshot_id,outcome,fetched_sha256,fetched_bytes,fetched_at,r2_key,snapshot_row,note",
    );
    const byId = new Map(archive.slice(1).map((l) => [l.split(",")[0], l.split(",")]));
    expect(byId.get("aaaaaaaaaaaaaaaa")!.slice(1, 3)).toEqual(["mismatch", sha(changed)]);
    expect(byId.get("aaaaaaaaaaaaaaaa")![5]).toBe(""); // a mismatch gets no key
    expect(byId.get("bbbbbbbbbbbbbbbb")![1]).toBe("wall_403");
    expect(byId.get("cccccccccccccccc")![1]).toBe("not_fetched");
    expect(byId.get(id(pdf))![6]).toMatch(/^4[12]$/);
    // A refused begin is reported and the run goes on; fetch.json's fetchedAt dates the key.
    expect(up.stdout).toMatch(/failed\tdddddddddddddddd\t.*409/);
    expect(byId.get("dddddddddddddddd")!.slice(4, 7)).toEqual([
      "2026-12-01T10:00:00Z",
      "sources/datacenter_research/2026-12-01/dddddddddddddddd.pdf",
      "",
    ]);

    // A re-run stores nothing twice.
    const before = calls.length;
    const again = await runNode([script, "upload", fetchDir, ...common], dir, {
      ADMIN_SECRET: "test-key",
    });
    expect(again.code, again.stderr).toBe(0);
    // Only the refused file is tried again (one begin, refused again).
    expect(calls.slice(before)).toEqual(["POST /admin/research-archive/begin"]);
    expect(again.stdout).toContain("stored=2/6");

    // A later run over only some URLs (the large files) keeps every other row as it was.
    const partDir = join(dir, "part");
    spawnSync("mkdir", ["-p", partDir]);
    writeFileSync(join(partDir, "0.pdf"), refused);
    writeFileSync(
      join(partDir, "fetch.json"),
      JSON.stringify([
        {
          url: "https://e.example/refused.pdf",
          outcome: "fetched",
          file: "0.pdf",
          contentType: "application/pdf",
          fetchedAt: "2026-12-03T10:00:00.000Z",
        },
      ]),
    );
    const partial = await runNode([script, "verify", partDir, ...common], dir);
    expect(partial.code, partial.stderr).toBe(0);
    expect(partial.stdout).toContain(
      '{"match":3,"mismatch":1,"wall_403":1,"not_fetched":1} stored=2/6',
    );
    const kept = new Map(
      readFileSync(join(dir, "archive.csv"), "utf8")
        .trim()
        .split("\n")
        .slice(1)
        .map((l) => [l.split(",")[0], l.split(",")]),
    );
    expect(kept.get("aaaaaaaaaaaaaaaa")!.slice(1, 3)).toEqual(["mismatch", sha(changed)]);
    expect(kept.get("bbbbbbbbbbbbbbbb")![1]).toBe("wall_403");
    expect(kept.get(id(pdf))).toEqual(byId.get(id(pdf)));
    expect(kept.get("dddddddddddddddd")!.slice(4, 6)).toEqual([
      "2026-12-03T10:00:00Z",
      "sources/datacenter_research/2026-12-03/dddddddddddddddd.pdf",
    ]);
  }, 60_000);
});

describe("research-snapshots.mjs: one archive script for every research topic", () => {
  let api: Server;
  let port = 0;
  const calls: string[] = [];
  const begun: Record<string, unknown>[] = [];
  const stored = new Map<string, Buffer>();

  beforeAll(async () => {
    const parts = new Map<string, Buffer[]>();
    api = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      calls.push(`${req.method} ${url.pathname}`);
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        res.setHeader("content-type", "application/json");
        if (url.pathname === "/admin/research-archive/begin") {
          const b = JSON.parse(body.toString()) as Record<string, unknown>;
          begun.push(b);
          const key = `sources/${String(b.source)}/${String(b.fetched_at).slice(0, 10)}/${String(b.filename)}`;
          parts.set(key, []);
          res.end(JSON.stringify({ duplicate: false, r2Key: key, uploadId: "u1" }));
        } else if (url.pathname === "/admin/research-archive/part") {
          parts.get(url.searchParams.get("key")!)!.push(body);
          const n = Number(url.searchParams.get("part"));
          res.end(JSON.stringify({ partNumber: n, etag: `e${n}` }));
        } else if (url.pathname === "/admin/research-archive/complete") {
          const b = JSON.parse(body.toString()) as { key: string };
          stored.set(b.key, Buffer.concat(parts.get(b.key)!));
          res.end(JSON.stringify({ snapshotId: 70 + stored.size, r2Key: b.key, bytes: 0 }));
        } else {
          res.statusCode = 404;
          res.end("{}");
        }
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });

  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });

  /** A pilot folder with one PDF and one Legistar record, both fetched and matching. */
  async function pilot(prefix: string) {
    const { createHash } = await import("node:crypto");
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    const dir = mkdtempSync(join(tmpdir(), prefix));
    const pdf = Buffer.from(`%PDF-1.7 ${prefix} tax abatement agreement`);
    const json = Buffer.from(`{"MatterId":2,"p":"${prefix}"}`);
    writeFileSync(
      join(dir, "snapshots.csv"),
      [
        "snapshot_id,source_file,sha256,bytes,fetched_at,text_method",
        `${sha(pdf).slice(0, 16)},https://a.example/abatement.pdf,${sha(pdf)},${pdf.length},2026-12-02T18:00:00Z,pdftotext`,
        `${sha(json).slice(0, 16)},https://webapi.example/v1/x/matters/2,${sha(json)},${json.length},2026-12-02T18:00:00Z,json`,
      ].join("\n") + "\n",
    );
    const fetchDir = join(dir, "fetch");
    spawnSync("mkdir", ["-p", fetchDir]);
    writeFileSync(join(fetchDir, "0.pdf"), pdf);
    writeFileSync(join(fetchDir, "1.json"), json);
    writeFileSync(
      join(fetchDir, "fetch.json"),
      JSON.stringify([
        {
          url: "https://a.example/abatement.pdf",
          outcome: "fetched",
          file: "0.pdf",
          contentType: "application/pdf",
          fetchedAt: "2026-12-03T09:00:00.000Z",
        },
        {
          url: "https://webapi.example/v1/x/matters/2",
          outcome: "fetched",
          file: "1.json",
          contentType: "application/json",
          fetchedAt: "2026-12-03T09:00:05.000Z",
        },
      ]),
    );
    return { dir, fetchDir, pdf, json, id: (b: Buffer) => sha(b).slice(0, 16) };
  }

  it("stores a tax-incentives pilot's files under tax_incentives_research", async () => {
    const p = await pilot("ti-snapshots-");
    const script = join(SCRIPTS, "research-snapshots.mjs");
    const common = ["--pilot", p.dir, "--api", `http://127.0.0.1:${port}`];
    const up = await runNode(
      [script, "--topic", "tax_incentives", "upload", p.fetchDir, ...common],
      p.dir,
      { ADMIN_SECRET: "test-key" },
    );
    expect(up.code, up.stderr).toBe(0);
    expect(up.stdout).toContain('{"match":2} stored=2/2');
    const pdfKey = `sources/tax_incentives_research/2026-12-03/${p.id(p.pdf)}.pdf`;
    const jsonKey = `sources/tax_incentives_research/2026-12-03/${p.id(p.json)}.json`;
    expect(stored.get(pdfKey)).toEqual(p.pdf);
    expect(stored.get(jsonKey)).toEqual(p.json);
    expect(begun.map((b) => [b.topic, b.source])).toEqual([
      ["tax_incentives", "tax_incentives_research"],
      ["tax_incentives", "tax_incentives_research"],
    ]);
    expect(readFileSync(join(p.dir, "archive.csv"), "utf8")).toContain(`,${pdfKey},71,`);
  }, 60_000);

  it("datacenter-snapshots.mjs is the datacenter topic", async () => {
    const p = await pilot("dc-wrapper-");
    const before = begun.length;
    const up = await runNode(
      [
        join(SCRIPTS, "datacenter-snapshots.mjs"),
        "upload",
        p.fetchDir,
        "--pilot",
        p.dir,
        "--api",
        `http://127.0.0.1:${port}`,
      ],
      p.dir,
      { ADMIN_SECRET: "test-key" },
    );
    expect(up.code, up.stderr).toBe(0);
    expect(begun.slice(before).map((b) => [b.topic, b.source])).toEqual([
      ["datacenter", "datacenter_research"],
      ["datacenter", "datacenter_research"],
    ]);
    const again = await runNode(
      [
        join(SCRIPTS, "datacenter-snapshots.mjs"),
        "--topic",
        "tax_incentives",
        "verify",
        p.fetchDir,
      ],
      p.dir,
    );
    expect(again.code).toBe(2);
    expect(again.stderr).toMatch(/--topic datacenter only/);
  }, 60_000);

  it("datacenter-snapshots.mjs survives the proxy relaunch (cloud sessions set HTTPS_PROXY)", async () => {
    // lib/proxy-relaunch.mjs re-runs the wrapper with the argv it was given, --topic included.
    const p = await pilot("dc-relaunch-");
    const r = await runNode(
      [join(SCRIPTS, "datacenter-snapshots.mjs"), "verify", p.fetchDir, "--pilot", p.dir],
      p.dir,
      { HTTPS_PROXY: "http://127.0.0.1:9" }, // verify makes no request, so the proxy is never used
    );
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('{"match":2} stored=0/2');
  }, 60_000);

  it("refuses an unknown or missing topic, and a pilot with no snapshots.csv, before any call", async () => {
    const p = await pilot("bad-topic-");
    const script = join(SCRIPTS, "research-snapshots.mjs");
    const before = calls.length;
    const api_ = ["--api", `http://127.0.0.1:${port}`];
    for (const topic of [["--topic", "zoning"], [], ["--topic", "datacenter_research"]]) {
      const r = await runNode([script, ...topic, "upload", p.fetchDir, ...api_], p.dir, {
        ADMIN_SECRET: "test-key",
      });
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/--topic must be one of: datacenter, tax_incentives/);
    }
    const empty = mkdtempSync(join(tmpdir(), "no-pilot-"));
    const none = await runNode(
      [script, "--topic", "energy_siting", "upload", p.fetchDir, "--pilot", empty, ...api_],
      p.dir,
      { ADMIN_SECRET: "test-key" },
    );
    expect(none.code).toBe(2);
    expect(none.stderr).toMatch(/no snapshots\.csv .*topic energy_siting/);
    expect(calls.length).toBe(before);
  }, 60_000);
});

describe("officials-roster-pages.mjs --probe: robots.txt redirects and raw bytes", () => {
  it("follows a robots.txt redirect and obeys the file it lands on; saves the bytes as sent", async () => {
    const seen: string[] = [];
    const page = Buffer.from([0x3c, 0x70, 0x3e, 0x4a, 0x6f, 0x73, 0xe9, 0x20, 0x4c, 0x65, 0x65]); // "<p>José Lee" in latin1
    const site = createServer((req, res) => {
      seen.push(req.url ?? "");
      if (req.url === "/robots.txt") {
        res.statusCode = 301;
        res.setHeader("location", "/real-robots.txt");
        return res.end();
      }
      if (req.url === "/real-robots.txt") return res.end("User-agent: *\nDisallow: /hidden\n");
      res.setHeader("content-type", "text/html; charset=iso-8859-1");
      res.end(page);
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    const dir = mkdtempSync(join(tmpdir(), "roster-pages-"));
    writeFileSync(
      join(dir, "c.json"),
      JSON.stringify([
        { gid: "1", url: `${base}/hidden` },
        { gid: "2", url: `${base}/council` },
      ]),
    );
    writeFileSync(
      join(dir, "o.json"),
      JSON.stringify([{ gid: "2", id: 1, name_key: "josé lee", display_name: "José Lee" }]),
    );
    const r = await runNode(
      [
        join(SCRIPTS, "officials-roster-pages.mjs"),
        "--probe",
        join(dir, "c.json"),
        "--officials",
        join(dir, "o.json"),
        "--save-dir",
        join(dir, "pages"),
        "--out",
        join(dir, "out.json"),
      ],
      dir,
    );
    site.closeAllConnections();
    site.close();
    expect(r.code, r.stderr).toBe(0);
    const out = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as {
      rows: { gid: string; failure?: string; listed?: string[] }[];
    };
    expect(out.rows.map((x) => x.failure ?? x.listed)).toEqual(["robots", ["José Lee"]]);
    expect(seen).toEqual(["/robots.txt", "/real-robots.txt", "/council"]);
    expect([...readFileSync(join(dir, "pages", "2.html"))]).toEqual([...page]);
  }, 60_000);
});

describe("officials-roster-pages.mjs --probe: polite fetching, nothing stored", () => {
  it("reads robots.txt first, skips disallowed, walled and redirected pages, stops at a 5xx", async () => {
    const seen: { url: string; at: number }[] = [];
    const site = createServer((req, res) => {
      seen.push({ url: req.url ?? "", at: Date.now() });
      if (req.url === "/robots.txt") return res.end("User-agent: *\nDisallow: /private/\n");
      if (req.url === "/walled") {
        res.statusCode = 403;
        return res.end("Access denied");
      }
      if (req.url === "/moved") {
        res.statusCode = 301;
        res.setHeader("location", "/council-2");
        return res.end();
      }
      if (req.url === "/down") {
        res.statusCode = 503;
        return res.end("busy");
      }
      res.setHeader("content-type", "text/html");
      res.end("<ul><li>Mayor Jane Doe</li><li>Stanley T. Grot</li><li>Planning: Pat Roe</li></ul>");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    const dir = mkdtempSync(join(tmpdir(), "roster-pages-"));
    const cands = [
      { gid: "1", url: `${base}/council` },
      { gid: "2", url: `${base}/private/council` },
      { gid: "3", url: `${base}/walled` },
      { gid: "4", url: `${base}/moved` },
      { gid: "5", url: `${base}/down` },
      { gid: "6", url: `${base}/never` },
    ];
    const officials = [
      { gid: "1", id: 10, name_key: "jane doe", display_name: "Jane Doe" },
      { gid: "1", id: 11, name_key: "stanley grot", display_name: "Stanley Grot" },
      { gid: "1", id: 12, name_key: "sam other", display_name: "Sam Other" },
    ];
    writeFileSync(join(dir, "c.json"), JSON.stringify(cands));
    writeFileSync(join(dir, "o.json"), JSON.stringify(officials));
    const r = await runNode(
      [
        join(SCRIPTS, "officials-roster-pages.mjs"),
        "--probe",
        join(dir, "c.json"),
        "--officials",
        join(dir, "o.json"),
        "--save-dir",
        join(dir, "pages"),
        "--out",
        join(dir, "out.json"),
      ],
      dir,
    );
    site.closeAllConnections();
    site.close();
    expect(r.code, r.stderr).toBe(0);
    const out = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as {
      rows: { gid: string; failure?: string; listed?: string[] }[];
      stoppedAt: string | null;
      requests: number;
    };
    expect(out.rows.map((x) => [x.gid, x.failure ?? x.listed])).toEqual([
      ["1", ["Jane Doe", "Stanley Grot"]],
      ["2", "robots"],
      ["3", "wall_403"],
      ["4", "redirect 301 -> /council-2"],
      ["5", undefined],
    ]);
    expect(out.stoppedAt).toMatch(/\/down answered 503/);
    // robots.txt once and first; never the disallowed path, the redirect target or a page after the stop.
    expect(seen.map((s) => s.url)).toEqual([
      "/robots.txt",
      "/council",
      "/walled",
      "/moved",
      "/down",
    ]);
    expect(out.requests).toBe(5);
    // At least 2 s between two requests to the host.
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!.at - seen[i - 1]!.at).toBeGreaterThanOrEqual(1_990);
    }
    expect(readFileSync(join(dir, "pages", "1.html"), "utf8")).toContain("Stanley T. Grot");
  }, 60_000);
});

describe("meetings-rediscover.mjs --scope stale", () => {
  const FLAGGED = 450;
  let api: Server;
  let apiBase = "";
  let asked: URLSearchParams[] = [];
  let routeMax = 5000;

  /** A government whose address the script refuses (`bad_url`), so no page is fetched. */
  const target = (i: number) => ({
    government_id: String(i),
    name: `Town ${i}`,
    state: "TX",
    population: 1,
    website_url: "not a url",
    sources: [],
    pages: [],
  });
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

  beforeAll(async () => {
    api = createServer((req, res) => {
      const q = new URL(req.url ?? "", "http://x").searchParams;
      asked.push(q);
      const offset = Number(q.get("offset") ?? "0");
      const end = Math.min(offset + Math.min(Number(q.get("limit")), routeMax), FLAGGED);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          items: Array.from({ length: end - offset }, (_, i) => target(offset + i)),
          next_offset: end < FLAGGED ? end : null,
        }),
      );
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });
  beforeEach(() => {
    asked = [];
    routeMax = 5000;
  });

  async function scan(...args: string[]) {
    const out = join(mkdtempSync(join(TREE, "rediscover-")), "out.json");
    const r = await runNode(
      [join(SCRIPTS, "meetings-rediscover.mjs"), "--api", apiBase, "--out", out, ...args],
      TREE,
      { ADMIN_SECRET: "test-key" },
    );
    expect(r.code, r.stderr).toBe(0);
    const report = JSON.parse(readFileSync(out, "utf8")) as {
      next: unknown;
      results: { government_id: string }[];
    };
    return { next: report.next, ids: report.results.map((x) => Number(x.government_id)) };
  }

  it("reads the whole stale list in one call", async () => {
    expect(await scan()).toEqual({ next: null, ids: range(0, FLAGGED) });
    expect(asked).toHaveLength(1);
  });

  it("keeps --offset and --limit, and says where the next chunk starts", async () => {
    expect(await scan("--offset", "100", "--limit", "250")).toEqual({
      next: { offset: 350 },
      ids: range(100, 350),
    });
    expect(asked).toHaveLength(1);
  });

  it("still pages an api that lists fewer at a time (a deploy behind the script)", async () => {
    routeMax = 200;
    expect((await scan()).ids).toEqual(range(0, FLAGGED));
    expect(asked.map((q) => q.get("offset"))).toEqual(["0", "200", "400"]);
  });
});

describe("external-weekly.mjs, with verify-external.mjs under it", () => {
  const servers: Server[] = [];
  let apiUrl = "";
  let siteBase = "";
  let siteHits: string[] = [];
  let asked: string[] = [];
  let scopeKnown = true;
  let refusePost = false;
  let count = 0;
  let hiccups = 0;
  let locked = false;
  let twinFlags: unknown[] = [];
  let listedHost = "";
  let tried = new Set<number>();

  beforeAll(async () => {
    const site = createServer((req, res) => {
      // Some machines resolve every *.localhost name to themselves (CI's runners, at times), so a
      // host that never answers is one the server hangs up on, not one without a DNS record.
      if (req.headers.host?.startsWith("www.")) {
        req.socket.destroy();
        return;
      }
      siteHits.push(req.url ?? "");
      res.statusCode = req.url === "/robots.txt" ? 404 : 200;
      res.end("<title>Township</title>");
    });
    const api = createServer((req, res) => {
      const u = new URL(req.url ?? "", "http://x");
      asked.push(`${req.method} ${u.pathname}${u.search}`);
      res.setHeader("content-type", "application/json");
      if (locked) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (req.method === "GET") {
        const after = Number(u.searchParams.get("after"));
        const items = Array.from({ length: count }, (_, i) => i + 1)
          .filter((id) => id > after && !tried.has(id))
          .slice(0, 2)
          .map((id) => {
            const url = `${siteBase.replace("127.0.0.1", listedHost)}/c${id}`;
            return { id, url, fetch_url: url, www_twin: listedHost !== "127.0.0.1" };
          });
        const scope = scopeKnown ? { scope: u.searchParams.get("scope") } : {};
        res.end(JSON.stringify({ items, next_after: items.at(-1)?.id ?? null, ...scope }));
        return;
      }
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        if (hiccups-- > 0) {
          res.statusCode = 502;
          res.end("<html>Bad gateway</html>");
          return;
        }
        if (refusePost) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "no" }));
          return;
        }
        const { pages } = JSON.parse(body) as {
          pages: { candidate_id: number; twin?: boolean }[];
        };
        twinFlags.push(...pages.map((p) => p.twin));
        for (const p of pages) tried.add(p.candidate_id);
        const verdicts = { accepted: pages.length };
        res.end(JSON.stringify({ checked: pages.length, websitesFound: pages.length, verdicts }));
      });
    });
    for (const s of [site, api]) {
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
      servers.push(s);
    }
    const [sitePort, apiPort] = servers.map((s) => (s.address() as AddressInfo).port);
    siteBase = `http://127.0.0.1:${sitePort}`;
    apiUrl = `http://127.0.0.1:${apiPort}`;
  });
  beforeEach(() => {
    [siteHits, asked, scopeKnown, refusePost, count, hiccups] = [[], [], true, false, 3, 0];
    listedHost = "127.0.0.1";
    locked = false;
    twinFlags = [];
    tried = new Set();
  });
  afterAll(() => {
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
  });
  const run = (...more: string[]) =>
    runNode([join(SCRIPTS, "external-weekly.mjs"), "--api", apiUrl, ...more], TREE, {
      ADMIN_SECRET: "test",
    });
  const last = (out: string) => out.trimEnd().split("\n").at(-1);

  it("checks what is due, in the weekly scope only, and ends with the report", async () => {
    const r = await run();
    expect(r.code, r.stderr).toBe(0);
    expect(asked.filter((a) => a.startsWith("GET")).every((a) => a.endsWith("&scope=weekly"))).toBe(
      true,
    );
    expect(last(r.stdout)).toMatch(
      /^Outside check \d{4}-\d\d-\d\d: 3 due, 3 tried, 0 left \| 3 websites found \| verdicts: accepted 3 \|/,
    );
  }, 60_000);

  it("stops at --limit and says what is left", async () => {
    const r = await run("--limit", "1");
    expect(r.code, r.stderr).toBe(0);
    expect(siteHits.filter((u) => u !== "/robots.txt")).toEqual(["/c1"]);
    expect(last(r.stdout)).toMatch(/3 due, 1 tried, 2 left \(limit 1\)/);
  }, 60_000);

  it("reports a PROBLEM when the checker fails", async () => {
    refusePost = true;
    const r = await run();
    expect(r.code).toBe(1);
    expect(last(r.stdout)).toMatch(/^PROBLEM \(the checker ended without a summary\)/);
  }, 60_000);

  it("sends a batch again after a gateway hiccup", async () => {
    hiccups = 1;
    const r = await run();
    expect(r.code, r.stderr).toBe(0);
    expect(last(r.stdout)).toMatch(/3 due, 3 tried, 0 left/);
  }, 60_000);

  it("reads the twin of a host that never answers", async () => {
    listedHost = "www.localhost"; // hung up on; its twin, localhost, serves the page
    count = 1;
    const r = await run();
    expect(r.code, r.stderr).toBe(0);
    expect(siteHits).toContain("/c1");
    expect(twinFlags).toEqual([true]);
    expect(last(r.stdout)).toMatch(/1 due, 1 tried, 0 left \\| 1 websites found/);
  }, 60_000);

  it("still ends with a report when the api refuses its key", async () => {
    locked = true;
    const r = await run();
    expect(r.code).toBe(1);
    expect(last(r.stdout)).toMatch(/^PROBLEM \(the api did not list the work: .*401.*not started$/);
  }, 60_000);

  it("--count asks no site and writes nothing", async () => {
    const r = await run("--count");
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toBe("due 3\n");
    expect(siteHits).toEqual([]);
    expect(asked.some((a) => a.startsWith("POST"))).toBe(false);
  }, 60_000);

  it("does not run on an api that would hand over the whole queue", async () => {
    scopeKnown = false;
    const r = await run();
    expect(r.code).toBe(3);
    expect(last(r.stdout)).toMatch(/^PROBLEM \(this api has no weekly scope yet\)/);
    expect(siteHits).toEqual([]);
    const direct = await runNode(
      [join(SCRIPTS, "verify-external.mjs"), "--api", apiUrl, "--scope", "weekly"],
      TREE,
      { ADMIN_SECRET: "test" },
    );
    expect(direct.code).not.toBe(0);
    expect(siteHits).toEqual([]);
  }, 60_000);

  it.each([[["--limit"]], [["--limit", "0"]], [["--limit", "201"]], [["--ids", "5"]]])(
    "exits 2 on %j before any request",
    async (more) => {
      const r = await run(...more);
      expect(r.code).toBe(2);
      expect(asked).toEqual([]);
    },
  );
});

describe("the run marker: one long run at a time (lib/run-marker.mjs)", () => {
  const dir = mkdtempSync(join(tmpdir(), "run-marker-"));
  const FILE = join(dir, "sweeps.jsonl");
  const OTHER = "11111111-1111-4111-8111-111111111111";
  let api: Server;
  let port = 0;
  /** Everything a script asked but its marker. */
  let asked: string[] = [];
  let markerCalls = 0;
  /** From this marker call on, the api is down for them. */
  let downFrom = Infinity;
  let release: (() => void) | undefined;
  let slow = false;
  let reply: unknown;

  beforeAll(async () => {
    writeFileSync(FILE, "");
    api = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/admin/run-marker") && ++markerCalls >= downFrom) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "no" }));
        return;
      }
      if (answersRunMarker(req, res)) return;
      asked.push(req.url ?? "");
      const answer = () => res.end(JSON.stringify(reply));
      if (slow) release = answer;
      else answer();
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    asked = [];
    markerCalls = 0;
    downFrom = Infinity;
    slow = false;
    release = undefined;
    reply = { nextAfterId: null, samples: [] };
    markers.sqlite.prepare(`DELETE FROM flow_runs WHERE flow = ?`).all(RUN_MARKER_FLOW);
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const start = (script: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
    runNode([join(SCRIPTS, script), ...args, "--api", `http://127.0.0.1:${port}`], dir, {
      ADMIN_SECRET: "k",
      ...env,
    });
  const reshape = (env?: NodeJS.ProcessEnv) =>
    start("meetings-reshape.mjs", ["--platform", "legistar"], env);
  const other = () =>
    holdRunMarker(markers.db, { runId: OTHER, script: "another.mjs" }, new Date());
  const until = async (ready: () => boolean) => {
    while (!ready()) await new Promise((r) => setTimeout(r, 20));
  };

  it.each([
    ["meetings-load.mjs", ["--due"]],
    ["meetings-load.mjs", ["--refresh"]],
    ["meetings-load.mjs", ["--apply-sweeps", FILE]],
    ["meetings-load.mjs", ["--sources", FILE, "--out", join(dir, "out")]],
    ["meetings-reload.mjs", []],
    ["meetings-discover.mjs", ["--state", join(dir, "state.json"), "--session", "s"]],
    ["meetings-reshape.mjs", ["--platform", "legistar"]],
    ["agenda-items-load.mjs", ["--pending"]],
    ["agenda-items-load.mjs", ["--tenants", FILE, "--out", join(dir, "out")]],
    ["agenda-items-reshape.mjs", []],
    ["agenda-reread.mjs", []],
    ["agenda-rollcalls.mjs", []],
    ["agenda-rollcalls.mjs", ["--items", FILE, "--out", join(dir, "out")]],
    ["meetings-page-reread.mjs", []],
    ["meetings-link-recheck.mjs", ["--labelled"]],
    ["meetings-link-sweep.mjs", ["--state", "WI"]],
    ["meetings-link-sweep.mjs", ["--urls", FILE]],
  ])("%s %j does not start beside another run, and says whose", async (script, args) => {
    const { holder } = await other();
    const r = await start(script, args);
    expect(r.code, r.stderr).toBe(3);
    expect(r.stderr).toContain(`another.mjs has been running since ${holder.since}`);
    expect(asked).toEqual([]);
  });

  it("lets one of two starts at the same moment run, and the next one after it", async () => {
    slow = true;
    const runs = [reshape(), reshape()];
    const first = await Promise.race(runs);
    expect(first.code, first.stderr).toBe(3);
    await until(() => release !== undefined);
    release!();
    expect((await Promise.all(runs)).map((r) => r.code).sort()).toEqual([0, 3]);
    slow = false;
    expect((await reshape()).code).toBe(0);
  });

  it.each([
    ["by its own exit", "agenda-rollcalls.mjs", ["--items", join(dir, "bad.tsv")], 2],
    ["by an error nobody caught", "meetings-load.mjs", ["--sources", join(dir, "none.tsv")], 1],
  ])("gives the marker back when the script fails %s", async (_, script, args, code) => {
    writeFileSync(join(dir, "bad.tsv"), "not an item\n");
    const r = await start(script, args);
    expect(r.code, r.stderr).toBe(code);
    expect(markerCalls).toBe(2);
    expect(await other()).toMatchObject({ held: true });
  });

  it("keeps the marker when a script fails while one it started still works", async () => {
    // Its child outlives it by a second, as a load does when its reload fails.
    writeFileSync(
      join(SCRIPTS, "parent.mjs"),
      `import { spawn } from "node:child_process";
       import { holdRunMarker, underRunMarker } from "./lib/run-marker.mjs";
       await holdRunMarker(process.argv.slice(2));
       const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1000)"], { stdio: "ignore" });
       underRunMarker(child);
       process.exit(1);`,
    );
    expect((await start("parent.mjs", [])).code).toBe(1);
    expect(await other()).toMatchObject({ held: false, holder: { script: "parent.mjs" } });
    // Every script that starts one that loads names it.
    for (const script of ["meetings-reload.mjs", "agenda-reread.mjs", "meetings-discover.mjs"])
      expect(readFileSync(join(SCRIPTS, script), "utf8")).toContain("underRunMarker(");
  });

  it("keeps the marker while the script that took it waits for its link sweep", async () => {
    // spawnSync stops the parent's own refreshes: the sweep it waits for makes them.
    writeFileSync(
      join(SCRIPTS, "waits.mjs"),
      `import { spawnSync } from "node:child_process";
       import { holdRunMarker } from "./lib/run-marker.mjs";
       const args = process.argv.slice(2);
       await holdRunMarker(args);
       process.exitCode = spawnSync(process.execPath,
         [new URL("./meetings-link-sweep.mjs", import.meta.url).pathname, "--state", "WI", ...args]).status;`,
    );
    slow = true;
    const run = start("waits.mjs", [], { GAPMAP_RUN_MARKER_REFRESH_MS: "50" });
    await until(() => release !== undefined);
    const before = markerCalls;
    await until(() => markerCalls > before + 3);
    expect(await other()).toMatchObject({ held: false, holder: { script: "waits.mjs" } });
    reply = { items: [] };
    release!();
    const r = await run;
    expect(r.code, r.stderr).toBe(0);
    expect(await other()).toMatchObject({ held: true });
  });

  it("does not start when the marker cannot be taken", async () => {
    downFrom = 1;
    const r = await reshape();
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/not started: no run marker/);
    expect(asked).toEqual([]);
  });

  it("goes on when a refresh fails", async () => {
    slow = true;
    downFrom = 2;
    const run = reshape({ GAPMAP_RUN_MARKER_REFRESH_MS: "50" });
    await until(() => markerCalls > 4 && release !== undefined);
    release!();
    const r = await run;
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/not refreshed, going on/);
  });

  it("stops when another run took over after its marker lapsed", async () => {
    slow = true;
    const run = reshape({ GAPMAP_RUN_MARKER_REFRESH_MS: "50" });
    await until(() => release !== undefined);
    // In one step, as after a machine asleep: past its expiry, and taken.
    markers.sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         SELECT flow, subject_id, 'running', 'another.mjs', ?, ran_at FROM flow_runs
         WHERE flow = ? ORDER BY id DESC LIMIT 1`,
      )
      .all(JSON.stringify({ runId: OTHER, startedAt: "2026-12-23T01:00:00Z" }), RUN_MARKER_FLOW);
    const r = await run;
    expect(r.code).toBe(3);
    expect(r.stderr).toMatch(/stopped, this run no longer has the marker: another\.mjs/);
  });

  it("joins the marker of the script that started it, and leaves it to that one", async () => {
    await other();
    const r = await reshape({ GAPMAP_RUN_MARKER: OTHER });
    expect(r.code, r.stderr).toBe(0);
    expect(
      await holdRunMarker(markers.db, { runId: OTHER.replace("1", "2"), script: "x" }, new Date()),
    ).toMatchObject({
      held: false,
      holder: { script: "another.mjs" },
    });
  });

  it("runs a dry run with no admin key unmarked, and says so", async () => {
    const r = await start("agenda-rollcalls.mjs", ["--items", FILE, "--out", join(dir, "out")], {
      ADMIN_SECRET: "",
      HOME: dir,
    });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/no admin key, so no run marker/);
    expect(markerCalls).toBe(0);
  });
});

describe("meetings-link-sweep.mjs --urls: a recheck of published links", () => {
  const asked: string[] = [];
  let server: Server;
  let port = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const host = (req.headers.host ?? "").split(":")[0]!;
      asked.push(`${host}${req.url}`);
      if (req.url === "/robots.txt") {
        res.statusCode = 404;
        res.end();
      } else if (req.url?.startsWith("/go")) {
        res.statusCode = 302;
        res.setHeader("location", `http://localhost:${port}/file${req.url}`);
        res.end();
      } else if (host === "localhost") {
        res.statusCode = 403;
        res.end("Forbidden");
      } else if (req.url === "/error.pdf") {
        res.statusCode = 500;
        res.end();
      } else {
        res.setHeader("content-type", "application/pdf");
        res.end("%PDF-1.4");
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const done = (stdout: string) =>
    JSON.parse(/^done (.*)$/m.exec(stdout)![1]!) as Record<string, unknown>;

  it("asks a refusing host no more, whichever link leads there, and records neither the wall nor a 500", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-"));
    const base = `http://127.0.0.1:${port}`;
    const urls = ["/go1", "/error.pdf", "/go2", "/live.pdf"].map((p) => base + p);
    writeFileSync(join(dir, "urls.json"), JSON.stringify(urls));
    const script = join(SCRIPTS, "meetings-link-sweep.mjs");
    const out = join(dir, "out.json");
    const r = await runNode(
      [script, "--urls", join(dir, "urls.json"), "--dry-run", "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(done(r.stdout)).toMatchObject({ live: 1, refused: 1, notRecorded: 2 });
    const answers = JSON.parse(readFileSync(out, "utf8")) as { url: string; reason: string }[];
    expect(answers.map((a) => a.reason)).toEqual(["blocked_waf", "server_error", "ok"]);
    expect(asked.filter((a) => a.startsWith("localhost/file"))).toEqual(["localhost/file/go1"]);

    const again = await runNode([script, "--post", out, "--dry-run"], dir);
    expect(done(again.stdout)).toMatchObject({ notRecorded: 2, live: 0 });
  }, 60_000);

  it("wants exactly one of --state, --urls and --post", async () => {
    const r = await runNode(
      [join(SCRIPTS, "meetings-link-sweep.mjs"), "--state", "WI", "--urls", "x"],
      tmpdir(),
    );
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("exactly one of");
  }, 60_000);
});
