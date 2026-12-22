import { describe, it, expect } from "vitest";
import {
  CONFIRM_FACTS_SQL,
  PRECHECK_AUDIT_MIN,
  PRECHECK_SOURCE,
  PRECHECK_VERSION,
  auditSample,
  buildPrecheckRecord,
  classifyConfirm,
  classifyFresh,
  classifyStored,
  confirmQueue,
  ineligibleForScriptedNone,
  loadConfirmFacts,
  parsePrecheckRecord,
  precheckNote,
  shapePrecheckRun,
  storedClaimMismatches,
  auditRefusal,
  RED_FLAG_WORDS,
  type ConfirmFacts,
  type FreshSteps,
} from "../confirm-precheck.js";
import { parseResearch, recordResearch } from "../website-research.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const SESSION = "https://claude.ai/code/session_redacted01";

const step = (over: Partial<FreshSteps["steps"]["registries"]> = {}) => ({
  checked: 3,
  answered: 1,
  naming: [],
  walls: [],
  gaps: [],
  ...over,
});
const fresh = (over: Partial<FreshSteps> = {}): FreshSteps => ({
  checkedAt: "2026-12-15T10:00:00.000Z",
  settlement: "model",
  steps: {
    registries: step(),
    parent_pages: step(),
    address_probes: step(),
    hosting_platforms: step(),
  },
  ...over,
});
const facts = (over: Partial<ConfirmFacts> = {}): ConfirmFacts => ({
  governmentId: "1",
  active: true,
  status: "none_found",
  absencePublishers: ["directory_nd_county_pages"],
  candidates: {},
  hasResearchAbsence: false,
  wasWithdrawn: false,
  notFound: {
    ranAt: "2026-12-10T10:00:00.000Z",
    version: "standard-search-v2",
    queries: 4,
    note: "Four searches found only aggregators; the county's township page is a shared officer list.",
  },
  ...over,
});

describe("classifyStored", () => {
  it("passes a government every stored check agrees on", () => {
    expect(classifyStored(facts(), NOW)).toEqual({ outcome: "clearly_none", reasons: [] });
  });

  it.each<[string, Partial<ConfirmFacts>, string]>([
    ["no independent voice", { absencePublishers: [] }, "independently"],
    ["a hint-only voice", { absencePublishers: ["directory_pa_oor"] }, "independently"],
    ["a candidate still pending", { candidates: { pending: 1 } }, "pending"],
    ["a candidate inconclusive", { candidates: { inconclusive: 2 } }, "inconclusive"],
    ["an unreachable candidate (it may have moved)", { candidates: { unreachable: 1 } }, "moved"],
    ["already has a website", { status: "found" }, "already has a website"],
    ["already confirmed", { status: "confirmed_none" }, "already confirmed"],
    ["a research none on record", { hasResearchAbsence: true }, "already on record"],
    ["a withdrawn or reopened earlier finding", { wasWithdrawn: true }, "withdrawn or reopened"],
    ["inactive", { active: false }, "not active"],
    ["no not_found", { notFound: null }, "has not run"],
  ])("sends %s to a model", (_name, over, why) => {
    const v = classifyStored(facts(over), NOW);
    expect(v.outcome).toBe("needs_model");
    expect(v.reasons.join(" | ")).toContain(why);
  });

  it("lets rejected candidates stand: a page that answered and was not its site", () => {
    expect(classifyStored(facts({ candidates: { rejected: 3 } }), NOW).outcome).toBe(
      "clearly_none",
    );
  });

  it("refuses a not found from before v2, with fewer than four queries, or a year old", () => {
    const nf = facts().notFound!;
    expect(
      classifyStored(facts({ notFound: { ...nf, version: "standard-search-v1" } }), NOW).outcome,
    ).toBe("needs_model");
    expect(classifyStored(facts({ notFound: { ...nf, version: "" } }), NOW).outcome).toBe(
      "needs_model",
    );
    expect(classifyStored(facts({ notFound: { ...nf, queries: 2 } }), NOW).outcome).toBe(
      "needs_model",
    );
    expect(
      classifyStored(facts({ notFound: { ...nf, ranAt: "2025-12-01T00:00:00.000Z" } }), NOW)
        .outcome,
    ).toBe("needs_model");
    expect(
      classifyStored(facts({ notFound: { ...nf, version: "standard-search-v3" } }), NOW).outcome,
    ).toBe("clearly_none");
    expect(
      classifyStored(facts({ notFound: { ...nf, version: "standard-search-v10" } }), NOW).outcome,
    ).toBe("clearly_none");
  });

  it("sends a note with a red flag to a model, one reason per flag", () => {
    const notes: Record<string, string> = {
      "lapsed address": "LAPSED: the listed .org now serves a blog",
      "wall or blocked page": "the county host answers 403 to our fetcher",
      "parked or expired domain": "the listed domain is parked",
      "possibly hacked site": "a hacked site with pills",
      "may no longer exist": "may have dissolved into the city",
      "near miss": "a near miss on the county page",
      "site that does not answer": "the site timed out twice",
      "two-query tier": "two-query tier",
      "department or chamber site": "a chamber of commerce page lists it",
    };
    // Every flag the module knows has a sample here: add a flag, add its sample.
    expect(Object.keys(notes).sort()).toEqual(RED_FLAG_WORDS.map((r) => r.flag).sort());
    // Words the standard search records for walls (walls, robots, blocked) all trip the flag.
    for (const note of [
      "two walls met",
      "blocked by robots.txt",
      "a challenge page",
      "the host walled us",
    ]) {
      const v = classifyStored(facts({ notFound: { ...facts().notFound!, note } }), NOW);
      expect(v.reasons, note).toContain("not_found note: wall or blocked page");
    }
    for (const [flag, note] of Object.entries(notes)) {
      const v = classifyStored(facts({ notFound: { ...facts().notFound!, note } }), NOW);
      expect(v.reasons, flag).toContain(`not_found note: ${flag}`);
    }
  });

  it("does not trip on words that merely contain a flag", () => {
    const note =
      "Wallace Township and Walla Walla were other places; hackberry and 4030 are not fences.";
    expect(classifyStored(facts({ notFound: { ...facts().notFound!, note } }), NOW).outcome).toBe(
      "clearly_none",
    );
  });
});

