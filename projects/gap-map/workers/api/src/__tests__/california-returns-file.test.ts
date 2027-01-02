import { NUMBER_DATASETS, californiaFacts, type CaliforniaReturnsBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import data from "../data/california-returns.json";
import census from "../data/census-pensions.json";

const file = data as unknown as CaliforniaReturnsBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("california-returns.json", () => {
  it("gives the governments with a recent figure a card without a broken number", () => {
    const dataset = NUMBER_DATASETS.find((d) => d.id === "pension_investments")!;
    const shown = Object.keys(file.governments).flatMap((id) => {
      const place = { id, name: "X", gov_type: "county", state: "CA" };
      const files = { california_returns: file, census_pensions: census as never };
      const { card } = dataset.read([], place, files);
      if (!card || !californiaFacts(file, id)) return [];
      expect(JSON.stringify(card), id).not.toMatch(/NaN|undefined|Infinity/);
      expect(JSON.stringify(card), id).toContain("State Controller");
      return [id];
    });
    expect(shown.length).toBeGreaterThan(35);
  });

  it("has every plan's years once, newest first, and costs above zero", () => {
    for (const { plans } of Object.values(file.governments))
      for (const p of plans) {
        const years = p.years.map((y) => y[0]);
        expect(years, p.name).toEqual([...new Set(years)].sort((a, b) => b - a));
        for (const y of p.years)
          for (const cost of [y[8], y[9]]) expect(cost === null || cost > 0, p.name).toBe(true);
      }
  });

  it("names the file and the day behind the figures", () => {
    expect(file.files).toHaveLength(4);
    for (const f of file.files) {
      expect(f.source_url).toMatch(/^https:/);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
