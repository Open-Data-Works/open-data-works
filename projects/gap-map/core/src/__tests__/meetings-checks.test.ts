import { describe, expect, it } from "vitest";
import {
  MAX_MEETING_CHECKS_POST,
  MEETING_CHECK_FIELDS,
  MeetingCheckError,
  parseMeetingChecks,
  recordMeetingChecks,
} from "../meetings-checks.js";
import { MEETING_CHECK_VERDICTS } from "../meetings.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-01T12:00:00Z");

/** One government with one meeting (id 1) and one self-hosted extraction (id 1). */
async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "Town of Example", state: "CO", status: "found" }]);
  sqlite.exec(`
    INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
      VALUES (11, '1', 'https://example.gov/', 'manual', '2026-10-01', 'accepted');
    INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                     host_kind, method, verdict, found_at)
      VALUES (100, '1', 11, 'meetings', 'https://example.gov/agendas', 'own_site', 'strong_label',
              'confirmed', '2026-10-01');
    INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
      VALUES (2, 'meetings_legistar', 'x', 'k2', 's', 1, '2026-12-01');
    INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
                                 platform, tenant, portal_url, created_at)
      VALUES (5, '1', 11, 100, 'legistar', 'example', 'https://example.legistar.com', '2026-12-01');
    INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                          meeting_date, snapshot_id, first_seen_at, updated_at)
      VALUES (1, 5, '1', 'legistar', 'e1', '2026-11-02', 2, '2026-12-01', '2026-12-01');
    INSERT INTO page_meeting_extractions (id, government_id, essential_location_id, page_url,
        snapshot_id, extractor_version, meeting_date, date_source, created_at)
      VALUES (1, '1', 100, 'https://example.gov/agendas', 2, 'page-v1', '2026-11-03',
              'link_text', '2026-12-01');
  `);
  return { db, sqlite };
}

const check = (over: Record<string, unknown> = {}) => ({
  meeting_id: 1,
  checked_url: "https://example.legistar.com/MeetingDetail.aspx?ID=1",
  date_ok: 1,
  time_ok: null,
  body_ok: true,
  agenda_ok: 0,
  verdict: "wrong",
  note: "agenda link is the packet",
  ...over,
});

describe("parseMeetingChecks", () => {
  it("accepts a valid post and normalizes booleans", () => {
    const r = parseMeetingChecks(
      { sample: "trial-2026-12", checked_by: "s1", checks: [check()] },
      NOW,
    );
    expect(r).toEqual({
      ok: true,
      input: {
        sample: "trial-2026-12",
        checks: [
          {
            meetingId: 1,
            extractionId: null,
            checkedUrl: "https://example.legistar.com/MeetingDetail.aspx?ID=1",
            evidenceSnapshotId: null,
            fields: { date_ok: 1, time_ok: null, body_ok: 1, agenda_ok: 0 },
            verdict: "wrong",
            note: "agenda link is the packet",
            checkedBy: "s1",
            checkedAt: NOW.toISOString(),
          },
        ],
      },
    });
  });

  it("refuses what would make a check meaningless", () => {
    const bad: [unknown, RegExp][] = [
      [null, /JSON object/],
      [{ sample: "", checks: [check()] }, /sample/],
      [{ sample: "a b", checks: [check()] }, /sample/],
      [{ sample: "s", checks: [] }, /non-empty/],
      [{ sample: "s", checks: Array(MAX_MEETING_CHECKS_POST + 1).fill(check()) }, /at most/],
      [{ sample: "s", checked_by: "x", checks: [check({ extraction_id: 1 })] }, /exactly one/],
      [{ sample: "s", checked_by: "x", checks: [check({ meeting_id: null })] }, /exactly one/],
      [{ sample: "s", checked_by: "x", checks: [check({ meeting_id: 1.5 })] }, /positive/],
      [{ sample: "s", checked_by: "x", checks: [check(), check()] }, /same target/],
      [{ sample: "s", checked_by: "x", checks: [check({ checked_url: "javascript:x" })] }, /http/],
      [{ sample: "s", checked_by: "x", checks: [check({ date_ok: 2 })] }, /date_ok/],
      [{ sample: "s", checked_by: "x", checks: [check({ verdict: "maybe" })] }, /verdict/],
      [{ sample: "s", checks: [check()] }, /checked_by/],
      [
        { sample: "s", checked_by: "x", checks: [check({ checked_at: "2027-01-01T00:00:00Z" })] },
        /future/,
      ],
      [
        { sample: "s", checked_by: "x", checks: [check({ evidence_snapshot_id: "7" })] },
        /evidence/,
      ],
      [{ sample: "s", checked_by: "x", checks: [check({ note: 5 })] }, /note/],
    ];
    for (const [body, error] of bad) {
      const r = parseMeetingChecks(body, NOW);
      expect(r.ok, JSON.stringify(body)?.slice(0, 80)).toBe(false);
      if (!r.ok) expect(r.error).toMatch(error);
    }
  });

  it("names every verdict and field the table holds", () => {
    expect(MEETING_CHECK_VERDICTS).toEqual(["correct", "wrong", "dead", "unclear"]);
    expect(MEETING_CHECK_FIELDS).toEqual(["date_ok", "time_ok", "body_ok", "agenda_ok"]);
  });
});