describe("classifyFresh", () => {
  it("passes a re-check where nothing was named, walled, lapsed or missed", () => {
    expect(classifyFresh(fresh(), NOW)).toEqual({ outcome: "clearly_none", reasons: [] });
  });

  it.each<[string, FreshSteps | null, string]>([
    ["no re-check", null, "no fresh"],
    ["a stale re-check", fresh({ checkedAt: "2026-12-01T00:00:00.000Z" }), "72 hours"],
    ["a website lead", fresh({ settlement: "website" }), "settled it as website"],
    ["a wall skip", fresh({ settlement: "skip" }), "settled it as skip"],
    [
      "a page naming it",
      fresh({ steps: { ...fresh().steps, parent_pages: step({ naming: ["https://x/"] }) } }),
      "names the government",
    ],
    [
      "a wall",
      fresh({ steps: { ...fresh().steps, registries: step({ walls: ["https://x/"] }) } }),
      "wall",
    ],
    [
      "a gap",
      fresh({
        steps: { ...fresh().steps, address_probes: step({ gaps: ["address probe: not run"] }) },
      }),
      "a gap",
    ],
    [
      "a lapsed listing",
      fresh({
        steps: { ...fresh().steps, registries: step({ lapsed: ["https://x/ (parked_domain)"] }) },
      }),
      "lapsed",
    ],
    [
      "a step that checked nothing",
      fresh({ steps: { ...fresh().steps, hosting_platforms: step({ checked: 0 }) } }),
      "nothing was checked",
    ],
  ])("sends %s to a model", (_name, f, why) => {
    const v = classifyFresh(f, NOW);
    expect(v.outcome).toBe("needs_model");
    expect(v.reasons.join(" | ")).toContain(why);
  });
});

