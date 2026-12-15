import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const sql = readText(
  new URL("../../../ops/queries/60-confirm-precheck.sql", import.meta.url),
  "utf8",
)
  .split("\n")
  .filter((l) => !/^\s*--/.test(l))
  .join("\n");

describe("ops query 60-confirm-precheck", () => {
  it("counts the queue by stored check", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWNSHIP OF ONE", status: "none_found" },
      { id: "2", name: "TOWNSHIP OF TWO", status: "none_found" },
      { id: "3", name: "TOWNSHIP OF THREE", status: "none_found" },
    ]);
    const AT = new Date(Date.now() - 86_400_000).toISOString();
    for (const id of ["1", "2", "3"]) {
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
           VALUES ('website_research', ?, 'not_found', 'ai', ?, ?, ?)`,
        )
        .all(
          id,
          id === "3" ? "the county host answers 403" : "Four searches found only aggregators.",
          JSON.stringify({ version: "standard-search-v2", queries: 4 }),
          AT,
        );
    }
    for (const id of ["1", "3"])
      sqlite
        .prepare(
          `INSERT INTO website_absences (government_id, source, publisher, source_ref, found_at)
           VALUES (?, 'directory', 'directory_nd_county_pages', 'snapshot:1', ?)`,
        )
        .all(id, AT);
    const { results } = await db.prepare(sql).all();
    expect(results).toEqual([
      {
        queue: 3,
        no_independent_voice: 1,
        open_or_unreachable_candidate: 0,
        withdrawn_or_reopened: 0,
        short_or_old_search: 0,
        red_flag_note: 1,
        stored_clearly_none: 1,
      },
    ]);
  });
});
