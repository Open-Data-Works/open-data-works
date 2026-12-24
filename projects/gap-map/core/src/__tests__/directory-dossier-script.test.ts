// End to end: scripts/directory-dossier.mjs against a local api and a local site, no network and
// no admin key. It reads robots.txt first, fetches each URL once per run (the county's homepage is
// shared by two governments), never writes to the api, and auto-skips only the walled government.
// Puts a build of core in a temporary copy of the tree, as script-run.ts does.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyCoreBuild } from "./script-tree.js";

const CORE = resolve(__dirname, "../..");
/** A small town's homepage the verifier's rules accept (standard search, step 3). */
const CLYDE_PARK_HOME = `<html><head><title>Town of Clyde Park, Montana | Official Website</title></head>
<body><h1>Town of Clyde Park</h1><p>Welcome to the official website of the Town of Clyde Park,
Park County, Montana.</p><nav><a href="/council">Town Council</a> <a href="/agendas">Agendas and
Minutes 2026</a> <a href="/clerk">Town Clerk</a> <a href="/water">Water and Sewer Department</a>
<a href="/ordinances">Ordinances</a> <a href="/budget">Budget</a></nav><p>Town Hall, 210 Main St,
Clyde Park, MT 59018. Council meets the second Monday of each month.</p></body></html>`;
const TREE = mkdtempSync(join(tmpdir(), "gapmap-dossier-"));
const SCRIPTS = join(TREE, "scripts");

let api: Server;
let site: Server;
let apiBase = "";
let siteBase = "";
const apiCalls: { method: string; url: string }[] = [];
const siteHits: string[] = [];

