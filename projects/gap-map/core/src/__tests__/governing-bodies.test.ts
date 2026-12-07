import { describe, expect, it } from "vitest";
import {
  NOT_GOVERNING_BODY_RE,
  REVIEWED_BODY_MISMATCHES,
  REVIEWED_GOVERNING_BODIES,
  classifyBodies,
  reviewedGoverningBodyIds,
  type LegistarBody,
  type LegistarOfficeRecord,
  type ReviewedGoverningBody,
} from "../index.js";

const body = (BodyId: number, BodyName: string, BodyTypeName: string | null): LegistarBody => ({
  BodyId,
  BodyName,
  BodyTypeId: 42,
  BodyTypeName,
  BodyActiveFlag: 1,
});
const r = (id: number, bodyId: number, personId: number | null) =>
  ({
    OfficeRecordId: id,
    OfficeRecordBodyId: bodyId,
    OfficeRecordPersonId: personId,
  }) as LegistarOfficeRecord;

const entry = (over: Partial<ReviewedGoverningBody> = {}): ReviewedGoverningBody => ({
  client: "denver",
  governmentId: "194647",
  bodyId: 138,
  bodyName: "City Council",
  statedType: "City Council",
  snapshotId: 130378,
  sha256: "c8e03968db7b795e",
  reviewed: "test",
  ...over,
});

describe("REVIEWED_GOVERNING_BODIES", () => {
  it("every entry is well formed, cites a stored snapshot, and is unique per (client, body)", () => {
    const keys = new Set<string>();
    const govOf = new Map<string, string>();
    for (const e of REVIEWED_GOVERNING_BODIES) {
      expect(e.client).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(e.governmentId).toMatch(/^\d+$/);
      expect(Number.isSafeInteger(e.bodyId)).toBe(true);
      expect(Number.isSafeInteger(e.snapshotId) && e.snapshotId > 0).toBe(true);
      expect(e.sha256).toMatch(/^[0-9a-f]{16}$/);
      expect(e.bodyName.trim()).not.toBe("");
      expect(e.reviewed.trim()).not.toBe("");
      const key = `${e.client}/${e.bodyId}`;
      expect(keys.has(key)).toBe(false);
      keys.add(key);
      // One client serves one government (a shared client links nobody anyway).
      expect(govOf.get(e.client) ?? e.governmentId).toBe(e.governmentId);
      govOf.set(e.client, e.governmentId);
    }
    expect(REVIEWED_GOVERNING_BODIES).toHaveLength(26);
    expect(govOf.size).toBe(23);
  });

  it("holds no committee or other non-governing body, by name or by the client's label", () => {
    for (const e of REVIEWED_GOVERNING_BODIES) {
      expect(NOT_GOVERNING_BODY_RE.test(e.bodyName), e.bodyName).toBe(false);
      expect(NOT_GOVERNING_BODY_RE.test(e.statedType), e.statedType).toBe(false);
      // A body the client already types governing needs no entry.
      expect(e.statedType.trim().toLowerCase()).not.toBe("primary legislative body");
    }
  });

  it("the guard catches committees and sessions but not a city commission", () => {
    for (const n of [
      "Finance Committee",
      "Committee of the Whole",
      "Youth Council",
      "Joint City Council/School Board",
      "City Council Work Session",
      "Council Retreat",
      "Budget Task Force",
      "Finance Cmte",
      "Board of Equalization",
      "Successor Agency to the Redevelopment Agency",
      "Housing Authority Board",
      "City Council Closed Session",
    ]) {
      expect(NOT_GOVERNING_BODY_RE.test(n), n).toBe(true);
    }
    for (const n of [
      "City Commission Regular Meeting",
      "Board of County Commissioners",
      "County Board",
    ]) {
      expect(NOT_GOVERNING_BODY_RE.test(n), n).toBe(false);
    }
  });
});

