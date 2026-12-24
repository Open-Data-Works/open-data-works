// The scripts' shared requests, against two real local sites: open.test is where a page redirects
// from, the other site has its own robots.txt. Nothing it closes may ever be asked for.
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
let server: Server;
let from = ""; // redirects away
let to = ""; // closes /closed
let hits: { site: string; url: string; at: number }[] = [];

beforeAll(async () => {
  tree = buildScriptTree();
  server = createServer((req, res) => {
    const host = req.headers.host!.split(":")[0]!;
    const slow = host === "127.0.0.3";
    const flaky = host === "127.0.0.4";
    if (slow || flaky) {
      const first = !hits.some((h) => h.site === host);
      hits.push({ site: host, url: req.url!, at: Date.now() });
      if (flaky && first) return void req.socket.destroy();
      if (req.url === "/robots.txt")
        return void res.end(`User-agent: *\n${slow ? "Crawl-delay: 4" : "Disallow:"}\n`);
      if (req.url === "/go") res.writeHead(302, { location: "/landed" });
      return void res.end("page");
    }
    const other = req.headers.host!.startsWith("127.0.0.2");
    const url = req.url ?? "";
    hits.push({ site: other ? "to" : "from", url, at: Date.now() });
    const go = (location: string) => {
      res.writeHead(302, { location });
      res.end();
    };
    if (host === "127.0.0.5") return go(`${to}/client/robots.txt`);
    if (other && url === "/client/robots.txt") {
      res.statusCode = 403;
      return void res.end("no");
    }
    if (other) {
      if (url === "/robots.txt")
        return void res.end("User-agent: CivicLedger\nDisallow: /closed\n");
      return void res.end(`<title>${url}</title>`);
    }
    if (url === "/robots.txt") return void res.end("User-agent: *\nDisallow: /own\n");
    if (url === "/to-closed") return go(`${to}/closed`);
    if (url === "/to-open") return go(`${to}/open`);
    if (url === "/to-flaky") return go(to.replace("127.0.0.2", "127.0.0.4") + "/page");
    if (url === "/to-own") return go("/own");
    if (url === "/dead") return void req.socket.destroy();
    res.end("page");
  });
  await new Promise<void>((r) => server.listen(0, "0.0.0.0", r));
  const { port } = server.address() as AddressInfo;
  from = `http://127.0.0.1:${port}`;
  to = `http://127.0.0.2:${port}`;
}, 120_000);

afterAll(() => {
  server.closeAllConnections();
  server.close();
  tree.cleanup();
});
beforeEach(() => {
  hits = [];
});

/** Runs `body` as a script beside the lib modules and returns the JSON it prints. */
function run<T>(lib: string, body: string): Promise<T> {
  const env = { ...process.env };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  const src = `const lib = await import(${JSON.stringify(pathToFileURL(join(tree.scripts, "lib", lib)).href)});
    const [from, to] = ${JSON.stringify([from, to])};
    console.log(JSON.stringify(await (async () => { ${body} })()));`;
  return new Promise((done, fail) =>
    execFile(process.execPath, ["--input-type=module", "-e", src], { env }, (err, out, stderr) =>
      err ? fail(new Error(stderr)) : done(JSON.parse(out) as T),
    ),
  );
}
const asked = (site: string) => hits.filter((h) => h.site === site).map((h) => h.url);
/** Two seconds are waited; one is enough to show it on a busy machine. */
const spaced = () => {
  for (const site of ["from", "to"]) {
    const at = hits.filter((h) => h.site === site).map((h) => h.at);
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThan(1_000);
  }
};

