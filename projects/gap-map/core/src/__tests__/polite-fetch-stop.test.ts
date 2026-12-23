// scripts/lib/polite-fetch.mjs with stopOnRefusal: a host that refuses once is not asked again.
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
let site: Server;
let base = "";
let robotsStatus = 200;
let hits: string[] = [];

beforeAll(async () => {
  tree = buildScriptTree();
  site = createServer((req, res) => {
    hits.push(req.url ?? "");
    if (req.url === "/robots.txt") {
      res.statusCode = robotsStatus;
      return void res.end("User-agent: *\nAllow: /\n");
    }
    const status = /^\/(\d{3})/.exec(req.url ?? "")?.[1];
    if (status) res.statusCode = Number(status);
    res.setHeader("content-type", "text/html");
    res.end("<title>page</title>");
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
}, 120_000);

beforeEach(() => {
  hits = [];
  robotsStatus = 200;
});

afterAll(() => {
  site.closeAllConnections();
  site.close();
  tree.cleanup();
});

interface Run {
  outcomes: string[];
  stopped: Record<string, { status: number; url: string }>;
  robots: Record<string, { status: number | null }>;
}

/** Fetches the paths all at once, in its own Node process, and returns what the fetcher logged. */
function run(paths: string[], options: string): Promise<Run> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  const module = pathToFileURL(join(tree.scripts, "lib/polite-fetch.mjs")).href;
  const code = `
    import { createPoliteFetcher } from ${JSON.stringify(module)};
    const f = createPoliteFetcher(${options});
    const out = await Promise.all(${JSON.stringify(paths)}.map((p) => f.politeFetch(${JSON.stringify(base)} + p)));
    console.log(JSON.stringify({ outcomes: out.map((o) => o.outcome), stopped: f.stoppedHosts(), robots: f.robotsLog() }));`;
  return new Promise((done, fail) => {
    execFile(
      process.execPath,
      ["--input-type=module", "-e", code],
      { env },
      (err, stdout, stderr) =>
        err ? fail(new Error(stderr || err.message)) : done(JSON.parse(stdout) as Run),
    );
  });
}

// Each run waits the polite 2 s between requests.
describe("politeFetch, stopOnRefusal", { timeout: 30_000 }, () => {
  it.each([401, 403, 429])("sends nothing more to a host after a %i", async (status) => {
    const r = await run(["/a", `/${status}`, "/b", "/c"], "{ stopOnRefusal: true }");
    expect(r.outcomes).toEqual(["fetched", `wall_${status}`, "host_stopped", "host_stopped"]);
    expect(hits).toEqual(["/robots.txt", "/a", `/${status}`]);
    expect(Object.values(r.stopped)).toMatchObject([{ status, url: `${base}/${status}` }]);
  });

  it("stops before any page when robots.txt itself is refused, and logs its status", async () => {
    robotsStatus = 403;
    const r = await run(["/a", "/b"], "{ stopOnRefusal: true }");
    expect(r.outcomes).toEqual(["host_stopped", "host_stopped"]);
    expect(hits).toEqual(["/robots.txt"]);
    expect(Object.values(r.robots)).toMatchObject([{ status: 403 }]);
  });

  it("does not ask a host an earlier run was refused by, robots.txt included", async () => {
    const host = new URL(base).host;
    const r = await run(
      ["/a"],
      `{ stopOnRefusal: true, stopped: { ${JSON.stringify(host)}: { status: 403 } } }`,
    );
    expect(r.outcomes).toEqual(["host_stopped"]);
    expect(hits).toEqual([]);
  });

  it("goes on after a 404, and after a refusal when the option is off", async () => {
    const on = await run(["/404", "/a"], "{ stopOnRefusal: true }");
    expect(on.outcomes).toEqual(["http_404", "fetched"]);
    const off = await run(["/403", "/a"], "{}");
    expect(off.outcomes).toEqual(["wall_403", "fetched"]);
    expect(off.stopped).toEqual({});
  });
});
