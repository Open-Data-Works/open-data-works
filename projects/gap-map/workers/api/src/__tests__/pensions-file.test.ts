import { NUMBER_DATASETS, PENSION_STATES, type PensionBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import data from "../data/pensions.json";

const file = data as unknown as PensionBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("pensions.json", () => {
  it("gives every government on it a card without a broken number", () => {
    const all = Object.entries(file.governments);
    expect(all.length).toBeGreaterThan(2100);
    const dataset = NUMBER_DATASETS.find((d) => d.id === "pensions")!;
    for (const [id, [state]] of all) {
      const place = { id, name: "X", gov_type: "municipal", state };
      const { card } = dataset.read([], place, { pensions: file });
      expect(card, id).not.toBeNull();
      expect(JSON.stringify(card), id).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it("has California's counties, and its years back to 2017", () => {
    const years = Object.values(file.governments).flatMap(([state, ...ys]) =>
      state === "CA" ? [ys.map((y) => y[0])] : [],
    );
    expect(years.length).toBeGreaterThan(520);
    expect(years.filter((y) => y.at(-1) === 2017).length).toBeGreaterThan(480);
    expect(years.every((y) => new Set(y).size === y.length)).toBe(true);
    expect(file.files.CA).toHaveLength(4);
    // A year whose governmental funds are blank is kept without a total, so it is not shown.
    const total = (id: string, year: number) =>
      (file.governments[id]!.slice(1) as [number, [string, null, null, number | null][]][])
        .find(([y]) => y === year)?.[1]
        .some((p) => p[3] === null);
    for (const year of [2017, 2018, 2019, 2020]) expect(total("161142", year)).toBe(true); // Fowler
    for (const year of [2021, 2022, 2023]) expect(total("161101", year)).toBe(true); // Kings County
    const blankNow = Object.values(file.governments).filter(
      ([state, y]) => state === "CA" && y?.[0] === 2025 && y[1].some((p) => p[3] === null),
    );
    expect(blankNow.length).toBeGreaterThan(0); // newest years with a fund blank after an amount
  });

  it("names the file and the day behind every state", () => {
    expect(Object.keys(file.files).sort()).toEqual(Object.keys(PENSION_STATES).sort());
    for (const f of Object.values(file.files).flat()) {
      expect(f.source_url).toMatch(/^https:/);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
