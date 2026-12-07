import { describe, expect, it } from "vitest";
import {
  CONTACT_FIELD_RE,
  LEGISTAR_ROSTER_FIELDS,
  LEGISTAR_ROSTER_KINDS,
  LEGISTAR_ROSTER_PAGE,
  LEGISTAR_ROSTER_SOURCES,
  OFFICIAL_BODY_KINDS,
  ROSTER_SHAPE_STATUSES,
  ROSTER_UNLINKED_REASONS,
  RosterInputError,
  classifyBodies,
  isCurrentRecord,
  legistarRosterUrl,
  parseRosterAnswer,
  parseRosterAnswerPost,
  shapeLegistarTerms,
  statedDate,
  storeRosterAnswer,
  type LegistarBody,
  type LegistarOfficeRecord,
  type ShapeTermsResult,
} from "../index.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-03T12:00:00Z");

// ── URLs and fields ────────────────────────────────────────────────────────────────────────

describe("legistarRosterUrl", () => {
  it("builds the one accepted URL: fixed $select, ordered, one page", () => {
    expect(legistarRosterUrl("roundrock", "bodies", 0)).toBe(
      "https://webapi.legistar.com/v1/roundrock/bodies?$select=BodyId,BodyName,BodyTypeId," +
        "BodyTypeName,BodyActiveFlag&$orderby=BodyId&$top=1000&$skip=0",
    );
    expect(legistarRosterUrl("roundrock", "officerecords", 2000)).toContain(
      "/roundrock/officerecords?$select=OfficeRecordId,OfficeRecordPersonId,",
    );
    expect(legistarRosterUrl("roundrock", "officerecords", 2000)).toMatch(/&\$skip=2000$/);
  });

  it("refuses odd clients and skips", () => {
    for (const [client, skip] of [
      ["round rock", 0],
      ["../x", 0],
      ["", 0],
      ["roundrock", 5],
      ["roundrock", -1000],
      ["roundrock", LEGISTAR_ROSTER_PAGE * 20],
    ] as const) {
      expect(() => legistarRosterUrl(client, "bodies", skip)).toThrow(RosterInputError);
    }
  });

  it("selects no contact field (email, phone, address, fax, URL, contact, support, extra text)", () => {
    for (const kind of LEGISTAR_ROSTER_KINDS) {
      for (const f of LEGISTAR_ROSTER_FIELDS[kind]) expect(f).not.toMatch(CONTACT_FIELD_RE);
    }
    // The regex catches the contact fields Legistar actually serves on these endpoints.
    for (const f of [
      "OfficeRecordEmail",
      "OfficeRecordSupportFullName",
      "OfficeRecordSupportNameId",
      "OfficeRecordExtraText",
      "BodyContactEmail",
      "BodyContactPhone",
      "BodyContactFullName",
      "PersonAddress1",
      "PersonFax",
      "PersonWWW",
      "PersonUrl",
    ]) {
      expect(f).toMatch(CONTACT_FIELD_RE);
    }
  });

  it("every kind has a source name, a field list and an id first", () => {
    expect(Object.keys(LEGISTAR_ROSTER_SOURCES).sort()).toEqual([...LEGISTAR_ROSTER_KINDS].sort());
    expect(LEGISTAR_ROSTER_FIELDS.bodies[0]).toBe("BodyId");
    expect(LEGISTAR_ROSTER_FIELDS.officerecords[0]).toBe("OfficeRecordId");
  });
});

describe("parseRosterAnswerPost", () => {
  const url = legistarRosterUrl("roundrock", "officerecords", 0);
  const ok = { client: "roundrock", kind: "officerecords", skip: 0, url, body: "[]" };

  it("accepts the exact URL", () => {
    expect(parseRosterAnswerPost(ok)).toMatchObject({ client: "roundrock", skip: 0, url });
  });

  it("refuses a URL without $select, with a contact field, or any other change", () => {
    const bad = [
      "https://webapi.legistar.com/v1/roundrock/officerecords",
      "https://webapi.legistar.com/v1/roundrock/officerecords?$top=1000&$skip=0",
      url.replace("OfficeRecordEndDate", "OfficeRecordEndDate,OfficeRecordEmail"),
      url.replace("$select=", "$select=OfficeRecordEmail,"),
      url.replace("$select=OfficeRecordId,", "$select=*,OfficeRecordId,"),
      url.replace("$skip=0", "$skip=0&$select=OfficeRecordEmail"),
      url.replace("https://", "http://"),
      url.replace("roundrock", "otherclient"),
      legistarRosterUrl("roundrock", "officerecords", 1000),
      legistarRosterUrl("roundrock", "bodies", 0),
      "https://webapi.legistar.com/v1/roundrock/persons?$select=PersonFullName",
    ];
    for (const u of bad) {
      expect(() => parseRosterAnswerPost({ ...ok, url: u }), u).toThrow(/url must be exactly/);
    }
  });

  it("checks its other inputs", () => {
    for (const b of [
      null,
      [],
      { ...ok, client: 3 },
      { ...ok, kind: "persons" },
      { ...ok, skip: "0" },
      { ...ok, body: undefined },
    ]) {
      expect(() => parseRosterAnswerPost(b), JSON.stringify(b)).toThrow(RosterInputError);
    }
  });
});

