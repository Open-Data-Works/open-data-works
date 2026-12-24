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
let robotsBody = "";
let robotsAt = "";
let hits: string[] = [];
let vendorHits: number[] = [];

beforeAll(async () => {
  tree = buildScriptTree();
  site = createServer((req, res) => {
    hits.push(req.url ?? "");
    if (req.url === "/robots.txt" || req.url === "/vendor/robots.txt") {
      if (req.url !== "/robots.txt") vendorHits.push(Date.now());
      if (robotsAt && req.url === "/robots.txt") {
        res.writeHead(302, { location: robotsAt });
        return void res.end();
      }
      res.statusCode = robotsStatus;
      return void res.end(robotsBody);
    }
    if (req.url === "/away") {
      res.writeHead(302, {
        location: `http://localhost:${(site.address() as AddressInfo).port}/b`,
      });
      return void res.end();
    }
    if (req.url === "/broken403") {
      res.writeHead(403, { "content-length": "1000" });
      res.write("Forb");
      return void setTimeout(() => res.destroy(), 50);
    }
    const status = /^\/(\d{3})/.exec(req.url ?? "")?.[1];
    if (status) res.statusCode = Number(status);
    res.setHeader("content-type", "text/html");
    res.end("<title>page</title>");
  });
  await new Promise<void>((r) => site.listen(0, "0.0.0.0", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
}, 120_000);

beforeEach(() => {
  hits = [];
  vendorHits = [];
  robotsStatus = 200;
  robotsAt = "";
  robotsBody = "User-agent: *\nAllow: /\n";
});

afterAll(() => {
  site.closeAllConnections();
  site.close();
  tree.cleanup();
});

interface Run {
  outcomes: string[];
  finalUrls: string[];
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
    const out = await Promise.all(${JSON.stringify(paths)}.map((p) => f.politeFetch(p.startsWith("http") ? p : ${JSON.stringify(base)} + p)));
    console.log(JSON.stringify({ outcomes: out.map((o) => o.outcome), finalUrls: out.map((o) => o.finalUrl), stopped: f.stoppedHosts(), robots: f.robotsLog() }));`;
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

  it("stops when a bot wall answers in place of robots.txt", async () => {
    robotsBody = "<html><title>Just a moment...</title></html>";
    const r = await run(["/a"], "{ stopOnRefusal: true }");
    expect(r.outcomes).toEqual(["host_stopped"]);
    expect(hits).toEqual(["/robots.txt"]);
  });

  it("counts a 403 whose page breaks off as a refusal", async () => {
    const r = await run(["/broken403", "/a"], "{ stopOnRefusal: true }");
    expect(r.outcomes).toEqual(["wall_403", "host_stopped"]);
  });

  it("holds neverAsk and serviceOf on a redirect to another host", async () => {
    const never = await run(
      ["/away"],
      '{ stopOnRefusal: true, neverAsk: (h) => h.startsWith("localhost") }',
    );
    expect(never.outcomes).toEqual(["never_asked"]);
    expect(hits).toEqual(["/robots.txt", "/away"]);
    const one = await run(["/403", "/away"], '{ stopOnRefusal: true, serviceOf: () => "one" }');
    expect(one.outcomes).toEqual(["wall_403", "host_stopped"]);
    expect(Object.keys(one.stopped)).toEqual(["one"]);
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

// www.town.gov/robots.txt may lead to cms2.vendor.com/town/robots.txt: those are the site's rules.
describe("a robots.txt kept on another host", { timeout: 30_000 }, () => {
  const vendor = () => `http://localhost:${(site.address() as AddressInfo).port}/vendor/robots.txt`;

  it("is read there, and obeyed", async () => {
    robotsAt = vendor();
    robotsBody = "User-agent: *\nDisallow: /a\n";
    const r = await run(["/a", "/b"], "{}");
    expect(r.outcomes).toEqual(["robots", "fetched"]);
    expect(hits).toEqual(["/robots.txt", "/vendor/robots.txt", "/b"]);
  });

  it("is not asked for when that host refused us before, nor is the page", async () => {
    robotsAt = vendor();
    const r = await run(["/a", "/b"], '{ refusedBefore: (h) => h.startsWith("localhost") }');
    expect(r.outcomes).toEqual(["host_stopped", "host_stopped"]);
    // The host that is closed, so the refusal is not taken for the site's.
    expect(r.finalUrls).toEqual([vendor(), vendor()]);
    expect(hits).toEqual(["/robots.txt"]);
  });

  it("is asked for 2 s after another site's there, though both are read at once", async () => {
    robotsAt = vendor();
    const twin = base.replace("127.0.0.1", "127.0.0.2");
    const r = await run(["/a", `${twin}/a`], "{}");
    expect(r.outcomes).toEqual(["fetched", "fetched"]);
    expect(vendorHits).toHaveLength(2);
    expect(vendorHits[1]! - vendorHits[0]!).toBeGreaterThanOrEqual(1_900);
  });

  it.each(["{}", "{ stopOnRefusal: true }"])(
    "closes the site when it is refused: %s",
    async (o) => {
      robotsAt = vendor();
      robotsStatus = 403;
      const r = await run(["/a", "/b"], o);
      expect(r.outcomes).toEqual(["host_stopped", "host_stopped"]);
      expect(hits).toEqual(["/robots.txt", "/vendor/robots.txt"]);
    },
  );

  it("is missing when it leads to an ordinary page", async () => {
    robotsAt = "/b";
    const r = await run(["/a"], "{}");
    expect(r.outcomes).toEqual(["fetched"]);
    expect(hits).toEqual(["/robots.txt", "/a"]);
  });
});
