import { describe, expect, it } from "vitest";
import {
  LABELLED_LINK_MAX_AGE_DAYS,
  LABELLED_RECHECK_CYCLE_DAYS,
  LINK_CHECK_MAX_AGE_DAYS,
  LINK_RECHECK_AGE_DAYS,
  MAX_EXTRACTION_LINK_IDS,
  extractionLinks,
  inRecheckSlice,
  linksDue,
} from "../meetings-links.js";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1);
const at = (day: number) => new Date(T0 + day * DAY);

describe("inRecheckSlice", () => {
  const day = (n: number) => at(n).toISOString().slice(0, 10);
  it("checks every labelled row once a cycle, before its links are too old", () => {
    for (const date of ["2026-10-13", "2026-10-14", "2025-01-02"]) {
      const days = Array.from({ length: 2 * LABELLED_RECHECK_CYCLE_DAYS }, (_, n) => n).filter(
        (n) => inRecheckSlice("191750", date, day(n)),
      );
      expect(days).toHaveLength(2);
      expect(days[1]! - days[0]!).toBe(LABELLED_RECHECK_CYCLE_DAYS);
    }
    expect(LABELLED_RECHECK_CYCLE_DAYS).toBeLessThan(LABELLED_LINK_MAX_AGE_DAYS);
  });

  it("spreads one government's monthly meetings, and all rows, over the cycle", () => {
    const slices = Array.from({ length: 6000 }, (_, i) => [
      String(100_000 + (i % 100)),
      at(i).toISOString().slice(0, 10),
    ]).filter(([g, d]) => inRecheckSlice(g!, d!, day(0)));
    expect(slices.length).toBeGreaterThan(50);
    expect(slices.length).toBeLessThan(160);
  });

  it("refuses a day it cannot read", () => {
    expect(() => inRecheckSlice("1", "2026-01-01", "tomorrow")).toThrow("not a day");
    expect(() => inRecheckSlice("1", "2026-01-01", "2026-13-40")).toThrow("not a day");
  });
});

describe("linksDue", () => {
  it("takes the links checked too long ago or never, the longest unchecked first", () => {
    const row = (id: number, url: string, day: number | null) => ({
      id,
      links: [{ url, checkedAt: day === null ? null : at(day).toISOString() }],
    });
    const rows = [row(1, "new", 20), row(2, "b", 3), row(3, "never", null), row(4, "a", 1)];
    expect(linksDue([...rows, row(5, "a", 1)], at(21))).toEqual(["never", "a", "b"]);
    expect(linksDue(rows, at(1 + LINK_RECHECK_AGE_DAYS))).toEqual(["never", "a"]);
  });

  // Weekly runs from each weekday after the check; `answers` says which runs reach the link.
  const oldestAge = (offset: number, reached: (run: number) => boolean) => {
    let checked = 0;
    let oldest = 0;
    for (let run = 0; run < 30; run++) {
      const day = offset + 7 * run;
      oldest = Math.max(oldest, day - checked);
      const links = [{ url: "x", checkedAt: at(checked).toISOString() }];
      if (linksDue([{ id: 1, links }], at(day)).length > 0 && reached(run)) checked = day;
    }
    return oldest;
  };

  it("keeps every link under 21 days, and under the gate's limit when any one run fails", () => {
    for (let offset = 0; offset < 7; offset++) {
      expect(oldestAge(offset, () => true)).toBeLessThan(21);
      for (let failed = 0; failed < 12; failed++)
        expect(oldestAge(offset, (run) => run !== failed)).toBeLessThan(28);
    }
    expect(28).toBeLessThan(LINK_CHECK_MAX_AGE_DAYS);
  });
});

describe("extractionLinks", () => {
  it("reads the rows by id and gives each link its latest check, dropped links too", async () => {
    const asked: { sql: string; args: unknown[] }[] = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => {
          asked.push({ sql, args });
          const check = { subject_id: "v", failure_reason: null };
          const results = sql.includes("flow_runs")
            ? [
                { ...check, id: 1, status: "live", ran_at: "2026-12-01T00:00:00.000Z" },
                { ...check, id: 2, status: "dead", ran_at: "2026-12-05T00:00:00.000Z" },
              ]
            : [{ id: 7, agenda_url: "a", minutes_url: "a", video_url: "v" }];
          return { all: () => Promise.resolve({ results }) };
        },
      }),
    } as unknown as D1Database;
    expect(await extractionLinks(db, [])).toEqual([]);
    expect(asked).toEqual([]);
    expect(await extractionLinks(db, [7, 9])).toEqual([
      {
        id: 7,
        links: [
          { url: "a", checkedAt: null },
          { url: "v", checkedAt: "2026-12-05T00:00:00.000Z" },
        ],
      },
    ]);
    expect(asked[0]!.args).toEqual([7, 9]);
    expect(asked[0]!.sql).toContain("WHERE id IN (?1,?2)");
    expect(MAX_EXTRACTION_LINK_IDS).toBeLessThanOrEqual(100);
  });
});
