import { describe, expect, it } from "vitest";
import {
  MAX_OFFICIALS_VERIFY_PAGE,
  OFFICIAL_VERIFY_OUTCOMES,
  OPEN_END_FROM,
  VERIFYING_BODY_KIND,
  VERIFYING_TERM_SOURCES,
  judgeOfficial,
  verifyOfficials,
  type OfficialVerifyOutcome,
  type VerifyTerm,
} from "../index.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const T = (id: number, startDate: string | null, endDate: string | null): VerifyTerm => ({
  id,
  startDate,
  endDate,
});

// ── The rule ───────────────────────────────────────────────────────────────────────────────

describe("judgeOfficial", () => {
  it("verifies when one term covers every vote date", () => {
    const j = judgeOfficial(["2025-03-01", "2026-11-02"], [T(1, "2024-01-01", "2027-12-31")]);
    expect(j).toEqual({
      outcome: "verified",
      coveringTermIds: [1],
      uncovered: [],
      openEnded: false,
    });
  });

  it("treats both term ends as inclusive", () => {
    const j = judgeOfficial(["2024-01-01", "2027-12-31"], [T(1, "2024-01-01", "2027-12-31")]);
    expect(j.outcome).toBe("verified");
  });

  it("an open-ended term (no stated end) covers every date from its start, and says so", () => {
    const j = judgeOfficial(["2024-05-01", "2026-12-01"], [T(7, "2024-01-01", null)]);
    expect(j).toEqual({
      outcome: "verified",
      coveringTermIds: [7],
      uncovered: [],
      openEnded: true,
    });
  });

  it("a placeholder far-future end covers as stated and counts as open-ended", () => {
    expect(OPEN_END_FROM).toBe("2100-01-01");
    const j = judgeOfficial(["2026-01-01"], [T(1, "2024-01-01", "9999-12-31")]);
    expect(j).toMatchObject({ outcome: "verified", openEnded: true });
    expect(judgeOfficial(["2026-01-01"], [T(1, "2024-01-01", "2099-12-31")]).openEnded).toBe(false);
  });

  it("an open-ended term does not cover a vote before its start", () => {
    const j = judgeOfficial(["2023-12-31", "2024-05-01"], [T(7, "2024-01-01", null)]);
    expect(j.outcome).toBe("vote_before_term");
    expect(j.uncovered).toEqual(["2023-12-31"]);
    expect(j.coveringTermIds).toEqual([]);
  });

  it("a vote one day before the start is not covered", () => {
    const j = judgeOfficial(["2023-12-31"], [T(1, "2024-01-01", "2027-12-31")]);
    expect(j.outcome).toBe("vote_before_term");
  });

  it("a vote one day after the stated end is not covered", () => {
    const j = judgeOfficial(["2025-06-01", "2028-01-01"], [T(1, "2024-01-01", "2027-12-31")]);
    expect(j.outcome).toBe("vote_after_term");
    expect(j.uncovered).toEqual(["2028-01-01"]);
  });

  it("consecutive terms cover together; a gap between them does not", () => {
    const terms = [T(1, "2020-01-01", "2023-12-31"), T(2, "2024-01-01", "2027-12-31")];
    const ok = judgeOfficial(["2022-01-01", "2025-01-01"], terms);
    expect(ok).toMatchObject({ outcome: "verified", coveringTermIds: [1, 2] });
    const gap = [T(1, "2020-01-01", "2021-12-31"), T(2, "2024-01-01", "2027-12-31")];
    const j = judgeOfficial(["2021-06-01", "2022-06-01", "2025-01-01"], gap);
    expect(j.outcome).toBe("vote_between_terms");
    expect(j.uncovered).toEqual(["2022-06-01"]);
  });

  it("overlapping terms: covering ids are only those that cover a vote", () => {
    const terms = [
      T(3, "2024-01-01", "2027-12-31"),
      T(1, "2025-01-01", "2025-12-31"),
      T(9, "2010-01-01", "2011-01-01"),
    ];
    const j = judgeOfficial(["2025-06-01"], terms);
    expect(j.coveringTermIds).toEqual([1, 3]);
  });

  it("no votes: never verified, whatever the terms", () => {
    expect(judgeOfficial([], [T(1, "2024-01-01", null)]).outcome).toBe("no_votes");
    expect(judgeOfficial([], []).outcome).toBe("no_votes");
  });

  it("no governing term, or only terms with no stated start: not verified", () => {
    expect(judgeOfficial(["2025-01-01"], []).outcome).toBe("no_governing_term");
    const j = judgeOfficial(["2025-01-01"], [T(1, null, "2027-12-31"), T(2, null, null)]);
    expect(j.outcome).toBe("no_governing_term");
    expect(j.uncovered).toEqual(["2025-01-01"]);
  });

  it("a term with a malformed date is not stated", () => {
    expect(judgeOfficial(["2025-01-01"], [T(1, "2024", null)]).outcome).toBe("no_governing_term");
    expect(judgeOfficial(["2025-01-01"], [T(1, "2024-01-01", "soon")]).outcome).toBe(
      "no_governing_term",
    );
  });

  it("an inverted term (end before start) covers nothing", () => {
    expect(judgeOfficial(["2025-01-01"], [T(1, "2026-01-01", "2024-01-01")]).outcome).toBe(
      "vote_before_term",
    );
  });

  it("a vote date it cannot read is never covered", () => {
    const j = judgeOfficial(["2025-01-01", "01/02/2025"], [T(1, "2000-01-01", null)]);
    expect(j.outcome).toBe("unreadable_vote_date");
    expect(j.uncovered).toEqual(["01/02/2025"]);
  });

  it("duplicate vote dates count once", () => {
    const j = judgeOfficial(["2025-01-01", "2025-01-01"], [T(1, "2024-01-01", null)]);
    expect(j.outcome).toBe("verified");
  });

  it("before wins over after when both happen; after wins over a gap", () => {
    const terms = [T(1, "2020-01-01", "2021-12-31"), T(2, "2023-01-01", "2023-12-31")];
    expect(judgeOfficial(["2019-01-01", "2024-01-01"], terms).outcome).toBe("vote_before_term");
    expect(judgeOfficial(["2022-06-01", "2024-01-01"], terms).outcome).toBe("vote_after_term");
  });

  it("every outcome it can return is in OFFICIAL_VERIFY_OUTCOMES (completeness)", () => {
    const seen = new Set<OfficialVerifyOutcome>();
    const terms = [T(1, "2020-01-01", "2021-12-31"), T(2, "2023-01-01", "2023-12-31")];
    for (const [dates, ts] of [
      [["2020-06-01"], terms],
      [[], terms],
      [["2020-06-01"], []],
      [["2019-01-01"], terms],
      [["2024-01-01"], terms],
      [["2022-06-01"], terms],
      [["x"], terms],
    ] as const) {
      seen.add(judgeOfficial(dates, ts).outcome);
    }
    expect([...seen].sort()).toEqual([...OFFICIAL_VERIFY_OUTCOMES].sort());
  });

  it("only governing terms from office records or a reviewed roster page verify", () => {
    expect(VERIFYING_TERM_SOURCES).toEqual(["legistar_officerecords", "roster_page"]);
    expect(VERIFYING_BODY_KIND).toBe("governing");
  });
});

