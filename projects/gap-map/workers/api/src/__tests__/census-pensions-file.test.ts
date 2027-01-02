import { NUMBER_DATASETS, investmentFacts, type CensusPensionBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import data from "../data/census-pensions.json";

const file = data as unknown as CensusPensionBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("census-pensions.json", () => {
  it("gives every government on it a card without a broken number", () => {
    const all = Object.keys(file.governments);
    expect(all.length).toBeGreaterThan(2700);
    const dataset = NUMBER_DATASETS.find((d) => d.id === "pension_investments")!;
    for (const id of all) {
      const place = { id, name: "X", gov_type: "municipal", state: "PA" };
      const { card } = dataset.read([], place, { census_pensions: file });
      expect(card, id).not.toBeNull();
      expect(JSON.stringify(card), id).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it("keeps plans of separate bodies out of the total: New York City's teachers", () => {
    const nyc = investmentFacts(file, "194805")!;
    expect(nyc.bodies.map((b) => b.name)).toContain("TEACHERS RETIREMENT SYSTEM OF NEW YORK CITY");
    expect(nyc.now!.total).toBe(nyc.own.reduce((n, p) => n + (p.year?.[1] ?? 0), 0));
  });

  it("names the file and the day behind every year, and does not read the 2020 copy", () => {
    const names = file.files.map((f) => f.filename);
    expect(names).toContain("ASPP_UnitFile_2020.xlsx");
    expect(names).not.toContain("ASPP_Unit_File_2020.dsv");
    for (const f of file.files) {
      expect(f.source_url).toMatch(/^https:/);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