describe("parseRosterAnswer", () => {
  it("refuses a row with any field outside the $select", () => {
    expect(() =>
      parseRosterAnswer(
        "officerecords",
        JSON.stringify([{ OfficeRecordId: 1, OfficeRecordEmail: "name.removed@b.gov" }]),
      ),
    ).toThrow(/carries field OfficeRecordEmail/);
    expect(() =>
      parseRosterAnswer("bodies", JSON.stringify([{ BodyId: 1, BodyContactPhone: "555" }])),
    ).toThrow(/carries field BodyContactPhone/);
    expect(() => parseRosterAnswer("bodies", JSON.stringify([{ BodyName: "x" }]))).toThrow(
      /integer BodyId/,
    );
    expect(() => parseRosterAnswer("bodies", "{}")).toThrow(/array/);
    expect(() => parseRosterAnswer("bodies", "<html>")).toThrow(/not JSON/);
    expect(parseRosterAnswer("bodies", "[]")).toEqual([]);
  });
});

describe("statedDate and isCurrentRecord", () => {
  it("keeps the stated day, never guesses", () => {
    expect(statedDate("2026-01-05T00:00:00")).toBe("2026-01-05");
    expect(statedDate("2026-01-05")).toBe("2026-01-05");
    expect(statedDate(null)).toBeNull();
    expect(statedDate("")).toBeNull();
    expect(statedDate("1/5/2026")).toBeNull();
    expect(statedDate(20260105)).toBeNull();
  });

  const rec = (start: string | null, end: string | null) =>
    ({ OfficeRecordStartDate: start, OfficeRecordEndDate: end }) as LegistarOfficeRecord;
  it("is current only when the stated dates cover today", () => {
    expect(isCurrentRecord(rec("2024-01-01T00:00:00", "2028-01-01T00:00:00"), "2026-12-03")).toBe(
      true,
    );
    expect(isCurrentRecord(rec("2024-01-01T00:00:00", null), "2026-12-03")).toBe(true);
    expect(isCurrentRecord(rec("2024-01-01T00:00:00", "2026-12-03T00:00:00"), "2026-12-03")).toBe(
      true,
    );
    expect(isCurrentRecord(rec("2020-01-01T00:00:00", "2024-01-01T00:00:00"), "2026-12-03")).toBe(
      false,
    );
    expect(isCurrentRecord(rec("2027-01-01T00:00:00", null), "2026-12-03")).toBe(false);
    expect(isCurrentRecord(rec(null, null), "2026-12-03")).toBe(false);
  });
});

describe("classifyBodies", () => {
  const body = (BodyId: number, BodyTypeName: string | null): LegistarBody => ({
    BodyId,
    BodyName: `Body ${BodyId}`,
    BodyTypeId: 1,
    BodyTypeName,
    BodyActiveFlag: 1,
  });
  const r = (id: number, bodyId: number, personId: number | null) =>
    ({
      OfficeRecordId: id,
      OfficeRecordBodyId: bodyId,
      OfficeRecordPersonId: personId,
    }) as LegistarOfficeRecord;

  it("governing, committee of governing members, appointed, unstated", () => {
    const kinds = classifyBodies(
      [
        body(1, " Primary  Legislative Body "),
        body(2, "Committee"),
        body(3, "Board/Commission"),
        body(4, "Committee"),
      ],
      [r(1, 1, 10), r(2, 1, 11), r(3, 2, 10), r(4, 2, 11), r(5, 3, 10), r(6, 3, 99), r(7, 9, 10)],
    );
    expect(kinds.get(1)).toBe("governing");
    expect(kinds.get(2)).toBe("committee");
    expect(kinds.get(3)).toBe("appointed"); // one member never held a governing seat
    expect(kinds.get(4)).toBe("appointed"); // no members listed: not shown to be a committee
    expect(kinds.get(9)).toBeNull(); // not in the bodies answer: type not stated
  });

  it("a body not typed as a committee stays appointed, even if all its members sit on the council", () => {
    const kinds = classifyBodies(
      [
        body(1, "Primary Legislative Body"),
        body(2, "Board/Commission"),
        body(3, "Standing Committee"),
      ],
      [r(1, 1, 10), r(2, 2, 10), r(3, 3, 10)],
    );
    expect(kinds.get(2)).toBe("appointed");
    expect(kinds.get(3)).toBe("committee");
  });

  it("a member with no person id keeps a body out of committee", () => {
    const kinds = classifyBodies(
      [body(1, "Primary Legislative Body"), body(2, "Committee")],
      [r(1, 1, 10), r(2, 2, 10), r(3, 2, null)],
    );
    expect(kinds.get(2)).toBe("appointed");
  });
});