describe("recordMeetingChecks", () => {
  it("writes checks of meetings and extractions, and skips a re-posted target", async () => {
    const { db, sqlite } = await seeded();
    const body = {
      sample: "trial",
      checked_by: "session_x",
      checks: [
        check({ evidence_snapshot_id: 2 }),
        check({
          meeting_id: null,
          extraction_id: 1,
          verdict: "correct",
          checked_url: "https://example.gov/agendas",
        }),
      ],
    };
    const parsed = parseMeetingChecks(body, NOW);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(await recordMeetingChecks(db, parsed.input)).toEqual({
      sample: "trial",
      inserted: 2,
      duplicates: 0,
    });
    expect(await recordMeetingChecks(db, parsed.input)).toEqual({
      sample: "trial",
      inserted: 0,
      duplicates: 2,
    });
    expect(
      sqlite
        .prepare(
          `SELECT meeting_id, extraction_id, date_ok, time_ok, body_ok, agenda_ok, verdict,
                  evidence_snapshot_id, checked_by FROM meeting_checks ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        meeting_id: 1,
        extraction_id: null,
        date_ok: 1,
        time_ok: null,
        body_ok: 1,
        agenda_ok: 0,
        verdict: "wrong",
        evidence_snapshot_id: 2,
        checked_by: "session_x",
      },
      {
        meeting_id: null,
        extraction_id: 1,
        date_ok: 1,
        time_ok: null,
        body_ok: 1,
        agenda_ok: 0,
        verdict: "correct",
        evidence_snapshot_id: null,
        checked_by: "session_x",
      },
    ]);
    // Another sample may check the same meeting again.
    const other = parseMeetingChecks({ ...body, sample: "trial-2", checks: [check()] }, NOW);
    if (!other.ok) throw new Error(other.error);
    expect((await recordMeetingChecks(db, other.input)).inserted).toBe(1);
  });

  it("refuses the whole post when a target or evidence does not exist", async () => {
    const { db, sqlite } = await seeded();
    const parsed = parseMeetingChecks(
      {
        sample: "trial",
        checked_by: "s",
        checks: [
          check(),
          check({ meeting_id: 99 }),
          check({ meeting_id: null, extraction_id: 7, evidence_snapshot_id: 50 }),
        ],
      },
      NOW,
    );
    if (!parsed.ok) throw new Error(parsed.error);
    await expect(recordMeetingChecks(db, parsed.input)).rejects.toThrow(MeetingCheckError);
    await expect(recordMeetingChecks(db, parsed.input)).rejects.toThrow(
      "unknown meeting 99, extraction 7, snapshot 50",
    );
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM meeting_checks`).get()).toEqual({ n: 0 });
  });
});

describe("migration 0022: one check per target per sample", () => {
  it("a second row for the same target and sample cannot be inserted", async () => {
    const { sqlite } = await seeded();
    const insert = () =>
      sqlite
        .prepare(
          `INSERT INTO meeting_checks (sample, meeting_id, checked_url, verdict, checked_by, checked_at)
           VALUES ('s', 1, 'https://x.gov', 'correct', 'a', '2026-12-01')`,
        )
        .all();
    insert();
    expect(insert).toThrow(/UNIQUE/);
    sqlite
      .prepare(
        `INSERT INTO meeting_checks (sample, extraction_id, checked_url, verdict, checked_by, checked_at)
         VALUES ('s', 1, 'https://x.gov', 'correct', 'a', '2026-12-01')`,
      )
      .all();
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM meeting_checks`).get()).toEqual({ n: 2 });
  });
});