// ── Against the schema ─────────────────────────────────────────────────────────────────────

const NOW = new Date("2026-12-03T12:00:00Z");

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "City A", status: "found" },
    { id: "2", name: "City B", status: "found" },
  ]);
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  run(
    `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
     VALUES (50, 'agenda_votes_legistar', 'u', 'k50', 's', 1, '2026-11-03'),
            (60, 'legistar_officerecords', 'u2', 'k60', 's', 1, '2026-12-03')`,
  );
  // Gov 1: Legistar client "a" and a CivicClerk tenant; gov 2: Legistar client "b".
  for (const [id, gov, platform, tenant] of [
    [1, "1", "legistar", "a"],
    [2, "1", "civicclerk", "acc"],
    [3, "2", "legistar", "b"],
  ] as const) {
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      10 + id,
      gov,
      `https://g${id}.example/`,
    );
    run(
      `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
                                    portal_url, created_at)
       VALUES (?, ?, ?, ?, ?, 'https://p.example/', '2026-11-01')`,
      id,
      gov,
      10 + id,
      platform,
      tenant,
    );
  }
  let meetingId = 0;
  let itemId = 0;
  /** One meeting on `date` of source `src` with one item on which `names` vote. */
  const vote = (src: number, date: string, names: string[], attribution: string | null = null) => {
    meetingId++;
    itemId++;
    const gov = src === 3 ? "2" : "1";
    const platform = src === 2 ? "civicclerk" : "legistar";
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                             meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 50, 'x', 'x')`,
      meetingId,
      src,
      gov,
      platform,
      `e${meetingId}`,
      date,
    );
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
                                 snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'Item', 50, 'x', 'x')`,
      itemId,
      meetingId,
      gov,
      platform,
      `i${itemId}`,
    );
    for (const n of names) {
      run(
        `INSERT INTO agenda_item_votes (agenda_item_id, person_name, vote, snapshot_id,
                                        updated_at, attribution)
         VALUES (?, ?, 'yes', 50, 'x', ?)`,
        itemId,
        n,
        attribution,
      );
    }
  };
  const official = (id: number, gov: string, name: string, status = "observed") =>
    run(
      `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at,
                              updated_at)
       VALUES (?, ?, ?, ?, ?, 'x', 'x')`,
      id,
      gov,
      name,
      name.toLowerCase(),
      status,
    );
  const voteName = (
    gov: string,
    platform: string,
    tenant: string,
    name: string,
    oid: number | null,
  ) =>
    run(
      `INSERT INTO official_vote_names (government_id, platform, tenant, person_name, official_id,
                                        match_rule, updated_at)
       VALUES (?, ?, ?, ?, ?, 'exact_name', 'x')`,
      gov,
      platform,
      tenant,
      name,
      oid,
    );
  let termId = 0;
  const term = (
    oid: number,
    gov: string,
    start: string | null,
    end: string | null,
    bodyKind: string | null = "governing",
    source = "legistar_officerecords",
    verifiedAt: string | null = null,
  ) => {
    termId++;
    run(
      `INSERT INTO official_terms (id, official_id, government_id, body, body_kind, start_date,
                                   end_date, source, source_url, snapshot_id, verified_at,
                                   updated_at)
       VALUES (?, ?, ?, 'City Council', ?, ?, ?, ?, ?, 60, ?, 'x')`,
      termId,
      oid,
      gov,
      bodyKind,
      start,
      end,
      source,
      `https://webapi.legistar.com/v1/a/officerecords/${termId}`,
      verifiedAt,
    );
    return termId;
  };
  return { db, sqlite, run, vote, official, voteName, term };
}

