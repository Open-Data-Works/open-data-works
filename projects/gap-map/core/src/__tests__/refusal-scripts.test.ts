// What the scripts that ask governments' sites do when one refuses them in the middle of a run: which
// host is written down, what is still asked and what is reported. The sites are a fake fetch.
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runNode, scriptRig } from "./script-run.js";

const { TREE, SCRIPTS, answersRunMarker } = scriptRig();

describe("a site refuses a script halfway", { timeout: 30_000 }, () => {
  let api: Server;
  let port = 0;
  /** The addresses sent to POST /admin/sites/refused. */
  const refused: string[] = [];
  const asked = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  const preload = join(TREE, "fake-sites.mjs");
  const log = join(TREE, "sites.log");
  const file = (name: string, rows: (string | number)[][]) => {
    writeFileSync(join(TREE, name), rows.map((r) => r.join("\t")).join("\n"));
    return join(TREE, name);
  };

  beforeAll(async () => {
    // FAKE_ANSWERS: address -> a status, or where it redirects to. Anything else is a page.
    writeFileSync(
      preload,
      `import { appendFileSync } from "node:fs";
       const real = globalThis.fetch;
       const timer = globalThis.setTimeout;
       globalThis.setTimeout = (fn, ms, ...a) => timer(fn, ms <= 6000 ? 0 : ms, ...a);
       const answers = JSON.parse(process.env.FAKE_ANSWERS);
       const text = "Town of Testing agendas minutes budget ".repeat(20);
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         appendFileSync(process.env.FAKE_LOG, u.href + "\\n");
         const a = answers[u.href];
         const reply = (body, more) => {
           const res = new Response(body, { headers: { "content-type": "text/html" }, ...more });
           Object.defineProperty(res, "url", { value: u.href });
           return res;
         };
         if (typeof a === "string") return reply(null, { status: 302, headers: { location: a } });
         if (a) return reply("<html>Denied</html>", { status: a });
         if (/robots.txt|sitemap.xml/.test(u.pathname)) return reply("none", { status: 404 });
         return reply("<html><title>Town</title><body>" + text + "</body></html>");
       };`,
    );
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let text = "";
      req.on("data", (d: Buffer) => (text += d.toString()));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/admin/sites/refusing") return void res.end('{"sites":[]}');
        const late = req.url === "/admin/sites/refused";
        if (late) refused.push((JSON.parse(text) as { url: string }).url);
        // Slow enough to be cut off by an exit that does not wait for it.
        setTimeout(() => res.end('{"recorded":true,"inserted":1}'), late ? 200 : 0);
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    refused.length = 0;
    writeFileSync(log, "");
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });
  const run = (script: string, args: string[], answers: Record<string, number | string>) =>
    runNode([join(SCRIPTS, script), ...args], TREE, {
      NODE_OPTIONS: `--import ${preload}`,
      ADMIN_SECRET: "x",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      FAKE_LOG: log,
      FAKE_ANSWERS: JSON.stringify(answers),
    });
  const reportsOf = (out: string) =>
    (JSON.parse(readFileSync(out, "utf8")) as { reports: Record<string, unknown>[] }).reports;

  it("essentials-crawl: a refused sitemap ends the crawl, which is not a whole one", async () => {
    const sites = file("sites.tsv", [["1", 10, "https://a.example/"]]);
    const out = join(TREE, "crawl.json");
    await run("essentials-crawl.mjs", ["--sites", sites, "--out", out], {
      "https://a.example/sitemap.xml": 403,
    });
    expect(reportsOf(out)).toMatchObject([
      { site_access: "partial", refused_url: "https://a.example/sitemap.xml" },
    ]);
    expect(asked().at(-1)).toBe("https://a.example/sitemap.xml");
    expect(refused).toEqual(["https://a.example/sitemap.xml"]);
  });

  it("essentials-crawl: a second website on the host is not asked, nor called unreachable", async () => {
    const sites = file("sites.tsv", [
      ["1", 10, "https://a.example/one"],
      ["2", 20, "https://a.example/two"],
    ]);
    const out = join(TREE, "crawl.json");
    const args = ["--sites", sites, "--out", out, "--concurrency", "1"];
    const r = await run("essentials-crawl.mjs", args, { "https://a.example/one": 403 });
    expect(reportsOf(out)).toMatchObject([{ government_id: "1", site_access: "blocked_waf" }]);
    expect(asked().join()).not.toContain("/two");
    expect(r.stderr).toContain("1 not asked");
  });

  it("essentials-verify: another site's wall says nothing about the page's own site", async () => {
    const rows = ["go", "b"].map((p, i) => [
      ...[i + 1, "1", 10, "elections", `https://a.example/${p}`, "https://a.example/"],
    ]);
    const out = join(TREE, "verify.json");
    const args = ["--locations", file("locs.tsv", rows), "--out", out, "--no-render"];
    await run("essentials-verify.mjs", args, {
      "https://a.example/go": "https://vendor.example/x",
      "https://vendor.example/x": 403,
    });
    expect(reportsOf(out)).toMatchObject([
      { access: "blocked_waf", final_url: "https://vendor.example/x" },
      { access: "ok", final_url: "https://a.example/b" },
    ]);
    expect(refused).toEqual(["https://vendor.example/x"]);
  });

  it("essentials-verify: the pages left after a wall are reported as not asked", async () => {
    const rows = ["a", "b"].map((p, i) => [
      ...[i + 1, "1", 10, "elections", `https://a.example/${p}`, "https://a.example/"],
    ]);
    const out = join(TREE, "verify.json");
    const args = ["--locations", file("locs.tsv", rows), "--out", out, "--no-render"];
    await run("essentials-verify.mjs", args, { "https://a.example/a": 403 });
    const reports = reportsOf(out);
    expect(reports).toMatchObject([{ status: 403 }, { access: "blocked_waf", asked: false }]);
    expect(reports[0]).not.toHaveProperty("asked");
    expect(asked()).not.toContain("https://a.example/b");
  });

  it("check-fetch: a plain 403 for robots.txt is no refusal of the site, a page's is", async () => {
    const fetchOf = (n: number, answers: Record<string, number>) =>
      run(
        "check-fetch.mjs",
        [...["--out", join(TREE, "cf"), "--stops", join(TREE, `s${n}`)], "https://a.example/p"],
        answers,
      );
    await fetchOf(1, { "https://a.example/robots.txt": 403 });
    expect(refused).toEqual([]);
    await fetchOf(2, { "https://a.example/robots.txt": 429 });
    expect(refused).toEqual(["https://a.example"]);
    await fetchOf(3, { "https://a.example/p": 403 });
    expect(refused).toEqual(["https://a.example", "https://a.example/p"]);
  });

  it("meetings-link-sweep: writes a refusal down before it exits", async () => {
    const urls = file("urls.json", [[JSON.stringify(["https://a.example/m"])]]);
    await run("meetings-link-sweep.mjs", ["--urls", urls], { "https://a.example/m": 403 });
    expect(refused).toEqual(["https://a.example/m"]);
  });
});
