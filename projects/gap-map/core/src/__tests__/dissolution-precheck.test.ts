import { describe, expect, it } from "vitest";
import {
  BAS_HEADER,
  BAS_NO_SUCCESSOR,
  BAS_BASE_URL,
  BAS_YEARS,
  REVIEW_REASONS,
  BasInputError,
  basDate,
  basFile,
  buildPrecheckList,
  deletedEntities,
  matchDeletedEntities,
  nameStem,
  namesMatch,
  parseBasRows,
  splitBasText,
  storeBasSnapshot,
} from "../dissolution-precheck.js";
import { parseDissolutions } from "../dissolutions.js";
import { migratedD1 } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

const row = (o: Record<string, string>) => BAS_HEADER.map((h) => o[h] ?? "").join("\t");
const file = (rows: string[]) => [BAS_HEADER.join("\t"), ...rows].join("\n") + "\n";

// Rows shaped like Census's 2023/2024 national files (fields trimmed to what the parser reads).
const FLETCHER = row({
  "BAS ID": "13900027412",
  "Entity Name and LSAD": "Fletcher village",
  "Entity FIPS Code": "27412",
  "County FIPS Code": "109",
  "County Name": "Miami",
  Action: "X",
  "Authorization Type": "A",
  "Local Effective Number": "23-07-803",
  "Local Effective Date": "06-13-2023",
  "Keying Date": "04-17-2024",
  "State USPS": "OH",
  "State FIPS": "39",
});
const ESSEX = row({
  "BAS ID": "15000024400",
  "Entity Name and LSAD": "Essex Junction city",
  "Entity FIPS Code": "24400",
  "County FIPS Code": "007",
  Action: "X",
  "Authorization Type": "S",
  "Secondary Effective Number": "H.491",
  "Local Effective Date": "07-01-2022",
  "Keying Date": "05-12-2023",
  "State USPS": "VT",
  "State FIPS": "50",
});
const ESSEX_NEW = row({
  "BAS ID": "15000024400",
  "Entity Name and LSAD": "Essex Junction city",
  "Entity FIPS Code": "24400",
  "County FIPS Code": "007",
  Action: "E",
  "Local Effective Date": "07-01-2022",
  "Keying Date": "05-12-2023",
  "State USPS": "VT",
  "State FIPS": "50",
});
const ANNEX = row({
  "BAS ID": "10100000820",
  "Entity Name and LSAD": "Alabaster city",
  "Entity FIPS Code": "00820",
  Action: "A",
  "Local Effective Date": "04-10-2023",
  "Keying Date": "04-04-2024",
  "State FIPS": "01",
});
const COUNTY_X = row({
  "BAS ID": "20603700000",
  "Entity Name and LSAD": "Nowhere County",
  "Entity FIPS Code": "037",
  Action: "X",
  "State FIPS": "06",
});
const TOWNSHIP = row({
  "BAS ID": "34203933256",
  "Entity Name and LSAD": "Hayfield township",
  "Entity FIPS Code": "33256",
  "County FIPS Code": "039",
  Action: "X",
  "Local Effective Date": "01-01-2024",
  "Keying Date": "03-01-2024",
  "State USPS": "PA",
  "State FIPS": "42",
});
const NO_DATE = row({
  "BAS ID": "13700032540",
  "Entity Name and LSAD": "Hookerton town",
  "Entity FIPS Code": "32540",
  "County FIPS Code": "079",
  Action: "X",
  "Keying Date": "05-10-2024",
  "State USPS": "NC",
  "State FIPS": "37",
});