describe("vocabularies", () => {
  it("are complete and unique", () => {
    expect(OFFICIAL_BODY_KINDS).toEqual(["governing", "committee", "appointed"]);
    expect(new Set(ROSTER_UNLINKED_REASONS).size).toBe(ROSTER_UNLINKED_REASONS.length);
    expect(ROSTER_SHAPE_STATUSES).toEqual(["shaped", "not_stored", "incomplete"]);
  });
});

// ── Store and shape (real SQLite with the migrations) ──────────────────────────────────────

function memBucket() {
  const objects = new Map<string, string>();
  return {
    objects,
    r2: {
      get: (key: string) => {
        const d = objects.get(key);
        return Promise.resolve(d === undefined ? null : { text: () => Promise.resolve(d) });
      },
      head: (key: string) => Promise.resolve(objects.has(key) ? {} : null),
      put: (key: string, data: ArrayBuffer) => {
        objects.set(key, new TextDecoder().decode(data));
        return Promise.resolve({});
      },
    } as unknown as R2Bucket,
  };
}

const BODIES: LegistarBody[] = [
  {
    BodyId: 138,
    BodyName: "City Council",
    BodyTypeId: 42,
    BodyTypeName: "Primary Legislative Body",
    BodyActiveFlag: 1,
  },
  {
    BodyId: 140,
    BodyName: "Finance Committee",
    BodyTypeId: 43,
    BodyTypeName: "Committee",
    BodyActiveFlag: 1,
  },
  {
    BodyId: 154,
    BodyName: "Planning and Zoning Commission",
    BodyTypeId: 57,
    BodyTypeName: "Planning and Zoning Commission",
    BodyActiveFlag: 1,
  },
];

function rec(
  id: number,
  personId: number | null,
  name: string | null,
  bodyId: number,
  start: string | null,
  end: string | null,
  title: string | null = null,
  memberType: string | null = "Member",
): LegistarOfficeRecord {
  return {
    OfficeRecordId: id,
    OfficeRecordPersonId: personId,
    OfficeRecordFullName: name,
    OfficeRecordBodyId: bodyId,
    OfficeRecordBodyName: BODIES.find((b) => b.BodyId === bodyId)?.BodyName ?? null,
    OfficeRecordTitle: title,
    OfficeRecordMemberType: memberType,
    OfficeRecordStartDate: start,
    OfficeRecordEndDate: end,
  };
}

const T = (d: string) => `${d}T00:00:00`;

const RECORDS: LegistarOfficeRecord[] = [
  // Ann Lee: an official from votes (person id 12): every record of hers links.
  rec(1, 12, "Ann Lee", 138, T("2022-11-15"), T("2026-11-14"), "Council Member"),
  rec(2, 12, "Ann Lee", 138, T("2026-11-15"), T("2030-11-14"), "Mayor Pro-Tem"),
  rec(3, 12, "Ann Lee", 140, T("2024-01-01"), null, null, "Chair"),
  // Bo Diaz: a current council seat, not yet an official: created.
  rec(4, 20, "Bo Diaz", 138, T("2024-11-15"), T("2028-11-14"), "Council Member"),
  rec(5, 20, "Bo Diaz", 140, T("2024-01-01"), null),
  // Cy Old: a past council seat only: not created.
  rec(6, 21, "Cy Old", 138, T("2010-01-01"), T("2014-01-01"), "Council Member"),
  // A planning commissioner not on the council: appointed, not created.
  rec(7, 22, "Di Plan", 154, T("2024-01-01"), T("2027-01-01"), "Commissioner"),
  // A current seat whose name is only initials: review, not created.
  rec(8, 23, "C. Kelley", 138, T("2024-01-01"), null),
  // A current seat named like an existing official (from CivicClerk-style exact names): not merged.
  rec(9, 24, "Ed Same", 138, T("2024-01-01"), null),
  // Two person ids, one name, both current: neither is created.
  rec(10, 25, "Fay Twin", 138, T("2024-01-01"), null),
  rec(11, 26, "Fay  Twin", 138, T("2025-01-01"), null),
  // A vacant seat with its own id: not a person.
  rec(12, 27, "Vacant Seat", 138, T("2024-01-01"), null),
];