describe("guessed platform addresses that do not exist (v2)", () => {
  const absent = ["https://exampletownship.wordpress.com/"];
  const withPlatforms = (over: Partial<FreshSteps["steps"]["registries"]>) =>
    fresh({ steps: { ...fresh().steps, hosting_platforms: step(over) } });

  it("are no reason for a model, but never hide a wall or gap beside them", () => {
    expect(classifyFresh(withPlatforms({ absent }), NOW).outcome).toBe("clearly_none");
    const walled = classifyFresh(withPlatforms({ absent, walls: ["https://x/"] }), NOW);
    expect(walled.reasons).toEqual(["hosting_platforms: a wall was met"]);
    expect(classifyFresh(withPlatforms({ absent, gaps: ["sign-in"] }), NOW).outcome).toBe(
      "needs_model",
    );
  });

  it("stay on the record, and a malformed list is refused", () => {
    const r = buildPrecheckRecord(facts(), withPlatforms({ absent }));
    expect(parsePrecheckRecord(JSON.parse(JSON.stringify(r)))).toEqual(r);
    const bad = withPlatforms({ absent: [3] as unknown as string[] });
    expect(parsePrecheckRecord({ ...r, fresh: bad })).toBeNull();
  });
});

describe("auditSample", () => {
  const ids = Array.from({ length: 200 }, (_, i) => String(i + 1));
  it("draws 10% (at least 10), the same for the same seed, each id once", () => {
    const a = auditSample(ids, 20261215);
    expect(a).toHaveLength(20);
    expect(auditSample(ids, 20261215)).toEqual(a);
    expect(new Set(a).size).toBe(a.length);
    expect(auditSample(ids, 7)).not.toEqual(a);
    expect(auditSample(ids.slice(0, 40), 1)).toHaveLength(PRECHECK_AUDIT_MIN);
    expect(auditSample(ids.slice(0, 4), 1)).toHaveLength(4);
    expect(auditSample([], 1)).toEqual([]);
  });
});

describe("the precheck record", () => {
  const f = facts({ candidates: { rejected: 1 } });
  const record = () => buildPrecheckRecord(f, fresh());

  it("round-trips through parsePrecheckRecord and writes a note that says no model ran", () => {
    const r = record();
    expect(parsePrecheckRecord(JSON.parse(JSON.stringify(r)))).toEqual(r);
    const note = precheckNote(r);
    expect(note).toContain(PRECHECK_VERSION);
    expect(note).toContain("scripted (no model)");
    expect(note).toContain("directory_nd_county_pages");
    expect(note.length).toBeLessThanOrEqual(500);
  });

  /** The record as untrusted JSON: fields can be broken. */
  const clone = () =>
    JSON.parse(JSON.stringify(record())) as {
      fresh: { checkedAt: unknown; steps: Record<string, { walls: unknown }> };
    };

  it("refuses anything that is not the record", () => {
    expect(parsePrecheckRecord(null)).toBeNull();
    expect(parsePrecheckRecord({ ...record(), version: "other" })).toBeNull();
    const r = clone();
    delete r.fresh.steps["registries"];
    expect(parsePrecheckRecord(r)).toBeNull();
    const r2 = clone();
    r2.fresh.steps["registries"]!.walls = [3];
    expect(parsePrecheckRecord(r2)).toBeNull();
    const r3 = clone();
    r3.fresh.checkedAt = "yesterday";
    expect(parsePrecheckRecord(r3)).toBeNull();
  });
});

describe("parseResearch with source script_precheck", () => {
  const none = (extra: Record<string, unknown> = {}) => ({
    government_id: "1",
    precheck: buildPrecheckRecord(facts(), fresh()),
    ...extra,
  });
  const body = (over: Record<string, unknown> = {}) => ({
    session: SESSION,
    source: PRECHECK_SOURCE,
    audit: { sample: ["9"], sites_found: 0 },
    none: [none()],
    ...over,
  });

  it("takes only nones with a record, and writes the note from the record", () => {
    const p = parseResearch(body(), NOW);
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.value.none[0]!.note).toContain("scripted (no model)");
  });

  it("ignores a note in the file: the record is what is stored", () => {
    const p = parseResearch(body({ none: [none({ note: "a model confirmed this" })] }), NOW);
    expect(p.ok && p.value.none[0]!.note).not.toContain("a model confirmed this");
  });

  it("refuses a file without a passing blind-check result: the pending file is not proposable", () => {
    expect(parseResearch(body({ audit: undefined }), NOW).ok).toBe(false);
    expect(parseResearch(body({ audit: { sample: [], sites_found: 0 } }), NOW).ok).toBe(false);
    expect(parseResearch(body({ audit: { sample: ["9"], sites_found: 2 } }), NOW).ok).toBe(false);
    expect(parseResearch(body({ audit: { sample: ["9"], sites_found: 1 } }), NOW).ok).toBe(true);
  });

  it("refuses a none without a record, items, not_found, and a record in a model's file", () => {
    expect(parseResearch(body({ none: [{ government_id: "1", note: "x" }] }), NOW).ok).toBe(false);
    expect(
      parseResearch(body({ items: [{ government_id: "1", url: "https://a.gov/" }] }), NOW).ok,
    ).toBe(false);
    expect(parseResearch(body({ not_found: [{ government_id: "2" }] }), NOW).ok).toBe(false);
    const model = parseResearch({ session: SESSION, none: [none()] }, NOW);
    expect(model.ok).toBe(false);
  });
});

