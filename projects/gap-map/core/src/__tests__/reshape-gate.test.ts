import { describe, expect, it } from "vitest";
import {
  GATE_VERDICTS,
  MAX_RESHAPE_IDS,
  RESHAPE_GATE,
  RESHAPE_GATE_ID_RE,
  SECTION_CHANGES,
  changesOutsideGate,
  loadReshapeGate,
  passGate,
  reshapeGateOf,
  reshapeGateProblem,
  reshapeIds,
  sectionMovesOf,
  storeReshapeGate,
} from "../reshape-gate.js";
import type {
  GateVerdict,
  ReshapeGate,
  SectionChange,
  SectionChangeKind,
} from "../reshape-gate.js";

const BEFORE = { lost: "OLD", moved: "OLD", gained: null, dropped: "OLD", listed: null } as const;
const AFTER = { lost: null, moved: "NEW", gained: "NEW", dropped: null, listed: "NEW" } as const;
const rows = (kind: SectionChange["kind"], n: number, tenant = "example"): SectionChange[] =>
  Array.from({ length: n }, (_, i) => ({
    kind,
    meetingId: 1 + Math.floor(i / 3),
    vendorItemId: `${tenant}-${kind}-${i}`,
    snapshotId: 7,
    tenant,
    before: BEFORE[kind],
    after: AFTER[kind],
  }));
const run = { platform: "legistar", keepDropped: true };
const gateOf = (r: SectionChange[], complete = true) =>
  reshapeGateOf({ ...run, complete, seed: 5, rows: r });
/** Every row right but the first `wrong` of `kind`. */
const judged = (g: ReshapeGate, kind?: SectionChangeKind, wrong = 0): ReshapeGate => {
  let left = wrong;
  return {
    ...g,
    sample: g.sample.map((x) => ({
      ...x,
      verdict: x.kind === kind && left-- > 0 ? "wrong" : "right",
    })),
  };
};
const of = (g: ReshapeGate, kind: string) => g.sample.filter((x) => x.kind === kind);

describe("reshapeGateOf", () => {
  it("draws each kind, the same rows whatever order they come in", () => {
    const all = [...rows("lost", 80), ...rows("moved", 50), ...rows("gained", 4)];
    const a = gateOf(all);
    expect(a).toEqual(gateOf(all.slice().reverse()));
    expect(of(a, "lost")).toHaveLength(RESHAPE_GATE.sample);
    expect(of(a, "moved")).toHaveLength(RESHAPE_GATE.sample);
    expect(of(a, "gained")).toHaveLength(4);
    expect(a.sample.map((x) => x.n)).toEqual(a.sample.map((_, i) => i + 1));
    expect(a.sample.every((x) => x.verdict === null)).toBe(true);
    expect(a.rows).toHaveLength(134);
  });

  it("spreads the sample over the tenants, whatever their size", () => {
    const g = gateOf([
      ...rows("moved", 9000, "big"),
      ...rows("moved", 2, "small"),
      ...rows("moved", 40, "middle"),
    ]);
    const count = (t: string) => of(g, "moved").filter((x) => x.tenant === t).length;
    expect([count("big"), count("small"), count("middle")]).toEqual([14, 2, 14]);
    expect(new Set(g.sample.map((x) => x.vendorItemId)).size).toBe(30);
  });

  it("samples dropped and listed rows too: a parser that stops listing items is read", () => {
    const g = gateOf([...rows("dropped", 12_000), ...rows("listed", 3)]);
    expect(of(g, "dropped")).toHaveLength(RESHAPE_GATE.sample);
    expect(of(g, "listed")).toHaveLength(3);
  });

  it("knows its kinds and verdicts", () => {
    expect([...SECTION_CHANGES]).toEqual(["lost", "moved", "gained", "dropped", "listed"]);
    expect([...GATE_VERDICTS]).toEqual(["right", "wrong"]);
  });
});

