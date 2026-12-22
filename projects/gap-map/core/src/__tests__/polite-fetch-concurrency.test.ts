// scripts/lib/polite-fetch.mjs under concurrent callers (directory-dossier.mjs --concurrency):
// robots.txt is read once per origin, and requests to one host stay one at a time, spaced.
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
let site: Server;
let base = "";
const hits: { path: string; at: number }[] = [];

beforeAll(async () => {
  tree = buildScriptTree();
  site = createServer((req, res) => {
    hits.push({ path: req.url ?? "", at: Date.now() });
    if (req.url === "/robots.txt") return void res.end("User-agent: *\nAllow: /\n");
    res.setHeader("content-type", "text/html");
    res.end("<title>ok</title>");
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
}, 120_000);

afterAll(() => {
  site.closeAllConnections();
  site.close();
  tree.cleanup();
});

/** Runs the code in its own Node process (vitest cannot import from the temporary tree). */
function inNode(code: string): Promise<unknown> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  return new Promise((done, fail) => {
    execFile(
      process.execPath,
      ["--input-type=module", "-e", code],
      { env },
      (err, stdout, stderr) => {
        if (err) fail(new Error(stderr || err.message));
        else done(JSON.parse(stdout));
      },
    );
  });
}

describe("politeFetch, concurrent callers", () => {
  it("reads robots.txt once and keeps one request at a time per host, spaced", async () => {
    const module = pathToFileURL(join(tree.scripts, "lib/polite-fetch.mjs")).href;
    const out = (await inNode(`
      import { createPoliteFetcher } from ${JSON.stringify(module)};
      const { politeFetch } = createPoliteFetcher({ minDelayMs: 300 });
      const urls = ["/a", "/b", "/c"].map((p) => ${JSON.stringify(base)} + p);
      const out = await Promise.all(urls.map((u) => politeFetch(u)));
      console.log(JSON.stringify(out.map((o) => ({ outcome: o.outcome }))));`)) as {
      outcome: string;
    }[];
    expect(out.map((o) => o.outcome)).toEqual(["fetched", "fetched", "fetched"]);
    expect(hits.filter((h) => h.path === "/robots.txt")).toHaveLength(1);
    const pages = hits.filter((h) => h.path !== "/robots.txt").map((h) => h.at);
    for (let i = 1; i < pages.length; i++)
      expect(pages[i]! - pages[i - 1]!).toBeGreaterThanOrEqual(290);
  }, 30_000);
});