type Seed = Awaited<ReturnType<typeof seeded>>;

/** The fixture most tests use: one official per outcome. */
function standard(s: Seed) {
  const { vote, official, voteName, term } = s;
  // 100 Ann: votes in 2025 and 2026 on Legistar, one on CivicClerk; term 2024-2027 covers all.
  official(100, "1", "Ann Lee");
  voteName("1", "legistar", "a", "Ann Lee", 100);
  voteName("1", "civicclerk", "acc", "Ann Lee", 100);
  term(100, "1", "2024-01-01", "2027-12-31"); // 1
  term(100, "1", "2018-01-01", "2019-12-31"); // 2: covers no vote
  term(100, "1", "2024-01-01", null, "appointed"); // 3: not governing
  // 101 Bo: open-ended governing term.
  official(101, "1", "Bo Open");
  voteName("1", "legistar", "a", "Bo Open", 101);
  term(101, "1", "2025-01-01", null); // 4
  // 102 Cy: voted before the term started.
  official(102, "1", "Cy Early");
  voteName("1", "legistar", "a", "Cy Early", 102);
  term(102, "1", "2026-01-01", "2029-12-31"); // 5
  // 103 Di: only an appointed seat.
  official(103, "1", "Di Board");
  voteName("1", "legistar", "a", "Di Board", 103);
  term(103, "1", "2020-01-01", null, "appointed"); // 6
  // 104 Ed: a governing term, no votes at all.
  official(104, "1", "Ed Novote");
  term(104, "1", "2025-01-01", null); // 7
  // 105 Fay: retired, would qualify: never touched.
  official(105, "1", "Fay Gone", "retired");
  voteName("1", "legistar", "a", "Fay Gone", 105);
  term(105, "1", "2020-01-01", null); // 8
  // 200 Gus (gov 2): voted after the term ended.
  official(200, "2", "Gus Late");
  voteName("2", "legistar", "b", "Gus Late", 200);
  term(200, "2", "2020-01-01", "2024-12-31"); // 9

  vote(1, "2025-03-04", ["Ann Lee", "Bo Open", "Cy Early", "Di Board", "Fay Gone"]);
  vote(1, "2026-11-02", ["Ann Lee", "Bo Open", "Cy Early", "Di Board"]);
  vote(2, "2026-06-01", ["Ann Lee"]); // CivicClerk vote: same official, inside the term
  vote(3, "2025-02-01", ["Gus Late"]);
  vote(3, "2025-06-01", ["Gus Late"]);
}

