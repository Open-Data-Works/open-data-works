// End-to-end checks of the page checks: essentials-verify.mjs (hang protection, rendering) and essentials-wave.mjs.
// Run as child processes against a local server or stub children: no network and no admin key. Most
// of the time is the scripts' own polite waiting, so files run side by side: keep each well under
// the length of the longest one instead of adding to it.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkPage } from "../essentials-verify.js";
import { runNode, scriptRig } from "./script-run.js";

const { TREE, SCRIPTS } = scriptRig();

describe("essentials-verify.mjs dry run", { timeout: 30_000 }, () => {
  let server: Server;
  let port = 0;
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? "");
      if (req.url === "/robots.txt" && req.headers.host?.startsWith("127.0.0.98")) {
        res.statusCode = 403;
        res.end("<title>Access Denied</title>");
        return;
      }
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
      if (req.url === "/walled") {
        res.end(`<title>Portal</title><div class="captcha"></div>`);
        return;
      }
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

  it("sends the page it called a block, so that the block can be proven", async () => {
    const dir = mkdtempSync(join(tmpdir(), "verify-"));
    const out = join(dir, "out.json");
    const url = `http://127.0.0.1:${port}/walled`;
    const byRobots = `http://127.0.0.98:${port}/agendas`;
    writeFileSync(
      join(dir, "locs.tsv"),
      `1\tg1\t9\tmeetings\t${url}\n2\tg2\t9\tmeetings\t${byRobots}`,
    );
    const r = await runNode(
      [
        join(SCRIPTS, "essentials-verify.mjs"),
        ...["--locations", join(dir, "locs.tsv"), "--out", out],
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: { location_id: number }[];
    };
    expect(reports.sort((a, b) => a.location_id - b.location_id)).toEqual([
      expect.objectContaining({
        access: "blocked_waf",
        status: 200,
        body: "",
        wall_body: `<title>Portal</title><div class="captcha"></div>`,
      }),
      expect.objectContaining({
        access: "blocked_waf",
        wall_body: "<title>Access Denied</title>",
        wall_robots_status: 403,
      }),
    ]);
  });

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

describe("essentials-wave.mjs watchdog", { timeout: 30_000 }, () => {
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

describe(
  "verify renders a budget page before a guard rejects it (tasks/odw-budget-rendered-check)",
  { timeout: 30_000 },
  () => {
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
          res.end(
            req.url === "/moved" ? office("moved here") : `document.title += " [far script]"`,
          );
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
           const open = { ruleSets: [[]], delayMs: 2000 };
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
        const closed = { ruleSets: [[{ allow: false, path: "/" }]] };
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
  },
);
