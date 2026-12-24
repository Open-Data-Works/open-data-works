import { NUMBER_DATASETS, type LibraryBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import data from "../data/libraries.json";

const file = data as unknown as LibraryBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("libraries.json", () => {
  const card = (id: string) =>
    NUMBER_DATASETS.find((d) => d.id === "libraries")!.read(
      [],
      { id, name: "X", gov_type: "municipal", state: "OH" },
      { libraries: file },
    );

  it("covers the governments that run a library of their own", () => {
    const ids = Object.keys(file.governments);
    expect(ids.length).toBeGreaterThan(5000);
    for (const id of ids) {
      const { card: c, section } = card(id);
      expect(c, id).not.toBeNull();
      expect(section.rows, id).toHaveLength(1);
      expect(c!.headline, id).not.toMatch(/NaN|undefined|-\d/);
    }
  });

  it("adds up libraries for a few governments only", () => {
    const several = Object.values(file.governments).filter((l) => l.length > 1);
    expect(several.length).toBeLessThan(10);
    for (const l of several) expect(l.length).toBeLessThan(4);
  });
});