describe("reshapeGateProblem", () => {
  const all = () => gateOf(SECTION_CHANGES.flatMap((k) => rows(k, 80)));

  it.each([...SECTION_CHANGES])("passes %s rows at 95%% right and refuses below", (kind) => {
    expect(reshapeGateProblem(judged(all(), kind, 1), run)).toBeNull();
    expect(reshapeGateProblem(judged(all(), kind, 2), run)).toContain(
      `28 of 30 sampled ${kind} rows`,
    );
  });

  it("holds a small kind to the same share", () => {
    const g = gateOf([...rows("gained", 80), ...rows("moved", 5)]);
    expect(reshapeGateProblem(judged(g), run)).toBeNull();
    expect(reshapeGateProblem(judged(g, "moved", 1), run)).toMatch(/4 of 5 sampled moved/);
  });

  it("passes a dry run that changes no section", () => {
    expect(reshapeGateProblem(gateOf([]), run)).toBeNull();
  });

  it("refuses a run limited to other meetings than its dry run", () => {
    const limited = (meetingIds: number[] | null, r = rows("lost", 3)) =>
      judged(reshapeGateOf({ ...run, meetingIds, complete: true, seed: 5, rows: r }));
    expect(reshapeGateProblem(limited([1, 2]), { ...run, meetingIds: [1, 2] })).toBeNull();
    for (const meetingIds of [undefined, null, [1], [1, 3], [1, 2, 3]])
      expect(reshapeGateProblem(limited([1, 2]), { ...run, meetingIds })).toMatch(/same meetings/);
    expect(reshapeGateProblem(limited(null), { ...run, meetingIds: [1] })).toMatch(/same meetings/);
    // The rows are in meeting 1.
    expect(reshapeGateProblem(limited([2]), { ...run, meetingIds: [2] })).toMatch(/not limited to/);
    expect(reshapeGateProblem(limited([2, 1]), { ...run, meetingIds: [2, 1] })).toMatch(/in order/);
    // A gate file from before runs could be limited.
    const old: Partial<ReshapeGate> = limited(null);
    delete old.meetingIds;
    expect(reshapeGateProblem(old, run)).toBeNull();
  });

  it("refuses unread rows, partial runs, another platform or mode, and anything else", () => {
    expect(reshapeGateProblem(all(), run)).toMatch(/30 sampled lost rows have no verdict/);
    const odd = judged(all());
    odd.sample[0]!.verdict = "correct" as GateVerdict;
    expect(reshapeGateProblem(odd, run)).toMatch(/1 sampled lost rows have no verdict/);
    expect(reshapeGateProblem(judged(gateOf(rows("lost", 9), false)), run)).toMatch(/every meet/);
    const ok = judged(all());
    expect(reshapeGateProblem(ok, { ...run, platform: "civicclerk" })).toMatch(/legistar/);
    expect(reshapeGateProblem(ok, { ...run, keepDropped: false })).toMatch(/keep_dropped/);
    for (const bad of [null, 1, "x", {}, { ...ok, rows: [null] }, { ...ok, sample: [1] }])
      expect(reshapeGateProblem(bad, run)).toBe("not a gate file");
  });

  it("refuses a sample that is not the one its seed draws", () => {
    const g = judged(all());
    const refused = /not the 150 rows its seed draws/;
    expect(reshapeGateProblem({ ...g, sample: g.sample.slice(1) }, run)).toMatch(refused);
    expect(reshapeGateProblem({ ...g, sample: [] }, run)).toMatch(refused);
    expect(reshapeGateProblem({ ...g, sample: [g.sample[1]!, ...g.sample.slice(1)] }, run)).toMatch(
      refused,
    );
    // Another row of the dry run, picked by hand; and a sampled row with another section.
    const drawn = new Set(g.sample.map((x) => x.vendorItemId));
    const other = g.rows.find((x) => x.kind === "lost" && !drawn.has(x.vendorItemId))!;
    const swap = (first: object) => ({
      ...g,
      sample: [{ ...g.sample[0]!, ...first }, ...g.sample.slice(1)],
    });
    expect(reshapeGateProblem(swap(other), run)).toMatch(refused);
    expect(reshapeGateProblem(swap({ before: "EDITED" }), run)).toMatch(refused);
  });
});

