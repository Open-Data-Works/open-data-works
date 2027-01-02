// What a page of own-website meeting rows costs the nightly job: few D1 calls, whatever the links.
import { beforeAll, describe, expect, it } from "vitest";
import { MEETINGS_DOC_TEXT_FLOW, latestDocTexts } from "../meetings-doc-text.js";
import { MEETINGS_LINK_CHECK_FLOW, latestLinkChecks } from "../meetings-links.js";
import { PAGE_EXTRACTOR_VERSION } from "../meetings-page.js";
import { EXTRACTIONS_PAGE, MEETING_PAGES_UNITS, defaultReads } from "../nightly-job.js";
import { V1_TABLES } from "../release-v1.js";
import { migratedD1, type SqliteDatabase } from "./sqlite-d1.js";

let db: D1Database;
let sqlite: SqliteDatabase;
const GOVS = EXTRACTIONS_PAGE; // the worst case: every row another government, no link shared
const url = (kind: string, i: number) => `https://town${i}.example/${kind}/a%20"b'&c=${i}.pdf`;

beforeAll(async () => {
  ({ db, sqlite } = await migratedD1());
  const run = (sql: string) => {
    const s = sqlite.prepare(sql);
    return (...v: unknown[]) => void s.all(...v);
  };
  sqlite.exec("PRAGMA foreign_keys = OFF; BEGIN");
  const gov = run(
    "INSERT INTO governments (id, census_gid, name, gov_type, state, snapshot_id, updated_at) VALUES (?, ?, ?, 'municipal', 'AL', 1, '2026-12-20T00:00:00Z')",
  );
  const site = run(
    "INSERT INTO government_websites (government_id, status, candidate_id, updated_at) VALUES (?, 'found', ?, '2026-12-20T00:00:00Z')",
  );
  const page = run(
    `INSERT INTO essential_locations (id, government_id, category, url, website_candidate_id, host_kind, method, found_at)
     VALUES (?, ?, 'meetings', ?, ?, 'own_site', 'strong_label', '2026-12-20T00:00:00Z')`,
  );
  const row = run(
    `INSERT INTO page_meeting_extractions (id, government_id, essential_location_id, page_url,
       snapshot_id, extractor_version, meeting_date, title, agenda_url, minutes_url, video_url,
       date_source, confidence, created_at)
     VALUES (?, ?, ?, ?, 1, ?, '2026-10-05', 'October 5, 2026', ?, ?, ?, 'link_text', 0.9, '2026-12-20T00:00:00Z')`,
  );
  const check = run(
    "INSERT INTO flow_runs (flow, subject_id, status, failure_reason, detail, ran_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (let i = 1; i <= GOVS; i++) {
    const g = String(i);
    gov(g, g, `Town ${i}`);
    site(g, i);
    page(i, g, url("page", i), i);
    row(i, g, i, url("page", i), PAGE_EXTRACTOR_VERSION, ...["a", "m", "v"].map((k) => url(k, i)));
    for (const kind of ["a", "m", "v"]) {
      // An older answer beside the latest one: the latest stands.
      check(MEETINGS_LINK_CHECK_FLOW, url(kind, i), "dead", "gone", null, "2026-11-01T00:00:00Z");
      check(MEETINGS_LINK_CHECK_FLOW, url(kind, i), "live", null, null, "2026-12-20T00:00:00Z");
    }
    for (const kind of ["a", "m"])
      check(
        MEETINGS_DOC_TEXT_FLOW,
        url(kind, i),
        "read",
        null,
        JSON.stringify({ snapshot_id: i, pages: 1, text: `Town ${i} October 5, 2026` }),
        "2026-12-20T00:00:00Z",
      );
  }
  sqlite.exec("COMMIT");
});

describe("a page of own-website meeting rows", () => {
  it("makes no more D1 calls than the step budget counts", async () => {
    const sent: string[] = [];
    const counted = {
      prepare: (sql: string) => {
        sent.push(sql);
        return db.prepare(sql);
      },
    } as unknown as D1Database;
    const table = V1_TABLES.find((t) => t.name === "meeting_pages")!;
    const page = await defaultReads.page(counted, table, null);
    // Ids in text order; the last one may have more rows, so it waits for the next page.
    expect(page.next).toEqual({ gov: "98", after: 98 });
    expect((await defaultReads.page(db, table, page.next)).next).toBeNull();
    expect(sent.some((s) => s.includes("FROM governments WHERE id IN"))).toBe(true);
    expect(sent.length).toBeGreaterThan(5);
    expect(sent.length).toBeLessThanOrEqual(MEETING_PAGES_UNITS);
  });

  it("nor when every link has a new cache tag", async () => {
    const sent: string[] = [];
    const counted = {
      prepare: (sql: string) => {
        sent.push(sql);
        return db.prepare(sql);
      },
    } as unknown as D1Database;
    const table = V1_TABLES.find((t) => t.name === "meeting_pages")!;
    sqlite.exec("BEGIN");
    try {
      const tagged = (kind: string) => `'https://town' || id || '.example/${kind}.pdf?ver=2'`;
      sqlite.exec(
        `UPDATE page_meeting_extractions SET agenda_url = ${tagged("a")},
           minutes_url = ${tagged("m")}, video_url = ${tagged("v")}`,
      );
      await defaultReads.page(counted, table, null);
    } finally {
      sqlite.exec("ROLLBACK");
    }
    // No text is found here, so the one question for governments is not asked.
    expect(sent.some((s) => s.includes("FROM governments WHERE id IN"))).toBe(false);
    expect(sent.length + 1).toBe(MEETING_PAGES_UNITS);
  });

  it("cannot go on from a cursor of the order used before", async () => {
    const table = V1_TABLES.find((t) => t.name === "meeting_pages")!;
    await expect(defaultReads.page(db, table, { after: 5 })).rejects.toThrow("an older cursor");
  });

  it("finds the same answers in one lookup as link by link", async () => {
    const urls = ["a", "m", "v"].flatMap((k) =>
      Array.from({ length: GOVS }, (_, i) => url(k, i + 1)),
    );
    const some = [...urls.filter((_, i) => i % 50 === 0), "https://none.example/", ""];
    for (const lookup of [latestLinkChecks, latestDocTexts]) {
      const together = await lookup(db, [...urls, ...some]);
      for (const u of some) expect(together.get(u)).toEqual((await lookup(db, [u])).get(u));
      expect(together.size).toBe(lookup === latestDocTexts ? 2 * GOVS : 3 * GOVS);
    }
    expect((await latestLinkChecks(db, urls)).get(url("v", 7))?.status).toBe("live");
  });

  it("looks a link up by the index", () => {
    const plan = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id, detail FROM flow_runs
         WHERE flow = ? AND subject_id IN (SELECT value FROM json_each(?))`,
      )
      .all("x", "[]")
      .map((r) => String(r["detail"]));
    expect(plan.join()).toContain("USING INDEX idx_flow_runs_subject (flow=? AND subject_id=?)");
  });
});