describe("against D1", () => {
  const AT = "2026-12-10T10:00:00.000Z";
  async function setup() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWNSHIP OF ONE", status: "none_found", population: 90 },
      { id: "2", name: "TOWNSHIP OF TWO", status: "none_found", population: 50 },
      { id: "3", name: "TOWNSHIP OF THREE", status: "none_found", population: 70 },
      { id: "4", name: "TOWNSHIP OF FOUR", status: "found", population: 80 },
    ]);
    const absence = (id: string, publisher: string) =>
      sqlite
        .prepare(
          `INSERT INTO website_absences (government_id, source, publisher, source_ref, found_at)
           VALUES (?, 'directory', ?, 'snapshot:1', ?)`,
        )
        .all(id, publisher, AT);
    const notFound = (id: string, note = "Four searches found only aggregators.") =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
           VALUES ('website_research', ?, 'not_found', 'ai', ?, ?, ?)`,
        )
        .all(
          id,
          note,
          JSON.stringify({
            snapshot_id: 1,
            searched_at: AT,
            version: "standard-search-v2",
            queries: 4,
          }),
          AT,
        );
    for (const id of ["1", "2", "3"]) {
      absence(id, "directory_nd_county_pages");
      notFound(id);
    }
    return { db, sqlite, absence, notFound };
  }

  it("reads one government's facts through CONFIRM_FACTS_SQL", async () => {
    const { db, sqlite, notFound } = await setup();
    sqlite
      .prepare(
        `INSERT INTO website_candidates (government_id, url, source, found_at, verdict)
         VALUES ('1', 'https://one.example/', 'census', ?, 'rejected'),
                ('1', 'https://one.org/', 'census', ?, 'rejected')`,
      )
      .all(AT, AT);
    notFound("1", "second, newer search");
    const [f] = await loadConfirmFacts(db, ["1"]);
    expect(f).toMatchObject({
      governmentId: "1",
      active: true,
      status: "none_found",
      absencePublishers: ["directory_nd_county_pages"],
      candidates: { rejected: 2 },
      hasResearchAbsence: false,
      wasWithdrawn: false,
      notFound: { version: "standard-search-v2", queries: 4, note: "second, newer search" },
    });
    expect(CONFIRM_FACTS_SQL).toContain("json_each(?1)");
  });

  it("queues none_found governments with a not_found and no research none, most populous first", async () => {
    const { db, sqlite } = await setup();
    sqlite
      .prepare(
        `INSERT INTO website_absences (government_id, source, publisher, source_ref, found_at)
         VALUES ('3', 'ai', 'research', 'snapshot:1', ?)`,
      )
      .all(AT);
    const q = await confirmQueue(db, { limit: 10, offset: 0 }, NOW);
    expect(q.map((i) => i.id)).toEqual(["1", "2"]);
    expect(q.every((i) => i.stored.outcome === "clearly_none")).toBe(true);
    expect((await confirmQueue(db, { limit: 1, offset: 1 }, NOW)).map((i) => i.id)).toEqual(["2"]);
  });

  it("treats a reopened not_found or a withdrawn research none as doubted: a model looks again", async () => {
    const { db, sqlite } = await setup();
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
         VALUES ('website_absence_withdraw', '1', 'withdrawn', 'x', 'reopened', '{}', ?)`,
      )
      .all("2026-12-12T00:00:00.000Z");
    sqlite
      .prepare(
        `INSERT INTO website_absences (government_id, source, publisher, source_ref, found_at)
         VALUES ('2', 'ai', 'withdrawn_research:9', 'snapshot:1', ?)`,
      )
      .all(AT);
    const [one, two, three] = await loadConfirmFacts(db, ["1", "2", "3"]);
    expect([one!.wasWithdrawn, two!.wasWithdrawn, three!.wasWithdrawn]).toEqual([
      true,
      true,
      false,
    ]);
    const q = await confirmQueue(db, { limit: 10, offset: 0 }, NOW);
    expect(q.map((i) => [i.id, i.stored.outcome])).toEqual([
      ["1", "needs_model"],
      ["3", "clearly_none"],
      ["2", "needs_model"],
    ]);
  });

  it("names the governments the api must refuse", async () => {
    const { db, sqlite } = await setup();
    sqlite
      .prepare(
        `INSERT INTO website_candidates (government_id, url, source, found_at, verdict)
         VALUES ('2', 'https://two.example/', 'census', ?, 'pending')`,
      )
      .all(AT);
    const rec = (id: string, f = fresh()) => ({
      governmentId: id,
      precheck: buildPrecheckRecord(facts({ governmentId: id }), f),
    });
    const bad = await ineligibleForScriptedNone(
      db,
      [rec("1"), rec("2"), rec("3", fresh({ settlement: "skip" })), rec("999")],
      NOW,
    );
    expect(bad.map((b) => b.governmentId)).toEqual(["2", "3", "999"]);
    expect(bad[0]!.reasons.join()).toContain("pending");
    expect(bad[1]!.reasons.join()).toContain("settled it as skip");
    expect(bad[2]!.reasons).toEqual(["unknown government"]);
    // A record that claims evidence D1 does not hold is refused, though every check passes.
    const lying = rec("3");
    lying.precheck.stored.voices = ["directory_xx_official"];
    expect((await ineligibleForScriptedNone(db, [lying], NOW))[0]!.reasons).toEqual([
      "record names a voice D1 does not hold",
    ]);
  });

  it("records a scripted none as a research absence: confirmed_none, nothing written to government_websites by hand", async () => {
    const { db, sqlite } = await setup();
    const input = parseResearch(
      {
        session: SESSION,
        source: PRECHECK_SOURCE,
        audit: { sample: ["9"], sites_found: 0 },
        none: [{ government_id: "1", precheck: buildPrecheckRecord(facts(), fresh()) }],
      },
      NOW,
    );
    if (!input.ok) throw new Error(input.error);
    const raw = JSON.stringify(input.value);
    const bucket = { put: () => Promise.resolve({}) } as unknown as R2Bucket;
    const r = await recordResearch(db, bucket, input.value, raw, NOW);
    expect(r.counts.none_found).toBe(1);
    const a = sqlite
      .prepare(`SELECT source, publisher, note FROM website_absences WHERE publisher = 'research'`)
      .get();
    expect(a).toMatchObject({ source: PRECHECK_SOURCE, publisher: "research" });
    expect(String(a?.note)).toContain("scripted (no model)");
    expect(
      sqlite
        .prepare(`SELECT status, website_url FROM government_websites WHERE government_id = '1'`)
        .get(),
    ).toMatchObject({
      status: "confirmed_none",
      website_url: null,
    });
    // Government 2 was not in the file and stays none_found.
    expect(
      sqlite.prepare(`SELECT status FROM government_websites WHERE government_id = '2'`).get()
        ?.status,
    ).toBe("none_found");
  });

  it("classifyConfirm needs both stages: a clean fresh run does not rescue a stored failure", async () => {
    const f = facts({ candidates: { pending: 1 } });
    expect(classifyConfirm(f, fresh(), NOW).outcome).toBe("needs_model");
    expect(classifyConfirm(facts(), null, NOW).outcome).toBe("needs_model");
    expect(classifyConfirm(facts(), fresh(), NOW).outcome).toBe("clearly_none");
  });
});

