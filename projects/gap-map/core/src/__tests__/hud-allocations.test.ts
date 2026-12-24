import { describe, expect, it } from "vitest";
import {
  HUD_COLUMNS,
  HUD_KEYS,
  buildHud,
  hudFacts,
  hudMatcher,
  parseHudRows,
  type HudGovernment,
  type HudRow,
} from "../hud-allocations.js";

const gov = (id: string, name: string, state: string, population = 60_000): HudGovernment => ({
  id,
  name,
  state,
  population,
  gov_type: /^COUNTY|^PARISH/.test(name)
    ? "county"
    : /TOWNSHIP OF|^TOWN OF/.test(name)
      ? "township"
      : "municipal",
});
const GOVS = [
  gov("1", "CITY OF ELM", "IL"),
  gov("2", "TOWNSHIP OF ELM", "IL", 90_000),
  gov("3", "COUNTY OF ELM", "IL"),
  gov("4", "VILLAGE OF BABYLON", "NY", 12_000),
  gov("5", "TOWN OF BABYLON", "NY", 218_000),
  gov("6", "TOWNSHIP OF WASHINGTON", "NJ", 49_391),
  gov("7", "TOWNSHIP OF WASHINGTON", "NJ", 9_249),
  gov("8", "CITY OF OCEAN CITY", "NJ"),
  gov("9", "TOWNSHIP OF OCEAN", "NJ"),
  gov("10", "PARISH OF OAK", "LA"),
  gov("11", "CITY OF AMESBURY", "MA"),
  gov("12", "CITY OF PINE", "WI"),
  gov("13", "VILLAGE OF PINE", "WI"),
  gov("14", "TOWNSHIP OF ASH", "NJ", 20_000),
  gov("15", "TOWNSHIP OF ASH", "NJ", 30_000),
  gov("16", "CITY OF ST. CLOUD", "MN"),
];
const row = (name: string, state: string, over: Partial<HudRow> = {}): HudRow => ({
  name,
  state,
  type: "Metro City",
  key: "999999",
  consortium: false,
  dollars: [100, 0, 0, 0, 0, 0],
  ...over,
});
const match = hudMatcher(GOVS);
const id = (r: HudRow): string => {
  const m = match(r);
  return m.government_id ?? m.reason;
};

describe("which government a HUD grantee is", () => {
  it("takes the city for a bare name, and the town only when HUD says town", () => {
    expect(id(row("Elm", "IL"))).toBe("1");
    expect(id(row("Elm Twp", "IL"))).toBe("2");
    expect(id(row("Elm County", "IL", { type: "Urban County" }))).toBe("3");
    expect(id(row("Babylon Town", "NY"))).toBe("5");
    expect(id(row("Babylon Village", "NY"))).toBe("4");
    expect(id(row("Amesbury Town", "MA"))).toBe("11");
    expect(id(row("Pine", "WI"))).toBe("12");
    expect(id(row("St Cloud", "MN"))).toBe("16");
  });

  it("reads parishes, and City as part of a name", () => {
    expect(id(row("Oak Parish", "LA", { type: "Urban County" }))).toBe("10");
    expect(id(row("Ocean City", "NJ"))).toBe("8");
    expect(id(row("Elm City", "IL"))).toBe("1");
  });

  it("takes the only large township of a name, and else says it is unclear", () => {
    expect(id(row("Washington Township", "NJ"))).toBe("6");
    expect(id(row("Ash Township", "NJ"))).toBe("unclear");
  });

  it("leaves out states, islands and names it does not know", () => {
    expect(id(row("State of Illinois", "IL", { type: "Non-entitlement" }))).toBe("state");
    expect(id(row("Guam", "GU", { type: "Insular Area" }))).toBe("state");
    expect(id(row("Ponce Municipio", "PR"))).toBe("puerto rico");
    expect(id(row("Elm", "WI"))).toBe("no government");
  });

  it("stops when a listed key's government is gone", () => {
    expect(() => match(row("X", "UT", { key: Object.keys(HUD_KEYS)[0]! }))).toThrow(
      /no government/,
    );
  });
});

describe("the HUD file", () => {
  const line = (over: Partial<Record<(typeof HUD_COLUMNS)[number], string | number>>) =>
    HUD_COLUMNS.map(
      (c) =>
        ({ NAME: "Elm", STA: "IL", TYPE: "Metro City", KEY: "170001", CNSRT: "", ...over })[c] ?? 0,
    );

  it("reads whole dollars and stops on a changed header or a broken amount", () => {
    const rows = [["A title"], [...HUD_COLUMNS], line({ CDBG: 10.4, HOME: 5.6 }), ["*A footnote"]];
    expect(parseHudRows(rows)).toEqual([
      row("Elm", "IL", { key: "170001", dollars: [10, 6, 0, 0, 0, 0] }),
    ]);
    expect(() => parseHudRows([["NAME", "STATE"]])).toThrow(/columns have changed/);
    expect(() => parseHudRows([[...HUD_COLUMNS], line({ CDBG: "n/a" })])).toThrow(/not an amount/);
  });

  it("joins a city's own row with its group's, and refuses any other double", () => {
    const own = row("Elm", "IL");
    const group = row("Elm", "IL", { consortium: true, dollars: [0, 70, 0, 0, 0, 0] });
    const built = buildHud([own, group], GOVS).governments;
    expect(built).toEqual({ "1": [[100, 70, 0, 0, 0, 0], 1] });
    const file = {
      source: "",
      source_url: "",
      fiscal_year: 2026,
      fetched_at: "",
      sha256: "",
      governments: built,
    };
    expect(hudFacts(file, "1")).toMatchObject({ total: 170, consortium: true });
    expect(hudFacts(file, "toString")).toBeNull();
    expect(() => buildHud([own, own], GOVS)).toThrow(/several HUD rows/);
    expect(() => buildHud([own, { ...group, dollars: own.dollars }], GOVS)).toThrow(/several/);
  });

  it("gives a government with no money no entry", () => {
    expect(buildHud([row("Elm", "IL", { dollars: [0, 0, 0, 0, 0, 0] })], GOVS).governments).toEqual(
      {},
    );
  });
});
