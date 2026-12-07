import { describe, it, expect } from "vitest";
import {
  TOWNSHIP_PATH_RE,
  bareTownshipLookup,
  dropOfficeWords,
  prioritizeSitemaps,
} from "../county-pages.js";

type Gov = { gov_type: string; names: string[] };
const township = (...names: string[]): Gov => ({ gov_type: "township", names });
const city = (...names: string[]): Gov => ({ gov_type: "municipal", names });
const keyOf = (t: string) => t.toLowerCase().replace(/[^a-z]/g, "");
const lookupFor = (govs: Gov[]) => bareTownshipLookup(govs, (g) => g.names, keyOf);

describe("bareTownshipLookup", () => {
  const bluffton = township("bluffton");
  const aastad = township("aastad");
  const lookup = lookupFor([bluffton, aastad, city("bluffton"), city("henning")]);

  it("finds a township by its bare name", () => {
    expect(lookup("Aastad")).toBe(aastad);
    expect(lookup("aastad")).toBe(aastad);
  });

  it("does not take a name a city of the county also bears in a mixed section", () => {
    expect(lookup("Bluffton")).toBeUndefined();
  });

  it("takes it in a section that is only townships", () => {
    expect(lookup("Bluffton", true)).toBe(bluffton);
  });

  it("never takes a city's name, a name nobody bears or one two townships share", () => {
    expect(lookup("Henning", true)).toBeUndefined();
    expect(lookup("Nowhere", true)).toBeUndefined();
    const shared = lookupFor([township("clay"), township("clay")]);
    expect(shared("Clay", true)).toBeUndefined();
  });

  it("ignores names too short to be distinctive", () => {
    expect(lookupFor([township("ab")])("ab", true)).toBeUndefined();
  });
});

describe("TOWNSHIP_PATH_RE", () => {
  it("matches a township section, not a path that merely contains the word", () => {
    expect(TOWNSHIP_PATH_RE.test("township")).toBe(true);
    expect(TOWNSHIP_PATH_RE.test("/townships/")).toBe(true);
    expect(TOWNSHIP_PATH_RE.test("our_county/township")).toBe(true);
    expect(TOWNSHIP_PATH_RE.test("township-information")).toBe(false);
    expect(TOWNSHIP_PATH_RE.test("departments/township-trustee")).toBe(false);
  });
});

describe("prioritizeSitemaps", () => {
  it("reads the township and city sitemaps ahead of the rest", () => {
    const base = "https://ottertailcounty.gov";
    const children = [
      "post",
      "page",
      "service",
      "job_opening",
      "project",
      "news",
      "board_member",
      "board_position",
      "officials_position",
      "location",
      "township",
      "city",
      "district",
    ].map((n) => `${base}/${n}-sitemap.xml`);
    const ordered = prioritizeSitemaps(children);
    expect(ordered.slice(0, 2)).toEqual([
      `${base}/township-sitemap.xml`,
      `${base}/city-sitemap.xml`,
    ]);
    expect(ordered).toHaveLength(children.length);
    expect(ordered.slice(2)).toEqual(children.filter((c) => !/township|city/.test(c)));
  });

  it("does not match on the host name", () => {
    expect(
      prioritizeSitemaps(["https://townshipcounty.gov/a.xml", "https://x.gov/township.xml"]),
    ).toEqual(["https://x.gov/township.xml", "https://townshipcounty.gov/a.xml"]);
  });
});

describe("dropOfficeWords", () => {
  it("drops the office words a county adds after a government's name", () => {
    for (const tail of [
      "board",
      "trustee",
      "trustees",
      "information",
      "officials",
      "board information",
    ])
      expect(dropOfficeWords(` dassel township ${tail} `)).toBe(" dassel township ");
  });
  it("leaves a name alone and does not eat a word inside it", () => {
    expect(dropOfficeWords(" dassel township ")).toBe(" dassel township ");
    expect(dropOfficeWords(" boardman township ")).toBe(" boardman township ");
    expect(dropOfficeWords(" information township ")).toBe(" information township ");
  });
});
