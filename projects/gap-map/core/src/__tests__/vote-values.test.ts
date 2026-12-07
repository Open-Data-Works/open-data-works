import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENDA_VOTE_VALUES, parseLegistarVotes } from "../agenda-items.js";
import {
  CIVICCLERK_VOTE_LISTS,
  VOTE_RAW_CLASSES,
  classifyVoteRaw,
  normalizeVote,
  voteRawKey,
  voteRenormalizeSql,
} from "../vote-values.js";
import { migratedD1 } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;

/** The read-only distinct vote_raw query over civic-directory (ops query vote-raw-values). */
const SEEN = JSON.parse(
  readText(new URL("./fixtures/vote-raw-values.json", import.meta.url), "utf8"),
) as { rows: { vote_raw: string; vote: string; n: number }[] };

describe("normalizeVote", () => {
  it.each([
    ["Aye", "yes"],
    ["AYES", "yes"],
    ["Yea", "yes"],
    ["Nay", "no"],
    ["No", "no"],
    ["Abstain", "abstain"],
    ["Absent", "absent"],
    ["Excused", "absent"],
    ["Recused", "recused"],
    ["Present", "other"],
    [null, "other"],
    // tasks/odw-vote-normalizer: these read as "other" before.
    ["Voting Aye", "yes"],
    // tasks/odw-rollcalls-audit: Legistar VoteResult is 1 for "Voting Yes".
    ["Voting Yes", "yes"],
    ["NAYES", "no"],
    ["Abstain, COI", "abstain"],
    ["Yay", "yes"],
    ["Yeah", "yes"],
    ["Voting Nay", "no"],
    ["AWAY", "absent"],
    ["Out", "absent"],
    ["Temp Absent", "absent"],
    ["Unexcused", "absent"],
    // Still "other", on purpose: present but not voting, a role, or how they attended.
    ["NO VOTE", "other"],
    ["Non-Voting", "other"],
    ["Chair", "other"],
    ["LATE", "other"],
    ["By Phone", "other"],
    ["None", "other"],
    ["Out of Room", "other"],
  ] as const)("%s → %s", (raw, want) => expect(normalizeVote(raw)).toBe(want));

  it("keeps every form the old pattern accepted in the same class", () => {
    const old: [string, string][] = [
      ...["aye", "ayes", "yes", "yea", "yeas", "for", "approve", "in favor"].map(
        (v) => [v, "yes"] as [string, string],
      ),
      ...["nay", "nays", "no", "noes", "against", "oppose", "opposed"].map(
        (v) => [v, "no"] as [string, string],
      ),
      ...["abstain", "abstained", "abstention", "abstaining"].map(
        (v) => [v, "abstain"] as [string, string],
      ),
      ...["absent", "excused", "not present", "absent excused", "excused absence"].map(
        (v) => [v, "absent"] as [string, string],
      ),
      ...["recuse", "recused", "recusal", "conflict"].map(
        (v) => [v, "recused"] as [string, string],
      ),
    ];
    for (const [raw, want] of old) {
      expect(normalizeVote(raw)).toBe(want);
      expect(normalizeVote(` ${raw.toUpperCase()} `)).toBe(want);
    }
  });

  it("reads an unknown value as other, and says it is unknown", () => {
    expect(classifyVoteRaw("Mystery")).toEqual({ vote: "other", known: false });
    expect(classifyVoteRaw(null)).toEqual({ vote: "other", known: false });
    expect(classifyVoteRaw("")).toEqual({ vote: "other", known: false });
    expect(classifyVoteRaw("Voting Aye")).toEqual({ vote: "yes", known: true });
    expect(classifyVoteRaw("Present")).toEqual({ vote: "other", known: true });
  });

  it("folds only ASCII case and spaces, as the SQL twin does", () => {
    expect(voteRawKey("  Voting AYE ")).toBe("voting aye");
    expect(classifyVoteRaw("aye\t").known).toBe(false);
    expect(classifyVoteRaw("ÁYE").known).toBe(false);
    // U+212A KELVIN SIGN lowercases to "k" in JS's full Unicode folding; SQLite leaves it.
    expect(voteRawKey("K")).toBe("K");
  });

  it("is used by the Legistar parser", () => {
    const votes = parseLegistarVotes(
      JSON.stringify([
        { VotePersonName: "A", VoteValueName: "Voting Aye" },
        { VotePersonName: "B", VoteValueName: "AWAY" },
      ]),
    );
    expect(votes.map((v) => [v.vote, v.voteRaw])).toEqual([
      ["yes", "Voting Aye"],
      ["absent", "AWAY"],
    ]);
  });
});