describe("shapePrecheckRun", () => {
  const item = (id: string, over: Partial<ConfirmFacts> = {}) => {
    const f = facts({ governmentId: id, ...over });
    return { id, facts: f, stored: classifyStored(f, NOW) };
  };
  const row = (id: string, over: Partial<FreshSteps["steps"]["registries"]> = {}) => ({
    government_id: id,
    settlement: { action: "model" as const },
    steps: { ...fresh().steps, registries: step(over) },
  });

  const file = (rows: ReturnType<typeof row>[], createdAt = NOW.toISOString()) => ({
    createdAt,
    governments: rows,
  });

  it("splits the queue: stored failures and fresh failures to a model, the rest recorded", () => {
    const queue = [
      item("1"),
      item("2", { candidates: { pending: 1 } }), // stored failure: never re-fetched
      item("3"), // fresh: a page names it
      item("4"), // fresh: no row came back (the script could not run it)
    ];
    const run = shapePrecheckRun(
      queue,
      file([row("1"), row("3", { naming: ["https://x/"] })]),
      NOW,
      1,
    );
    expect(run.counts).toEqual({
      queue: 4,
      clearly_none: 1,
      needs_model: 3,
      audit: 1,
      recorded: 0,
    });
    expect(run.needsModel.map((n) => n.government_id)).toEqual(["2", "3", "4"]);
    expect(run.needsModel[0]!.reasons.join()).toContain("pending");
    expect(run.needsModel[1]!.reasons.join()).toContain("names the government");
    expect(run.needsModel[2]!.reasons.join()).toContain("no fresh");
  });

  it("holds a seeded share of the clearly-none out of the file for the blind check", () => {
    const ids = Array.from({ length: 60 }, (_, i) => String(i + 1));
    const run = shapePrecheckRun(
      ids.map((i) => item(i)),
      file(ids.map((i) => row(i))),
      NOW,
      20261215,
    );
    expect(run.counts).toMatchObject({ clearly_none: 60, needs_model: 0, audit: 10, recorded: 50 });
    const recorded = run.noneFile!.none.map((n) => n.government_id);
    expect(recorded.filter((id) => run.audit.includes(id))).toEqual([]);
    expect(new Set([...recorded, ...run.audit]).size).toBe(60);
    expect(run.noneFile!.none[0]!.precheck.fresh.checkedAt).toBe(NOW.toISOString());
    // The file a script writes parses as a scripted-none request.
    // Pending: no blind-check result yet, so it is not a proposable file.
    expect(parseResearch({ session: SESSION, ...run.noneFile }, NOW).ok).toBe(false);
    const released = {
      session: SESSION,
      ...run.noneFile,
      audit: { sample: run.audit, sites_found: 0 },
    };
    expect(parseResearch(released, NOW).ok).toBe(true);
  });

  it("stamps the fresh check with when the script's fetches ran, so a stale file is refused", () => {
    const old = "2026-11-20T00:00:00.000Z";
    const run = shapePrecheckRun([item("1")], file([row("1")], old), NOW, 1);
    expect(run.noneFile).toBeNull();
    expect(run.needsModel[0]!.reasons.join()).toContain("72 hours");
  });

  it("gives no none file when nothing is clearly none", () => {
    const run = shapePrecheckRun([item("1", { notFound: null })], file([]), NOW, 1);
    expect(run.noneFile).toBeNull();
    expect(run.counts.needs_model).toBe(1);
  });
});

