import { describe, expect, it } from "vitest";
import { listGovBeside } from "../gov-beside.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(
    sqlite,
    ["1", "2", "3", "4", "5"].map((id) => ({ id, name: `TOWN OF OAKMERE${id}` })),
  );
  const add = (id: number, gov: string, url: string, landed: string | null, verdict = "accepted") =>
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, final_url,
                                         evidence_r2_key)
         VALUES (?, ?, ?, 'cisa_dotgov', '2026-09-01', ?, ?, 'k')`,
      )
      .all(id, gov, url, verdict, landed);
  const website = (gov: string, candidate: number, url: string) =>
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
         VALUES (?, ?, 'found', ?, '2026-10-08')`,
      )
      .all(gov, url, candidate);
  // 1: two .gov addresses beside a .org.
  add(1, "1", "https://oakmere1.example.org/", null);
  add(2, "1", "https://oakmere1.gov/", "https://www.oakmere1.gov/home");
  add(3, "1", "https://oakmere1.gov/town", null);
  website("1", 1, "https://oakmere1.example.org/");
  // 2: the .gov leads back to the .org: no second site.
  add(4, "2", "https://oakmere2.example.org/", null);
  add(5, "2", "https://oakmere2.gov/", "https://oakmere2.example.org/");
  website("2", 4, "https://oakmere2.example.org/");
  // 3: the website is a .gov already.
  add(6, "3", "https://oakmere3.gov/", null);
  add(7, "3", "https://oakmere3-tx.gov/", null);
  website("3", 6, "https://oakmere3.gov");
  // 4: the .gov was rejected.
  add(8, "4", "https://oakmere4.example.org/", null);
  add(9, "4", "https://oakmere4.gov/", null, "rejected");
  website("4", 8, "https://oakmere4.example.org/");
  // 5: "gov" is only a part of the name.
  add(10, "5", "https://oakmere5.example.org/", null);
  add(11, "5", "https://oakmere.govoffice.example/", null);
  website("5", 10, "https://oakmere5.example.org/");
  return db;
}

describe("listGovBeside (real SQL)", () => {
  const from = (governmentId: string, candidateId = 0) => ({ governmentId, candidateId });
  it("lists accepted .gov addresses beside a website that is none", async () => {
    const db = await setup();
    const { items, next_after } = await listGovBeside(db, from("0"), 10);
    expect(items.map((i) => [i.government_id, i.current.candidate_id, i.gov.candidate_id])).toEqual(
      [
        ["1", 1, 2],
        ["1", 1, 3],
      ],
    );
    expect(items[0]).toMatchObject({
      website_url: "https://oakmere1.example.org/",
      gov: { final_url: "https://www.oakmere1.gov/home", source: "cisa_dotgov", stored: 1 },
    });
    expect(next_after).toBeNull();
  });

  it("goes on after the last one, inside a government too", async () => {
    const db = await setup();
    const first = await listGovBeside(db, from("0"), 1);
    expect(first.next_after).toBe("1:2");
    const next = await listGovBeside(db, from("1", 2), 1);
    expect(next.items.map((i) => i.gov.candidate_id)).toEqual([3]);
    expect((await listGovBeside(db, from("1", 3), 1)).items).toEqual([]);
  });
});
