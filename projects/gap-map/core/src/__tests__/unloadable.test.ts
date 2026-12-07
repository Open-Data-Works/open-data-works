// A research candidate whose site no path can load (user decision 2026-10-14): the rule, its
// guards, the re-check schedule and the coverage split, against real SQL.
import { describe, it, expect } from "vitest";
import { directoryStatus } from "../status.js";
import { parseResearch, recordResearch } from "../website-research.js";
import {
  UNLOADABLE_REASON,
  UNLOADABLE_REF,
  ROBOTS_BLOCKED_STATUS,
  acceptUnloadable,
  externalQueue,
  recordExternalPages,
  isConnectionLevel,
  type CheckResult,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-10-14T12:00:00Z");
const day = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * day).toISOString();

const dnsAnswering = (status: number, answers = 1) =>
  (() =>
    Promise.resolve(
      new Response(JSON.stringify({ Status: status, Answer: Array(answers).fill({}) }), {
        headers: { "content-type": "application/dns-json" },
      }),
    )) as unknown as typeof fetch;
const RESOLVES = dnsAnswering(0);
const NO_RECORD = dnsAnswering(3, 0);

function result(over: {
  reason?: string;
  verdict?: "unreachable" | "inconclusive" | "rejected";
  via?: string;
  source?: string;
  ref?: string | null;
  url?: string;
}): CheckResult {
  return {
    via: over.via ?? "worker",
    candidate: {
      id: 7,
      government_id: "1",
      url: over.url ?? "https://www.alcorncounty.org/",
      source: over.source ?? "ai",
      evidence_r2_key: null,
      final_url: null,
      reasons: null,
      source_ref: over.ref === undefined ? `snapshot:9${UNLOADABLE_REF}` : over.ref,
    },
    page: {
      status: null,
      finalUrl: "https://www.alcorncounty.org/",
      contentType: null,
      body: null,
    },
    assessment: {
      verdict: over.verdict ?? "unreachable",
      score: 0,
      reasons: [over.reason ?? "network:timeout", "via:worker"],
      title: null,
    },
    evidenceKey: null,
  };
}