async function seeded(opts: { secondGov?: boolean; client?: string } = {}) {
  const client = opts.client ?? "roundrock";
  const { db, sqlite } = await migratedD1();
  const b = memBucket();
  seedGovernments(sqlite, [
    { id: "1", name: "City of Round Rock", state: "TX", status: "found" },
    { id: "2", name: "Other Town", state: "TX", status: "found" },
  ]);
  const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
  const govs = opts.secondGov ? ["1", "2"] : ["1"];
  govs.forEach((gid, i) => {
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      11 + i,
      gid,
      `https://gov${gid}.example/`,
    );
    run(
      `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
                                    portal_url, created_at)
       VALUES (?, ?, ?, 'legistar', ?, 'https://portal.example/', '2026-11-01')`,
      1 + i,
      gid,
      11 + i,
      client,
    );
  });
  // Officials the vote loader made: Ann Lee (person id 12) and Ed Same (exact name, no id).
  run(
    `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
     VALUES (50, 'agenda_votes_legistar', 'u', 'votes/50.json', 's', 1, '2026-11-03')`,
  );
  run(
    `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at, updated_at)
     VALUES (100, '1', 'Ann Lee', 'ann lee', 'observed', 'x', 'x'),
            (101, '1', 'Ed Same', 'ed same', 'observed', 'x', 'x')`,
  );
  run(
    `INSERT INTO official_vendor_ids (official_id, government_id, platform, tenant,
                                      vendor_person_id, snapshot_id)
     VALUES (100, '1', 'legistar', ?, '12', 50)`,
    client,
  );
  const store = (kind: "bodies" | "officerecords", rows: unknown[], skip = 0, now = NOW) =>
    storeRosterAnswer(
      db,
      b.r2,
      {
        client,
        kind,
        skip,
        url: legistarRosterUrl(client, kind, skip),
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(rows),
      },
      now,
    );
  const rows = <T>(sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p) as T[];
  return { db, sqlite, b, run, rows, store };
}

