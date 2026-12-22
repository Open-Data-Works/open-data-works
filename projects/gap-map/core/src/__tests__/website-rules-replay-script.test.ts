// scripts/website-rules-replay.mjs end to end against a local api, with the real core as the new
// build and a wrapper around it as the old one. No network.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WITHDRAWALS_PER_DAY } from "../website-verify.js";
import { buildScriptTree } from "./script-tree.js";

/** More than the withdrawal cap: the replay must not hold losses back. */
const LOST = WITHDRAWALS_PER_DAY + 5;
const RIGHT = 1;
const GAINED = 2;
const AUDITED = 3;
const lostIds = Array.from({ length: LOST }, (_, i) => 100 + i);
const ids = [RIGHT, GAINED, AUDITED, ...lostIds];
const name = (id: number) =>
  `Oakmere${"abcdefghij"[id % 10]}${"klmnopqrst"[Math.floor(id / 10) % 10]}`;
const page = (id: number) => {
  const nav = "<nav>Agendas Minutes Clerk Zoning</nav><p>Ohio</p>";
  const title = lostIds.includes(id) ? "City of Elsewhere" : `City of ${name(id)}`;
  return `<title>${title}</title>${nav}`;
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
    const one = /^\/admin\/websites\/stored-pages\/(\d+)$/.exec(path);
    const body = one
      ? { id: Number(one[1]), body: page(Number(one[1])) }
      : path.startsWith("/admin/export/page")
        ? {
            rows: ids.map((id) => ({
              government_id: `${id}`,
              name: `CITY OF ${name(id).toUpperCase()}`,
              gov_type: "municipal",
              state: "OH",
              county_name: "THORNBURY",
              is_active: 1,
              website_status: "found",
              website_url: `https://site${id}.example/`,
            })),
            next_after: null,
          }
        : {
            items: ids.map((id) => ({
              id,
              government_id: `${id}`,
              url: `https://site${id}.example/`,
              source: "census",
              source_ref: null,
              http_status: 200,
              final_url: `https://site${id}.example/`,
              reasons: id === AUDITED ? '["audit:wrong"]' : '["title_phrase","via:worker"]',
              audited: id === AUDITED ? 1 : 0,
            })),
            next_after: null,
          };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);
afterAll(() => {
  server.close();
  tree.cleanup();
});

function run(dir: string, old: string, ...more: string[]) {
  return new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const p = spawn(
      "node",
      [join(tree.scripts, "website-rules-replay.mjs"), "--dir", dir, "--old", old, ...more],
      {
        env: { PATH: process.env["PATH"], GAPMAP_API_URL: api, ADMIN_SECRET: "x".repeat(32) },
      },
    );
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString()));
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("close", (code) => done({ code, out, err }));
  });
}

/** An older build: kept every wrong page, and turned down two it should not have. */
function oldBuild(dir: string): string {
  const file = join(dir, "old.mjs");
  const core = JSON.stringify(resolve(tree.scripts, "../core/dist/index.js"));
  writeFileSync(
    file,
    `import { recordExternalPages as judge } from ${core};
     const retitle = (body, id) => ${JSON.stringify([GAINED, AUDITED])}.includes(id)
       ? body.replace(/<title>[^<]*/, "<title>City of Elsewhere")
       : body.replace(/<title>[^<]*/, "<title>City of " + names[id]);
     const names = ${JSON.stringify(Object.fromEntries(ids.map((id) => [id, name(id)])))};
     export const recordExternalPages = (db, bucket, pages, via) => judge(db, bucket, pages.map((p) =>
       ({ ...p, page: { ...p.page, body: retitle(p.page.body, p.candidateId) } })), via);`,
  );
  return file;
}

describe("website-rules-replay.mjs", () => {
  it("names every site lost, past the withdrawal cap, and an audited page that comes back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rules-replay-"));
    const old = oldBuild(dir);
    const r = await run(dir, old, "--pause-ms", "0");
    expect(r.code, r.err).toBe(0);
    const line = r.out.trim();
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toContain(`replay: ${ids.length - 1} websites, 1 audited pages; gained 1, `);
    expect(line).toContain(`lost ${LOST} (`);
    for (const id of lostIds) expect(line).toContain(`${id}`);
    expect(line).toContain(`audited pages newly accepted 1 (${AUDITED})`);
    expect(asked.every((a) => a.startsWith("GET "))).toBe(true);
    const report = JSON.parse(readFileSync(join(dir, "replay.json"), "utf8")) as {
      changed: { id: number }[];
    };
    expect(report.changed).toHaveLength(LOST + 2);
    expect(report.changed.some((c) => c.id === RIGHT)).toBe(false);

    // A rerun is offline, and --limit draws websites only: the audited page is always replayed.
    asked.length = 0;
    const again = await run(dir, old, "--limit", "4");
    expect(again.out).toContain("replay: 4 websites, 1 audited pages;");
    expect(asked).toEqual([]);
  }, 60_000);

  it("refuses to keep page text inside a git checkout", async () => {
    const r = await run(resolve(__dirname, "pages"), "x.mjs");
    expect(r.code).toBe(2);
    expect(r.err).toContain("inside a git checkout");
  });
});