async function setup(opts: { externalNoAnswerDaysAgo?: number } = {}) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "COUNTY OF ALCORN", state: "MS" }]);
  sqlite.exec(
    `INSERT INTO website_candidates (id, government_id, url, source, source_ref, found_at, verdict)
     VALUES (7, '1', 'https://www.alcorncounty.org/', 'ai', 'snapshot:9${UNLOADABLE_REF}', '2026-10-01', 'checking')`,
  );
  if (opts.externalNoAnswerDaysAgo !== undefined) {
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, ran_at)
         VALUES ('website_verify', '1', 'no_answer', 'container', 'no_answer', ?, ?)`,
      )
      .all("https://www.alcorncounty.org/", ago(opts.externalNoAnswerDaysAgo));
  }
  return { db, sqlite };
}

describe("isConnectionLevel", () => {
  it("is a timeout, refusal, TLS failure or Cloudflare 52x, nothing else", () => {
    for (const r of [
      "network:timeout",
      "network:connection",
      "network:tls",
      "http_522",
      "http_520",
    ])
      expect(isConnectionLevel(r), r).toBe(true);
    for (const r of ["network:dns", "http_404", "http_500", "http_530", "blocked:http_503", ""])
      expect(isConnectionLevel(r), r).toBe(false);
  });
});

describe("acceptUnloadable", () => {
  it("accepts a marked research site when the Worker timed out, DNS resolves and the outside also got no answer", async () => {
    const { db } = await setup({ externalNoAnswerDaysAgo: 10 });
    const [r] = await acceptUnloadable(db, RESOLVES, [result({})], NOW);
    expect(r!.assessment.verdict).toBe("accepted");
    expect(r!.assessment.reasons.slice(0, 2)).toEqual([UNLOADABLE_REASON, "network:timeout"]);
    expect(r!.assessment.score).toBeGreaterThanOrEqual(0.6);
  });

  it("takes a Cloudflare 522 as connection-level", async () => {
    const { db } = await setup({ externalNoAnswerDaysAgo: 3 });
    const [r] = await acceptUnloadable(db, RESOLVES, [result({ reason: "http_522" })], NOW);
    expect(r!.assessment.verdict).toBe("accepted");
  });

  const refused: [string, () => Promise<CheckResult[]>][] = [
    [
      "the outside has not tried",
      async () => {
        const { db } = await setup();
        return acceptUnloadable(db, RESOLVES, [result({})], NOW);
      },
    ],
    [
      "the outside tried too long ago",
      async () => {
        const { db } = await setup({ externalNoAnswerDaysAgo: 90 });
        return acceptUnloadable(db, RESOLVES, [result({})], NOW);
      },
    ],
    [
      "the host has no DNS record",
      async () => {
        const { db } = await setup({ externalNoAnswerDaysAgo: 5 });
        return acceptUnloadable(db, NO_RECORD, [result({})], NOW);
      },
    ],
    [
      "the failure is a 404, not a connection",
      async () => {
        const { db } = await setup({ externalNoAnswerDaysAgo: 5 });
        return acceptUnloadable(db, RESOLVES, [result({ reason: "http_404" })], NOW);
      },
    ],
    [
      "research did not mark it unloadable",
      async () => {
        const { db } = await setup({ externalNoAnswerDaysAgo: 5 });
        return acceptUnloadable(db, RESOLVES, [result({ ref: "snapshot:9" })], NOW);
      },
    ],
    [
      "the source is a Census or registry candidate, not research",
      async () => {
        const { db } = await setup({ externalNoAnswerDaysAgo: 5 });
        return acceptUnloadable(db, RESOLVES, [result({ source: "wikidata" })], NOW);
      },
    ],
    [
      "the page loaded and was judged (rejected)",
      async () => {
        const { db } = await setup({ externalNoAnswerDaysAgo: 5 });
        return acceptUnloadable(
          db,
          RESOLVES,
          [result({ verdict: "rejected", reason: "parked_domain" })],
          NOW,
        );
      },
    ],
    [
      "the check came from the outside, not the Worker",
      async () => {
        const { db } = await setup({ externalNoAnswerDaysAgo: 5 });
        return acceptUnloadable(db, RESOLVES, [result({ via: "container" })], NOW);
      },
    ],
  ];
  for (const [why, run] of refused) {
    it(`keeps the ordinary verdict when ${why}`, async () => {
      const [r] = await run();
      expect(r!.assessment.verdict).not.toBe("accepted");
    });
  }
});

describe("re-checks of an unloadable site", () => {
  const accepted = async (verifiedDaysAgo: number, noAnswerDaysAgo?: number) => {
    const { db, sqlite } = await setup(
      noAnswerDaysAgo === undefined ? {} : { externalNoAnswerDaysAgo: noAnswerDaysAgo },
    );
    sqlite
      .prepare(
        `UPDATE website_candidates SET verdict = 'accepted', verified_at = ?,
           reasons = '["${UNLOADABLE_REASON}","network:timeout","via:worker"]' WHERE id = 7`,
      )
      .all(ago(verifiedDaysAgo));
    sqlite
      .prepare(
        `INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
         VALUES ('1', 'https://www.alcorncounty.org/', 'found', 7, ?)`,
      )
      .all(ago(verifiedDaysAgo));
    return db;
  };

  it("sends the outside checker after it every 30 days, not before", async () => {
    expect((await externalQueue(await accepted(40), 0, 10, NOW)).map((q) => q.id)).toEqual([7]);
    expect(await externalQueue(await accepted(10), 0, 10, NOW)).toEqual([]);
  });

  it("does not repeat an outside attempt made in the last week", async () => {
    expect(await externalQueue(await accepted(40, 3), 0, 10, NOW)).toEqual([]);
    expect((await externalQueue(await accepted(40, 12), 0, 10, NOW)).map((q) => q.id)).toEqual([7]);
  });
});

describe("a research proposal that says its site is unloadable", () => {
  const base = {
    session: "https://claude.ai/code/session_redacted03",
    items: [
      {
        government_id: "1",
        url: "https://www.alcorncounty.org/",
        evidence: [
          {
            url: "https://en.wikipedia.org/wiki/Alcorn_County,_Mississippi",
            note: "infobox website",
          },
          {
            url: "https://www.searchsystems.net/us/ms/county/alcorn",
            note: "lists county offices on it",
          },
        ],
        unloadable: { indexed_pages: ["https://www.alcorncounty.org/chancery-clerk/"] },
      },
    ],
  };

  it("needs two notes from other sites and one indexed page on the site", () => {
    const ok = parseResearch(base);
    expect(ok).toMatchObject({ ok: true });
    if (ok.ok) expect(ok.value.items[0]!.unloadable).toBe(true);

    const oneSource = structuredClone(base);
    oneSource.items[0]!.evidence.pop();
    expect(parseResearch(oneSource)).toMatchObject({ ok: false });

    const noNotes = structuredClone(base);
    for (const e of noNotes.items[0]!.evidence) e.note = "";
    expect(parseResearch(noNotes)).toMatchObject({ ok: false });

    const siteItself = structuredClone(base);
    siteItself.items[0]!.evidence[1]!.url = "https://www.alcorncounty.org/about";
    expect(parseResearch(siteItself)).toMatchObject({ ok: false });

    const noIndexed = structuredClone(base) as { items: { unloadable: unknown }[] };
    noIndexed.items[0]!.unloadable = { indexed_pages: ["https://elsewhere.org/x"] };
    const bad = parseResearch(noIndexed);
    expect(bad).toMatchObject({ ok: false });
    if (!bad.ok) expect(bad.error).toContain("alcorncounty.org");
  });

  it("is an ordinary proposal without the flag", () => {
    const plain = structuredClone(base) as { items: { unloadable?: unknown }[] };
    delete plain.items[0]!.unloadable;
    const p = parseResearch(plain);
    expect(p).toMatchObject({ ok: true });
    if (p.ok) expect(p.value.items[0]!.unloadable).toBe(false);
  });
});

describe("coverage split", () => {
  it("counts websites accepted on evidence only, separately from found", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "COUNTY OF ALCORN", state: "MS", population: 30 },
      { id: "2", name: "COUNTY OF AMITE", state: "MS", population: 10 },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons) VALUES
        (7, '1', 'https://a.example/', 'ai', '2026-10-01', 'accepted', '["${UNLOADABLE_REASON}","network:timeout","via:worker"]'),
        (8, '2', 'https://b.example/', 'census', '2026-10-01', 'accepted', '["title_phrase","via:worker"]');
      INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at) VALUES
        ('1', 'https://a.example/', 'found', 7, '2026-10-02'),
        ('2', 'https://b.example/', 'found', 8, '2026-10-02');
    `);
    const all = (await directoryStatus(db)).coverage.find((c) => c.gov_type === "all");
    expect(all).toMatchObject({ found: 2, found_on_evidence: 1 });
  });
});

