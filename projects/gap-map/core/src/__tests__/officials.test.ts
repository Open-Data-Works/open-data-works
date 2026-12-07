import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENDA_ITEMS_FLOW,
  MAX_OFFICIALS_LOAD_PAGE,
  OFFICIALS_LOAD_PHASES,
  OFFICIAL_MATCH_RULES,
  OFFICIAL_NAME_FORMS,
  OFFICIAL_STATUSES,
  isNotAPerson,
  isOfficialsLoadPhase,
  legistarItemPeople,
  legistarVotePersonIds,
  loadOfficials,
  normalizeOfficialName,
  type OfficialsLoadPhase,
} from "../index.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;

// ── Names ──────────────────────────────────────────────────────────────────────────────────

describe("normalizeOfficialName", () => {
  const key = (s: string) => normalizeOfficialName(s).key;

  it("treats punctuation, spacing and case variants as one name", () => {
    expect(key("Jennifer Torres")).toBe("jennifer torres");
    expect(key("Jennifer. Torres")).toBe("jennifer torres");
    expect(key("Jennifer  Torres")).toBe("jennifer torres");
    expect(key(" JENNIFER TORRES ")).toBe("jennifer torres");
    expect(normalizeOfficialName("Jennifer Torres").form).toBe("full");
  });

  it("keeps middle initials and different first names apart (review, never a merge)", () => {
    expect(key("Tim A. Drumm")).not.toBe(key("Tim Drumm"));
    expect(key("Greg Fenner")).not.toBe(key("Gregory Fenner"));
  });

  it("reorders 'Last, First' only with one comma and no suffix", () => {
    expect(key("Adkins, Melanie")).toBe("melanie adkins");
    expect(key("Adkins, Melanie R.")).toBe("melanie r adkins");
    expect(key("John Smith, Jr.")).toBe("john smith jr");
    expect(key("John Smith Jr.")).toBe("john smith jr");
    expect(key("John Smith, Jr.")).not.toBe(key("John Smith, Sr."));
    expect(key("John Smith Jr.")).not.toBe(key("John Smith"));
    expect(normalizeOfficialName("John Smith, Jr.").form).toBe("full");
  });

  it("lifts role words into a hint; a surname or title left alone goes to review", () => {
    expect(normalizeOfficialName("Mayor Lago")).toEqual({
      key: "lago",
      form: "surname_only",
      roleHint: "mayor",
      party: null,
      district: null,
    });
    expect(normalizeOfficialName("Vice Mayor Avila-Vazquez")).toMatchObject({
      key: "avila-vazquez",
      form: "surname_only",
      roleHint: "vice mayor",
    });
    expect(normalizeOfficialName("ALD. BAUMAN")).toMatchObject({
      key: "bauman",
      form: "surname_only",
      roleHint: "ald",
    });
    expect(normalizeOfficialName("Commissioner O’Brien")).toMatchObject({
      key: "o'brien",
      form: "surname_only",
    });
    expect(normalizeOfficialName("Commissioner")).toMatchObject({ key: "", form: "title_only" });
    // A bare role word is a real member listed by seat: review, not "not a person".
    expect(normalizeOfficialName("Mayor")).toMatchObject({ form: "title_only", roleHint: "mayor" });
    expect(normalizeOfficialName("Chair").form).toBe("title_only");
    // Only initials before the surname: review (README: initials never merge).
    expect(normalizeOfficialName("J. Smith")).toMatchObject({
      key: "j smith",
      form: "initials_only",
    });
    expect(normalizeOfficialName("J. R. Smith").form).toBe("initials_only");
    expect(normalizeOfficialName("E. Keith Berry").form).toBe("full");
    expect(normalizeOfficialName("JJ Carlson").form).toBe("full");
    expect(normalizeOfficialName("Lago").form).toBe("surname_only");
    expect(normalizeOfficialName("Lago Jr.").form).toBe("surname_only");
    expect(normalizeOfficialName("Dr. Mary Ann Lee")).toMatchObject({
      key: "mary ann lee",
      form: "full",
      roleHint: "dr",
    });
    expect(normalizeOfficialName("Mayor Pro Tem Rene Flores")).toMatchObject({
      key: "rene flores",
      roleHint: "mayor pro tem",
    });
  });

  it("lifts a trailing (D-5) into party and district hints", () => {
    expect(normalizeOfficialName("Jane Doe (D-5)")).toEqual({
      key: "jane doe",
      form: "full",
      roleHint: null,
      party: "D",
      district: "5",
    });
    expect(normalizeOfficialName("Supervisor Jane Doe (R - At Large)")).toMatchObject({
      key: "jane doe",
      roleHint: "supervisor",
      party: "R",
      district: "At Large",
    });
  });

  it("composes Unicode (NFC) and keeps diacritics distinct", () => {
    const nfd = "José Núñez";
    expect(key(nfd)).toBe(key("José Núñez"));
    expect(key("José Núñez")).not.toBe(key("Jose Nunez"));
  });

  it("recognizes names that are not a person", () => {
    for (const s of ["Vacant Seat", "VACANCY", "Seat 4", "District 3", "12", "Seat4", "TBD"]) {
      expect(isNotAPerson(s), s).toBe(true);
      expect(normalizeOfficialName(s).form, s).toBe("not_a_person");
    }
    for (const s of ["Rene Flores", "Mayor Lago", "Ward Connerly", "Seat Belt"]) {
      expect(isNotAPerson(s), s).toBe(false);
    }
  });

  it("forms are the registry's", () => {
    const seen = ["Jane Doe", "J. Doe", "Lago", "Commissioner", "Vacant"].map(
      (s) => normalizeOfficialName(s).form,
    );
    expect([...seen].sort()).toEqual([...OFFICIAL_NAME_FORMS].sort());
  });
});

