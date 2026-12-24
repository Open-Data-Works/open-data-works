import { NUMBER_DATASETS, type ElectricBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import data from "../data/city-electric.json";

const file = data as unknown as ElectricBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("city-electric.json", () => {
  it("gives every government on it a card without a broken number", () => {
    const ids = Object.keys(file.governments);
    expect(ids.length).toBeGreaterThan(1700);
    const dataset = NUMBER_DATASETS.find((d) => d.id === "electric")!;
    for (const id of ids) {
      const { card } = dataset.read(
        [],
        { id, name: "X", gov_type: "municipal", state: "OH" },
        { electric: file },
      );
      expect(card, id).not.toBeNull();
      expect(JSON.stringify(card), id).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it("keeps namesakes apart, and well-known names with their city", () => {
    const name = (id: string) => file.governments[id]?.[0];
    expect(name("170979")).toBe("Town of Massena - (NY)"); // the town, not the village
    expect(name("101942")).toBe("JEA"); // Jacksonville, Florida
    expect(name("194773")).toBe("Beaches Energy Services"); // Jacksonville Beach
    expect(name("175728")).toBe("Nashville Electric Service");
    // Authorities of their own, a county system that may be a city's, and an impossible 0 minutes.
    expect([name("209517"), name("175839"), name("113299")]).toEqual(Array(3).fill(undefined));
    expect(file.governments["175728"]![2].at(-1)).toBeNull();
    expect(name("164911")).toBe("City of Kansas City - (KS)");
  });
});
