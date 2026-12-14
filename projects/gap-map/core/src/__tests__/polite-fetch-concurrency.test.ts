// scripts/lib/polite-fetch.mjs under concurrent callers (directory-dossier.mjs --concurrency):
// robots.txt is read once per origin, and requests to one host stay one at a time, spaced.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MODULE = pathToFileURL(resolve(__dirname, "../../../scripts/lib/polite-fetch.mjs")).href;
let site: Server;
let base = "";
const hits: { path: string; at: number }[] = [];

beforeAll(async () => {
  site = createServer((req, res) => {
    hits.push({ path: req.url ?? "", at: Date.now() });
    if (req.url === "/robots.txt") return void res.end("User-agent: *\nAllow: /\n");
    res.setHeader("content-type", "text/html");
    res.end("<title>ok</title>");
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});

afterAll(() => {
  site.closeAllConnections();
  site.close();
});

describe("politeFetch, concurrent callers", () => {
  it("reads robots.txt once and keeps one request at a time per host, spaced", async () => {
    for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"])
      delete process.env[k];
    const { createPoliteFetcher } = (await import(MODULE)) as {
      createPoliteFetcher: (o: { minDelayMs: number }) => {
        politeFetch: (u: string) => Promise<{ outcome: string }>;
      };
    };
    const { politeFetch } = createPoliteFetcher({ minDelayMs: 300 });
    const out = await Promise.all(["/a", "/b", "/c"].map((p) => politeFetch(`${base}${p}`)));
    expect(out.map((o) => o.outcome)).toEqual(["fetched", "fetched", "fetched"]);
    expect(hits.filter((h) => h.path === "/robots.txt")).toHaveLength(1);
    const pages = hits.filter((h) => h.path !== "/robots.txt").map((h) => h.at);
    for (let i = 1; i < pages.length; i++)
      expect(pages[i]! - pages[i - 1]!).toBeGreaterThanOrEqual(290);
  }, 30_000);
});