describe("Legistar person ids in stored answers", () => {
  it("reads VotePersonId per member, names shaped as the votes parser shapes them", () => {
    const m = legistarVotePersonIds(
      JSON.stringify([
        { VotePersonId: 7, VotePersonName: "Rene  Flores", VoteValueName: "Aye" },
        { VotePersonId: "8", VotePersonName: "Mayor Lago", VoteValueName: "Nay" },
        { VotePersonId: null, VotePersonName: "Ann Lee", VoteValueName: "Aye" },
        { VotePersonId: 9, VotePersonName: "Rene Flores", VoteValueName: "Aye" },
        { VotePersonId: 0, VotePersonName: "Zero Id", VoteValueName: "Aye" },
      ]),
    );
    expect([...m]).toEqual([
      ["Rene Flores", "7"],
      ["Mayor Lago", "8"],
      ["Ann Lee", null],
      ["Zero Id", null],
    ]);
  });

  it("reads movers and seconders of an items answer", () => {
    const people = legistarItemPeople(
      JSON.stringify([
        { EventItemMover: "ALD. BAUMAN", EventItemMoverId: 1661, EventItemSeconder: null },
        {
          EventItemMover: "ALD. BAUMAN",
          EventItemMoverId: 1661,
          EventItemSeconder: "Ann Lee",
          EventItemSeconderId: 12,
        },
        { EventItemMover: null, EventItemMoverId: null },
      ]),
    );
    expect(people).toEqual([
      { name: "ALD. BAUMAN", personId: "1661" },
      { name: "Ann Lee", personId: "12" },
    ]);
  });
});

// ── Loader (real SQLite with the migrations) ───────────────────────────────────────────────

function memBucket() {
  const objects = new Map<string, string>();
  return {
    objects,
    r2: {
      get: (key: string) => {
        const d = objects.get(key);
        return Promise.resolve(d === undefined ? null : { text: () => Promise.resolve(d) });
      },
    } as unknown as R2Bucket,
  };
}

