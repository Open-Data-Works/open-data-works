import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  discoverNext,
  discoverScanArgs,
  discoverScope,
  DISCOVER_STAGES,
  addUnreadTally,
  agendaMeetingsFor,
  emptyDiscoverState,
  nextDiscoverStage,
  nextDiscoverWork,
  sourcesTsv,
  parseSourcesTsv,
  unreadSources,
  type DiscoverChunk,
  type DiscoverStage,
} from "../meetings-discover.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;

const chunk = (over: Partial<DiscoverChunk>): DiscoverChunk => ({
  from: null,
  next: null,
  stage: "scan",
  started_at: "2026-12-21T10:00:00Z",
  finished: {},
  counts: {},
  sources: [],
  ...over,
});

describe("nextDiscoverStage", () => {
  it("walks every stage once, in order, and stays done", () => {
    const seen: DiscoverStage[] = ["scan"];
    let s: DiscoverStage = DISCOVER_STAGES[0];
    while (s !== "done") {
      s = nextDiscoverStage(s);
      seen.push(s);
    }
    expect(seen).toEqual([...DISCOVER_STAGES]);
    expect(nextDiscoverStage("done")).toBe("done");
  });
});

describe("nextDiscoverWork", () => {
  it("starts at the queue's start on an empty state", () => {
    expect(nextDiscoverWork(emptyDiscoverState())).toEqual({ kind: "start", from: null });
  });
  it("resumes an unfinished chunk at the stage it stopped in", () => {
    const state = { ...emptyDiscoverState(), chunks: [chunk({ stage: "load", next: "9:1" })] };
    const work = nextDiscoverWork(state);
    expect(work).toEqual({ kind: "resume", chunk: state.chunks[0] });
  });
  it("starts the next chunk where the last finished one's scan said", () => {
    const state = {
      ...emptyDiscoverState(),
      chunks: [chunk({ stage: "done", next: "26432:209082" })],
    };
    expect(nextDiscoverWork(state)).toEqual({ kind: "start", from: "26432:209082" });
  });
  it("has nothing to do once the queue was read to its end", () => {
    const state = { ...emptyDiscoverState(), chunks: [chunk({ stage: "done", next: null })] };
    expect(nextDiscoverWork(state)).toBeNull();
  });
});

describe("addUnreadTally", () => {
  it("adds counts without changing the tally it was given", () => {
    const tally = { granicus: 80, iqm2: 52 };
    expect(addUnreadTally(tally, { granicus: 3, boarddocs: 1 })).toEqual({
      granicus: 83,
      iqm2: 52,
      boarddocs: 1,
    });
    expect(tally).toEqual({ granicus: 80, iqm2: 52 });
    expect(addUnreadTally({}, {})).toEqual({});
  });
});

describe("unreadSources", () => {
  const row = (id: number, last: string | null, status = "active") => ({
    id,
    government_id: `g${id}`,
    platform: "civicclerk",
    tenant: `t${id}`,
    status,
    last_fetched_at: last,
  });
  it("takes the never-fetched rows that lead the page and stops at the first fetched one", () => {
    const out = unreadSources([row(1, null), row(2, null), row(3, "2026-12-01"), row(4, null)]);
    expect(out.sources.map((s) => s.id)).toEqual([1, 2]);
    expect(out.more).toBe(false);
    expect(out.sources[0]).toEqual({
      ...{ id: 1, platform: "civicclerk", tenant: "t1" },
      governmentId: "g1",
    });
  });
  it("says more may follow when every row was unread, and none on an empty page", () => {
    expect(unreadSources([row(1, null)]).more).toBe(true);
    expect(unreadSources([])).toEqual({ sources: [], more: false });
  });
  it("leaves out shared sources (never loaded)", () => {
    expect(unreadSources([row(1, null, "shared"), row(2, null)]).sources.map((s) => s.id)).toEqual([
      2,
    ]);
  });
});

describe("sourcesTsv", () => {
  it("writes the lines meetings-load.mjs --sources reads", () => {
    expect(
      sourcesTsv([
        { id: 19457, platform: "legistar", tenant: "hillsboroughcounty" },
        { id: 19471, platform: "agendacenter", tenant: "https://www.anokacountymn.gov" },
      ]),
    ).toBe(
      "19457\tlegistar\thillsboroughcounty\n19471\tagendacenter\thttps://www.anokacountymn.gov\n",
    );
    expect(sourcesTsv([])).toBe("");
  });
});

