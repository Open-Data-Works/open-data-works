// The nightly job skips a pack whose stored rows did not change, so a changed export rule (a query,
// a gate, a computed column) reaches the public files only when a rule version changes with it.
// This test exports a small fixed database, hashes the queries and the rows, and compares them with
// the hash recorded for the pack's current versions in export-rules.lock.json.
//
// The meetings and links packs are built every night, so they have no number and no hash here.
//
// It sees a rule only through the queries it runs and the cases in export-seed.ts: when a rule gains a
// case, add a row that shows it.
import { describe, expect, it } from "vitest";
import { AGENDA_CHECKS } from "../agenda-crosscheck.js";
import {
  NIGHTLY_FINGERPRINT_SOURCES,
  NIGHTLY_EXPORT_RULES,
  NIGHTLY_PACKS,
  type NightlyPackId,
} from "../nightly-fingerprint.js";
import { V1_TABLES } from "../release-v1.js";
import { WEBSITE_CHECKS } from "../website-check.js";
import { sha256Hex } from "../sources.js";
import { ACTIONS, OUTCOMES, exported, seeded } from "./export-seed.js";
import lock from "./export-rules.lock.json";

/** The packs with a rule number: the others are built every night. */
const COUNTED = Object.keys(NIGHTLY_EXPORT_RULES) as (keyof typeof NIGHTLY_EXPORT_RULES)[];

const RULE_SQL = /^SELECT 0 AS n, '([^']+)' AS latest$/;

/** The rule versions in a pack's change check, as "key=version key=version". */
function ruleVersions(pack: NightlyPackId): string {
  return NIGHTLY_FINGERPRINT_SOURCES[pack]
    .flatMap((s) => {
      const version = RULE_SQL.exec(s.sql)?.[1];
      return version ? [`${s.key}=${version}`] : [];
    })
    .sort()
    .join(" ");
}

const hash = async (v: unknown) =>
  (await sha256Hex(new Uint8Array(new TextEncoder().encode(JSON.stringify(v))).buffer)).slice(
    0,
    16,
  );

const HOW = (pack: string, tables: string[], now: unknown) =>
  `The public "${pack}" files would change (${tables.join(", ")}), but its rule versions have not, ` +
  "so the nightly job would keep the old files. Bump the version of the rule you changed " +
  "(FINANCE_BLANK_VERSION, MEETING_PLATFORM_RULE_VERSION; for anything else " +
  `NIGHTLY_EXPORT_RULES.${pack}), then put this in export-rules.lock.json. Do not update the lock ` +
  `alone, unless you only added a case to this test.\n${JSON.stringify({ [pack]: now }, null, 2)}`;

describe("a changed export rule changes its pack's rule version", () => {
  it("seeds both sides of the gates, so a gate change shows", async () => {
    const db = await seeded();
    const count = async (t: string) => (await exported(db, t)).rows.length;
    const governments = (await exported(db, "governments")).rows as Record<string, unknown>[];
    expect(governments).toHaveLength(9);
    expect(new Set(governments.map((r) => r["website_check"]).filter((c) => c !== null))).toEqual(
      new Set(WEBSITE_CHECKS),
    );
    expect(await count("meetings")).toBe(9);
    expect(await count("meeting_pages")).toBe(2); // one read, one not opened
    expect(await count("agenda_items")).toBe(OUTCOMES.length * ACTIONS.length + 22);
    expect(await count("agenda_item_votes")).toBe(2 * (OUTCOMES.length * ACTIONS.length + 22));
    const items = (await exported(db, "agenda_items")).rows as Record<string, unknown>[];
    expect(new Set(items.map((r) => r["agenda_check"]))).toEqual(
      new Set(Object.keys(AGENDA_CHECKS)),
    );
    expect(await count("meeting_documents")).toBe(9);
    expect(await count("agenda_item_attachments")).toBe(OUTCOMES.length * ACTIONS.length + 22);
    expect(await count("census_finance")).toBe(2);
    expect(await count("officials")).toBe(3);
    expect(await count("official_terms")).toBe(4);
    for (const [t, n] of [
      ["census_employment", 3],
      ["census_building_permits", 3],
      ["epa_water_systems", 2],
      ["opioid_payments", 3],
    ] as const)
      expect(await count(t), t).toBe(n);
  });

  it("every published table is in a pack", () => {
    const packed = NIGHTLY_PACKS.flatMap((p) => [...p.tables]).sort();
    expect(packed).toEqual(["governments", ...V1_TABLES.map((t) => t.name)].sort());
  });

  it("every pack without a number is built every night", () => {
    for (const { id } of NIGHTLY_PACKS)
      expect(
        NIGHTLY_FINGERPRINT_SOURCES[id].some((s) => s.key === "every_night"),
        id,
      ).toBe(!(COUNTED as string[]).includes(id));
    expect(Object.keys(lock).sort()).toEqual([...COUNTED].sort());
  });

  it.each(COUNTED)("%s", async (pack) => {
    const db = await seeded();
    const tables: Record<string, string> = {};
    for (const t of NIGHTLY_PACKS.find((p) => p.id === pack)!.tables)
      tables[t] = await hash(await exported(db, t));
    const now = { rules: ruleVersions(pack), tables };
    const recorded: { rules: string; tables: Record<string, string> } = lock[pack];
    const changed = Object.keys(tables).filter((t) => tables[t] !== recorded.tables[t]);
    if (now.rules === recorded.rules) {
      expect(changed, HOW(pack, changed, now)).toEqual([]);
    }
    const entry = JSON.stringify({ [pack]: now }, null, 2);
    expect(now, `Record the new version in export-rules.lock.json:\n${entry}`).toEqual(recorded);
  });
});