beforeAll(async () => {
  cpSync(resolve(CORE, "../scripts"), SCRIPTS, { recursive: true });
  copyCoreBuild(join(TREE, "core"));

  site = createServer((req, res) => {
    const url = req.url ?? "";
    siteHits.push(url);
    const html = (body: string) => {
      res.setHeader("content-type", "text/html");
      res.end(body);
    };
    if (url === "/robots.txt") return void res.end("User-agent: *\nDisallow: /private/\n");
    if (url === "/walled") {
      res.statusCode = 403;
      return void res.end("Forbidden");
    }
    if (url === "/town")
      return void html(
        `<title>Town of Clyde Park, Montana</title><a href="/m/2025.pdf">Minutes 2025</a>`,
      );
    if (url === "/county/")
      return void html(
        `<title>Park County</title><a href="/county/clyde-park">Town of Clyde Park</a>
         <a href="/private/bryant">Township of Bryant</a>`,
      );
    if (url === "/county/clyde-park")
      return void html(`<title>Town of Clyde Park | Park County</title>`);
    if (url.startsWith("/probe/") && decodeURIComponent(url).includes("clydeparktown.org"))
      return void html(CLYDE_PARK_HOME);
    if (url.startsWith("/wiki/Clyde_Park,_Montana"))
      return void html(
        `<table class="infobox"><tr><th class="infobox-label">Website</th><td><a href="${siteBase}/town/">site</a></td></tr></table>`,
      );
    res.statusCode = 404;
    res.end("not found");
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  siteBase = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  api = createServer((req, res) => {
    apiCalls.push({ method: req.method ?? "", url: req.url ?? "" });
    res.setHeader("content-type", "application/json");
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/admin/sites/refusing") return void res.end('{"sites":[]}');
    if (u.pathname === "/admin/sites/refused") return void res.end('{"recorded":true}');
    if (u.pathname === "/admin/websites/research-queue") {
      const govs = [
        {
          id: "100001",
          name: "TOWNSHIP OF BRYANT",
          gov_type: "township",
          state: "MT",
          county_name: "PARK",
          population: 340,
          candidates: [
            {
              // Another host than the rest: a refusal ends the whole host.
              url: `${siteBase.replace("127.0.0.1", "localhost")}/walled`,
              source: "census",
              verdict: "inconclusive",
              reason: "blocked:403",
            },
          ],
          absences: [],
        },
        {
          id: "100002",
          name: "TOWN OF CLYDE PARK",
          gov_type: "municipal",
          state: "MT",
          county_name: "PARK",
          population: 330,
          candidates: [
            {
              url: `${siteBase}/town`,
              source: "wikidata",
              verdict: "unreachable",
              reason: "network:dns",
            },
          ],
          absences: [{ publisher: "directory_mt_cities", note: null }],
        },
      ];
      const ids = u.searchParams.get("ids");
      return void res.end(
        JSON.stringify({ items: ids ? govs.filter((g) => ids.split(",").includes(g.id)) : govs }),
      );
    }
    if (u.pathname === "/admin/governments")
      return void res.end(
        JSON.stringify({
          governments: [{ id: "9", county_name: "PARK", website_url: `${siteBase}/county/` }],
        }),
      );
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
}, 120_000);

afterAll(() => {
  for (const s of [api, site]) {
    if (!s) continue;
    s.closeAllConnections();
    s.close();
  }
  rmSync(TREE, { recursive: true, force: true });
});

function run(
  args: string[],
  cwd: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "test-key" };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

describe("directory-dossier.mjs", () => {
  it("builds dossiers politely, reads only, and auto-skips only the walled government", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dossier-"));
    const out = join(dir, "out");
    const skipsFile = join(dir, "r36.json");
    // An earlier round's results file: its skip note is shown in the dossier.
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      skipsFile,
      JSON.stringify({
        items: [],
        none: [],
        skipped: [{ government_id: "100002", note: "MTAS walls 403" }],
      }),
    );
    const r = await run(
      [
        join(SCRIPTS, "directory-dossier.mjs"),
        "--stops",
        join(dir, "stops"),
        "--api",
        apiBase,
        "--out",
        out,
        "--probe-limit",
        "0",
        "--wikipedia-origin",
        siteBase,
        "--skips",
        skipsFile,
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split("\n").pop()!)).toMatchObject({
      governments: 2,
      auto_skip: 1,
      to_model: 1,
    });

    // Only the walled township is skipped; the town (its site names it) goes to the model.
    const skips = JSON.parse(readFileSync(join(out, "auto-skips.json"), "utf8")) as {
      items: unknown[];
      none: unknown[];
      skipped: { government_id: string; note: string }[];
    };
    expect(skips.items).toEqual([]);
    expect(skips.none).toEqual([]);
    expect(skips.skipped.map((s) => s.government_id)).toEqual(["100001"]);
    expect(skips.skipped[0]!.note).toContain("/walled");

    const md = readFileSync(join(out, "dossiers.md"), "utf8");
    expect(md).toContain("Town of Clyde Park, Montana");
    expect(md).toContain("newest agenda/minutes 2025");
    expect(md).toContain("[county_page]");
    expect(md).toContain("MTAS walls 403");
    expect(md).toContain("directory_mt_cities");
    expect(md).toContain("NOT CHECKED: web search");
    expect(md).toContain("Wikipedia: no article at"); // the township's article is a 404

    // robots.txt first; nothing robots.txt disallows; each URL once in the run.
    expect(siteHits[0]).toBe("/robots.txt");
    expect(siteHits.filter((h) => h === "/robots.txt")).toHaveLength(2); // two hosts, once each
    expect(siteHits.some((h) => h.startsWith("/private/"))).toBe(false);
    const counted = siteHits.filter((h) => h !== "/robots.txt");
    expect(new Set(counted).size).toBe(counted.length);
    expect(counted).toContain("/county/");
    expect(counted).toContain("/county/clyde-park");

    // The site that refused is written down for every reader, once.
    expect(apiCalls.filter((c) => c.url === "/admin/sites/refused")).toHaveLength(1);

    // Besides, the api is only read.
    expect(apiCalls.every((c) => c.method === "GET" || /^\/admin\/sites\/refus/.test(c.url))).toBe(
      true,
    );
  }, 90_000);

  it("--standard: resolves before probing, tries the platforms, settles a site the rules accept", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dossier-"));
    const out = join(dir, "out");
    const { writeFileSync } = await import("node:fs");
    const resolveFile = join(dir, "dns.json");
    // Only one likely host resolves: the only probe fetched.
    writeFileSync(resolveFile, JSON.stringify({ "clydeparktown.org": true }));
    apiCalls.length = 0;
    siteHits.length = 0;
    const r = await run(
      [
        join(SCRIPTS, "directory-dossier.mjs"),
        "--stops",
        join(dir, "stops"),
        "--api",
        apiBase,
        "--out",
        out,
        "--ids",
        "100002",
        "--before",
        "now",
        "--standard",
        "--platform-labels",
        "1",
        "--resolve-file",
        resolveFile,
        "--stub-origin",
        siteBase,
        "--wikipedia-origin",
        siteBase,
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split("\n").pop()!)).toMatchObject({
      governments: 1,
      settled: { website: 1, skip: 0, model: 0 },
    });
    const probes = siteHits.filter((h) => h.startsWith("/probe/"));
    expect(probes.map(decodeURIComponent)).toEqual(["/probe/https://clydeparktown.org/"]);
    expect(siteHits.filter((h) => h.startsWith("/platform/"))).toHaveLength(4);

    const std = JSON.parse(readFileSync(join(out, "standard.json"), "utf8")) as {
      version: string;
      governments: {
        settlement: { action: string; url: string };
        steps: Record<string, { checked: number }>;
        queries: string[];
        ms: number;
      }[];
    };
    expect(std.version).toBe("standard-search-v2");
    const g = std.governments[0]!;
    expect(g.settlement).toMatchObject({ action: "website" });
    // Both the earlier candidate and the probe page pass the rules; the higher score wins.
    expect(g.settlement.url).toBe(`${siteBase}/town`);
    expect(g.steps.address_probes!.checked).toBe(1);
    expect(g.steps.hosting_platforms!.checked).toBe(4);
    expect(g.queries).toHaveLength(4);
    expect(g.ms).toBeGreaterThan(0);
    // A results file under source standard_search: propose records it so, never as research (ai).
    const settled = JSON.parse(readFileSync(join(out, "settled.json"), "utf8")) as {
      source: string;
      items: { government_id: string; note: string }[];
    };
    expect(settled.source).toBe("standard_search");
    expect(settled.items.map((i) => i.government_id)).toEqual(["100002"]);
    expect(settled.items[0]!.note).toContain("(candidate)");
    // Settled by script: nothing is left for step 4, and nothing was written.
    const step4 = readFileSync(join(out, "step4.md"), "utf8");
    expect(step4).not.toContain("## 100002");
    // The rules come first, whatever is left for step 4.
    expect(step4).toContain("rulings/lapsed-domains");
    expect(step4).toContain("not_searched");
    const waves = JSON.parse(readFileSync(join(out, "step4-waves.json"), "utf8")) as {
      version: string;
      governments_per_researcher: number;
      researchers_per_wave: number;
      waves: string[][][];
    };
    expect(waves).toMatchObject({
      version: "standard-search-v2",
      governments_per_researcher: 13,
      researchers_per_wave: 3,
      waves: [],
    });
    expect(apiCalls.every((c) => c.method === "GET" || /^\/admin\/sites\/refus/.test(c.url))).toBe(
      true,
    );
  }, 120_000);

  it("--standard: when no likely host resolves, address_probes records the DNS result as its gap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dossier-"));
    const out = join(dir, "out");
    const { writeFileSync } = await import("node:fs");
    const resolveFile = join(dir, "dns.json");
    writeFileSync(resolveFile, JSON.stringify({}));
    const r = await run(
      [
        join(SCRIPTS, "directory-dossier.mjs"),
        "--stops",
        join(dir, "stops"),
        "--api",
        apiBase,
        "--out",
        out,
        "--ids",
        "100002",
        "--before",
        "now",
        "--standard",
        "--platform-labels",
        "1",
        "--resolve-file",
        resolveFile,
        "--stub-origin",
        siteBase,
        "--wikipedia-origin",
        siteBase,
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const std = JSON.parse(readFileSync(join(out, "standard.json"), "utf8")) as {
      governments: { steps: Record<string, { checked: number; gaps: string[] }> }[];
    };
    const probes = std.governments[0]!.steps.address_probes!;
    expect(probes.checked).toBe(0);
    // A step that checked nothing must say why, or the api refuses the not found.
    expect(probes.gaps).toHaveLength(1);
    expect(probes.gaps[0]).toMatch(/^address probe: 0 of \d+ likely hosts resolve \(DNS\)$/);
  }, 120_000);

  it("refuses a replay without --before, which would show the round's own answers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dossier-"));
    apiCalls.length = 0;
    const r = await run(
      [
        join(SCRIPTS, "directory-dossier.mjs"),
        "--stops",
        join(dir, "stops"),
        "--api",
        apiBase,
        "--out",
        join(dir, "out"),
        "--ids",
        "100002",
      ],
      dir,
    );
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--before");
    expect(apiCalls).toEqual([]);
  }, 30_000);

  it("replays named governments with --ids", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dossier-"));
    apiCalls.length = 0;
    const r = await run(
      [
        join(SCRIPTS, "directory-dossier.mjs"),
        "--stops",
        join(dir, "stops"),
        "--api",
        apiBase,
        "--out",
        join(dir, "out"),
        "--ids",
        "100002",
        "--before",
        "2026-12-09T00:25:00Z",
        "--probe-limit",
        "0",
        "--wikipedia-origin",
        siteBase,
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    expect(apiCalls[0]!.url).toBe(
      "/admin/websites/research-queue?ids=100002&before=2026-12-09T00%3A25%3A00Z",
    );
    const d = JSON.parse(readFileSync(join(dir, "out", "dossiers.json"), "utf8")) as {
      dossiers: { subject: { id: string } }[];
    };
    expect(d.dossiers.map((x) => x.subject.id)).toEqual(["100002"]);
  }, 90_000);
});
