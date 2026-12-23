import { describe, expect, it } from "vitest";
import { BIG_CITY_POPULATION, FACT_KINDS, FACT_SHAPES, KIND_PROFILES } from "../fact-finder.js";
import {
  NOVELTY_BLOCKS,
  NOVELTY_RULES,
  familyOf,
  noveltyBlock,
  pickNovelFacts,
  type NoveltyFact,
  type NoveltyHistoryEntry,
} from "../fact-novelty.js";

let seq = 0;
function f(
  kind: NoveltyFact["kind"],
  over: Partial<NoveltyFact> = {},
): NoveltyFact & { id: string } {
  seq += 1;
  const p = KIND_PROFILES[kind];
  return {
    id: `${kind}:${seq}`,
    kind,
    subject: `Place ${seq}`,
    state: "OH",
    shape: p.shape,
    table: p.table,
    population: 5_000,
    surprise: p.surprise,
    specificity: p.specificity,
    ...over,
  };
}
const h = (fact: NoveltyFact, added: string): NoveltyHistoryEntry => ({ fact, added });

describe("novelty rule (principal 2026-12-05: 'NYC permits, then Houston' is not interesting)", () => {
  it("every kind has a profile with a known shape", () => {
    expect(Object.keys(KIND_PROFILES).sort()).toEqual([...FACT_KINDS].sort());
    for (const p of Object.values(KIND_PROFILES)) {
      expect(FACT_SHAPES).toContain(p.shape);
      expect(p.surprise).toBeGreaterThan(0);
      expect(p.surprise).toBeLessThanOrEqual(1);
    }
  });

  it("never the same fact kind twice in 7 days", () => {
    const seen = f("agenda_odd_item", { state: "CA" });
    const again = f("agenda_odd_item", { state: "TX" });
    const hist = [h(seen, "2026-12-01"), h(f("town_vs_town_debt", { state: "WA" }), "2026-12-02")];
    expect(noveltyBlock(again, hist, "2026-12-07")).toBe("kind_recent");
    // Seven days later the kind may come back.
    expect(noveltyBlock(again, hist, "2026-12-08")).toBeNull();
    expect(NOVELTY_RULES.kindCooldownDays).toBe(7);
  });

  it("never the same fact family twice in 7 days (all odd agenda items are one family)", () => {
    // Leaf blowers one day, another agenda oddity a few days later: different kinds, one family.
    const hist = [
      h(f("agenda_odd_item", { state: "CA" }), "2026-12-01"),
      h(f("water_small_town_violations", { state: "OK" }), "2026-12-02"),
    ];
    expect(noveltyBlock(f("agenda_recurring_item", { state: "TX" }), hist, "2026-12-05")).toBe(
      "family_recent",
    );
    // A count of governments with a term ("N put pickleball on an agenda") and "the only one".
    const counts = [h(f("agenda_only_one", { state: "CA" }), "2026-12-01"), ...hist.slice(1)];
    expect(noveltyBlock(f("agenda_keyword", { state: "TX" }), counts, "2026-12-07")).toBe(
      "family_recent",
    );
    expect(
      noveltyBlock(f("agenda_recurring_item", { state: "TX" }), hist, "2026-12-08"),
    ).toBeNull();
    // Close and unanimous roll calls are one family too.
    const votes = [h(f("agenda_close_vote", { state: "KY" }), "2026-12-01"), ...hist.slice(1)];
    expect(noveltyBlock(f("agenda_unanimous_vote", { state: "TX" }), votes, "2026-12-03")).toBe(
      "family_recent",
    );
    // A kind no longer in FACT_KINDS (old history) has no family and blocks nothing.
    const old = [
      h(
        { ...f("water_small_town_violations", { state: "OK" }), kind: "retired_kind" as never },
        "2026-12-04",
      ),
    ];
    expect(familyOf("retired_kind")).toBeNull();
    expect(noveltyBlock(f("agenda_odd_item", { state: "TX" }), old, "2026-12-05")).toBeNull();
    expect(NOVELTY_RULES.familyCooldownDays).toBe(7);
  });

  it("never the same table, state or shape twice in a row", () => {
    const last = f("small_town_debt_per_resident", { state: "KY" });
    const hist = [h(last, "2026-12-01")];
    // Same table (src_census_finance), another kind and shape.
    expect(noveltyBlock(f("town_vs_town_debt", { state: "TX" }), hist, "2026-12-02")).toBe(
      "same_table",
    );
    // Same state.
    expect(noveltyBlock(f("agenda_close_vote", { state: "KY" }), hist, "2026-12-02")).toBe(
      "same_state",
    );
    // Same shape (outlier), another table and state.
    expect(
      noveltyBlock(f("water_small_town_violations", { state: "OK" }), hist, "2026-12-02"),
    ).toBe("same_shape");
    // Two top-N rankings in a row (the v1 problem).
    const permits = f("permits_most_homes", { state: "NY", population: 8_000_000 });
    expect(
      noveltyBlock(
        f("water_health_violation_share", { state: "OK", population: null }),
        [h(permits, "2026-12-01")],
        "2026-12-02",
      ),
    ).toBe("same_shape");
    expect(noveltyBlock(f("agenda_odd_item", { state: "CA" }), hist, "2026-12-02")).toBeNull();
  });

  it("a fact about no one state never matches the previous state", () => {
    const hist = [h(f("opioid_paid_national", { state: null, population: null }), "2026-12-01")];
    expect(noveltyBlock(f("agenda_only_one", { state: null }), hist, "2026-12-02")).toBeNull();
  });

  it("big cities get no more than 1 video in 5", () => {
    const big = (kind: NoveltyFact["kind"], state: string) =>
      f(kind, { state, population: BIG_CITY_POPULATION });
    const hist = [
      h(big("agenda_odd_item", "CA"), "2026-12-01"),
      h(f("small_town_debt_per_resident", { state: "KY" }), "2026-12-02"),
      h(f("agenda_close_vote", { state: "CO" }), "2026-12-03"),
      h(f("town_vs_town_employees", { state: "TX" }), "2026-12-04"),
    ];
    expect(noveltyBlock(big("agenda_only_one", "FL"), hist, "2026-12-05")).toBe("big_city_quota");
    // Once the big one is five videos back, another may come.
    const later = [...hist, h(f("agenda_unanimous_vote", { state: "WI" }), "2026-12-05")];
    expect(noveltyBlock(big("water_small_town_violations", "FL"), later, "2026-12-06")).toBeNull();
    // A smaller place is never held back by the quota.
    expect(noveltyBlock(f("agenda_only_one", { state: "FL" }), hist, "2026-12-05")).toBeNull();
  });

  it("v1 rank-leader facts saved without the new fields count as big-city rankings", () => {
    const v1 = {
      id: "permits_most_homes:ny",
      kind: "permits_most_homes",
      subject: "City of New York",
      state: "NY",
    } as const;
    const hist = [h(v1, "2026-11-20")];
    expect(
      noveltyBlock(f("opioid_paid_state", { state: "CA", population: null }), hist, "2026-12-05"),
    ).toBe("same_shape");
    expect(
      noveltyBlock(
        f("agenda_odd_item", { state: "TX", population: 2_000_000 }),
        hist,
        "2026-12-05",
      ),
    ).toBe("big_city_quota");
  });

  it("never the same place twice in a week, even under another kind", () => {
    const hist = [
      h(f("agenda_odd_item", { subject: "City of Hanford", state: "CA" }), "2026-12-01"),
      h(f("small_town_debt_per_resident", { state: "KY" }), "2026-12-02"),
    ];
    expect(
      noveltyBlock(
        f("agenda_close_vote", { subject: "City of Hanford", state: "CA" }),
        hist,
        "2026-12-03",
      ),
    ).toBe("place_recent");
  });

  it("the same government under another name is the same place (contrast, then outlier)", () => {
    const hist = [
      h(
        f("town_vs_town_debt", {
          subject: "Carroll County vs Green County",
          state: "KY",
          place_ids: ["105321", "165755"],
        }),
        "2026-12-01",
      ),
      h(f("agenda_odd_item", { state: "CA" }), "2026-12-02"),
    ];
    expect(
      noveltyBlock(
        f("small_town_debt_per_resident", {
          subject: "County of Carroll",
          state: "KY",
          place_ids: ["105321"],
        }),
        hist,
        "2026-12-03",
      ),
    ).toBe("place_recent");
  });

  it("never picks a used fact", () => {
    const x = f("agenda_only_one");
    expect(noveltyBlock(x, [], "2026-12-05", new Set([x.id]))).toBe("used");
    expect(noveltyBlock(x, [h(x, "2026-01-01")], "2026-12-05")).toBe("used");
  });

  it("every block reason is in the registry", () => {
    const reasons = new Set<string>();
    const last = f("small_town_debt_per_resident", { state: "KY" });
    const hist = [h(last, "2026-12-01")];
    for (const c of [
      last,
      f("agenda_only_one", { state: "MO", hold: "explain it first" }),
      f("small_town_debt_per_resident", { state: "TX" }),
      f("town_vs_town_debt", { state: "TX" }),
      f("agenda_close_vote", { state: "KY" }),
      f("water_small_town_violations", { state: "OK" }),
      f("agenda_odd_item", { state: "CA", population: 1_000_000 }),
      f("agenda_odd_item", { subject: last.subject, state: "KY" }),
      f("opioid_paid_state", { state: "CA" }),
    ]) {
      const b = noveltyBlock(
        c,
        [
          h(f("opioid_paid_national", { state: "WA" }), "2026-11-27"),
          h(f("agenda_only_one", { population: 900_000, state: "FL" }), "2026-11-28"),
          ...hist,
        ],
        "2026-12-02",
      );
      if (b) reasons.add(b);
    }
    expect([...reasons].sort()).toEqual([...NOVELTY_BLOCKS].sort());
  });
});

