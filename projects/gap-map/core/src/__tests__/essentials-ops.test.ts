import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ESSENTIAL_CATEGORIES } from "../essentials-detect.js";
import { DOCUMENT_LABELS } from "../essentials-verify.js";
import { requestRecrawl } from "../essentials-crawl.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// The layer 2 ops queries (ops/queries/2x-essentials-*.sql) run against the real migrations.
const dir = new URL("../../../ops/queries/", import.meta.url);
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const listDir = readdirSync as unknown as (path: URL) => string[];
const sql = (name: string) =>
  readText(new URL(name, dir), "utf8")
    .split("\n")
    .filter((l) => !/^\s*--/.test(l))
    .join("\n")
    .trim();

async function seeded() {
  const { sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Union Township", status: "found", population: 6000, state: "OH" },
    { id: "2", name: "Sharon Township", status: "found", population: 4000, state: "OH" },
    { id: "3", name: "Nowhere Township", status: "found", population: 100, state: "PA" },
    { id: "4", name: "No Site Township", population: 900, state: "PA" },
  ]);
  const site = (gid: string, cid: number) => {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, 'https://x.gov/', 'manual', '2026-10-01', 'accepted')`,
      )
      .all(cid, gid);
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://x.gov/', candidate_id = ? WHERE government_id = ?`,
      )
      .all(cid, gid);
  };
  site("1", 11);
  site("2", 22);
  site("3", 33);
  // A candidate government 2 no longer stands behind (lane A changed its website).
  sqlite
    .prepare(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (999, '2', 'https://old.gov/', 'manual', '2026-09-01', 'accepted')`,
    )
    .all();
  // Union: crawled, meetings confirmed. Sharon: crawled, meetings and elections only guessed.
  for (const [gid, cid] of [
    ["1", 11],
    ["2", 22],
  ] as const)
    sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
         VALUES (?, ?, 'ok', 3, '2026-10-14')`,
      )
      .all(gid, cid);
  const loc = (gid: string, cid: number, category: string, verdict: string) =>
    Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url, host_kind,
             method, verdict, found_at) VALUES (?, ?, ?, ?, 'own_site', 'strong_label', ?, '2026-10-14') RETURNING id`,
        )
        .get(gid, cid, category, `https://x.gov/${category}`, verdict)?.id,
    );
  const confirmed = loc("1", 11, "meetings", "confirmed");
  loc("2", 22, "meetings", "pending");
  sqlite
    .prepare(
      `INSERT INTO government_essentials (government_id, category, website_candidate_id, status, location_id, updated_at)
       VALUES ('1', 'meetings', 11, 'found', ?, '2026-10-14'),
              ('1', 'elections', 11, 'none_found', NULL, '2026-10-14'),
              ('2', 'meetings', 22, 'unresolved', NULL, '2026-10-14'),
              ('2', 'budget_finance', 999, 'found', NULL, '2026-10-14')`,
    )
    .all(confirmed);
  sqlite
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
       VALUES ('essentials_verify', '1', 'confirmed', 'c', '{"reason":"heading_match"}', '2026-10-14')`,
    )
    .all();
  return sqlite;
}

describe("essentials ops queries", () => {
  it("coverage lists exactly the registry's categories, counted against sites with a found website", async () => {
    const sqlite = await seeded();
    const rows = sqlite.prepare(sql("20-essentials-coverage.sql")).all();
    expect(rows.map((r) => r.category).sort()).toEqual([...ESSENTIAL_CATEGORIES].sort());
    const meetings = rows.find((r) => r.category === "meetings")!;
    expect(meetings).toMatchObject({ sites: 3, found: 1, found_pct: 33.3, unresolved: 2 });
    // Population-weighted: 6000 of 10100.
    expect(meetings.found_pop_pct).toBe(59.4);
    expect(rows.find((r) => r.category === "elections")).toMatchObject({ found: 0, none_found: 1 });
    // A row keyed to a candidate the government no longer has is stale: it does not count.
    expect(rows.find((r) => r.category === "budget_finance")).toMatchObject({ found: 0 });
  });

  it("by-state counts sites, crawls and categories found per state", async () => {
    const rows = (await seeded()).prepare(sql("21-essentials-by-state.sql")).all();
    expect(rows).toEqual([
      { state: "OH", sites: 2, crawled: 2, avg_categories_found: 0.5 },
      { state: "PA", sites: 1, crawled: 0, avg_categories_found: 0 },
    ]);
  });

  it("pipeline reports the queue, crawls, verdicts and verification reasons", async () => {
    const rows = (await seeded()).prepare(sql("22-essentials-pipeline.sql")).all();
    const at = (section: string, item: string) =>
      rows.find((r) => r.section === section && r.item === item)?.n;
    expect(at("awaiting crawl", "found websites not yet crawled")).toBe(1);
    expect(at("crawls", "ok")).toBe(2);
    expect(at("locations", "confirmed")).toBe(1);
    expect(at("locations", "pending")).toBe(1);
    expect(at("verify reasons", "confirmed: heading_match")).toBe(1);
  });

  it("documents lists own-site label links stuck not_html in records and ordinances", async () => {
    const sqlite = await seeded();
    const add = (gid: string, cid: number, category: string, hostKind: string, reason: string) => {
      const id = Number(
        sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
               host_kind, method, label, verdict, found_at, verified_at)
             VALUES (?, ?, ?, ?, ?, 'strong_label', 'FOIA Form', 'unreadable', '2026-10-14', '2026-10-14') RETURNING id`,
          )
          .get(gid, cid, category, `https://x.gov/${category}-${hostKind}-${reason}.pdf`, hostKind)
          ?.id,
      );
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
           VALUES ('essentials_verify', ?, 'unreadable', 'v', json_object('location_id', ?, 'reason', ?), '2026-10-14')`,
        )
        .all(gid, id, reason);
      return id;
    };
    const wanted = add("1", 11, "public_records", "own_site", "not_html");
    const budget = add("1", 11, "budget_finance", "own_site", "not_html");
    add("1", 11, "ordinances_code", "own_site", "blocked"); // a wall, not a document
    add("1", 11, "elections", "own_site", "not_html"); // documents never confirm elections
    add("1", 11, "public_records", "other_site", "not_html"); // not the government's own file
    add("2", 999, "public_records", "own_site", "not_html"); // a website lane A dropped
    const rows = sqlite.prepare(sql("24-essentials-documents.sql")).all();
    expect(rows).toEqual([
      { location_id: wanted, category: "public_records", label: "FOIA Form" },
      { location_id: budget, category: "budget_finance", label: "FOIA Form" },
    ]);
    // Once requeued for this rule, a location is not listed again (it may end not_html again).
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('essentials_requeue', '1', 'requeued', 'document-label', json_object('location_id', ?), '2026-11-26')`,
      )
      .all(wanted);
    expect(sqlite.prepare(sql("24-essentials-documents.sql")).all()).toEqual([
      { location_id: budget, category: "budget_finance", label: "FOIA Form" },
    ]);
  });

  it("documents lists exactly the categories DOCUMENT_LABELS can confirm", () => {
    const m = /l\.category IN \(([^)]*)\)/.exec(sql("24-essentials-documents.sql"));
    const listed = (m?.[1] ?? "").split(",").map((c) => c.trim().replace(/'/g, ""));
    expect(listed.sort()).toEqual(Object.keys(DOCUMENT_LABELS).sort());
  });

  it("permits-requeue lists confirmed permits labels for one kind, reports or zoning only", async () => {
    const sqlite = await seeded();
    let n = 0;
    const add = (gid: string, cid: number, label: string, over: Record<string, string> = {}) =>
      Number(
        sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
               host_kind, method, label, verdict, found_at, verified_at)
             VALUES (?, ?, ?, ?, ?, 'strong_label', ?, ?, '2026-10-14', '2026-10-14') RETURNING id`,
          )
          .get(
            gid,
            cid,
            over["category"] ?? "permits_licensing",
            `https://x.gov/${n++}`,
            over["hostKind"] ?? "own_site",
            label,
            over["verdict"] ?? "confirmed",
          )?.id,
      );
    const parking = add("1", 11, "Parking Permits");
    const dumpster = add("1", 11, "Dumpster-Permit-Application");
    const reports = add("1", 11, "Building Permit Activity Report");
    const zoning = add("1", 11, "Zoning");
    const slash = add("1", 11, "Burn/Open Fire Permits");
    add("1", 11, "Building Permits"); // the office itself
    add("1", 11, "Planning & Zoning Permits"); // names a permit: not zoning only
    add("1", 11, "Burnsville Permits"); // a place, not burning
    add("1", 11, "Content Management"); // "tent" inside a word
    add("1", 11, "Parking Permits", { hostKind: "vendor" }); // a vendor portal
    add("1", 11, "Parking Permits", { verdict: "pending" }); // not confirmed
    add("1", 11, "Parking Permits", { category: "notices_news" }); // another category
    add("2", 999, "Parking Permits"); // a website lane A dropped
    const rows = sqlite.prepare(sql("26-essentials-permits-requeue.sql")).all();
    expect(rows).toEqual([
      { location_id: parking, why: "narrow" },
      { location_id: dumpster, why: "narrow" },
      { location_id: slash, why: "narrow" },
      { location_id: reports, why: "reports" },
      { location_id: zoning, why: "zoning" },
    ]);
    // Once requeued for this rule, a location is not listed again.
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('essentials_requeue', '1', 'requeued', 'permits-guards-2026-12', json_object('location_id', ?), '2026-12-10')`,
      )
      .all(parking);
    expect(
      sqlite
        .prepare(sql("26-essentials-permits-requeue.sql"))
        .all()
        .map((r) => (r as { location_id: number }).location_id),
    ).toEqual([dumpster, slash, reports, zoning]);
  });

  it("notices-requeue lists confirmed non-vendor notices locations, other sites first", async () => {
    const sqlite = await seeded();
    let n = 0;
    const add = (gid: string, cid: number, hostKind: string, verdict = "confirmed") =>
      Number(
        sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
               host_kind, method, label, verdict, found_at, verified_at)
             VALUES (?, ?, 'notices_news', ?, ?, 'strong_label', 'News', ?, '2026-10-14', '2026-10-14') RETURNING id`,
          )
          .get(gid, cid, `https://x.gov/${n++}`, hostKind, verdict)?.id,
      );
    const own = add("1", 11, "own_site");
    const other = add("1", 11, "other_site");
    add("1", 11, "vendor");
    add("1", 11, "own_site", "pending");
    add("2", 999, "own_site"); // a website lane A dropped
    const ids = () =>
      sqlite
        .prepare(sql("27-essentials-notices-requeue.sql"))
        .all()
        .map((r) => (r as { location_id: number }).location_id);
    expect(ids()).toEqual([other, own]);
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('essentials_requeue', '1', 'requeued', 'notices-guards-2026-12', json_object('location_id', ?), '2026-12-15')`,
      )
      .all(other);
    expect(ids()).toEqual([own]);
  });

  it("strict-requeue lists confirmed non-vendor elections, meetings, ordinances and records locations", async () => {
    const sqlite = await seeded();
    let n = 0;
    const add = (
      gid: string,
      cid: number,
      category: string,
      hostKind: string,
      verdict = "confirmed",
    ) =>
      Number(
        sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
               host_kind, method, label, verdict, found_at, verified_at)
             VALUES (?, ?, ?, ?, ?, 'strong_label', 'x', ?, '2026-10-14', '2026-10-14') RETURNING id`,
          )
          .get(gid, cid, category, `https://x.gov/${n++}`, hostKind, verdict)?.id,
      );
    const own = add("1", 11, "meetings", "own_site");
    const other = add("1", 11, "elections", "other_site");
    const records = add("1", 11, "public_records", "own_site");
    const code = add("1", 11, "ordinances_code", "own_site");
    add("1", 11, "meetings", "vendor");
    add("1", 11, "budget_finance", "own_site"); // another category
    add("1", 11, "elections", "own_site", "pending");
    add("2", 999, "meetings", "own_site"); // a website lane A dropped
    const ids = () =>
      sqlite
        .prepare(sql("28-essentials-strict-requeue.sql"))
        .all()
        .map((r) => (r as { location_id: number }).location_id)
        .filter((id) => id >= own);
    expect(ids().sort()).toEqual([own, other, records, code].sort());
    expect(ids()[0]).toBe(other);
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('essentials_requeue', '1', 'requeued', 'strict-guards-2026-12', json_object('location_id', ?), '2026-12-15')`,
      )
      .all(other);
    expect(ids()).not.toContain(other);
  });

  it("recrawl-scope lists crawled SharePoint Pages homepages and repeated-slash websites", async () => {
    const { db, sqlite } = await migratedD1();
    const urls: [string, string, string | null][] = [
      ["1", "https://fayettecounty.wv.gov/Pages/default.aspx", null],
      ["2", "https://www.rogersar.gov/", "https://www.rogersar.gov//"], // redirect landed on //
      ["3", "https://springfieldga.org/", null], // candidate URL itself had //
      ["4", "https://x.gov/Pages/Parks.aspx", null], // a page, not the homepage
      ["5", "https://y.gov/Pages/default.aspx", null], // never crawled: a first crawl
    ];
    seedGovernments(
      sqlite,
      urls.map(([id]) => ({ id, name: `Gov ${id}`, status: "found", population: 10 })),
    );
    for (const [gid, url, landed] of urls) {
      const cid = Number(gid) * 11;
      const candUrl = gid === "3" ? "https://springfieldga.org//" : url;
      sqlite
        .prepare(
          `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
           VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
        )
        .all(cid, gid, candUrl);
      sqlite
        .prepare(
          `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
        )
        .all(url, cid, gid);
      if (landed)
        sqlite
          .prepare(
            `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
             VALUES ('website_verify', ?, 'accepted', json_object('candidate_id', ?, 'final_url', ?), '2026-11-27')`,
          )
          .all(gid, cid, landed);
      if (gid !== "5")
        sqlite
          .prepare(
            `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
             VALUES (?, ?, 'ok', 3, '2026-11-07')`,
          )
          .all(gid, cid);
    }
    const run = () => sqlite.prepare(sql("25-essentials-recrawl-scope.sql")).all();
    expect(run()).toEqual([
      { government_id: "2", fix: "double_slash", website_url: urls[1]![1] },
      { government_id: "3", fix: "double_slash", website_url: urls[2]![1] },
      { government_id: "1", fix: "sharepoint_pages", website_url: urls[0]![1] },
    ]);
    // Once requested (open, or re-crawled since), a site is not listed again.
    await requestRecrawl(db, ["1"], "sharepoint-pages-scope");
    sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
         VALUES ('1', 11, 'ok', 3, '2026-11-28')`,
      )
      .all();
    expect(run().map((r) => (r as { government_id: string }).government_id)).toEqual(["2", "3"]);
  });

  it("every layer 2 query file starts with a '-- name — description' line for --list", () => {
    const files = listDir(dir).filter((f) => /^2\d-essentials-/.test(f));
    expect(files).toHaveLength(10);
    for (const f of files)
      expect(readText(new URL(f, dir), "utf8").split("\n")[0]).toMatch(/^-- essentials-[\w-]+ — /);
  });
});