describe("proposing a site research already has a candidate for (real SQL)", () => {
  const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
  const item = (note: string) => ({
    government_id: "1",
    url: "https://www.alcorncounty.org/",
    evidence: [
      { url: "https://en.wikipedia.org/wiki/Alcorn_County,_Mississippi", note: "infobox website" },
      { url: "https://www.searchsystems.net/us/ms/county/alcorn", note: "lists county offices" },
    ],
    unloadable: { indexed_pages: ["https://www.alcorncounty.org/chancery-clerk/"] },
    note,
  });
  const propose = async (db: D1Database, note: string) => {
    const body = { session: "https://claude.ai/code/session_redacted03", items: [item(note)] };
    const parsed = parseResearch(body);
    if (!parsed.ok) throw new Error(parsed.error);
    return recordResearch(db, bucket, parsed.value, JSON.stringify(body), NOW);
  };

  it("marks the earlier research candidate unloadable, once", async () => {
    const { db, sqlite } = await setup();
    // The earlier wave's research candidate: same URL, no marker, stuck unreachable.
    sqlite.exec(
      `UPDATE website_candidates SET source_ref = 'snapshot:5', verdict = 'unreachable' WHERE id = 7`,
    );
    const first = await propose(db, "second look");
    expect(first.counts).toMatchObject({ proposed: 1, duplicate: 0 });
    expect(first.candidateIds).toEqual([7]);
    const ref = () =>
      sqlite.prepare("SELECT source_ref r FROM website_candidates WHERE id = 7").get()?.r;
    expect(ref()).toBe(`snapshot:5${UNLOADABLE_REF}`);

    const again = await propose(db, "third look");
    expect(again.counts).toMatchObject({ proposed: 0, duplicate: 1 });
    expect(ref()).toBe(`snapshot:5${UNLOADABLE_REF}`);
  });

  it("records research on the other scheme when other sources hold both slash spellings", async () => {
    const { db, sqlite } = await setup();
    sqlite.exec(
      `UPDATE website_candidates SET source = 'census', source_ref = 'snapshot:3:x' WHERE id = 7`,
    );
    sqlite.exec(
      `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
       VALUES ('1', 'https://www.alcorncounty.org', 'wikidata', 'snapshot:4:Q2', '2026-10-01')`,
    );
    const r = await propose(db, "first look");
    expect(r.counts).toMatchObject({ proposed: 1, duplicate: 0 });
    const ai = sqlite
      .prepare("SELECT url, source FROM website_candidates WHERE source = 'ai'")
      .all();
    expect(ai).toEqual([{ url: "http://www.alcorncounty.org/", source: "ai" }]);
  });

  it("leaves another source's candidate alone and records research on the other spelling", async () => {
    const { db, sqlite } = await setup();
    sqlite.exec(
      `UPDATE website_candidates SET source = 'wikidata', source_ref = 'snapshot:3:Q1' WHERE id = 7`,
    );
    const r = await propose(db, "first look");
    expect(r.counts).toMatchObject({ proposed: 1 });
    const rows = sqlite
      .prepare("SELECT id, url, source, source_ref FROM website_candidates ORDER BY id")
      .all();
    expect(rows[0]).toMatchObject({ source: "wikidata", source_ref: "snapshot:3:Q1" });
    expect(rows[1]).toMatchObject({ url: "https://www.alcorncounty.org", source: "ai" });
    expect(String(rows[1]!.source_ref)).toMatch(/#unloadable$/);
  });
});

describe("external fetches robots.txt did not allow", () => {
  const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
  // A blocked candidate of an unresolved government: the external checker's ordinary work.
  const blockedCandidate = async () => {
    const { db, sqlite } = await setup();
    sqlite
      .prepare(
        `UPDATE website_candidates SET verdict = 'inconclusive', verified_at = ?,
           reasons = '["blocked:http_403","via:worker"]' WHERE id = 7`,
      )
      .all(ago(2));
    return { db, sqlite };
  };

  describe("which Worker failures the outside checker retries", () => {
    it("queues any 5xx from the Worker for an outside try, not only Cloudflare's 52x/530", async () => {
      // Thornhurst PA (2026-12-05): the Worker got a 502 three times; the outside checker never
      // tried, because only 52x/530 were queued.
      for (const reason of [
        "http_500",
        "http_502",
        "http_504",
        "http_510",
        "http_520",
        "http_530",
      ]) {
        const { db, sqlite } = await setup();
        sqlite
          .prepare(
            `UPDATE website_candidates SET verdict = 'unreachable', verified_at = ?,
             reasons = ? WHERE id = 7`,
          )
          .all(ago(2), JSON.stringify([reason, "via:worker"]));
        expect(
          (await externalQueue(db, 0, 10, NOW)).map((q) => q.id),
          reason,
        ).toEqual([7]);
      }
    });

    it("waits a week after the outside checker itself got a 5xx", async () => {
      const at = async (daysAgo: number) => {
        const { db, sqlite } = await setup();
        sqlite
          .prepare(
            `UPDATE website_candidates SET verdict = 'unreachable', verified_at = ?,
               reasons = '["http_502","via:container"]' WHERE id = 7`,
          )
          .all(ago(daysAgo));
        return (await externalQueue(db, 0, 10, NOW)).map((q) => q.id);
      };
      expect(await at(3)).toEqual([]);
      expect(await at(8)).toEqual([7]);
    });

    it("leaves 4xx and DNS failures out of the outside queue", async () => {
      for (const reason of ["http_404", "http_410", "network:dns", "http_5xx_not_a_status"]) {
        const { db, sqlite } = await setup();
        sqlite
          .prepare(
            `UPDATE website_candidates SET verdict = 'unreachable', verified_at = ?,
             reasons = ? WHERE id = 7`,
          )
          .all(ago(2), JSON.stringify([reason, "via:worker"]));
        expect(await externalQueue(db, 0, 10, NOW), reason).toEqual([]);
      }
    });
  });

  it("logs the block with why and where, leaves the verdict, and skips the candidate for a week", async () => {
    const { db, sqlite } = await blockedCandidate();
    expect((await externalQueue(db, 0, 10, NOW)).map((q) => q.id)).toEqual([7]);
    const summary = await recordExternalPages(
      db,
      bucket,
      [],
      "container",
      () => new Date(NOW.getTime() - 3 * day),
      [],
      [
        { candidateId: 7, reason: "disallowed", blockedUrl: "https://www.alcorncounty.org/" },
        { candidateId: 404, reason: "disallowed", blockedUrl: null }, // unknown: ignored
      ],
    );
    expect(summary).toMatchObject({ checked: 0, noAnswer: 0, blockedByRobots: 1 });
    const runs = sqlite
      .prepare(`SELECT status, method, failure_reason, note, detail FROM flow_runs`)
      .all() as Record<string, string>[];
    expect(runs).toEqual([
      {
        status: ROBOTS_BLOCKED_STATUS,
        method: "container",
        failure_reason: "disallowed",
        note: "https://www.alcorncounty.org/",
        detail: JSON.stringify({
          candidate_id: 7,
          source: "ai",
          blocked_url: "https://www.alcorncounty.org/",
        }),
      },
    ]);
    expect(
      sqlite.prepare(`SELECT verdict FROM website_candidates WHERE id = 7`).get()?.verdict,
    ).toBe("inconclusive");
    expect(await externalQueue(db, 0, 10, NOW)).toEqual([]);
    const later = new Date(NOW.getTime() + 8 * day);
    expect((await externalQueue(db, 0, 10, later)).map((q) => q.id)).toEqual([7]);
  });

  it("an outside-verified website blocked by robots.txt waits a week for its re-check too", async () => {
    const { db, sqlite } = await setup();
    sqlite
      .prepare(
        `UPDATE website_candidates SET verdict = 'accepted', verified_at = ?,
           reasons = '["title_phrase","via:container"]' WHERE id = 7`,
      )
      .all(ago(120));
    sqlite
      .prepare(
        `INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
         VALUES ('1', 'https://www.alcorncounty.org/', 'found', 7, ?)`,
      )
      .all(ago(120));
    expect((await externalQueue(db, 0, 10, NOW)).map((q) => q.id)).toEqual([7]);
    await recordExternalPages(
      db,
      bucket,
      [],
      "container",
      () => new Date(NOW.getTime() - 2 * day),
      [],
      [{ candidateId: 7, reason: "disallowed", blockedUrl: null }],
    );
    expect(await externalQueue(db, 0, 10, NOW)).toEqual([]);
    expect(
      (await externalQueue(db, 0, 10, new Date(NOW.getTime() + 6 * day))).map((q) => q.id),
    ).toEqual([7]);
  });

  it("is not an outside 'no answer': the site was never asked", async () => {
    const { db } = await setup();
    await recordExternalPages(
      db,
      bucket,
      [],
      "container",
      () => NOW,
      [],
      [{ candidateId: 7, reason: "robots_unreachable", blockedUrl: null }],
    );
    const [r] = await acceptUnloadable(db, RESOLVES, [result({})], NOW);
    expect(r!.assessment.verdict).toBe("unreachable");
  });
});