describe("storedClaimMismatches", () => {
  const f = facts();
  const rec = () => buildPrecheckRecord(f, fresh());
  it("accepts a record that says what D1 holds", () => {
    expect(storedClaimMismatches(f, rec())).toEqual([]);
  });
  it("names each claim D1 does not back", () => {
    const r = rec();
    r.stored.voices = ["directory_xx_official"];
    r.stored.queries = 9;
    r.stored.not_found_version = "standard-search-v9";
    r.stored.not_found_at = "2026-01-01T00:00:00.000Z";
    expect(storedClaimMismatches(f, r)).toHaveLength(4);
  });
});

describe("auditRefusal", () => {
  it("releases only the run's own sample with fewer than two sites found", () => {
    expect(auditRefusal(["1", "2"], { sample: ["2", "1"], sites_found: 0 })).toBeNull();
    expect(auditRefusal(["1", "2"], { sample: ["2", "1"], sites_found: 1 })).toBeNull();
    expect(auditRefusal(["1", "2"], { sample: ["1", "2"], sites_found: 2 })).toContain(
      "batch fails",
    );
    expect(auditRefusal(["1", "2"], { sample: ["1", "3"], sites_found: 0 })).toContain(
      "different sample",
    );
    expect(auditRefusal(["1"], { sample: ["1"], sites_found: -1 })).toContain("count");
    expect(auditRefusal([], { sample: [], sites_found: 0 })).toContain("no audit sample");
  });
});
