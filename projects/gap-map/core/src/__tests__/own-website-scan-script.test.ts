// scripts/own-website-scan.mjs against a local api with made-up places. No network.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ownSiteLeads, type GovernmentIdentity } from "../website-assess.js";
import { runNode } from "./script-run.js";
import { buildScriptTree } from "./script-tree.js";

const COUNTY = "https://www.thornbury.gov";
const row = (id: string, name: string, gov_type: string, website_url: string) => ({
  government_id: id,
  name,
  gov_type,
  state: "OH",
  population: Number(id) * 100,
  website_status: "found",
  website_url,
});
const rows = [
  row("1", "COUNTY OF THORNBURY", "county", `${COUNTY}/`),
  row("2", "TOWN OF OAKMERE", "municipal", `${COUNTY}/360/Town-of-Oakmere`),
  row("3", "CITY OF FOXDALE", "municipal", `${COUNTY}/?page=foxdale`),
  row("4", "VILLAGE OF NORWICK", "municipal", "https://www.norwick.example/home"),
  row("5", "CITY OF UPTON", "municipal", `${COUNTY}/361/City-of-Upton`),
  row("6", "CITY OF ASHBY", "municipal", `${COUNTY}/362/City-of-Ashby`),
  row("7", "CITY OF ELMORE", "municipal", `${COUNTY}/363/City-of-Elmore`),
];
// What the last check met there: a refusal, and a challenge page answered with 200.
const met: Record<string, { http_status: number; reasons: string }> = {
  "6": { http_status: 403, reasons: '["blocked:http_403"]' },
  "7": { http_status: 200, reasons: '["blocked:challenge"]' },
};
const page: Record<string, string> = {
  "12": `<a href="https://www.townofoakmere.org/">Town of Oakmere</a>`,
  "13": `<a href="https://www.foxdalechamber.example/">Foxdale Chamber of Commerce</a>`,
};

let tree: ReturnType<typeof buildScriptTree>;
let server: Server;
let api = "";
const asked: string[] = [];
beforeAll(async () => {
  tree = buildScriptTree();
  server = createServer((req, res) => {
    const path = req.url ?? "";
    asked.push(`${req.method} ${path}`);
    const id = /stored-pages\/(\d+)$/.exec(path)?.[1];
    const items = rows.map((r) => ({
      id: 10 + Number(r.government_id),
      government_id: r.government_id,
      url: r.website_url,
      final_url: r.website_url,
      http_status: 200,
      reasons: null,
      ...met[r.government_id],
      audited: 0,
    }));
    const body = id
      ? page[id] && { id, body: page[id] }
      : path.startsWith("/admin/export/page")
        ? { rows, next_after: null }
        : { items, next_after: null };
    res.statusCode = body ? 200 : 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body ?? { error: "no stored page for this candidate" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);
afterAll(() => {
  server.close();
  tree.cleanup();
});

describe("own-website-scan.mjs", { timeout: 30_000 }, () => {
  const run = (...more: string[]) =>
    runNode([join(tree.scripts, "own-website-scan.mjs"), "--pause-ms", "0", ...more], tmpdir(), {
      GAPMAP_API_URL: api,
      ADMIN_SECRET: "x".repeat(32),
    });

  it("lists the town whose page on the county's site links its own website, and only reads", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "own-website-")), "leads.json");
    const r = await run("--out", out);
    expect(r.code, r.stderr).toBe(0);
    // Upton's page is not stored: counted as missing, never as "no lead".
    expect(JSON.parse(r.stdout)).toEqual({
      in_scope: 5,
      read: 2,
      missing: 1,
      unreadable: 2,
      towns_with_a_lead: 1,
    });
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual([
      {
        government_id: "2",
        name: "TOWN OF OAKMERE",
        state: "OH",
        population: 200,
        candidate_id: 12,
        website_url: `${COUNTY}/360/Town-of-Oakmere`,
        links: [
          { url: "https://www.townofoakmere.org/", text: "town of oakmere", other_kind: false },
        ],
      },
    ]);
    expect(asked.every((a) => a.startsWith("GET "))).toBe(true);
    // Norwick's page is on its own site: never read.
    expect(asked.some((a) => a.endsWith("/14"))).toBe(false);
  });

  it("takes the export rows from a file instead of reading them again", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "own-website-")), "rows.json");
    writeFileSync(file, JSON.stringify(rows));
    asked.length = 0;
    const r = await run("--rows", file);
    expect(JSON.parse(r.stdout)).toMatchObject({ towns_with_a_lead: 1 });
    expect(asked.some((a) => a.includes("/export/page"))).toBe(false);
  });

  it("refuses to write the leads inside the repository", async () => {
    const r = await run("--out", resolve(tree.scripts, "leads.json"));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("outside the repository");
  });
});

describe("ownSiteLeads", () => {
  const town: GovernmentIdentity = { name: "TOWN OF OAKMERE", gov_type: "municipal", state: "OH" };
  const leads = (html: string) => ownSiteLeads(town, html, `${COUNTY}/360/Town-of-Oakmere`);
  const link = (href: string, text: string) =>
    leads(`<footer><a href="${href}">${text}</a></footer>`).map((l) => l.url);

  it("reads the ways a county's page names a town's own site", () => {
    const own = "https://www.townofoakmere.org/";
    for (const text of ["Town of Oakmere", "Website", "Oakmere's website", own])
      expect(link(own, text), text).toEqual([own]);
    // The host need not carry the name when the words say whose site it is.
    expect(link("https://toohio.example/", "Town Website")).toEqual(["https://toohio.example/"]);
    const hosted = "https://oakmere.wordpress.com/about/";
    expect(link(hosted, "Oakmere's website")).toEqual([hosted]);
    // A long page's links count to its end.
    expect(leads(`${" ".repeat(400_000)}<a href="${own}">Town Website</a>`)).toHaveLength(1);
  });

  it("marks a link that names another kind of government", () => {
    const [lead] = leads(`<a href="https://www.oakmere.example/">City Website</a>`);
    expect(lead).toMatchObject({ otherKind: true });
  });

  it("leaves other sites alone", () => {
    expect(link("https://www.oakmerechamber.example/", "Oakmere Chamber of Commerce")).toEqual([]);
    expect(link("https://www.elsewhere.example/", "Website")).toEqual([]);
    expect(link("https://www.facebook.com/oakmere", "Town of Oakmere")).toEqual([]);
    expect(link("https://www.oakmere.example/parks", "Town of Oakmere")).toEqual([]);
    expect(link(`${COUNTY}/`, "Town Website")).toEqual([]);
  });
});