describe("comparing rows", () => {
  it("names a change the dry run did not list: another row, kind or section", () => {
    const gate = gateOf([...rows("moved", 2), ...rows("dropped", 1)]);
    expect(changesOutsideGate(gate, gate.rows)).toEqual([]);
    const m = gate.rows.find((x) => x.kind === "moved")!;
    for (const changed of [
      { ...m, vendorItemId: "new" },
      { ...m, meetingId: 99 },
      { ...m, after: "ANOTHER" },
      { ...m, before: "ANOTHER" },
      { ...m, kind: "lost" as const, after: null },
    ])
      expect(changesOutsideGate(gate, [m, changed])).toEqual([changed]);
  });

  it("counts changes per tenant, most losses first", () => {
    expect(
      sectionMovesOf([
        ...rows("gained", 3, "a"),
        ...rows("moved", 2, "a"),
        ...rows("lost", 1, "b"),
      ]),
    ).toEqual([
      { tenant: "b", lost: 1, moved: 0, gained: 0, dropped: 0, listed: 0 },
      { tenant: "a", lost: 0, moved: 2, gained: 3, dropped: 0, listed: 0 },
    ]);
  });
});

describe("a stored gate", () => {
  const bucket = () => {
    const objects = new Map<string, string>();
    return {
      objects,
      r2: {
        put: (key: string, data: Uint8Array) => {
          objects.set(key, new TextDecoder().decode(data));
          return Promise.resolve(null);
        },
        get: (key: string) => {
          const d = objects.get(key);
          return Promise.resolve(d === undefined ? null : { text: () => Promise.resolve(d) });
        },
      } as unknown as R2Bucket,
    };
  };

  it("is stored under its hash only when it passes, and holds an apply to its rows", async () => {
    const b = bucket();
    const g = gateOf(rows("moved", 3));
    expect(await storeReshapeGate(b.r2, g, run)).toEqual({
      problem: "3 sampled moved rows have no verdict",
    });
    expect(b.objects.size).toBe(0);
    const stored = await storeReshapeGate(b.r2, judged(g), run);
    if ("problem" in stored) throw new Error(stored.problem);
    expect(stored.id).toMatch(RESHAPE_GATE_ID_RE);
    expect([...b.objects.keys()]).toEqual([`gates/agenda-reshape/${stored.id}.json`]);
    const gate = await loadReshapeGate(b.r2, stored.id, run);
    if ("problem" in gate) throw new Error(gate.problem);
    expect(gate.id).toBe(stored.id);
    expect(gate.outside(g.rows)).toEqual([]);
    const other = { ...g.rows[0]!, after: "ANOTHER" };
    expect(gate.outside([other])).toEqual([other]);
  });

  it("is checked again when it is read", async () => {
    const b = bucket();
    const id = "a".repeat(64);
    expect(await loadReshapeGate(b.r2, id, run)).toEqual({ problem: "no such gate is stored" });
    expect(await loadReshapeGate(b.r2, "../sources/x", run)).toEqual({
      problem: "no such gate is stored",
    });
    b.objects.set(`gates/agenda-reshape/${id}.json`, JSON.stringify(gateOf(rows("lost", 1))));
    expect(await loadReshapeGate(b.r2, id, run)).toEqual({
      problem: "1 sampled lost rows have no verdict",
    });
    b.objects.set(`gates/agenda-reshape/${id}.json`, "{");
    expect(await loadReshapeGate(b.r2, id, run)).toEqual({ problem: "not a gate file" });
    const ok = passGate(id, judged(gateOf([])), { ...run, platform: "civicclerk" });
    expect(ok).toEqual({ problem: "the gate is for legistar, not civicclerk" });
  });
});

describe("reshapeIds", () => {
  it("takes a list of ids, each once and in order, and nothing else", () => {
    expect(reshapeIds([30, 4, 30])).toEqual([4, 30]);
    const many = Array.from({ length: MAX_RESHAPE_IDS + 1 }, (_, i) => i + 1);
    expect(reshapeIds(many.slice(1))).toHaveLength(MAX_RESHAPE_IDS);
    for (const bad of [null, "4", {}, [], [0], [-1], [1.5], ["4"], [NaN], many])
      expect(reshapeIds(bad)).toBeNull();
  });
});