describe("BAS file registry", () => {
  it("builds a URL only for a year it knows (txt to 2024, xlsx from 2025)", () => {
    for (const y of BAS_YEARS) expect(basFile(y).url).toContain(`US_bas${y}.`);
    expect(basFile(2024).format).toBe("txt");
    expect(basFile(2025).format).toBe("xlsx");
    expect(() => basFile(1999)).toThrow(BasInputError);
  });

  it("stores the raw file once and registers it as source bas_boundary_changes", async () => {
    const { db, sqlite } = await migratedD1();
    const puts: string[] = [];
    const bucket = {
      head: () => Promise.resolve(null),
      put: (k: string) => {
        puts.push(k);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const fetchImpl = (() =>
      Promise.resolve(new Response("raw bytes", { status: 200 }))) as typeof fetch;
    const a = await storeBasSnapshot(db, bucket, 2024, { fetchImpl, sleep: noSleep });
    const b = await storeBasSnapshot(db, bucket, 2024, { fetchImpl, sleep: noSleep });
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(true);
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatch(/^sources\/bas_boundary_changes\/\d{4}-\d{2}-\d{2}\/US_bas2024\.txt$/);
    expect(sqlite.prepare(`SELECT source FROM source_snapshots`).all()).toEqual([
      { source: "bas_boundary_changes" },
    ]);
  });
});

describe("recording refuses a candidate nobody confirmed", () => {
  const item = {
    government_id: "1",
    successor_name: "City of X",
    effective_date: "2023-06-13",
    source_url: "https://county.example.gov/record",
  };
  const req = (o: object) =>
    parseDissolutions({ ran_by: "https://claude.ai/code/s", items: [{ ...item, ...o }] });
  it("needs a named successor and an official source other than the BAS file", () => {
    expect(req({}).ok).toBe(true);
    expect(req({ successor_name: BAS_NO_SUCCESSOR }).ok).toBe(false);
    expect(req({ successor_name: "" }).ok).toBe(false);
    expect(req({ source_url: "" }).ok).toBe(false);
    expect(req({ source_url: `${BAS_BASE_URL}/US_bas2024.txt` }).ok).toBe(false);
  });
});

describe("parse", () => {
  it("reads the published layout and refuses a changed header", () => {
    const changes = parseBasRows(splitBasText(file([FLETCHER, ANNEX])));
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({
      name: "Fletcher village",
      action: "X",
      effectiveDate: "2023-06-13",
      keyingYear: 2024,
      stateFips: "39",
      effectiveNumber: "23-07-803",
    });
    const bad = splitBasText(file([FLETCHER]).replace("Action", "Act"));
    expect(() => parseBasRows(bad)).toThrow(/unexpected BAS header/);
  });

  it("reads dates as mm-dd-yyyy, as an Excel serial, or not at all", () => {
    expect(basDate("06-13-2023")).toBe("2023-06-13");
    expect(basDate("6/3/2023")).toBe("2023-06-03");
    expect(basDate(45090)).toBe("2023-06-13");
    expect(basDate("")).toBeNull();
    expect(basDate("sometime")).toBeNull();
  });

  it("keeps deleted places and subdivisions, not counties or other actions", () => {
    const all = parseBasRows(splitBasText(file([FLETCHER, ANNEX, COUNTY_X, TOWNSHIP])));
    expect(deletedEntities(all).map((c) => c.name)).toEqual([
      "Fletcher village",
      "Hayfield township",
    ]);
  });

  it("restores leading zeros a numeric xlsx cell lost", () => {
    const header = [...BAS_HEADER];
    const r: (string | number)[] = header.map(() => "");
    r[0] = 10100000820;
    r[3] = "Alabaster city";
    r[4] = 820;
    r[5] = 7;
    r[7] = "X";
    r[16] = 1;
    const [c] = parseBasRows([header, r]);
    expect(c).toMatchObject({
      basId: "10100000820",
      fipsCode: "00820",
      countyFips: "007",
      stateFips: "01",
    });
  });

  it("compares a name made only of type words as a whole", () => {
    expect(namesMatch("CITY OF GRANT", "Grant city")).toBe(true);
    expect(namesMatch("CITY OF GRANT", "Gore city")).toBe(false);
  });

  it("compares names by their distinctive part", () => {
    expect(nameStem("TOWNSHIP OF BALDWIN")).toBe(nameStem("Baldwin township"));
    expect(nameStem("CITY OF FLETCHER")).toBe(nameStem("Fletcher village"));
    expect(nameStem("Fletcher")).not.toBe(nameStem("Fletcher Park"));
  });
});

describe("match and list (real SQL)", () => {
  async function setup() {
    const { db, sqlite } = await migratedD1();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (1, 'census_gus', 'x', 'k', 's', 1, '2026-10-01')`,
      )
      .all();
    const gov = (
      id: string,
      name: string,
      type: string,
      st: string,
      fs: string,
      fc: string,
      fp: string,
      active = 1,
    ) =>
      sqlite
        .prepare(
          `INSERT INTO governments (id, name, gov_type, state, fips_state, fips_county, fips_place,
             county_name, population, is_active, snapshot_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'X', 10, ?, 1, '2026-10-01')`,
        )
        .all(id, name, type, st, fs, fc, fp, active);
    gov("g-fletcher", "VILLAGE OF FLETCHER", "municipal", "OH", "39", "109", "27412");
    gov("g-essex", "CITY OF ESSEX JUNCTION", "municipal", "VT", "50", "007", "24400");
    gov("g-hayfield", "TOWNSHIP OF HAYFIELD", "township", "PA", "42", "039", "33256");
    gov("g-hook", "TOWN OF HOOKERTON", "municipal", "NC", "37", "079", "32540");
    // A same-coded township in another county must not match a place.
    gov("g-other", "TOWNSHIP OF FLETCHER", "township", "OH", "39", "001", "27412");
    return { db, sqlite, gov };
  }
  const read = (rows: string[]) => parseBasRows(splitBasText(file(rows)));
  const url = () => "https://www2.census.gov/geo/pvs/bas/annexation/national/US_bas2024.txt";

  it("matches on FIPS (place by state+place, subdivision by state+county+code)", async () => {
    const { db } = await setup();
    const { hits, unmatched } = await matchDeletedEntities(
      db,
      deletedEntities(read([FLETCHER, TOWNSHIP, NO_DATE])),
    );
    expect(hits.map((h) => h.government.id).sort()).toEqual(["g-fletcher", "g-hayfield", "g-hook"]);
    expect(unmatched).toHaveLength(0);
    expect(hits.every((h) => h.nameMatches)).toBe(true);
  });

  it("skips governments already inactive and reports entities we do not hold", async () => {
    const { db, sqlite } = await setup();
    sqlite.prepare(`UPDATE governments SET is_active = 0 WHERE id = 'g-fletcher'`).all();
    const { hits, unmatched } = await matchDeletedEntities(db, deletedEntities(read([FLETCHER])));
    expect(hits).toHaveLength(0);
    expect(unmatched.map((c) => c.name)).toEqual(["Fletcher village"]);
  });

  it("lists clean hits for dissolve.mjs and sends the doubtful ones to review", async () => {
    const { db } = await setup();
    const all = read([FLETCHER, ESSEX, ESSEX_NEW, TOWNSHIP, NO_DATE]);
    const { hits } = await matchDeletedEntities(db, deletedEntities(all));
    const list = buildPrecheckList(hits, all, url);
    expect(list.items.map((i) => i.government_id).sort()).toEqual(["g-fletcher", "g-hayfield"]);
    expect(list.items[0]).toMatchObject({
      successor_name: "",
      source_url: "",
      bas_file_url: url(),
    });
    expect(list.items.find((i) => i.government_id === "g-fletcher")).toMatchObject({
      effective_date: "2023-06-13",
    });
    const reasons = Object.fromEntries(list.review.map((e) => [e.government_id, e.review]));
    expect(reasons["g-essex"]).toEqual(["reincorporated_same_code"]);
    expect(reasons["g-hook"]).toEqual(["no_effective_date"]);
    for (const r of Object.values(reasons))
      for (const x of r) expect(REVIEW_REASONS as readonly string[]).toContain(x);
  });

  it("puts an old effective date on review, not silently away", async () => {
    const { db } = await setup();
    const old = row({
      "BAS ID": "13700032540",
      "Entity Name and LSAD": "Hookerton town",
      "Entity FIPS Code": "32540",
      "County FIPS Code": "079",
      Action: "X",
      "Local Effective Date": "01-01-2010",
      "Keying Date": "05-10-2024",
      "State FIPS": "37",
    });
    const all = read([old]);
    const { hits } = await matchDeletedEntities(db, deletedEntities(all));
    const list = buildPrecheckList(hits, all, url);
    expect(list.items).toHaveLength(0);
    expect(list.review[0]?.review).toEqual(["effective_before_2020"]);
  });

  it("sends a name mismatch and a state-flagged-invalid change to review", async () => {
    const { db, gov } = await setup();
    gov("g-other2", "TOWN OF SOMEWHERE ELSE", "municipal", "OH", "39", "109", "99999");
    const odd = row({
      "BAS ID": "13900099999",
      "Entity Name and LSAD": "Mismatch village",
      "Entity FIPS Code": "99999",
      "County FIPS Code": "109",
      Action: "X",
      "Local Effective Date": "01-01-2024",
      "Keying Date": "03-01-2024",
      "State FIPS": "39",
    });
    const flagged = FLETCHER.split("\t");
    flagged[18] = "D";
    const all = read([odd, flagged.join("\t")]);
    const { hits } = await matchDeletedEntities(db, deletedEntities(all));
    const list = buildPrecheckList(hits, all, url);
    expect(list.items).toHaveLength(0);
    const reasons = Object.fromEntries(list.review.map((e) => [e.government_id, e.review]));
    expect(reasons["g-other2"]).toEqual(["name_differs"]);
    expect(reasons["g-fletcher"]).toEqual(["state_flagged_invalid"]);
  });
});