describe("vote-value registry", () => {
  it("knows every vote_raw value in agenda_item_votes (completeness)", () => {
    const unknown = SEEN.rows.filter((r) => !classifyVoteRaw(r.vote_raw).known);
    expect(unknown).toEqual([]);
  });

  it("changes exactly the classes this task meant to change, on the seen values", () => {
    const changed = SEEN.rows
      .filter((r) => normalizeVote(r.vote_raw) !== r.vote)
      .map((r) => `${r.vote_raw}: ${r.vote} → ${normalizeVote(r.vote_raw)}`);
    expect(changed.sort()).toEqual(
      [
        "AWAY: other → absent",
        "Abstain, COI: other → abstain",
        "Out: other → absent",
        "Temp Absent: other → absent",
        "Unexcused: other → absent",
        "NAYES: other → no",
        "Voting Aye: other → yes",
        "Voting Yes: other → yes",
        "Voting Nay: other → no",
        "Yay: other → yes",
        "Yeah: other → yes",
      ].sort(),
    );
  });

  it("has lowercase ASCII keys with no outer spaces, in known classes only", () => {
    for (const [key, vote] of VOTE_RAW_CLASSES) {
      expect(key).toMatch(/^[\x20-\x7e]+$/);
      expect(voteRawKey(key)).toBe(key);
      expect(AGENDA_VOTE_VALUES).toContain(vote);
    }
    for (const vote of AGENDA_VOTE_VALUES) {
      expect([...VOTE_RAW_CLASSES.values()]).toContain(vote);
    }
  });

  it("maps every CivicClerk list name to its list's class", () => {
    for (const [list, vote] of CIVICCLERK_VOTE_LISTS) expect(normalizeVote(list)).toBe(vote);
  });
});

describe("voteRenormalizeSql", () => {
  const extra = [" Voting Aye ", "voting nay", "Mystery", "aye\t", "ÁYE", "O'Brien"];

  async function seeded() {
    const { db, sqlite } = await migratedD1();
    // Only agenda_item_votes is under test; its parents are not.
    sqlite.exec("PRAGMA foreign_keys = OFF");
    const raws: (string | null)[] = [...SEEN.rows.map((r) => r.vote_raw), ...extra, null];
    raws.forEach((raw, i) => {
      // The stored class is what the old pattern wrote: the fixture's, else "other".
      const before = SEEN.rows.find((r) => r.vote_raw === raw)?.vote ?? "other";
      sqlite
        .prepare(
          `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, person_name, vote, vote_raw,
             snapshot_id, updated_at) VALUES (1, 0, ?, ?, ?, 1, '2026-12-03')`,
        )
        .all(`p${i}`, before, raw);
    });
    return { db, sqlite, raws };
  }

  it("dry run reports before → after counts, and unknowns stay NULL", async () => {
    const { db } = await seeded();
    const sql = voteRenormalizeSql();
    const { results } = await db.prepare(sql.dryRun).all<{
      vote_before: string;
      vote_after: string | null;
      n: number;
    }>();
    const moved = results.filter((r) => r.vote_after !== null && r.vote_after !== r.vote_before);
    expect(moved).toEqual([
      { vote_before: "other", vote_after: "absent", n: 4 },
      { vote_before: "other", vote_after: "abstain", n: 1 },
      { vote_before: "other", vote_after: "no", n: 3 },
      { vote_before: "other", vote_after: "yes", n: 5 },
    ]);
    const unknown = results.filter((r) => r.vote_after === null);
    expect(unknown).toEqual([{ vote_before: "other", vote_after: null, n: 4 }]);
  });

  it("apply sets each known row to the JS class, leaves unknown and NULL rows, and is idempotent", async () => {
    const { db, sqlite, raws } = await seeded();
    const sql = voteRenormalizeSql();
    const first = await db.prepare(sql.apply).run();
    expect(first.meta.changes).toBe(13);
    const rows = sqlite
      .prepare("SELECT person_name, vote, vote_raw FROM agenda_item_votes ORDER BY id")
      .all() as { vote: string; vote_raw: string | null }[];
    expect(rows).toHaveLength(raws.length);
    for (const r of rows) {
      const c = classifyVoteRaw(r.vote_raw);
      if (c.known) expect(r.vote, String(r.vote_raw)).toBe(c.vote);
      else expect(r.vote, String(r.vote_raw)).toBe("other");
    }
    const second = await db.prepare(sql.apply).run();
    expect(second.meta.changes).toBe(0);

    const { results } = await db.prepare(sql.unknown).all<{ vote_raw: string }>();
    expect(results.map((r) => r.vote_raw).sort()).toEqual(
      ["Mystery", "aye\t", "ÁYE", "O'Brien"].sort(),
    );
  });
});
