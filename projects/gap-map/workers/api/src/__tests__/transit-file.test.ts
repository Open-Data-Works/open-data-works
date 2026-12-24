import { NUMBER_DATASETS, type TransitBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import data from "../data/city-transit.json";

const file = data as unknown as TransitBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("city-transit.json", () => {
  it("gives every government on it a card without a broken number", () => {
    const ids = Object.keys(file.governments);
    expect(ids.length).toBeGreaterThan(1000);
    const dataset = NUMBER_DATASETS.find((d) => d.id === "transit")!;
    for (const id of ids) {
      const { card } = dataset.read(
        [],
        { id, name: "X", gov_type: "municipal", state: "OH" },
        { transit: file },
      );
      expect(card, id).not.toBeNull();
      expect(JSON.stringify(card), id).not.toMatch(/NaN|undefined|Infinity|https?:[^"]*dba/);
    }
  });

  it("keeps namesakes apart, and keeps the marks of earlier years", () => {
    const name = (id: string) => file.governments[id]?.[0];
    expect(name("194677")).toEqual(["City of Michigan, dba: Michigan City Transit"]);
    expect(name("212250")).toBeUndefined(); // Michigan Township
    expect(name("172523")).toEqual(["Marion Area Transit"]); // the city of Marion, Ohio
    expect(name("172264")).toBeUndefined(); // Marion County
    expect(name("164569")).toEqual(["Ames Transit Agency, dba: CyRide"]);
    expect(file.governments["190427"]![4]).toEqual(["trips 2023", "trips 2024"]); // Montgomery County
    expect(file.governments["123085"]![6]).toBe(11); // Los Angeles County
  });
});