describe("pickNovelFacts", () => {
  it("puts the most surprising and specific fact first", () => {
    const ranking = f("finance_debt_per_resident", { state: "CA" });
    const odd = f("agenda_only_one", { state: "MO" });
    expect(pickNovelFacts([ranking, odd], [], 1, "2026-12-05")).toEqual([odd]);
  });

  it("a day of picks obeys the rule against the picks before it", () => {
    const cands = [
      f("agenda_odd_item", { state: "CA" }),
      f("agenda_close_vote", { state: "CA" }),
      f("agenda_only_one", { state: "MO" }),
      f("small_town_debt_per_resident", { state: "KY" }),
      f("small_town_employees_per_resident", { state: "MO" }),
      f("town_vs_town_debt", { state: "TX" }),
      f("water_small_town_violations", { state: "OK" }),
      f("finance_debt_per_resident", { state: "CA", population: 800_000 }),
      f("permits_most_homes", { state: "NY", population: 8_000_000 }),
    ];
    const picked = pickNovelFacts(cands, [], cands.length, "2026-12-05");
    expect(picked.length).toBeGreaterThan(4);
    const hist: NoveltyHistoryEntry[] = [];
    for (const p of picked) {
      expect(noveltyBlock(p, hist, "2026-12-05")).toBeNull();
      hist.push(h(p, "2026-12-05"));
    }
    expect(new Set(picked.map((p) => p.kind)).size).toBe(picked.length);
  });

  it("returns fewer than asked rather than break a rule", () => {
    const cands = [f("agenda_odd_item"), f("agenda_odd_item")];
    expect(pickNovelFacts(cands, [], 2, "2026-12-05")).toHaveLength(1);
  });
});
