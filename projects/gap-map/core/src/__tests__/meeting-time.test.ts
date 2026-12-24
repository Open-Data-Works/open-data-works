import { describe, expect, it } from "vitest";
import { SECTION_DOCS, V1_MEETINGS } from "../index.js";
import { PLACEHOLDER_TIMES, START_TIME_NOTE, startTimeSql } from "../meeting-time.js";
import { migratedD1 } from "./sqlite-d1.js";

describe("startTimeSql", () => {
  it("gives no time for a placeholder, and every other stored time as it is", async () => {
    const { sqlite } = await migratedD1();
    const read = (t: string | null) =>
      sqlite.prepare(`SELECT ${startTimeSql("m")} t FROM (SELECT ? AS meeting_time) m`).get(t)?.[
        "t"
      ];
    for (const t of PLACEHOLDER_TIMES) expect(read(t), t).toBeNull();
    expect(read(null)).toBeNull();
    expect(["00:01", "09:00", "19:30"].map(read)).toEqual(["00:01", "09:00", "19:30"]);
  });

  it("is described where the files and the town export give a time", () => {
    const column = V1_MEETINGS.columns.find((c) => c.name === "meeting_time");
    expect(column?.derived).toBe(START_TIME_NOTE);
    const field = JSON.stringify(SECTION_DOCS);
    expect(field).toContain(START_TIME_NOTE);
  });
});