describe("politeFetch (lib/polite-request.mjs)", () => {
  it("tells a caller the wait, and stops where politeFetch would", async () => {
    const got = await run<unknown[]>(
      "polite-request.mjs",
      `const { delayFor } = lib.politeFetcher();
       const say = (u) => delayFor(u).catch((e) => e.name + " " + e.message);
       return [await say(from + "/page"), await say(from + "/own"),
         await say(from.replace("127.0.0.1", "127.0.0.3") + "/page")];`,
    );
    expect(got).toEqual([
      2_000,
      expect.stringMatching(/^RobotsRefused .*\/own: Disallow: \/own$/),
      4_000,
    ]);
    expect(hits.every((h) => h.url === "/robots.txt")).toBe(true);
  });

  it("stops a directory whose pages robots.txt closes, rather than read it as empty", async () => {
    const dirs = `${pathToFileURL(join(tree.scripts, "directories")).href}/`;
    const got = await run<string[]>(
      "polite-request.mjs",
      `const refuse = () => { throw new lib.RobotsRefused("disallowed", from, "closed"); };
       const lists = {
         tx_cities: '<a href="/profile/city/1">A</a>',
         tn_cities: JSON.stringify({ Results: '<a href="/directories/cities/a">A</a>' }),
       };
       const said = [];
       for (const [name, list] of Object.entries(lists)) {
         const dir = await import(${JSON.stringify(dirs)} + name + ".mjs");
         let n = 0;
         said.push(await dir.fetchPages(() => (n++ ? refuse() : list)).then(() => "empty", (e) => e.name));
       }
       return said;`,
    );
    expect(got).toEqual(["RobotsRefused", "RobotsRefused"]);
  });

  it("answers as fetch does, and names the rule when robots.txt closes an address", async () => {
    const out = await run<{ name?: string; message?: string; url?: string; text?: string }[]>(
      "polite-request.mjs",
      `const { politeFetch } = lib.politeFetcher();
       const out = [];
       for (const path of ["/to-open", "/to-closed", "/own", "/dead"])
         out.push(await politeFetch(from + path).then(async (r) => ({ url: r.url, text: await r.text() }),
           (err) => ({ name: err.name, message: err.message })));
       return out;`,
    );
    expect(out[0]).toEqual({ url: `${to}/open`, text: "<title>/open</title>" });
    expect(out[1]).toEqual({
      name: "RobotsRefused",
      message: `robots.txt keeps us out of ${to}/closed: Disallow: /closed`,
    });
    expect(out[2]!.message).toContain("Disallow: /own");
    expect(out[3]!.name).toBe("TypeError");
    expect(asked("from")).toEqual(["/robots.txt", "/to-open", "/to-closed", "/dead"]);
    expect(asked("to")).toEqual(["/robots.txt", "/open"]);
    spaced();
  }, 60_000);
});

describe("get (lib/polite.mjs)", () => {
  it("asks where a page redirects to only by that site's robots.txt", async () => {
    const out = await run<unknown[]>(
      "polite.mjs",
      `return [await lib.get(from + "/robots.txt"), await lib.get(from + "/to-open"),
        await lib.get(from + "/to-closed"), await lib.get(from + "/to-closed", { refusals: true }),
        await lib.get(from + "/to-own", { refusals: true }), await lib.get(from + "/dead")]`,
    );
    expect(out).toMatchObject([
      { status: 200, finalUrl: `${from}/robots.txt` },
      { status: 200, finalUrl: `${to}/open`, body: "<title>/open</title>" },
      null,
      { refused: "disallowed", status: 0, finalUrl: `${to}/closed` },
      { refused: "disallowed", finalUrl: `${from}/own` },
      null,
    ]);
    expect(asked("to")).toEqual(["/robots.txt", "/open"]);
    expect(asked("from")).not.toContain("/own");
    spaced();
  }, 60_000);

  it("gives a refusal of a client's robots.txt to the vendor that keeps it, not the client", async () => {
    const out = await run<unknown>(
      "polite.mjs",
      `const told = [];
       const { whenRefused } = await import(${JSON.stringify(pathToFileURL(join(tree.scripts, "lib/polite-request.mjs")).href)});
       whenRefused((url) => told.push(url));
       const client = from.replace("127.0.0.1", "127.0.0.5") + "/robots.txt";
       return { got: await lib.get(client, { refusals: true }), told };`,
    );
    const at = `${to}/client/robots.txt`;
    expect(out).toMatchObject({ got: { refused: "site_refused", finalUrl: at }, told: [at] });
  }, 60_000);

  it("keeps a site's Crawl-delay across a redirect on it", async () => {
    await run(
      "polite.mjs",
      `const slow = from.replace("127.0.0.1", "127.0.0.3");
       await lib.get(slow + "/robots.txt");
       return lib.get(slow + "/go");`,
    );
    const at = hits.filter((h) => h.site === "127.0.0.3");
    expect(at.map((h) => h.url)).toEqual(["/robots.txt", "/go", "/robots.txt", "/landed"]);
    // Four seconds are waited, not the usual two. The first page's own wait is the caller's, who has just read the delay.
    expect(at[2]!.at - at[1]!.at).toBeGreaterThan(3_000);
    expect(at[3]!.at - at[2]!.at).toBeGreaterThan(3_000);
  }, 60_000);

  it("asks again for a robots.txt that gave no answer once", async () => {
    const out = await run<({ body: string } | null)[]>(
      "polite.mjs",
      `return [await lib.get(from + "/to-flaky"), await lib.get(from + "/to-flaky")]`,
    );
    expect(out[0]).toBeNull();
    expect(out[1]!.body).toBe("page");
  }, 60_000);
});
