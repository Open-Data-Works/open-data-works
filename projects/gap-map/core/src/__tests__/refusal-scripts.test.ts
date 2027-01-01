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
  const notes: { url: string; status?: number; body?: string }[] = [];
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
       globalThis.setTimeout = (fn, ms, ...a) => timer(fn, ms <= Number(process.env.FAKE_FAST_MS) ? 0 : ms, ...a);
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
         if (a?.page) return reply(a.page);
         if (a?.waf) return reply("<html>Hi</html>", { headers: { "content-type": "text/html", "cf-mitigated": a.waf } });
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
        if (late) {
          notes.push(JSON.parse(text) as { url: string });
          refused.push(notes.at(-1)!.url);
        }
        // Slow enough to be cut off by an exit that does not wait for it.
        setTimeout(() => res.end('{"recorded":true,"inserted":1}'), late ? 200 : 0);
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    refused.length = 0;
    notes.length = 0;
    writeFileSync(log, "");
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });
  const run = (
    script: string,
    args: string[],
    answers: Record<string, number | string | { page: string } | { waf: string }>,
    fastMs = 6000,
  ) =>
    runNode([join(SCRIPTS, script), ...args], TREE, {
      NODE_OPTIONS: `--import ${preload}`,
      ADMIN_SECRET: "x",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      FAKE_LOG: log,
      FAKE_FAST_MS: String(fastMs),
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

  it("a dry run says that it wrote a refusal down, with the page when the status is no refusal", async () => {
    const urls = ["https://a.example/one", "https://b.example/two", "https://c.example/three"];
    const rows = urls.map((u, i) => [i + 1, String(i + 1), 10, "meetings", u, ""]);
    const out = join(TREE, "dry.json");
    const args = ["--locations", file("dry.tsv", rows), "--out", out];
    const page = "<html><title>Just a moment...</title></html>";
    const r = await run("essentials-verify.mjs", args, { [urls[0]!]: 403, [urls[1]!]: { page } });
    expect(notes.sort((a, b) => a.url.localeCompare(b.url))).toEqual([
      { url: urls[0], status: 403 },
      { url: urls[1], status: 200, body: page },
    ]);
    expect(r.stderr).toContain(
      "refused by a.example (HTTP 403): to be written down, dry run or not",
    );
    expect(r.stderr).toContain("dry run: no result posted, but 2 of 2 refusal(s) met written down");
    notes.length = 0;
    const clean = await run("essentials-verify.mjs", args, {});
    expect(clean.stderr).toContain("dry run: nothing posted");
    expect(notes).toEqual([]);
  });

  it("essentials-verify --slow-sites: asks one vendor's pages alone, and none after a refusal", async () => {
    const page = (town: string) => `https://${town}.iqm2.com/Citizens/Default.aspx`;
    const urls = [
      "https://www.sample.gov/meetings",
      page("onetown"),
      page("twotown"),
      page("last"),
    ];
    const rows = urls.map((u, i) => [i + 1, String(i + 1), 10, "meetings", u, ""]);
    const out = join(TREE, "slow.json");
    const args = ["--locations", file("slow.tsv", rows), "--slow-sites", "--out", out];
    const r = await run("essentials-verify.mjs", args, { [page("twotown")]: 403 }, 800_000);
    expect(reportsOf(out)).toMatchObject([
      { location_id: 2, access: "ok", status: 200 },
      { location_id: 3, access: "blocked_waf", status: 403, body: "" },
    ]);
    const robots = (town: string) => `https://${town}.iqm2.com/robots.txt`;
    expect(asked()).toEqual([
      robots("onetown"),
      page("onetown"),
      robots("twotown"),
      page("twotown"),
    ]);
    expect(r.stderr).toContain("2 not asked");
    expect(refused).toEqual([page("twotown")]);
  });

  it("a site whose robots.txt leads to one that refused is no answer, not left in the queue", async () => {
    const sites = file("sites.tsv", [
      ["1", 10, "https://b.example/"],
      ["2", 20, "https://a.example/"],
    ]);
    const out = join(TREE, "crawl.json");
    const answers = {
      "https://b.example/": 403,
      "https://a.example/robots.txt": "https://b.example/robots.txt",
    };
    const args = ["--sites", sites, "--out", out, "--concurrency", "1"];
    const r = await run("essentials-crawl.mjs", args, answers);
    expect(r.stderr).not.toContain("not asked");
    const rows = ["b", "a"].map((h, i) => [
      ...[i + 1, String(i + 1), 10, "elections", `https://${h}.example/`, `https://${h}.example/`],
    ]);
    const verify = ["--locations", file("locs.tsv", rows), "--no-render", "--concurrency", "1"];
    const v = await run("essentials-verify.mjs", [...verify, "--out", out], answers);
    expect(v.stderr).not.toContain("not asked");
  });

  it("essentials-crawl: the vendor's host a site lands on is the site's own", async () => {
    const sites = file("sites.tsv", [["1", 10, "https://d.example/"]]);
    const out = join(TREE, "crawl.json");
    const vendor = "https://tx-town.civicplus.com";
    await run("essentials-crawl.mjs", ["--sites", sites, "--out", out], {
      "https://d.example/": `${vendor}/`,
      "https://d.example/sitemap.xml": `${vendor}/sitemap.xml`,
      [`${vendor}/sitemap.xml`]: 403,
    });
    expect(reportsOf(out)).toMatchObject([
      { site_access: "partial", refused_url: `${vendor}/sitemap.xml` },
    ]);
  });

  it("essentials-standard-check: a second website on the host is left out, not called blocked", async () => {
    const site = (id: string, path: string) => ({
      ...{ id, website_candidate_id: Number(id) * 10, categories: ["elections"] },
      website_url: `https://c.example/${path}`,
    });
    const sites = file("sites.json", [[JSON.stringify([site("1", "one"), site("2", "two")])]]);
    const out = join(TREE, "standard.json");
    await run("essentials-standard-check.mjs", ["--sites", sites, "--out", out], {
      "https://c.example/one": 403,
    });
    expect(reportsOf(out)).toMatchObject([{ government_id: "1", outcome: "blocked_waf" }]);
    expect(asked().join()).not.toContain("/two");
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

  it("meetings-link-sweep: asks no shared host, not by a redirect either", async () => {
    const urls = join(TREE, "shared.json");
    const drive = "https://drive.google.com/file/d/1/view";
    writeFileSync(urls, JSON.stringify([drive, "https://a.example/m"]));
    const answers = { "https://a.example/m": "https://go.boarddocs.com/x", [drive]: 403 };
    await run("meetings-link-sweep.mjs", ["--urls", urls], answers);
    expect(asked()).toEqual(["https://a.example/robots.txt", "https://a.example/m"]);
    expect(refused).toEqual([]);
  });

  // Sites whose robots.txt is kept by a vendor that refuses us.
  const own = (c: string) => `https://${c}.example/robots.txt`;
  const kept = (c: string) => `https://vendor.example/${c}/robots.txt`;
  const keptByVendor = {
    ...{ [own("a")]: kept("a"), [own("b")]: kept("b") },
    ...{ [kept("a")]: 403, [kept("b")]: 403 },
  };

  it.each(["1", "3"])(
    "meetings-link-sweep: a vendor that refused a client's robots.txt is asked no more (%s at a time)",
    async (n) => {
      const urls = join(TREE, "vendor.json");
      writeFileSync(urls, JSON.stringify(["a", "b", "c"].map((c) => `https://${c}.example/m`)));
      await run("meetings-link-sweep.mjs", ["--urls", urls, "--concurrency", n], {
        ...keptByVendor,
        [own("c")]: "https://cms2.revize.com/c/robots.txt", // lib/shared-hosts.mjs NOT_ASKED
      });
      expect(
        asked()
          .filter((a) => !a.includes("vendor"))
          .sort(),
      ).toEqual(["a", "b", "c"].map(own));
      expect(asked().filter((a) => a.includes("vendor"))).toHaveLength(1);
      expect(refused).toHaveLength(1);
    },
  );

  it("officials-roster-pages: nor here, and the towns' pages are not asked without their rules", async () => {
    const candidates = join(TREE, "candidates.json");
    const officials = join(TREE, "officials.json");
    const page = (c: string, gid: string) => ({ gid, url: `https://${c}.example/council` });
    writeFileSync(candidates, JSON.stringify([page("a", "1"), page("b", "2")]));
    writeFileSync(officials, "[]");
    const args = ["--probe", candidates, "--officials", officials, "--out", join(TREE, "r.json")];
    await run("officials-roster-pages.mjs", args, keptByVendor);
    expect(asked()).toEqual([own("a"), kept("a"), own("b")]);
    expect(refused).toEqual([kept("a")]);
  });

  it("meetings-link-sweep: asks no site on a server where nearly all refused us", async () => {
    const urls = join(TREE, "server.json");
    writeFileSync(urls, JSON.stringify(["https://69.16.237.9/m", "https://a.example/m"]));
    await run("meetings-link-sweep.mjs", ["--urls", urls], {});
    expect(asked()).toEqual(["https://a.example/robots.txt", "https://a.example/m"]);
  });

  it("another script's refusal by a shared host is written down as any other", async () => {
    const url = "https://drive.google.com/file/d/1/view";
    const rows = [[1, "1", 10, "elections", url, ""]];
    const args = ["--locations", file("locs.tsv", rows), "--no-render"];
    await run("essentials-verify.mjs", [...args, "--out", join(TREE, "v.json")], { [url]: 403 });
    expect(refused).toEqual([url]);
  });

  it("meetings-link-sweep: writes a refusal down before it exits", async () => {
    const urls = file("urls.json", [[JSON.stringify(["https://a.example/m"])]]);
    await run("meetings-link-sweep.mjs", ["--urls", urls], { "https://a.example/m": 403 });
    expect(refused).toEqual(["https://a.example/m"]);
  });

  it("meetings-link-sweep: a challenge named by its header is sent as one, without its page", async () => {
    const urls = file("urls.json", [[JSON.stringify(["https://a.example/m"])]]);
    await run("meetings-link-sweep.mjs", ["--urls", urls], {
      "https://a.example/m": { waf: "challenge" },
    });
    expect(notes).toEqual([{ url: "https://a.example/m", status: 200, challenge_header: true }]);
  });
});
