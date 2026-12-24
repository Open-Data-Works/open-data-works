import { beforeEach, describe, expect, it } from "vitest";
import { NIGHTLY_FILE_NAMES } from "../nightly-fingerprint.js";
import { MAX_REMOVED_BUILDS, removeNightlyBuilds } from "../nightly-remove.js";

const LIVE = "2026-12-24";
const OLD = ["2026-12-21", "2026-12-22", "2026-12-23"];
let objects: Map<string, string>;
let writes: string[];

/** The listing answers two objects a page, as R2 does with a thousand. */
const bucket = {
  get: (key: string) =>
    Promise.resolve(
      objects.has(key) ? { json: () => Promise.resolve(JSON.parse(objects.get(key)!)) } : null,
    ),
  head: (key: string) => Promise.resolve(objects.has(key) ? { key } : null),
  put: (key: string, body: string) => {
    writes.push(`put ${key}`);
    objects.set(key, body);
    return Promise.resolve({ key });
  },
  delete: (keys: string[]) => {
    writes.push(...keys.map((k) => `delete ${k}`));
    for (const k of keys) objects.delete(k);
    return Promise.resolve();
  },
  list: ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
    const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const at = Number(cursor ?? 0);
    const page = all.slice(at, at + 2).map((key) => ({ key, size: objects.get(key)!.length }));
    const truncated = at + 2 < all.length;
    return Promise.resolve({
      objects: page,
      truncated,
      ...(truncated ? { cursor: String(at + 2) } : {}),
    });
  },
} as unknown as R2Bucket;
const dates = () => (JSON.parse(objects.get("index.json")!) as { dates: string[] }).dates;

beforeEach(() => {
  writes = [];
  objects = new Map([
    ["latest.json", JSON.stringify({ date: LIVE })],
    ["index.json", JSON.stringify({ dates: [LIVE, ...[...OLD].reverse()] })],
    ["state.json", "{}"],
    ["zenodo.json", "{}"],
  ]);
  for (const d of [LIVE, ...OLD]) for (const n of NIGHTLY_FILE_NAMES) objects.set(`${d}/${n}`, "x");
});

describe("removing older builds", () => {
  it("only lists, with sizes, unless apply is true", async () => {
    const before = [...objects];
    const out = await removeNightlyBuilds(bucket, { dates: OLD.slice(0, 2) });
    expect(out).toMatchObject({ applied: false, latest: LIVE, dates_left: [LIVE, "2026-12-23"] });
    expect(out.builds.map((b) => b.files.length)).toEqual([
      NIGHTLY_FILE_NAMES.length,
      NIGHTLY_FILE_NAMES.length,
    ]);
    expect(out.builds[0]!.files[0]!.bytes).toBe(1);
    expect(out.bytes).toBe(2 * NIGHTLY_FILE_NAMES.length);
    expect([...objects]).toEqual(before);
    expect(writes).toEqual([]);
  });

  it("removes exactly the published files of the dates named, and their place in the list", async () => {
    objects.set("2026-12-21/notes.txt", "a person's file");
    objects.set("2026-12-210/odw-directory-csv.zip", "another folder");
    const kept = [...objects.keys()].filter((k) => !/^2026-12-2[12]\/(odw-|manifest)/.test(k));
    const out = await removeNightlyBuilds(bucket, { dates: OLD.slice(0, 2), apply: true });
    expect(out.applied).toBe(true);
    expect(out.builds[0]!.other).toEqual(["2026-12-21/notes.txt"]);
    expect([...objects.keys()].sort()).toEqual(kept.sort());
    expect(dates()).toEqual([LIVE, "2026-12-23"]);
    // The list first, then the manifests, then the zips.
    expect(writes.slice(0, 3)).toEqual([
      "put index.json",
      "delete 2026-12-21/manifest.json",
      "delete 2026-12-22/manifest.json",
    ]);
  });

  it("can be sent again after it stopped halfway", async () => {
    const dies = {
      ...bucket,
      delete: () => Promise.reject(new Error("R2 went away")),
    } as unknown as R2Bucket;
    await expect(removeNightlyBuilds(dies, { dates: OLD, apply: true })).rejects.toThrow("R2");
    expect(dates()).toEqual([LIVE]);
    await removeNightlyBuilds(bucket, { dates: OLD, apply: true });
    expect([...objects.keys()].filter((k) => OLD.some((d) => k.startsWith(d)))).toEqual([]);
    const again = await removeNightlyBuilds(bucket, { dates: OLD, apply: true });
    expect(again.builds.every((b) => b.files.length === 0)).toBe(true);
  });

  const refused: [string, unknown, string][] = [
    ["no dates", {}, "1 to"],
    ["an empty list", { dates: [] }, "1 to"],
    ["too many", { dates: Array(MAX_REMOVED_BUILDS + 1).fill("2026-12-21") }, "1 to"],
    ["latest", { dates: ["latest"] }, "calendar date"],
    ["a path", { dates: ["2026-12-21/../2026-12-24"] }, "calendar date"],
    ["no real date", { dates: ["2026-02-30"] }, "calendar date"],
    ["one twice", { dates: ["2026-12-21", "2026-12-21"] }, "twice"],
    ["the published build", { dates: ["2026-12-21", LIVE] }, "not older"],
    ["a newer build", { dates: ["2026-12-25"] }, "not older"],
    ["apply as text", { dates: OLD, apply: "false" }, "true or false"],
  ];
  it.each(refused)("refuses %s and changes nothing", async (_name, input, why) => {
    const request = { apply: true, ...(input as object) };
    await expect(removeNightlyBuilds(bucket, request)).rejects.toThrow(why);
    expect(writes).toEqual([]);
  });

  it.each([
    ["latest.json is missing", () => objects.delete("latest.json"), "names no build"],
    ["index.json is missing", () => objects.delete("index.json"), "no list of dates"],
    ["a run is under way", () => objects.set("work/state.json", "{}"), "under way"],
  ])("refuses while %s", async (_name, change, why) => {
    change();
    await expect(removeNightlyBuilds(bucket, { dates: OLD, apply: true })).rejects.toThrow(why);
    expect(writes).toEqual([]);
  });
});