async function seeded() {
  const { db, sqlite } = await migratedD1();
  const b = memBucket();
  seedGovernments(sqlite, [
    { id: "1", name: "City of Round Rock", state: "TX", status: "found" },
    { id: "2", name: "Town of Parker", state: "CO", status: "found" },
    { id: "5", name: "Polk County", state: "IA", status: "found" },
    { id: "6", name: "City of Des Moines", state: "IA", status: "found" },
  ]);
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  const sources: [number, string, string, string][] = [
    [1, "1", "legistar", "roundrock"],
    [2, "2", "civicclerk", "parkerco"],
    [5, "5", "legistar", "polk"],
    [6, "6", "legistar", "polk"], // one Legistar client serving two governments
  ];
  for (const [id, gid, platform, tenant] of sources) {
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      id * 11,
      gid,
      `https://gov${gid}.example/`,
    );
    run(
      `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
                                    portal_url, created_at)
       VALUES (?, ?, ?, ?, ?, 'https://portal.example/', '2026-11-01')`,
      id,
      gid,
      id * 11,
      platform,
      tenant,
    );
    // Meeting id = source id * 10.
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                             meeting_date, snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '2026-11-02', 1, '2026-11-01', '2026-11-01')`,
      id * 10,
      id,
      gid,
      platform,
      `ev${id}`,
    );
  }
  const snapshot = (id: number, source: string, body: string, store = true) => {
    const key = `sources/${source}/2026-11-03/s${id}.json`;
    run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (?, ?, 'https://webapi.legistar.com/v1/x', ?, 's', ?, '2026-11-03')`,
      id,
      source,
      key,
      body.length,
    );
    if (store) b.objects.set(key, body);
  };
  const item = (id: number, meetingId: number, gid: string, platform: string) =>
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
                                 snapshot_id, first_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'An item', 1, '2026-11-03', '2026-11-03')`,
      id,
      meetingId,
      gid,
      platform,
      `vi${id}`,
    );
  const votes = (itemId: number, snapshotId: number, names: string[]) => {
    for (const n of names) {
      run(
        `INSERT INTO agenda_item_votes (agenda_item_id, person_name, vote, snapshot_id, updated_at)
         VALUES (?, ?, 'yes', ?, '2026-11-03')`,
        itemId,
        n,
        snapshotId,
      );
    }
  };
  /** A Legistar votes answer: [person id or null, name]. */
  const answer = (rows: [number | null, string][]) =>
    JSON.stringify(
      rows.map(([id, n]) => ({ VotePersonId: id, VotePersonName: n, VoteValueName: "Aye" })),
    );
  const count = (table: string) =>
    Number(sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get()?.n ?? 0);
  const voteNames = () =>
    sqlite
      .prepare(
        `SELECT n.government_id g, n.person_name name, n.match_rule rule, o.display_name official
         FROM official_vote_names n LEFT JOIN officials o ON o.id = n.official_id
         ORDER BY n.government_id, n.person_name`,
      )
      .all();
  const load = (phase: OfficialsLoadPhase, dryRun = false, limit = MAX_OFFICIALS_LOAD_PAGE) =>
    loadOfficials(db, b.r2, { phase, afterId: 0, limit, dryRun }, new Date("2026-12-03T00:00:00Z"));
  return { db, sqlite, b, run, snapshot, item, votes, answer, count, voteNames, load };
}

/** Round Rock: two spellings of one id, a title-only name with an id, a non-person, no-id names. */
async function roundRock() {
  const s = await seeded();
  s.snapshot(
    101,
    "agenda_votes_legistar",
    s.answer([
      [8, "Mayor Lago"],
      [7, "Rene Flores"],
      [99, "Vacant Seat"],
      [null, "Ann Lee"],
    ]),
  );
  s.snapshot(
    102,
    "agenda_votes_legistar",
    s.answer([
      [7, "Rene A. Flores"],
      [8, "Raul Lago"],
      [null, "Ann Lee"],
    ]),
  );
  s.item(1001, 10, "1", "legistar");
  s.item(1002, 10, "1", "legistar");
  s.votes(1001, 101, ["Mayor Lago", "Rene Flores", "Vacant Seat", "Ann Lee"]);
  s.votes(1002, 102, ["Rene A. Flores", "Raul Lago", "Ann Lee"]);
  return s;
}

describe("loadOfficials: legistar_votes", () => {
  it("dry run counts and writes nothing", async () => {
    const s = await roundRock();
    const r = await s.load("legistar_votes", true);
    expect(r).toMatchObject({ dryRun: true, scanned: 2, officialsCreated: 3, vendorIdsAdded: 2 });
    expect(r.voteNamesWritten).toBe(6);
    expect(s.count("officials") + s.count("official_vendor_ids")).toBe(0);
    expect(s.count("official_vote_names")).toBe(0);
  });

  it("keys a person by vendor id: two spellings of one id are one official; a title-only name joins by id", async () => {
    const s = await roundRock();
    const r = await s.load("legistar_votes");
    expect(r.byRule).toEqual({
      vendor_id: 4,
      exact_name: 1,
      reviewed: 0,
      not_a_person: 1,
      review: 0,
    });
    expect(s.voteNames()).toEqual([
      { g: "1", name: "Ann Lee", rule: "exact_name", official: "Ann Lee" },
      { g: "1", name: "Mayor Lago", rule: "vendor_id", official: "Raul Lago" },
      { g: "1", name: "Raul Lago", rule: "vendor_id", official: "Raul Lago" },
      { g: "1", name: "Rene A. Flores", rule: "vendor_id", official: "Rene Flores" },
      { g: "1", name: "Rene Flores", rule: "vendor_id", official: "Rene Flores" },
      { g: "1", name: "Vacant Seat", rule: "not_a_person", official: null },
    ]);
    expect(s.count("officials")).toBe(3);
    expect(
      s.sqlite
        .prepare(
          `SELECT platform, tenant, vendor_person_id id, snapshot_id FROM official_vendor_ids
           ORDER BY vendor_person_id`,
        )
        .all(),
    ).toEqual([
      { platform: "legistar", tenant: "roundrock", id: "7", snapshot_id: 101 },
      { platform: "legistar", tenant: "roundrock", id: "8", snapshot_id: 102 },
    ]);
    expect(
      s.sqlite
        .prepare(`SELECT DISTINCT status FROM officials`)
        .all()
        .map((r) => r.status),
    ).toEqual(["observed"]);
  });

  it("is idempotent: a re-run writes nothing", async () => {
    const s = await roundRock();
    await s.load("legistar_votes");
    const before = s.voteNames();
    const again = await s.load("legistar_votes");
    expect(again).toMatchObject({ officialsCreated: 0, vendorIdsAdded: 0, voteNamesWritten: 0 });
    expect(again.unchanged).toBe(again.names);
    expect(s.voteNames()).toEqual(before);
    expect(s.count("officials")).toBe(3);
  });

  it("pages by item id and ends with the same result as one page", async () => {
    const s = await roundRock();
    let after = 0;
    let pages = 0;
    for (;;) {
      const r = await loadOfficials(s.db, s.b.r2, {
        phase: "legistar_votes",
        afterId: after,
        limit: 1,
        dryRun: false,
      });
      pages++;
      if (r.nextAfterId === null) break;
      after = r.nextAfterId;
    }
    expect(pages).toBe(3); // two full pages, one empty
    // Page 1 saw only "Mayor Lago" for id 8: review, until a page brings the full name.
    expect(s.voteNames().find((v) => v.name === "Mayor Lago")).toMatchObject({ rule: "review" });
    // A re-run settles it: the same links as one page.
    await s.load("legistar_votes");
    const one = await roundRock();
    await one.load("legistar_votes");
    expect(s.voteNames()).toEqual(one.voteNames());
  });

  it("never overwrites a reviewed row", async () => {
    const s = await roundRock();
    await s.load("legistar_votes");
    s.run(
      `UPDATE official_vote_names SET match_rule = 'reviewed', official_id = NULL
       WHERE person_name = 'Mayor Lago'`,
    );
    const r = await s.load("legistar_votes");
    expect(r.keptReviewed).toBe(1);
    expect(s.voteNames().find((v) => v.name === "Mayor Lago")).toMatchObject({
      rule: "reviewed",
      official: null,
    });
  });

  it("sends a surname-only name to review when its id has no full-name official yet", async () => {
    const s = await seeded();
    s.snapshot(101, "agenda_votes_legistar", s.answer([[8, "Mayor Lago"]]));
    s.item(1001, 10, "1", "legistar");
    s.votes(1001, 101, ["Mayor Lago"]);
    const r = await s.load("legistar_votes");
    expect(r.byRule.review).toBe(1);
    expect(r.reviewExamples).toEqual([
      { governmentId: "1", personName: "Mayor Lago", reason: "surname_only" },
    ]);
    expect(s.count("officials")).toBe(0);
  });

  it("one name key with two vendor ids in a government is two people: the second goes to review", async () => {
    const s = await seeded();
    s.snapshot(101, "agenda_votes_legistar", s.answer([[50, "Sam Ortiz"]]));
    s.snapshot(102, "agenda_votes_legistar", s.answer([[51, "Sam. Ortiz"]]));
    s.item(1001, 10, "1", "legistar");
    s.item(1002, 10, "1", "legistar");
    s.votes(1001, 101, ["Sam Ortiz"]);
    s.votes(1002, 102, ["Sam. Ortiz"]);
    const r = await s.load("legistar_votes");
    expect(s.count("officials")).toBe(1);
    expect(s.voteNames().map((v) => [v.name, v.rule])).toEqual([
      ["Sam Ortiz", "vendor_id"],
      ["Sam. Ortiz", "review"],
    ]);
    expect(r.reviewExamples[0]!.reason).toContain("two legistar person ids");
  });

  it("one name carrying two person ids is two people: review, never merged, in any page order", async () => {
    const build = async () => {
      const s = await seeded();
      s.snapshot(101, "agenda_votes_legistar", s.answer([[50, "Sam Ortiz"]]));
      s.snapshot(102, "agenda_votes_legistar", s.answer([[51, "Sam Ortiz"]]));
      s.item(1001, 10, "1", "legistar");
      s.item(1002, 10, "1", "legistar");
      s.votes(1001, 101, ["Sam Ortiz"]);
      s.votes(1002, 102, ["Sam Ortiz"]);
      return s;
    };
    const one = await build();
    const r = await one.load("legistar_votes");
    expect(r.conflicts).toBe(1);
    expect(one.voteNames().map((v) => [v.name, v.rule])).toEqual([["Sam Ortiz", "review"]]);
    expect(one.count("officials") + one.count("official_vendor_ids")).toBe(0);
    // One item per page: page 1 links id 50, page 2 sees id 51 under the same name.
    const paged = await build();
    const page = (afterId: number) =>
      loadOfficials(paged.db, paged.b.r2, {
        phase: "legistar_votes",
        afterId,
        limit: 1,
        dryRun: false,
      });
    await page(0);
    await page(1001);
    expect(paged.voteNames().map((v) => [v.name, v.rule])).toEqual([["Sam Ortiz", "review"]]);
    // Re-reading page 1 alone (id 50 only) does not flip it back.
    await page(0);
    expect(paged.voteNames().map((v) => [v.name, v.rule])).toEqual([["Sam Ortiz", "review"]]);
  });

  it("a name stored under one person id that later resolves to another official goes to review", async () => {
    const s = await seeded();
    // Page 1: "Sam Ortiz" is id 50 (official A); "Sam R. Ortiz" is id 51 (official B).
    s.snapshot(
      101,
      "agenda_votes_legistar",
      s.answer([
        [50, "Sam Ortiz"],
        [51, "Sam R. Ortiz"],
      ]),
    );
    // Page 2: "Sam Ortiz" with id 51.
    s.snapshot(102, "agenda_votes_legistar", s.answer([[51, "Sam Ortiz"]]));
    s.item(1001, 10, "1", "legistar");
    s.item(1002, 10, "1", "legistar");
    s.votes(1001, 101, ["Sam Ortiz", "Sam R. Ortiz"]);
    s.votes(1002, 102, ["Sam Ortiz"]);
    const page = (afterId: number) =>
      loadOfficials(s.db, s.b.r2, { phase: "legistar_votes", afterId, limit: 1, dryRun: false });
    await page(0);
    expect(s.voteNames().find((v) => v.name === "Sam Ortiz")).toMatchObject({ rule: "vendor_id" });
    await page(1001);
    await page(0);
    expect(s.voteNames().find((v) => v.name === "Sam Ortiz")).toMatchObject({
      rule: "review",
      official: null,
    });
    expect(s.voteNames().find((v) => v.name === "Sam R. Ortiz")).toMatchObject({
      rule: "vendor_id",
    });
  });

  it("a reviewed name creates no official and claims no person id", async () => {
    const s = await seeded();
    s.snapshot(101, "agenda_votes_legistar", s.answer([[50, "Jo Ortiz"]]));
    s.item(1001, 10, "1", "legistar");
    s.votes(1001, 101, ["Jo Ortiz"]);
    s.run(
      `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at,
                              updated_at)
       VALUES (900, '1', 'Joanna Ortiz', 'joanna ortiz', 'observed', 'x', 'x')`,
    );
    s.run(
      `INSERT INTO official_vote_names (government_id, platform, tenant, person_name, official_id,
                                        match_rule, updated_at)
       VALUES ('1', 'legistar', 'roundrock', 'Jo Ortiz', 900, 'reviewed', 'x')`,
    );
    const r = await s.load("legistar_votes");
    expect(r).toMatchObject({ keptReviewed: 1, officialsCreated: 0, vendorIdsAdded: 0 });
    expect(s.count("officials")).toBe(1);
    expect(s.count("official_vendor_ids")).toBe(0);
  });

  it("counts review names that carry an id (a second pass may link them)", async () => {
    const s = await seeded();
    s.snapshot(
      101,
      "agenda_votes_legistar",
      s.answer([
        [8, "Mayor Lago"],
        [9, "J. Smith"],
      ]),
    );
    s.item(1001, 10, "1", "legistar");
    s.votes(1001, 101, ["Mayor Lago", "J. Smith"]);
    const r = await s.load("legistar_votes");
    expect(r).toMatchObject({ reviewAwaitingId: 2, conflicts: 0 });
    expect(r.byRule.review).toBe(2);
  });

  it("a Legistar client serving two governments gives each its own official", async () => {
    const s = await seeded();
    s.snapshot(201, "agenda_votes_legistar", s.answer([[7, "Pat Kim"]]));
    s.item(5001, 50, "5", "legistar");
    s.item(6001, 60, "6", "legistar");
    // Identical answers share one snapshot.
    s.votes(5001, 201, ["Pat Kim"]);
    s.votes(6001, 201, ["Pat Kim"]);
    await s.load("legistar_votes");
    expect(
      s.sqlite
        .prepare(
          `SELECT o.government_id g, v.tenant, v.vendor_person_id id FROM officials o
           JOIN official_vendor_ids v ON v.official_id = o.id ORDER BY g`,
        )
        .all(),
    ).toEqual([
      { g: "5", tenant: "polk", id: "7" },
      { g: "6", tenant: "polk", id: "7" },
    ]);
  });

  it("skips misattributed votes (another item's roll call): its members are not linked", async () => {
    const s = await seeded();
    s.snapshot(101, "agenda_votes_legistar", s.answer([[7, "Pat Kim"]]));
    s.item(1001, 10, "1", "legistar");
    s.votes(1001, 101, ["Pat Kim"]);
    s.run(`UPDATE agenda_item_votes SET attribution = 'misattributed'`);
    const r = await s.load("legistar_votes");
    expect(r.names).toBe(0);
    expect(s.count("officials") + s.count("official_vote_names")).toBe(0);
  });

  it("an answer missing in R2 is counted; its names still link by exact name", async () => {
    const s = await seeded();
    s.snapshot(101, "agenda_votes_legistar", s.answer([[7, "Rene Flores"]]), false);
    s.item(1001, 10, "1", "legistar");
    s.votes(1001, 101, ["Rene Flores"]);
    const r = await s.load("legistar_votes");
    expect(r).toMatchObject({ unreadable: 1, vendorIdsAdded: 0 });
    expect(r.unreadableExamples).toEqual([{ snapshotId: 101, reason: "answer missing in R2" }]);
    expect(s.voteNames().map((v) => v.rule)).toEqual(["exact_name"]);
    // Once the id is readable, the row is upgraded to vendor_id on the same official.
    s.b.objects.set(
      "sources/agenda_votes_legistar/2026-11-03/s101.json",
      s.answer([[7, "Rene Flores"]]),
    );
    await s.load("legistar_votes");
    expect(s.voteNames().map((v) => v.rule)).toEqual(["vendor_id"]);
    expect(s.count("officials")).toBe(1);
  });
});

describe("loadOfficials: legistar_items", () => {
  it("records movers' and seconders' ids for roll-call names only", async () => {
    const s = await roundRock();
    s.snapshot(
      301,
      "agenda_items_legistar",
      JSON.stringify([
        { EventItemId: 1, EventItemMover: "Rene Flores", EventItemMoverId: 7 },
        {
          EventItemId: 2,
          EventItemMover: "Ann Lee",
          EventItemMoverId: 12,
          EventItemSeconder: "Staff Person",
          EventItemSeconderId: 77,
        },
      ]),
    );
    s.run(
      `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
       VALUES (?, 'meeting:10', 'loaded', 'items', '{"snapshotId":301}', '2026-11-03')`,
      AGENDA_ITEMS_FLOW,
    );
    const r = await s.load("legistar_items");
    expect(r).toMatchObject({ scanned: 1, names: 2, notVoters: 1, vendorIdsAdded: 2 });
    expect(s.voteNames().map((v) => [v.name, v.rule])).toEqual([
      ["Ann Lee", "vendor_id"],
      ["Rene Flores", "vendor_id"],
    ]);
    // The votes pass then finds the ids already recorded: Ann Lee keeps vendor_id, no new rows.
    await s.load("legistar_votes");
    expect(s.voteNames().find((v) => v.name === "Ann Lee")).toMatchObject({ rule: "vendor_id" });
    expect(s.count("officials")).toBe(3);
    expect(s.count("official_vendor_ids")).toBe(3); // 7, 8, 12
  });
});

describe("loadOfficials: civicclerk", () => {
  it("links by exact name within the government, never across governments", async () => {
    const s = await roundRock();
    s.item(2001, 20, "2", "civicclerk");
    s.votes(2001, 1, ["Ann Lee", "Ann  Lee", "Commissioner Smith", "Vacant", "Lee, Ann"]);
    const r = await s.load("civicclerk");
    expect(r).toMatchObject({ scanned: 1, vendorIdsAdded: 0, officialsCreated: 1 });
    expect(s.voteNames().filter((v) => v.g === "2")).toEqual([
      { g: "2", name: "Ann  Lee", rule: "exact_name", official: "Ann Lee" },
      { g: "2", name: "Ann Lee", rule: "exact_name", official: "Ann Lee" },
      { g: "2", name: "Commissioner Smith", rule: "review", official: null },
      { g: "2", name: "Lee, Ann", rule: "exact_name", official: "Ann Lee" },
      { g: "2", name: "Vacant", rule: "not_a_person", official: null },
    ]);
    // Round Rock's Ann Lee (Legistar) is another person row.
    await s.load("legistar_votes");
    expect(
      s.sqlite
        .prepare(`SELECT government_id g FROM officials WHERE name_key = 'ann lee' ORDER BY g`)
        .all(),
    ).toEqual([{ g: "1" }, { g: "2" }]);
  });
});

// ── Vocabularies ───────────────────────────────────────────────────────────────────────────

describe("officials vocabularies", () => {
  const sql = readText(new URL("../../../migrations/0027_officials.sql", import.meta.url), "utf8");
  const commented = (column: string) => {
    const m = new RegExp(`\\b${column}\\s+TEXT[^\\n]*--\\s*([a-z_ |]+)`).exec(sql);
    return m![1]!
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
  };

  it("match_rule and status are the migration's vocabularies", () => {
    expect([...OFFICIAL_MATCH_RULES]).toEqual(commented("match_rule"));
    expect([...OFFICIAL_STATUSES]).toEqual(commented("status"));
  });

  it("the loader counts every match rule and emits nothing else", async () => {
    const s = await roundRock();
    const r = await s.load("legistar_votes");
    expect(Object.keys(r.byRule).sort()).toEqual([...OFFICIAL_MATCH_RULES].sort());
    const stored = s.sqlite
      .prepare(`SELECT DISTINCT match_rule r FROM official_vote_names`)
      .all()
      .map((x) => x.r);
    for (const rule of stored) expect(OFFICIAL_MATCH_RULES).toContain(rule);
  });

  it("phases", () => {
    for (const p of OFFICIALS_LOAD_PHASES) expect(isOfficialsLoadPhase(p)).toBe(true);
    expect(isOfficialsLoadPhase("escribe")).toBe(false);
  });
});
