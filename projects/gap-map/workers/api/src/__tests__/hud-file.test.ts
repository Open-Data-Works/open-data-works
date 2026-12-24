import { NUMBER_DATASETS, type GrantBundle, type HudBundle } from "@gap-map/core";
import { describe, expect, it } from "vitest";
import grants from "../data/federal-grants.json";
import data from "../data/hud-allocations.json";

const file = data as unknown as HudBundle;

/** The file the page reads, after a refresh: what must stay true of the real numbers. */
describe("hud-allocations.json", () => {
  it("gives every government on it a card that names HUD's money", () => {
    const ids = Object.keys(file.governments);
    expect(ids.length).toBeGreaterThan(1200);
    const dataset = NUMBER_DATASETS.find((d) => d.id === "grants")!;
    for (const id of ids) {
      const { card, section } = dataset.read(
        [],
        { id, name: "X", gov_type: "municipal", state: "OH" },
        { grants: grants as unknown as GrantBundle, hud: file },
      );
      expect(card, id).not.toBeNull();
      expect(section.rows[0]!.hud_set_aside_usd, id).toBeGreaterThan(0);
      expect(JSON.stringify(card), id).not.toMatch(/NaN|undefined/);
    }
  });

  it("keeps governments of one name apart", () => {
    const dollars = (id: string) => file.governments[id]?.[0].reduce((a, b) => a + b, 0);
    // [the one HUD means, the namesakes it does not]. Read against HUD's file, fiscal year 2026.
    const pairs: [string, string[]][] = [
      ["184112", ["190975"]], // Babylon, New York
      ["170810", ["193766"]], // Tonawanda, New York
      ["208858", ["131445"]], // Ithaca, New York
      ["170296", ["170258", "225018", "208782", "130916"]], // Washington Township, New Jersey
      ["186570", ["170293", "170302", "109173"]], // Franklin Township, New Jersey
      ["102882", ["204332"]], // Rockford, Illinois
    ];
    for (const [id, others] of pairs) {
      expect(dollars(id), id).toBeGreaterThan(0);
      for (const other of others) expect(dollars(other), other).toBeUndefined();
    }
  });

  it("holds whole dollars, for a list of large places only", () => {
    const all = Object.values(file.governments);
    expect(all.every(([d]) => d.length === 6 && d.every(Number.isInteger))).toBe(true);
    expect(all.length).toBeLessThan(2000);
  });
});