describe("parseSourcesTsv", () => {
  const many = Array.from({ length: 132 }, (_, i) => ({
    id: 1000 + i,
    platform: i % 2 ? "civicclerk" : "agendacenter",
    tenant: `t${i}`,
  }));

  it("reads every listed source when no limit is given (a chunk lists more than 50)", () => {
    const read = parseSourcesTsv(`# chunk 9\n${sourcesTsv(many)}\n`);
    expect(read).toHaveLength(132);
    expect(read[131]).toEqual({ id: 1131, platform: "civicclerk", tenant: "t131" });
  });

  it("keeps the government of a source whose line names it", () => {
    const listed = [
      { id: 1, platform: "agendacenter", tenant: "https://x.gov", governmentId: "162261" },
      { id: 2, platform: "legistar", tenant: "y" },
    ];
    expect(parseSourcesTsv(sourcesTsv(listed))).toEqual(listed);
  });

  it("keeps one platform's, and cuts to a limit only when one is given", () => {
    expect(parseSourcesTsv(sourcesTsv(many), { platform: "civicclerk" })).toHaveLength(66);
    expect(parseSourcesTsv(sourcesTsv(many), { limit: 50 })).toHaveLength(50);
  });

  it("refuses a bad line", () => {
    expect(() => parseSourcesTsv("12\tgranicus\tx\n")).toThrow(/bad sources line/);
    expect(() => parseSourcesTsv("x\tlegistar\tseattle\n")).toThrow(/bad sources line/);
  });
});

describe("agendaMeetingsFor", () => {
  const sources = [
    { platform: "legistar", tenant: "pima" },
    { platform: "civicclerk", tenant: "cobbcoga" },
    { platform: "agendacenter", tenant: "https://www.anokacountymn.gov" },
  ];
  it("keeps meetings of the given sources on ungated agenda platforms, each once", () => {
    const meetings = [
      { meetingId: 1, platform: "legistar", tenant: "pima" },
      { meetingId: 2, platform: "legistar", tenant: "other" }, // another government's source
      { meetingId: 3, platform: "civicclerk", tenant: "cobbcoga" },
      { meetingId: 4, platform: "agendacenter", tenant: "https://www.anokacountymn.gov" }, // gated
      { meetingId: 1, platform: "legistar", tenant: "pima" },
      { meetingId: 5, platform: "escribe", tenant: "pima" }, // same tenant name, other platform
    ];
    expect(agendaMeetingsFor(meetings, sources)).toEqual([1, 3]);
    expect(agendaMeetingsFor(meetings, [])).toEqual([]);
  });
});

describe("scripts/meetings-discover.mjs", () => {
  it("has a stage function for every stage but done", () => {
    const script = readText(
      new URL("../../../scripts/meetings-discover.mjs", import.meta.url),
      "utf8",
    );
    const body = script.slice(
      script.indexOf("const stages = {"),
      script.indexOf("class OutOfTime"),
    );
    const named = [...body.matchAll(/^ {2}(?:async )?([a-z]+)\(chunk/gm)].map((m) => m[1]);
    expect(named).toEqual(DISCOVER_STAGES.filter((s) => s !== "done"));
  });
});

describe("discover scope", () => {
  it("starts a state file on the asked scope, no_source by default", () => {
    expect(emptyDiscoverState().scope).toBe("no_source");
    expect(emptyDiscoverState("stale").scope).toBe("stale");
  });

  it("reads an early state file (no scope) as no_source, and refuses another scope", () => {
    const early = { version: 1 as const, chunks: [], unread_platforms: {} };
    expect(discoverScope(early, "no_source")).toBe("no_source");
    expect(() => discoverScope(early, "stale")).toThrow(/scope no_source, not stale/);
    expect(discoverScope(emptyDiscoverState("stale"), "stale")).toBe("stale");
  });

  it("pages no_source by --after and stale by --offset", () => {
    expect(discoverScanArgs("no_source", null)).toEqual(["--scope", "no_source"]);
    expect(discoverScanArgs("no_source", "5028:224824")).toEqual([
      "--scope",
      "no_source",
      "--after",
      "5028:224824",
    ]);
    expect(discoverScanArgs("stale", "2500")).toEqual(["--scope", "stale", "--offset", "2500"]);
  });

  it("keeps the summary's next as the next chunk's start, null when the queue is done", () => {
    expect(discoverNext({ after: "1814:167884" })).toBe("1814:167884");
    expect(discoverNext({ offset: 2500 })).toBe("2500");
    expect(discoverNext({ offset: 0 })).toBe("0");
    expect(discoverNext(null)).toBeNull();
    expect(discoverNext(undefined)).toBeNull();
  });
});
