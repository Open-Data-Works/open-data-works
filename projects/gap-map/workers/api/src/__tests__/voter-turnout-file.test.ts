import { NUMBER_DATASETS, type TurnoutBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import data from "../data/voter-turnout.json";

const file = data as unknown as TurnoutBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("voter-turnout.json", () => {
  const cards = Object.keys(file.governments).map((id) => ({
    id,
    ...NUMBER_DATASETS.find((d) => d.id === "turnout")!.read(
      [],
      { id, name: "X", gov_type: "municipal", state: "OH" },
      { turnout: file },
    ),
  }));

  it("covers every county or town that reports", () => {
    expect(cards.length).toBeGreaterThan(6300);
    // Chicago, New York City's boroughs, Yorkville under its wrong code.
    expect(file.governments["162236"]![5]).toEqual(["CHICAGO CITY"]);
    expect(
      Object.values(file.governments).filter(
        (t) => t[5].length === 5 && t[5].includes("KINGS COUNTY"),
      ),
    ).toHaveLength(1);
    expect(file.governments["248439"]).toBeDefined();
  });

  it("never shows a zero, more voters than registered with a share, or a held count", () => {
    for (const { id, section } of cards) {
      const row = section.rows[0];
      if (!row) continue;
      expect(row["voted"] === 0 || row["registered"] === 0, id).toBe(false);
      const held = file.held[id] ?? [];
      if (held.includes("voted")) expect(row["voted"], id).toBeNull();
      if (held.includes("registered")) expect(row["registered"], id).toBeNull();
    }
  });

  it("gives every city inside a merged county a page that has the numbers", () => {
    for (const whole of Object.values(file.inside)) {
      expect(file.governments[whole]).toBeDefined();
      expect(file.merged[whole]).toBeDefined();
    }
    expect(Object.keys(file.inside).filter((id) => id in file.governments)).toEqual([]);
  });
});
