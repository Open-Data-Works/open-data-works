import { NUMBER_DATASETS, TAX_STATES, type PropertyTaxBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import data from "../data/property-tax.json";

const file = data as unknown as PropertyTaxBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("property-tax.json", () => {
  it("gives every government on it a card without a broken number", () => {
    const all = Object.entries(file.governments);
    expect(all.length).toBeGreaterThan(6600);
    const dataset = NUMBER_DATASETS.find((d) => d.id === "property_tax")!;
    for (const [id, [state]] of all) {
      const place = { id, name: "X", gov_type: "municipal", state };
      const { card } = dataset.read([], place, { property_tax: file });
      expect(card, id).not.toBeNull();
      expect(JSON.stringify(card), id).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it("names the file and the day behind every state", () => {
    expect(Object.keys(file.files).sort()).toEqual(Object.keys(TAX_STATES).sort());
    for (const f of Object.values(file.files).flat()) {
      expect(f.source_url).toMatch(/^https:/);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
