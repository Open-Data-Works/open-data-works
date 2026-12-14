// What the directory pre-pass (directory-dossier.ts) reads from the research queue, against real
// SQL: each government's recorded absences, and the replay mode (researchSubjects) that returns the
// same shape for named governments whatever their queue state.
import { describe, expect, it } from "vitest";
import {
  MAX_REPLAY_IDS,
  recordResearch,
  researchQueue,
  researchSubjects,
  type ResearchInput,
} from "../website-research.js";
import { absenceStatement } from "../website-absence.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const T0 = new Date("2026-11-01T00:00:00.000Z");
const T1 = new Date("2026-12-01T00:00:00.000Z");
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;

async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "TOWNSHIP OF ONE", population: 300 },
    { id: "2", name: "TOWNSHIP OF TWO", population: 200 },
    { id: "3", name: "TOWNSHIP OF THREE", population: 100, status: "found" },
  ]);
  await absenceStatement(
    db,
    {
      governmentId: "1",
      source: "directory",
      publisher: "directory_in_townships",
      sourceRef: "snapshot:1",
      note: "listed without a website",
    },
    T0.toISOString(),
  ).all();
  return { db, sqlite };
}

describe("researchQueue absences", () => {
  it("lists each queued government's absences, and an empty list when it has none", async () => {
    const { db } = await setup();
    const items = await researchQueue(db, { limit: 10, now: T1 });
    expect(items.map((g) => g.id)).toEqual(["1", "2"]);
    expect(items[0]!.absences).toEqual([
      { publisher: "directory_in_townships", note: "listed without a website" },
    ]);
    expect(items[1]!.absences).toEqual([]);
    expect(items[1]!.candidates).toEqual([]);
  });
});

describe("researchSubjects (replay)", () => {
  it("returns named governments in the queue's shape even after research took them out of it", async () => {
    const { db } = await setup();
    const none: ResearchInput = {
      session: "https://claude.ai/code/session_redacted08",
      source: "ai",
      items: [],
      none: [{ governmentId: "1", note: "searched: no site" }],
    };
    await recordResearch(db, bucket, none, "{}", T0);
    expect((await researchQueue(db, { limit: 10, now: T1 })).map((g) => g.id)).toEqual(["2"]);

    const got = await researchSubjects(db, ["3", "1", "1", "999"]);
    // Asked order, duplicates once, unknown ids left out; a government with a website too.
    expect(got.map((g) => g.id)).toEqual(["3", "1"]);
    expect(got[1]!.absences.map((a) => a.publisher).sort()).toEqual(
      ["directory_in_townships", "research"].sort(),
    );
  });

  it("with `before`, hides candidates and absences recorded since, so a replay never sees its answers", async () => {
    const { db } = await setup();
    const later: ResearchInput = {
      session: "https://claude.ai/code/session_redacted08",
      source: "ai",
      items: [
        {
          governmentId: "2",
          url: "https://two.example.gov/",
          evidence: [{ url: "https://en.wikipedia.org/wiki/Two", note: "infobox" }],
          note: null,
          unloadable: false,
        },
      ],
      none: [{ governmentId: "1", note: "searched: no site" }],
    };
    await recordResearch(db, bucket, later, "{}", T1);
    const asOf = (await researchSubjects(db, ["1", "2"], { before: T1.toISOString() })).map(
      (g) => ({
        id: g.id,
        candidates: g.candidates.length,
        absences: g.absences.map((a) => a.publisher),
      }),
    );
    expect(asOf).toEqual([
      { id: "1", candidates: 0, absences: ["directory_in_townships"] },
      { id: "2", candidates: 0, absences: [] },
    ]);
    const now = await researchSubjects(db, ["1", "2"]);
    expect(now[0]!.absences.map((a) => a.publisher).sort()).toEqual(
      ["directory_in_townships", "research"].sort(),
    );
    expect(now[1]!.candidates.map((c) => c.url)).toEqual(["https://two.example.gov/"]);
  });

  it("with `before`, shows a candidate judged since as pending, without its later verdict", async () => {
    const { db, sqlite } = await setup();
    const add = (url: string, verifiedAt: string) =>
      sqlite
        .prepare(
          `INSERT INTO website_candidates (government_id, url, source, found_at, verdict, reasons,
                                           verified_at)
           VALUES ('2', ?, 'census', ?, 'rejected', '["parked_domain"]', ?)`,
        )
        .all(url, T0.toISOString(), verifiedAt);
    add("http://judged-before.example/", T0.toISOString());
    add("http://judged-after.example/", T1.toISOString());
    const [two] = await researchSubjects(db, ["2"], { before: T1.toISOString() });
    expect([...two!.candidates].sort((a, b) => a.url.localeCompare(b.url))).toEqual([
      { url: "http://judged-after.example/", source: "census", verdict: "pending", reason: null },
      {
        url: "http://judged-before.example/",
        source: "census",
        verdict: "rejected",
        reason: "parked_domain",
      },
    ]);
  });

  it("asks for nothing on an empty list and refuses more than a request's worth", async () => {
    const { db } = await setup();
    expect(await researchSubjects(db, [])).toEqual([]);
    const many = Array.from({ length: MAX_REPLAY_IDS + 1 }, (_, i) => String(i));
    await expect(researchSubjects(db, many)).rejects.toThrow(/at most/);
  });
});