describe("storeRosterAnswer", () => {
  it("stores raw bytes and registers them; the same answer again is not stored twice", async () => {
    const { db, b, rows, store } = await seeded();
    const first = await store("bodies", BODIES);
    expect(first).toMatchObject({
      duplicate: false,
      rows: 3,
      lastPage: true,
      source: "legistar_bodies",
    });
    expect(b.objects.get(first.r2Key)).toBe(JSON.stringify(BODIES));
    expect(first.r2Key).toMatch(
      /^sources\/legistar_bodies\/2026-12-03\/roundrock-bodies-0-120000\.json$/,
    );
    const again = await store("bodies", BODIES);
    expect(again).toMatchObject({ duplicate: true, snapshotId: first.snapshotId });
    const snaps = rows<{ source: string; source_url: string; row_count: number }>(
      `SELECT source, source_url, row_count FROM source_snapshots WHERE source = 'legistar_bodies'`,
    );
    expect(snaps).toEqual([
      {
        source: "legistar_bodies",
        source_url: legistarRosterUrl("roundrock", "bodies", 0),
        row_count: 3,
      },
    ]);
    // A changed answer the same second goes beside the first, never over it.
    const changed = await store("bodies", BODIES.slice(0, 2));
    expect(changed.duplicate).toBe(false);
    expect(changed.r2Key).not.toBe(first.r2Key);
    expect(b.objects.get(first.r2Key)).toBe(JSON.stringify(BODIES));
    void db;
  });

  it("stores nothing when a row carries a contact field", async () => {
    const { b, rows, store } = await seeded();
    await expect(
      store("officerecords", [{ ...RECORDS[0], OfficeRecordEmail: "name.removed@city.gov" }]),
    ).rejects.toThrow(/OfficeRecordEmail/);
    expect(b.objects.size).toBe(0);
    expect(rows(`SELECT * FROM source_snapshots WHERE source LIKE 'legistar_%'`)).toEqual([]);
  });

  it("refuses a client the index does not read", async () => {
    const { db, b } = await seeded();
    await expect(
      storeRosterAnswer(db, b.r2, {
        client: "elsewhere",
        kind: "bodies",
        skip: 0,
        url: legistarRosterUrl("elsewhere", "bodies", 0),
        contentType: "",
        body: "[]",
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("says a full page is not the last", async () => {
    const { store } = await seeded();
    const full = Array.from({ length: LEGISTAR_ROSTER_PAGE }, (_, i) =>
      rec(1000 + i, 500 + i, `Person ${i}`, 154, null, null),
    );
    expect((await store("officerecords", full)).lastPage).toBe(false);
  });
});

describe("shapeLegistarTerms", () => {
  type Term = {
    official_id: number;
    government_id: string;
    body: string | null;
    body_kind: string | null;
    office_title: string | null;
    start_date: string | null;
    end_date: string | null;
    source: string;
    source_url: string;
    snapshot_id: number;
  };
  const terms = (s: Awaited<ReturnType<typeof seeded>>) =>
    s.rows<Term>(`SELECT * FROM official_terms ORDER BY source_url`);

  it("is not_stored until both answers are stored, and writes nothing", async () => {
    const s = await seeded();
    expect(
      await shapeLegistarTerms(s.db, s.b.r2, { client: "roundrock", dryRun: false, now: NOW }),
    ).toMatchObject({
      status: "not_stored",
      detail: "no stored bodies answer",
    });
    await s.store("bodies", BODIES);
    expect((await shapeLegistarTerms(s.db, s.b.r2, { client: "roundrock", now: NOW })).status).toBe(
      "not_stored",
    );
    expect(terms(s)).toEqual([]);
  });

  it("dry run counts everything and writes nothing", async () => {
    const s = await seeded();
    await s.store("bodies", BODIES);
    await s.store("officerecords", RECORDS);
    const out = await shapeLegistarTerms(s.db, s.b.r2, { client: "roundrock", now: NOW });
    expect(out).toMatchObject({
      dryRun: true,
      status: "shaped",
      bodies: 3,
      records: 12,
      linked: 3,
      officialsCreated: 1,
      termsInserted: 5,
    });
    expect(terms(s)).toEqual([]);
    expect(s.rows(`SELECT id FROM officials`)).toHaveLength(2);
  });

  it("links by person id, creates only a current governing seat, and states dates as given", async () => {
    const s = await seeded();
    await s.store("bodies", BODIES);
    const snap = await s.store("officerecords", RECORDS);
    const out: ShapeTermsResult = await shapeLegistarTerms(s.db, s.b.r2, {
      client: "roundrock",
      dryRun: false,
      now: NOW,
    });
    expect(out).toMatchObject({
      status: "shaped",
      linked: 3,
      officialsCreated: 1,
      vendorIdsAdded: 1,
      termsInserted: 5,
      termsUpdated: 0,
      byBodyKind: { governing: 9, committee: 2, appointed: 1, unstated: 0 },
      unlinked: {
        shared_client: 0,
        ambiguous_person: 0,
        not_governing: 1, // Di Plan
        not_current: 1, // Cy Old
        name_form: 2, // C. Kelley, Vacant Seat
        name_taken: 3, // Ed Same, Fay Twin x2
      },
    });
    const bo = s.rows<{ id: number; display_name: string; status: string }>(
      `SELECT id, display_name, status FROM officials WHERE name_key = 'bo diaz'`,
    );
    expect(bo).toHaveLength(1);
    expect(bo[0]).toMatchObject({ display_name: "Bo Diaz", status: "observed" });
    expect(
      s.rows(
        `SELECT official_id, vendor_person_id, snapshot_id FROM official_vendor_ids WHERE vendor_person_id = '20'`,
      ),
    ).toEqual([{ official_id: bo[0]!.id, vendor_person_id: "20", snapshot_id: snap.snapshotId }]);
    const t = terms(s);
    const url = (id: number) => `https://webapi.legistar.com/v1/roundrock/officerecords/${id}`;
    expect(t.map((x) => x.source_url)).toEqual([1, 2, 3, 4, 5].map(url).sort());
    expect(t.find((x) => x.source_url === url(2))).toMatchObject({
      official_id: 100,
      government_id: "1",
      body: "City Council",
      body_kind: "governing",
      office_title: "Mayor Pro-Tem",
      start_date: "2026-11-15",
      end_date: "2030-11-14",
      source: "legistar_officerecords",
      snapshot_id: snap.snapshotId,
    });
    // No title: the member type the record states; no end date: none written.
    expect(t.find((x) => x.source_url === url(3))).toMatchObject({
      body: "Finance Committee",
      body_kind: "committee",
      office_title: "Chair",
      end_date: null,
    });
    // Bo Diaz's committee seat links too, once he is an official.
    expect(t.find((x) => x.source_url === url(5))).toMatchObject({ official_id: bo[0]!.id });
    // Officials, vote names untouched otherwise.
    expect(s.rows(`SELECT id FROM officials`)).toHaveLength(3);
    expect(s.rows(`SELECT * FROM official_vote_names`)).toEqual([]);
  });

  // D1 refuses a LIKE pattern over 50 bytes; the stored-terms read used one, so every client
  // name of 17+ characters (rutherfordcountync, westchestercountynyexec) failed with a 500.
  it("shapes and re-shapes a client whose name is long", async () => {
    const client = "westchestercountynyexec";
    const s = await seeded({ client });
    await s.store("bodies", BODIES);
    await s.store("officerecords", RECORDS);
    const opts = { client, dryRun: false, now: NOW };
    expect(await shapeLegistarTerms(s.db, s.b.r2, opts)).toMatchObject({
      status: "shaped",
      linked: 3,
      termsInserted: 5,
    });
    expect(terms(s).map((t) => t.source_url)).toContain(
      `https://webapi.legistar.com/v1/${client}/officerecords/1`,
    );
    // The second run reads the stored terms back: nothing new, nothing stale.
    expect(await shapeLegistarTerms(s.db, s.b.r2, opts)).toMatchObject({
      termsInserted: 0,
      termsUpdated: 0,
      termsUnchanged: 5,
      termsStale: 0,
    });
  });

  it("re-running changes nothing; a changed record is updated in place", async () => {
    const s = await seeded();
    await s.store("bodies", BODIES);
    await s.store("officerecords", RECORDS);
    await shapeLegistarTerms(s.db, s.b.r2, { client: "roundrock", dryRun: false, now: NOW });
    const again = await shapeLegistarTerms(s.db, s.b.r2, {
      client: "roundrock",
      dryRun: false,
      now: NOW,
    });
    expect(again).toMatchObject({
      termsInserted: 0,
      termsUpdated: 0,
      termsUnchanged: 5,
      officialsCreated: 0,
      linked: 5,
    });
    const changed = RECORDS.map((r) =>
      r.OfficeRecordId === 1 ? { ...r, OfficeRecordEndDate: T("2026-11-30") } : r,
    );
    const snap2 = await s.store("officerecords", changed, 0, new Date("2026-12-04T12:00:00Z"));
    const third = await shapeLegistarTerms(s.db, s.b.r2, {
      client: "roundrock",
      dryRun: false,
      now: NOW,
    });
    expect(third).toMatchObject({ termsInserted: 0, termsUpdated: 5 }); // snapshot moved for all
    const t = terms(s);
    expect(t).toHaveLength(5);
    expect(t.find((x) => x.source_url.endsWith("/1"))).toMatchObject({
      end_date: "2026-11-30",
      snapshot_id: snap2.snapshotId,
    });
  });

  it("reads every page; a missing page after a full one is incomplete", async () => {
    const s = await seeded();
    await s.store("bodies", BODIES);
    const full = Array.from({ length: LEGISTAR_ROSTER_PAGE }, (_, i) =>
      rec(1000 + i, 12, "Ann Lee", 154, T("2020-01-01"), T("2021-01-01")),
    );
    await s.store("officerecords", full);
    expect(
      await shapeLegistarTerms(s.db, s.b.r2, { client: "roundrock", dryRun: false, now: NOW }),
    ).toMatchObject({
      status: "incomplete",
      detail: "officerecords page 2 not stored",
    });
    expect(terms(s)).toEqual([]);
    await s.store("officerecords", [rec(5000, 20, "Bo Diaz", 138, T("2024-11-15"), null)], 1000);
    const out = await shapeLegistarTerms(s.db, s.b.r2, {
      client: "roundrock",
      dryRun: false,
      now: NOW,
    });
    expect(out).toMatchObject({
      status: "shaped",
      records: 1001,
      officialsCreated: 1,
      termsInserted: 1001,
    });
    expect(out.snapshots.officerecords).toHaveLength(2);
  });

  it("a client serving two governments links nobody and creates nobody", async () => {
    const s = await seeded({ secondGov: true });
    await s.store("bodies", BODIES);
    await s.store("officerecords", RECORDS);
    const out = await shapeLegistarTerms(s.db, s.b.r2, {
      client: "roundrock",
      dryRun: false,
      now: NOW,
    });
    expect(out).toMatchObject({
      linked: 0,
      officialsCreated: 0,
      termsInserted: 0,
      governmentIds: ["1", "2"],
    });
    expect(out.unlinked.shared_client).toBe(12);
    expect(terms(s)).toEqual([]);
  });

  const tieInGov2 = (s: Awaited<ReturnType<typeof seeded>>) => {
    s.run(
      `INSERT INTO officials (id, government_id, display_name, name_key, status, created_at, updated_at)
       VALUES (200, '2', 'Ann Lee', 'ann lee', 'observed', 'x', 'x')`,
    );
    s.run(
      `INSERT INTO official_vendor_ids (official_id, government_id, platform, tenant, vendor_person_id, snapshot_id)
       VALUES (200, '2', 'legistar', 'roundrock', '12', 50)`,
    );
  };

  it("a person id tied to officials in two governments is ambiguous", async () => {
    const s = await seeded();
    tieInGov2(s);
    await s.store("bodies", BODIES);
    await s.store("officerecords", RECORDS);
    const out = await shapeLegistarTerms(s.db, s.b.r2, {
      client: "roundrock",
      dryRun: false,
      now: NOW,
    });
    expect(out.unlinked.ambiguous_person).toBe(3);
    expect(terms(s).some((t) => t.official_id === 100 || t.official_id === 200)).toBe(false);
  });

  it("a row tied to a government the client no longer serves is found again, not duplicated", async () => {
    const s = await seeded();
    // Ann's only tie is in government 2 (an old source); the client now serves government 1.
    s.run(`DELETE FROM official_vendor_ids WHERE official_id = 100`);
    tieInGov2(s);
    await s.store("bodies", BODIES);
    await s.store("officerecords", RECORDS);
    const opts = { client: "roundrock", dryRun: false, now: NOW };
    const first = await shapeLegistarTerms(s.db, s.b.r2, opts);
    expect(first.linked).toBe(3);
    const again = await shapeLegistarTerms(s.db, s.b.r2, opts);
    expect(again).toMatchObject({ termsInserted: 0, termsUnchanged: 5 });
    expect(terms(s)).toHaveLength(5);
  });

  it("reports rows the answer no longer supports and keeps them", async () => {
    const s = await seeded();
    await s.store("bodies", BODIES);
    await s.store("officerecords", RECORDS);
    const opts = { client: "roundrock", dryRun: false, now: NOW };
    await shapeLegistarTerms(s.db, s.b.r2, opts);
    await s.store(
      "officerecords",
      RECORDS.filter((r) => r.OfficeRecordId !== 2),
      0,
      new Date("2026-12-04T12:00:00Z"),
    );
    const out = await shapeLegistarTerms(s.db, s.b.r2, opts);
    expect(out).toMatchObject({
      termsStale: 1,
      staleExamples: ["https://webapi.legistar.com/v1/roundrock/officerecords/2"],
    });
    expect(terms(s)).toHaveLength(5);
  });

  it("refuses pages from two fetches whose ids overlap", async () => {
    const s = await seeded();
    await s.store("bodies", BODIES);
    const full = (from: number) =>
      Array.from({ length: LEGISTAR_ROSTER_PAGE }, (_, i) =>
        rec(from + i, 12, "Ann Lee", 154, T("2020-01-01"), T("2021-01-01")),
      );
    await s.store("officerecords", full(1000)); // ids 1000..1999
    await s.store("officerecords", [rec(2000, 12, "Ann Lee", 154, null, null)], 1000);
    // A later fetch after a deletion: page 1 now ends at 2000, old page 2 still starts at 2000.
    await s.store("officerecords", full(1001), 0, new Date("2026-12-04T12:00:00Z"));
    const out = await shapeLegistarTerms(s.db, s.b.r2, {
      client: "roundrock",
      dryRun: false,
      now: NOW,
    });
    expect(out.status).toBe("incomplete");
    expect(out.detail).toMatch(/overlaps/);
    expect(terms(s)).toEqual([]);
  });

  describe("a council the client typed otherwise (reviewed governing bodies)", () => {
    // Round Rock's council typed with the client's own label, as Denver and Dane do.
    const RENAMED = BODIES.map((b) =>
      b.BodyId === 138 ? { ...b, BodyTypeName: "City Council" } : b,
    );
    const reviewedBodies = [
      {
        client: "roundrock",
        governmentId: "1",
        bodyId: 138,
        bodyName: "City Council",
        statedType: "City Council",
        snapshotId: 1,
        sha256: "0000000000000000",
        reviewed: "test",
      },
    ];

    it("without a reviewed entry the council is appointed and nobody is created", async () => {
      const s = await seeded();
      await s.store("bodies", RENAMED);
      await s.store("officerecords", RECORDS);
      const out = await shapeLegistarTerms(s.db, s.b.r2, {
        client: "roundrock",
        now: NOW,
        reviewedBodies: [],
      });
      expect(out).toMatchObject({
        officialsCreated: 0,
        reviewedGoverning: [],
        byBodyKind: { governing: 0, committee: 0 },
      });
    });

    it("with one, the council is governing, its committee stays a committee, and a seat creates", async () => {
      const s = await seeded();
      await s.store("bodies", RENAMED);
      await s.store("officerecords", RECORDS);
      const out = await shapeLegistarTerms(s.db, s.b.r2, {
        client: "roundrock",
        dryRun: false,
        now: NOW,
        reviewedBodies,
      });
      // The same result as when the client types it Primary Legislative Body.
      expect(out).toMatchObject({
        reviewedGoverning: [138],
        reviewedMismatches: [],
        officialsCreated: 1,
        termsInserted: 5,
        byBodyKind: { governing: 9, committee: 2, appointed: 1, unstated: 0 },
      });
      const kinds = s.rows<{ body: string; body_kind: string }>(
        `SELECT DISTINCT body, body_kind FROM official_terms ORDER BY body`,
      );
      expect(kinds).toEqual([
        { body: "City Council", body_kind: "governing" },
        { body: "Finance Committee", body_kind: "committee" },
      ]);
    });

    it("re-shaping an existing appointed council moves its rows to governing in place", async () => {
      const s = await seeded();
      await s.store("bodies", RENAMED);
      await s.store("officerecords", RECORDS);
      await shapeLegistarTerms(s.db, s.b.r2, {
        client: "roundrock",
        dryRun: false,
        now: NOW,
        reviewedBodies: [],
      });
      const before = s.rows<{ body_kind: string }>(
        `SELECT body_kind FROM official_terms WHERE body = 'City Council'`,
      );
      expect(before.map((r) => r.body_kind)).toEqual(["appointed", "appointed"]);
      const out = await shapeLegistarTerms(s.db, s.b.r2, {
        client: "roundrock",
        dryRun: false,
        now: NOW,
        reviewedBodies,
      });
      expect(out).toMatchObject({ termsUpdated: 3, officialsCreated: 1 });
      const after = s.rows<{ body_kind: string }>(
        `SELECT body_kind FROM official_terms WHERE body = 'City Council'`,
      );
      expect(after.map((r) => r.body_kind)).toEqual(["governing", "governing", "governing"]);
    });

    it("a reviewed body renamed in the stored answer is reported and not applied", async () => {
      const s = await seeded();
      await s.store(
        "bodies",
        RENAMED.map((b) => (b.BodyId === 138 ? { ...b, BodyName: "Council Workshop" } : b)),
      );
      await s.store("officerecords", RECORDS);
      const out = await shapeLegistarTerms(s.db, s.b.r2, {
        client: "roundrock",
        now: NOW,
        reviewedBodies,
      });
      expect(out).toMatchObject({
        reviewedGoverning: [],
        reviewedMismatches: [{ bodyId: 138, reason: "name_changed" }],
        officialsCreated: 0,
        byBodyKind: { governing: 0 },
      });
    });
  });

  it("refuses a client the index does not read", async () => {
    const s = await seeded();
    await expect(shapeLegistarTerms(s.db, s.b.r2, { client: "elsewhere" })).rejects.toMatchObject({
      status: 404,
    });
    await expect(shapeLegistarTerms(s.db, s.b.r2, { client: "../x" })).rejects.toThrow(
      RosterInputError,
    );
  });
});
