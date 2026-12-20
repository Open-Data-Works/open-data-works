import { describe, expect, it } from "vitest";
import { QUORUM_NOTICE_PATTERNS, isQuorumNotice, quorumNoticeSql } from "../meeting-notices.js";
import { governmentMeetings, governmentProfile } from "../public-site.js";
import { governingStaleness } from "../meetings-stale.js";
import { migratedD1, seedGovernments, D1_LIKE_PATTERN_MAX_BYTES } from "./sqlite-d1.js";

// Names as the platforms list them (production, 2026-12-20).
const NOTICES: [string | null, string | null][] = [
  ["Notice of Quorum 11-19-2025 Lunch & Learn", null], // CivicClerk, Rockport TX
  ["NOTICE OF QUORUM", null],
  [null, "Quorum Notice - Chamber Banquet"],
  ["City Council", "Possible Quorum: Ribbon Cutting"],
  ["Notice of Potential Quorum 5-30-2025", null], // Rockport TX
  ["Board of Aldermen - possible quorum", null],
];
// Near misses that are real meetings and must stay.
const MEETINGS: [string | null, string | null][] = [
  ["Quorum Court", null], // the governing body of an Arkansas county
  ["Quorum Court", "Regular Quorum Court Meeting"],
  ["City Council", "Notice of Meeting"],
  ["Planning Commission", "Public Notice of Hearing"],
  [null, null],
];

describe("isQuorumNotice", () => {
  it.each(NOTICES)("leaves out %s / %s", (body, title) => {
    expect(isQuorumNotice(body, title)).toBe(true);
  });
  it.each(MEETINGS)("keeps %s / %s", (body, title) => {
    expect(isQuorumNotice(body, title)).toBe(false);
  });
});

describe("quorumNoticeSql", () => {
  it("fits D1's LIKE pattern cap", () => {
    for (const p of QUORUM_NOTICE_PATTERNS)
      expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(D1_LIKE_PATTERN_MAX_BYTES);
  });

  it("agrees with isQuorumNotice on SQLite for every case", async () => {
    const { sqlite } = await migratedD1();
    const sql = `SELECT ${quorumNoticeSql("m")} hit FROM (SELECT ? body, ? title) m`;
    for (const [body, title] of [...NOTICES, ...MEETINGS]) {
      const [row] = sqlite.prepare(sql).all(body, title);
      expect(Boolean(row!["hit"]), `${body} / ${title}`).toBe(isQuorumNotice(body, title));
    }
  });
});

async function seeded() {
  const { db, sqlite } = await migratedD1();
  const run = (s: string, ...p: unknown[]) => sqlite.prepare(s).all(...p);
  seedGovernments(sqlite, [{ id: "1", name: "City of Rockport", state: "TX", status: "found" }]);
  run(
    `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at)
     VALUES (1, '1', 'https://x.gov/', 'census', '2026-10-01', 'accepted', '2026-10-08')`,
  );
  run(
    `UPDATE government_websites SET website_url = 'https://x.gov/', candidate_id = 1 WHERE government_id = '1'`,
  );
  run(
    `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url, host_kind, method, verdict, found_at)
     VALUES (1, '1', 1, 'meetings', 'https://x.gov/m', 'own_site', 'module_path', 'confirmed', '2026-10-20')`,
  );
  run(`INSERT INTO government_essentials VALUES ('1', 'meetings', 1, 'found', 1, '2026-10-28')`);
  run(
    `INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id, platform, tenant, portal_url, created_at, last_fetched_at, last_outcome)
     VALUES (1, '1', 1, 1, 'civicclerk', 'x', 'https://x.gov/m', '2026-10-01', '2026-12-09', 'loaded')`,
  );
  const meet = (id: number, date: string, body: string) =>
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body, meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (?, 1, '1', 'civicclerk', ?, ?, ?, 1, 'x', 'x')`,
      id,
      `e${id}`,
      body,
      date,
    );
  meet(1, "2026-12-01", "City Council");
  meet(2, "2026-12-02", "Notice of Quorum 12-02-2026");
  meet(3, "2026-12-03", "Notice of Potential Quorum");
  meet(4, "2026-11-01", "Quorum Court");
  return { db, sqlite };
}

describe("publish gate", () => {
  it("quorum notices are not shown, counted, grouped or listed; Quorum Court stays", async () => {
    const { db } = await seeded();
    const now = new Date("2026-12-20T00:00:00Z");
    const m = (await governmentProfile(db, "1", now))!.sections.find((s) => s.id === "meetings")!;
    expect(m.total).toBe(2);
    expect(m.rows.map((r) => r["body"])).toEqual(["City Council", "Quorum Court"]);
    expect(m.bodies!.map((b) => b.name).sort()).toEqual(["City Council", "Quorum Court"]);
    expect(m.sources![0]!.held).toBe(2);
    const page = (await governmentMeetings(db, "1", now))!;
    expect(page.total).toBe(2);
    expect(JSON.stringify(page)).not.toMatch(/quorum 1|Notice of/i);
  });

  it("the governing-body stale check does not count a quorum notice as a current body", async () => {
    const { db, sqlite } = await seeded();
    // Council quiet for a year; the only "current" entries are quorum notices.
    sqlite.prepare(`UPDATE meetings SET meeting_date = '2025-10-01' WHERE id IN (1, 4)`).all();
    const r = await governingStaleness(db, { now: new Date("2026-12-20T00:00:00Z") });
    const item = r.items.find((i) => i.government_id === "1")!;
    expect(item.status).toBe("stale");
    // Not "others_fresh": a notice is not another body meeting.
    expect(item.reason).not.toBe("others_fresh");
  });
});
