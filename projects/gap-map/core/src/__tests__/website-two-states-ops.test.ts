import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// ops/queries/13-website-two-states.sql run against the real migrations.
const file = new URL("../../../ops/queries/13-website-two-states.sql", import.meta.url);
const sql = (readFileSync as unknown as (path: URL, encoding: "utf8") => string)(file, "utf8")
  .split("\n")
  .filter((l) => !/^\s*--/.test(l))
  .join("\n");

it("lists an address found in two states, whatever its spelling, and nothing else", async () => {
  const { sqlite } = await migratedD1();
  const govs = [
    ["1", "CITY OF DEKALB", "TX", "https://www.dekalb.example/", "found"],
    ["2", "CITY OF DE KALB", "IL", "http://dekalb.example", "found"],
    ["3", "TOWN OF AVON", "NY", "https://avon.example/", "found"],
    ["4", "VILLAGE OF AVON", "NY", "https://avon.example/", "found"],
    ["5", "TOWN OF AVON", "CT", "https://avon.example/town", "found"],
    ["6", "CITY OF DEKALB", "MS", "https://dekalb.example/", "unresolved"],
  ] as const;
  seedGovernments(
    sqlite,
    govs.map(([id, name, state, , status]) => ({ id, name, state, status })),
  );
  for (const [id, , , url] of govs)
    sqlite
      .prepare("UPDATE government_websites SET website_url = ? WHERE government_id = ?")
      .all(url, id);
  const rows = sqlite.prepare(sql).all();
  expect(rows.map((r) => [r["site"], r["states"]])).toEqual([["dekalb.example", 2]]);
  expect(rows[0]!["governments"]).toContain("CITY OF DEKALB, TX (government 1, candidate ");
  expect(rows[0]!["governments"]).not.toContain("MS");
});