describe("verifyOfficials", () => {
  it("dry run (the default) counts every outcome and writes nothing", async () => {
    const s = await seeded();
    standard(s);
    const out = await verifyOfficials(s.db, { now: NOW });
    expect(out.dryRun).toBe(true);
    expect(out.governments).toBe(2);
    expect(out.nextAfterGovernmentId).toBeNull();
    expect(out.officials).toBe(6);
    expect(out.retired).toBe(1);
    expect(out.byOutcome).toEqual({
      verified: 2,
      no_votes: 1,
      no_governing_term: 1,
      vote_before_term: 1,
      vote_after_term: 1,
      vote_between_terms: 0,
      unreadable_vote_date: 0,
    });
    expect(out.verifiedOpenEnded).toBe(1);
    expect(out.newlyVerified).toBe(2);
    expect(out.termsMarked).toBe(2);
    const statuses = s.run(
      `SELECT status, count(*) n FROM officials GROUP BY status ORDER BY status`,
    );
    expect(statuses).toEqual([
      { status: "observed", n: 6 },
      { status: "retired", n: 1 },
    ]);
    expect(s.run(`SELECT count(*) n FROM official_terms WHERE verified_at IS NOT NULL`)).toEqual([
      { n: 0 },
    ]);
    const cy = out.examples.find((e) => e.officialId === 102)!;
    expect(cy).toMatchObject({
      outcome: "vote_before_term",
      voteDates: 2,
      uncovered: ["2025-03-04"],
    });
    const gus = out.examples.find((e) => e.officialId === 200)!;
    expect(gus).toMatchObject({
      outcome: "vote_after_term",
      uncovered: ["2025-02-01", "2025-06-01"],
    });
  });

  it("writes: verified officials and the covering governing terms only", async () => {
    const s = await seeded();
    standard(s);
    await verifyOfficials(s.db, { dryRun: false, now: NOW });
    expect(s.run(`SELECT id, status, updated_at FROM officials ORDER BY id`)).toEqual([
      { id: 100, status: "verified", updated_at: NOW.toISOString() },
      { id: 101, status: "verified", updated_at: NOW.toISOString() },
      { id: 102, status: "observed", updated_at: "x" },
      { id: 103, status: "observed", updated_at: "x" },
      { id: 104, status: "observed", updated_at: "x" },
      { id: 105, status: "retired", updated_at: "x" },
      { id: 200, status: "observed", updated_at: "x" },
    ]);
    // Term 1 (Ann's covering seat) and 4 (Bo's); not Ann's old seat, not her appointed one.
    expect(
      s.run(`SELECT id, verified_at FROM official_terms WHERE verified_at IS NOT NULL ORDER BY id`),
    ).toEqual([
      { id: 1, verified_at: NOW.toISOString() },
      { id: 4, verified_at: NOW.toISOString() },
    ]);
  });

  it("a re-run changes nothing and keeps the first verified_at", async () => {
    const s = await seeded();
    standard(s);
    await verifyOfficials(s.db, { dryRun: false, now: NOW });
    const later = new Date("2026-12-10T00:00:00Z");
    const again = await verifyOfficials(s.db, { dryRun: false, now: later });
    expect(again.newlyVerified).toBe(0);
    expect(again.unverified).toBe(0);
    expect(again.termsMarked).toBe(0);
    expect(again.termsCleared).toBe(0);
    expect(
      s.run(`SELECT DISTINCT verified_at FROM official_terms WHERE verified_at IS NOT NULL`),
    ).toEqual([{ verified_at: NOW.toISOString() }]);
  });

  it("a misattributed vote is not a vote date", async () => {
    const s = await seeded();
    s.official(100, "1", "Ann Lee");
    s.voteName("1", "legistar", "a", "Ann Lee", 100);
    s.term(100, "1", "2024-01-01", "2027-12-31");
    s.vote(1, "2025-03-04", ["Ann Lee"]);
    s.vote(1, "2020-01-01", ["Ann Lee"], "misattributed");
    const out = await verifyOfficials(s.db, { now: NOW });
    expect(out.byOutcome.verified).toBe(1);
  });

  it("a vote on a superseded agenda item is not a vote date", async () => {
    const s = await seeded();
    s.official(100, "1", "Ann Lee");
    s.voteName("1", "legistar", "a", "Ann Lee", 100);
    s.term(100, "1", "2024-01-01", "2027-12-31");
    s.vote(1, "2025-03-04", ["Ann Lee"]);
    s.vote(1, "2020-01-01", ["Ann Lee"]);
    expect((await verifyOfficials(s.db, { now: NOW })).byOutcome.vote_before_term).toBe(1);
    s.run(
      `UPDATE agenda_items SET superseded_at = 'x', superseded_reason = 'dropped' WHERE id = 2`,
    );
    expect((await verifyOfficials(s.db, { now: NOW })).byOutcome.verified).toBe(1);
  });

  it("a vote name links only through its own government, platform and client", async () => {
    const s = await seeded();
    s.official(100, "1", "Ann Lee");
    // Linked on Legistar client "a" only; the same name votes on CivicClerk before her term.
    s.voteName("1", "legistar", "a", "Ann Lee", 100);
    s.term(100, "1", "2024-01-01", "2027-12-31");
    s.vote(1, "2025-03-04", ["Ann Lee"]);
    s.vote(2, "2019-01-01", ["Ann Lee"]);
    expect((await verifyOfficials(s.db, { now: NOW })).byOutcome.verified).toBe(1);
    // Once the CivicClerk name is linked to her too, that early vote must be covered.
    s.voteName("1", "civicclerk", "acc", "Ann Lee", 100);
    expect((await verifyOfficials(s.db, { now: NOW })).byOutcome.vote_before_term).toBe(1);
  });

  it("a name in review (no official) adds no dates to anyone", async () => {
    const s = await seeded();
    s.official(100, "1", "Ann Lee");
    s.voteName("1", "legistar", "a", "Ann Lee", 100);
    s.voteName("1", "legistar", "a", "Mayor Lee", null);
    s.term(100, "1", "2024-01-01", null);
    s.vote(1, "2025-03-04", ["Ann Lee"]);
    s.vote(1, "2010-01-01", ["Mayor Lee"]);
    expect((await verifyOfficials(s.db, { now: NOW })).byOutcome.verified).toBe(1);
  });

  it("terms of other sources or with no body_kind never verify", async () => {
    const s = await seeded();
    s.official(100, "1", "Ann Lee");
    s.voteName("1", "legistar", "a", "Ann Lee", 100);
    s.term(100, "1", "2024-01-01", null, "governing", "votes");
    s.term(100, "1", "2024-01-01", null, null);
    s.vote(1, "2025-03-04", ["Ann Lee"]);
    const out = await verifyOfficials(s.db, { dryRun: false, now: NOW });
    expect(out.byOutcome.no_governing_term).toBe(1);
    expect(s.run(`SELECT count(*) n FROM official_terms WHERE verified_at IS NOT NULL`)).toEqual([
      { n: 0 },
    ]);
  });

  it("a verified official whose new vote falls outside every term goes back to observed", async () => {
    const s = await seeded();
    standard(s);
    await verifyOfficials(s.db, { dryRun: false, now: NOW });
    s.vote(1, "2028-02-01", ["Ann Lee"]); // after her term ends
    const later = new Date("2028-03-01T00:00:00Z");
    const out = await verifyOfficials(s.db, { dryRun: false, now: later });
    expect(out.unverified).toBe(1);
    expect(out.termsCleared).toBe(1);
    expect(s.run(`SELECT status FROM officials WHERE id = 100`)).toEqual([{ status: "observed" }]);
    expect(s.run(`SELECT verified_at FROM official_terms WHERE id = 1`)).toEqual([
      { verified_at: null },
    ]);
  });

  it("a marked term re-shaped out of governing is cleared", async () => {
    const s = await seeded();
    standard(s);
    await verifyOfficials(s.db, { dryRun: false, now: NOW });
    s.run(`UPDATE official_terms SET body_kind = 'appointed' WHERE id = 4`);
    const out = await verifyOfficials(s.db, { dryRun: false, now: NOW });
    expect(out.termsCleared).toBe(1);
    expect(s.run(`SELECT status FROM officials WHERE id = 101`)).toEqual([{ status: "observed" }]);
    expect(s.run(`SELECT verified_at FROM official_terms WHERE id = 4`)).toEqual([
      { verified_at: null },
    ]);
  });

  it("pages governments by id with a cursor", async () => {
    const s = await seeded();
    standard(s);
    const first = await verifyOfficials(s.db, { limit: 1, now: NOW });
    expect(first.governments).toBe(1);
    expect(first.nextAfterGovernmentId).toBe("1");
    expect(first.officials).toBe(5);
    const second = await verifyOfficials(s.db, { limit: 1, afterGovernmentId: "1", now: NOW });
    expect(second.officials).toBe(1);
    expect(second.byOutcome.vote_after_term).toBe(1);
    expect(second.nextAfterGovernmentId).toBe("2");
    const third = await verifyOfficials(s.db, { limit: 1, afterGovernmentId: "2", now: NOW });
    expect(third.governments).toBe(0);
    expect(third.nextAfterGovernmentId).toBeNull();
  });

  it("refuses a page size out of range", async () => {
    const s = await seeded();
    for (const limit of [0, -1, 1.5, MAX_OFFICIALS_VERIFY_PAGE + 1]) {
      await expect(verifyOfficials(s.db, { limit })).rejects.toThrow(RangeError);
    }
  });
});