describe("reviewedGoverningBodyIds", () => {
  const bodies = [
    body(138, "City Council", "City Council"),
    body(140, "Finance Committee", "Committee"),
  ];

  it("applies an entry whose body id and name match the stored answer", () => {
    const m = reviewedGoverningBodyIds("denver", ["194647"], bodies, [entry()]);
    expect([...m.governing]).toEqual([138]);
    expect(m.mismatches).toEqual([]);
  });

  it("ignores entries of other clients", () => {
    const m = reviewedGoverningBodyIds("boulder", ["1"], bodies, [entry()]);
    expect(m.governing.size).toBe(0);
    expect(m.mismatches).toEqual([]);
  });

  it("whitespace aside, the name must be the reviewed one", () => {
    const spaced = [body(138, "  City   Council ", "City Council")];
    expect(
      reviewedGoverningBodyIds("denver", ["194647"], spaced, [entry()]).governing.has(138),
    ).toBe(true);
    const renamed = [body(138, "Planning Board", "Board")];
    expect(reviewedGoverningBodyIds("denver", ["194647"], renamed, [entry()])).toEqual({
      governing: new Set(),
      mismatches: [{ bodyId: 138, reason: "name_changed" }],
    });
  });

  it("a body gone from the answer, or a client serving another or two governments, is not applied", () => {
    expect(reviewedGoverningBodyIds("denver", ["194647"], [], [entry()]).mismatches).toEqual([
      { bodyId: 138, reason: "body_missing" },
    ]);
    expect(reviewedGoverningBodyIds("denver", ["999"], bodies, [entry()]).mismatches).toEqual([
      { bodyId: 138, reason: "other_government" },
    ]);
    expect(
      reviewedGoverningBodyIds("denver", ["194647", "999"], bodies, [entry()]).mismatches,
    ).toEqual([{ bodyId: 138, reason: "other_government" }]);
  });

  it("never applies an entry that names a committee, even if one were listed", () => {
    const m = reviewedGoverningBodyIds("denver", ["194647"], bodies, [
      entry({ bodyId: 140, bodyName: "Finance Committee" }),
    ]);
    expect(m.governing.size).toBe(0);
    expect(m.mismatches).toEqual([{ bodyId: 140, reason: "not_governing_name" }]);
    // The client's label counts too.
    const typed = [body(141, "Council of the Whole", "Standing Committee")];
    expect(
      reviewedGoverningBodyIds("denver", ["194647"], typed, [
        entry({ bodyId: 141, bodyName: "Council of the Whole" }),
      ]).mismatches,
    ).toEqual([{ bodyId: 141, reason: "not_governing_name" }]);
  });

  it("mismatch reasons are a closed vocabulary", () => {
    expect(REVIEWED_BODY_MISMATCHES).toEqual([
      "body_missing",
      "name_changed",
      "other_government",
      "not_governing_name",
    ]);
  });
});

describe("classifyBodies with reviewed governing bodies", () => {
  const bodies = [
    body(138, "City Council", "City Council"),
    body(140, "Finance Committee", "Committee"),
    body(150, "Planning Commission", "Board/Commission"),
  ];
  const records = [
    r(1, 138, 10),
    r(2, 138, 11),
    r(3, 140, 10),
    r(4, 140, 11),
    r(5, 150, 10),
    r(6, 150, 99),
  ];

  it("without the list, a council the client did not type stays appointed", () => {
    const kinds = classifyBodies(bodies, records);
    expect(kinds.get(138)).toBe("appointed");
    expect(kinds.get(140)).toBe("appointed");
  });

  it("a reviewed body is governing; its committee becomes a committee, not governing", () => {
    const kinds = classifyBodies(bodies, records, new Set([138]));
    expect(kinds.get(138)).toBe("governing");
    expect(kinds.get(140)).toBe("committee");
    expect(kinds.get(150)).toBe("appointed");
  });

  it("a reviewed id the bodies answer does not hold stays unstated", () => {
    const kinds = classifyBodies(bodies, [...records, r(7, 999, 10)], new Set([999]));
    expect(kinds.get(999)).toBeNull();
  });
});
