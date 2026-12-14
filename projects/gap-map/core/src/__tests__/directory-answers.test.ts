// rulings/directory-not-found v2, sections 1, 4 and 6: four answers per government, the
// headline on one base with counts beside every percentage, later layers against governments
// with a website.
import { describe, expect, it } from "vitest";
import {
  ANSWERED,
  ANSWERING_WEBSITE_STATUSES,
  ANSWER_COUNT_COLUMNS,
  DIRECTORY_ANSWERS,
  DIRECTORY_ANSWER_LABELS,
  DIRECTORY_ANSWER_MEANINGS,
  DIRECTORY_ANSWER_SQL,
  answerCountsOf,
  answerSplit,
  directoryAnswer,
  headlineText,
  laterLayerText,
  notFoundJoin,
  notFoundSince,
} from "../directory-answers.js";
import { RESOLVED_STATUSES, WEBSITE_JOIN, WEBSITE_STATUSES } from "../website-absence.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

describe("the vocabulary", () => {
  it("is the ruling's four answers plus dissolved, three of them answered", () => {
    expect(DIRECTORY_ANSWERS).toEqual([
      "website",
      "none",
      "not_found",
      "not_searched",
      "dissolved",
    ]);
    expect(ANSWERED).toEqual(["website", "none", "not_found"]);
    for (const a of DIRECTORY_ANSWERS) {
      expect(DIRECTORY_ANSWER_MEANINGS[a]).toBeTruthy();
      expect(DIRECTORY_ANSWER_LABELS[a]).toBeTruthy();
    }
  });

  it("answers exactly the resolved website statuses on their own", () => {
    expect(Object.keys(ANSWERING_WEBSITE_STATUSES).sort()).toEqual([...RESOLVED_STATUSES].sort());
  });

  it("maps every website status, a website and a confirmed none winning over a not found", () => {
    const table = WEBSITE_STATUSES.flatMap((s) =>
      [false, true].map((nf) => `${s}${nf ? "+nf" : ""}=${directoryAnswer(true, s, nf)}`),
    );
    expect(table).toEqual([
      "unresolved=not_searched",
      "unresolved+nf=not_found",
      "found=website",
      "found+nf=website",
      "none_found=not_searched",
      "none_found+nf=not_found",
      "confirmed_none=none",
      "confirmed_none+nf=none",
    ]);
  });

  it("calls every inactive government dissolved, whatever its website or searches", () => {
    for (const st of WEBSITE_STATUSES)
      for (const nf of [false, true]) expect(directoryAnswer(false, st, nf)).toBe("dissolved");
  });
});

describe("headline and later-layer text", () => {
  it("shows counts beside every percentage, on one base", () => {
    const split = answerSplit({
      website: 25279,
      none: 4136,
      not_found: 60,
      not_searched: 9152,
      dissolved: 109,
    });
    expect(split.base).toBe(38736);
    expect(split.answered).toBe(29475);
    expect(headlineText(split)).toBe(
      "Answered 76.1% (29,475 of 38,736 governments): with a website 65.3% (25,279), " +
        "none (source says so) 10.7% (4,136), not found after a standard search 0.2% (60). " +
        "Dissolved or merged since the Census: 0.3% (109).",
    );
    expect(headlineText(answerSplit({ ...split.counts }), "people")).toContain("of 38,736 people");
  });

  it("says n/a, not NaN, on an empty base", () => {
    const split = answerSplit({ website: 0, none: 0, not_found: 0, not_searched: 0, dissolved: 0 });
    expect(split.pct.answered).toBeNull();
    expect(headlineText(split)).toBe(
      "Answered n/a (0 of 0 governments): with a website n/a (0), none (source says so) n/a (0), " +
        "not found after a standard search n/a (0). Dissolved or merged since the Census: n/a (0).",
    );
  });

  it("measures a later layer against governments with a website, all-governments share beside", () => {
    expect(laterLayerText("Meetings found", 18000, 30000, 38736)).toBe(
      "Meetings found for 18,000 of the 30,000 governments with a website (60.0%); " +
        "46.5% of all 38,736 governments.",
    );
    expect(laterLayerText("Meetings found", 0, 0, 0)).toContain("(n/a); n/a of all 0");
  });
});

describe("the SQL (real SQLite with the migrations)", () => {
  it("counts each government once, by the same rule as directoryAnswer", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "A", status: "found", population: 1000 },
      { id: "2", name: "B", status: "confirmed_none", population: 200 },
      { id: "3", name: "C", population: 30 },
      { id: "4", name: "D", population: 4 },
      { id: "5", name: "E", status: "none_found", population: 5 },
      { id: "6", name: "F", population: 6 },
      { id: "7", name: "G", status: "found", population: 70 },
      { id: "8", name: "H", status: "found", population: 800 },
    ]);
    sqlite.exec(`UPDATE governments SET is_active = 0 WHERE id IN ('6', '8')`);
    const now = new Date("2026-12-09T00:00:00Z");
    const recent = "2026-12-01T00:00:00.000Z";
    const old = "2025-11-01T00:00:00.000Z"; // over a year: searched again, not answered
    const run = (id: string, at: string, flow = "website_research", status = "not_found") =>
      `INSERT INTO flow_runs (flow, subject_id, status, ran_at) VALUES ('${flow}', '${id}', '${status}', '${at}');`;
    sqlite.exec(
      [
        run("2", recent), // confirmed none: counted once, as none
        run("3", recent),
        run("3", recent), // two runs, one government
        run("4", old),
        run("5", recent), // one publisher's none is not an answer; the not found is
        run("6", recent), // inactive: still on the base, as dissolved
        run("7", recent), // a website since: a website
        run("1", recent, "website_verify"), // another flow
        run("4", recent, "website_research", "none"), // another status
      ].join("\n"),
    );
    const row = await db
      .prepare(
        `SELECT COUNT(*) n, ${ANSWER_COUNT_COLUMNS}
         FROM governments g ${WEBSITE_JOIN} ${notFoundJoin(1)}`,
      )
      .bind(notFoundSince(now))
      .first<Record<string, unknown>>();
    expect(row?.["n"]).toBe(8);
    expect(answerCountsOf(row)).toEqual({
      governments: { website: 2, none: 1, not_found: 2, not_searched: 1, dissolved: 2 },
      population: { website: 1070, none: 200, not_found: 35, not_searched: 4, dissolved: 806 },
    });
    const each = await db
      .prepare(
        `SELECT g.id, ${DIRECTORY_ANSWER_SQL} answer, nf.run_id
         FROM governments g ${WEBSITE_JOIN} ${notFoundJoin(1)} ORDER BY g.id`,
      )
      .bind(notFoundSince(now))
      .all<{ id: string; answer: string; run_id: number | null }>();
    expect(each.results.map((r) => `${r.id}:${r.answer}`)).toEqual([
      "1:website",
      "2:none",
      "3:not_found",
      "4:not_searched",
      "5:not_found",
      "6:dissolved",
      "7:website",
      "8:dissolved",
    ]);
    // The latest of two runs is the one a download links to.
    expect(each.results.find((r) => r.id === "3")?.run_id).toBe(3);
  });
});
