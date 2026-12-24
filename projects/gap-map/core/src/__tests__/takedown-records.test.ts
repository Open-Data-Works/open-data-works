// Names removed on request from a built file (the sewage plants card): the record is listed, by kind
// and id, never the name.
import { describe, expect, it } from "vitest";
import { type WastewaterBundle, maskPermits, permitInFile } from "../epa-wastewater.js";
import {
  RECORD_TAKEDOWN_FLOW,
  TAKEDOWN_FLOW,
  TAKEDOWN_MASK,
  TAKEDOWN_RECORD_KINDS,
  addRecordTakedown,
  liftRecordTakedown,
  listRecordTakedowns,
  listTakedowns,
  parseTakedownRecord,
  recordKeysTakenDown,
} from "../takedowns.js";
import { migratedD1 } from "./sqlite-d1.js";

const FILE = {
  source: "epa_npdes",
  governments: {
    "1": [["WI0000001", "ACME HOME", "ACME", 3, 1, 1]],
    "2": [["WI0000002", "TOWN PLANT", "", 0, 0, 0]],
  },
  others: { "9": [["WI0000003", "Acme", "", 2, 0]] },
} as unknown as WastewaterBundle;

describe("the list of records", () => {
  it("adds once, lists and lifts, apart from the meetings' list", async () => {
    const { db } = await migratedD1();
    const add = () => addRecordTakedown(db, "permit", "WI0000001");
    expect(await add()).toEqual({ kind: "permit", key: "WI0000001", added: 1 });
    expect((await add()).added).toBe(0);
    expect(await listRecordTakedowns(db)).toMatchObject([{ kind: "permit", key: "WI0000001" }]);
    expect(await recordKeysTakenDown(db, "permit")).toEqual(new Set(["WI0000001"]));
    expect(await listTakedowns(db)).toEqual([]);
    expect(RECORD_TAKEDOWN_FLOW).not.toBe(TAKEDOWN_FLOW);
    expect((await liftRecordTakedown(db, "permit", "WI0000001")).lifted).toBe(1);
    expect(await recordKeysTakenDown(db, "permit")).toEqual(new Set());
    expect((await add()).added).toBe(1);
  });

  it("refuses an unknown kind and anything that is not the record's id, such as a name", () => {
    expect(parseTakedownRecord("permit", "WI0000001").key).toBe("WI0000001");
    for (const kind of [undefined, "meeting", "toString"])
      expect(() => parseTakedownRecord(kind, "WI0000001")).toThrow(/kind must be one of: permit/);
    for (const key of [undefined, 1, "ACME", "wi0000001", "WI0000001 "])
      expect(() => parseTakedownRecord("permit", key)).toThrow(/official id/);
    expect(Object.keys(TAKEDOWN_RECORD_KINDS)).toEqual(["permit"]);
  });
});

describe("the sewage plants file", () => {
  it("shows a listed permit without its plant's and holder's names, and nothing else changes", () => {
    const shown = maskPermits(FILE, new Set(["WI0000001", "WI0000003"]));
    expect(shown.governments["1"]).toEqual([["WI0000001", TAKEDOWN_MASK, "", 3, 1, 1]]);
    expect(shown.others["9"]).toEqual([["WI0000003", TAKEDOWN_MASK, "", 2, 0]]);
    expect(shown.governments["2"]).toBe(FILE.governments["2"]);
    expect(JSON.stringify(shown)).not.toMatch(/acme/i);
    expect(FILE.governments["1"]![0]![1]).toBe("ACME HOME");
    expect(maskPermits(FILE, new Set())).toBe(FILE);
  });

  it("names the other permits under the same name", () => {
    expect(permitInFile(FILE, "WI0000001")).toEqual({ found: true, other_permits: ["WI0000003"] });
    expect(permitInFile(FILE, "WI0000009")).toEqual({ found: false, other_permits: [] });
  });
});
