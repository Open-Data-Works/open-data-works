import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { V1_AGENDA_ITEMS, v1CsvHeader, v1CsvLines, type V1Row } from "../release-v1.js";
import { TAKEDOWN_MASK } from "../takedowns.js";
import { csvReader, sampleBuiltItems } from "../zenodo-record.js";
import { ZENODO_RECORD_MIN_ROWS, zenodoRecordGate, type RecordRow } from "../zenodo.js";

const BUILT = "2027-01-01T04:45:00Z";
const row = (item_id: number, title = `Item ${item_id}`): RecordRow => ({
  item_id,
  meeting_id: item_id * 10,
  title,
  section: "Consent",
  matter_file: null,
  action: null,
  updated_at: "2026-12-01",
});
const many = (n: number) => Array.from({ length: n }, (_, i) => row(i + 1));
const zipOf = (rows: RecordRow[]) =>
  zipSync({
    "odw-agenda-items.csv": strToU8(
      v1CsvHeader(V1_AGENDA_ITEMS) +
        v1CsvLines(V1_AGENDA_ITEMS, rows as unknown as readonly V1Row[]),
    ),
  });

describe("reading a build's agenda items", () => {
  it("reads quotes, commas and line ends inside a cell, however the text is cut", () => {
    const csv = 'a,b\r\n"x, ""y""\r\nz",2\r\n,\r\nlast,3';
    const want = [
      ["a", "b"],
      ['x, "y"\r\nz', "2"],
      ["", ""],
      ["last", "3"],
    ];
    for (const size of [1, 2, 7, 100]) {
      const got: string[][] = [];
      const r = csvReader((c) => got.push(c));
      for (let i = 0; i < csv.length; i += size) r.push(csv.slice(i, i + size));
      r.end();
      expect(got).toEqual(want);
    }
    const cut = csvReader(() => undefined);
    cut.push('"half');
    expect(() => cut.end()).toThrow(/quoted/);
  });

  it("draws the same sample for a seed, and always the listed meetings", () => {
    const zip = zipOf(many(5000));
    const ids = (seed: string, always: number[] = []) =>
      sampleBuiltItems(zip, seed, 50, new Set(always)).map((r) => r.item_id);
    expect(ids("s")).toHaveLength(50);
    expect(ids("s")).toEqual(ids("s"));
    expect(ids("t")).not.toEqual(ids("s"));
    expect(ids("s", [70, 99990])).toContain(7);
    expect(Math.max(...ids("s"))).toBeGreaterThan(2500);
    expect(sampleBuiltItems(zip, "s", 1, new Set())[0]).toMatchObject({ matter_file: null });
  });

  it("refuses a zip without the file, or one cut short", () => {
    expect(() => sampleBuiltItems(zipSync({ x: strToU8("1") }), "s", 1, new Set())).toThrow(/no/);
    const zip = zipOf(many(5000));
    expect(() => sampleBuiltItems(zip.subarray(0, 9000), "s", 1, new Set())).toThrow();
  });
});

describe("zenodoRecordGate", () => {
  const built = many(ZENODO_RECORD_MIN_ROWS);
  const down = (id: number, words: string[], since = "2026-12-30T00:00:00Z") => ({
    meeting_id: id * 10,
    words,
    since,
  });

  it("passes a build that says what is stored, names included", () => {
    expect(zenodoRecordGate(built, built, [], BUILT)).toEqual({
      ok: true,
      compared: 300,
      changed: 0,
    });
    const blank = built.map((r) => ({ ...r, action: "" }));
    expect(zenodoRecordGate(built, blank, [], BUILT).ok).toBe(true); // "" and none look alike
  });

  it("refuses a changed, masked or missing item, and too few to compare", () => {
    const masked = [row(1, "Appeal of [name withheld]"), ...built.slice(1)];
    expect(zenodoRecordGate(masked, built, [], BUILT)).toEqual({
      ok: false,
      reason: "items that differ from the stored record: 1 (item 1)",
    });
    expect(zenodoRecordGate(built, built.slice(1), [], BUILT).ok).toBe(false);
    const reread = [{ ...row(1, "New words"), updated_at: "2027-01-01" }, ...built.slice(1)];
    expect(zenodoRecordGate(built, reread, [], BUILT)).toMatchObject({
      reason: expect.stringMatching(/only 299 .*1 changed/) as string,
    });
  });

  it("follows the takedown list", () => {
    const stored = [row(1, "Claim of Roe"), ...built.slice(1)];
    const removed = [row(1, `Claim of ${TAKEDOWN_MASK}`), ...built.slice(1)];
    expect(zenodoRecordGate(removed, stored, [down(1, ["Roe"])], BUILT).ok).toBe(true);
    expect(zenodoRecordGate(stored, stored, [down(1, ["Roe"])], BUILT)).toMatchObject({
      reason: expect.stringMatching(/removed on request: 1 \(item 1\)/) as string,
    });
    const late = down(1, ["Roe"], "2027-01-01T05:00:00Z");
    for (const t of [late, { ...late, meeting_id: 9 }, { ...late, since: "?" }])
      expect(zenodoRecordGate(removed, stored, [t], BUILT)).toMatchObject({
        reason: expect.stringMatching(/use a newer build/) as string,
      });
  });
});
