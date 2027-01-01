// The reshape script against the real /admin/agenda-items/reshape routes, on a stand-in D1 and
// R2: the gate from dry run to write. Here and not in core: the script reads core/dist, which
// turbo builds before this package's tests.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReshapeGate } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../scripts/agenda-items-reshape.mjs",
);

/** These tests start the script as a process up to seven times: slow on a busy machine. */
const SPAWNS_MS = 60_000;

let server: Server;
let dir: string;
let file: string;
/** dry_run of every page the script asked for, after its probe. */
let pages: boolean[];
/** The stored section of each of the meeting's three matters; today's parse says CONSENT AGENDA. */
let sections: (string | null)[];
let objects: Map<string, string>;
/** Statements that would change a table. */
let writes: string[];
let env: Env;
/** Which reshape calls an api from before --ids answers: it does not know meeting_ids. */
let oldApi: (limit: number | undefined) => boolean;
/** The same for the probe and the gate post. */
let busyFirst: number;
/** An api from before verdicts were carried. */
let noVerdicts: boolean;
/** How many page calls the api answers with "the database is busy" from now on. */
let busy: number;

const answer = JSON.stringify([
  { EventItemId: 1, EventItemAgendaSequence: 1, EventItemTitle: "CONSENT AGENDA" },
  ...[2, 3, 4].map((id) => ({
    EventItemId: id,
    EventItemAgendaSequence: id,
    EventItemTitle: `Lease ${id}`,
    EventItemMatterId: id,
  })),
]);

/** Answers the reshape's reads: one final Legistar meeting whose three items are stored. */
function rowsFor(text: string, binds: unknown[]): unknown[] {
  if (text.includes("FROM meetings m JOIN meeting_sources"))
    return binds[0] === 0 &&
      (binds.length < 4 || (JSON.parse(binds[3] as string) as number[]).includes(1))
      ? [
          {
            id: 1,
            government_id: "1",
            platform: "legistar",
            vendor_event_id: "9",
            meeting_date: "2026-10-01",
            tenant: "example",
            status: "active",
          },
        ]
      : [];
  if (text.includes("ROW_NUMBER() OVER (PARTITION BY f.subject_id"))
    return [
      { subject_id: "meeting:1", snapshot_id: 7, r2_key: "answer", ran_at: "2026-12-03T00:00:00Z" },
    ];
  if (/FROM agenda_items WHERE meeting_id = \?/.test(text) && text.includes("superseded_at"))
    return sections.map((section, i) => ({
      id: i + 1,
      vendor_item_id: String(i + 2),
      item_number: null,
      sequence: i + 2,
      section,
      title: `Lease ${i + 2}`,
      matter_id: String(i + 2),
      superseded_at: null,
    }));
  if (text.includes("INSERT INTO flow_runs")) return [{ id: 1 }];
  return [];
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "gate-"));
  file = join(dir, "gate.json");
  pages = [];
  sections = ["OLD", null, null];
  objects = new Map([["answer", answer]]);
  writes = [];
  oldApi = () => false;
  busy = 0;
  busyFirst = 0;
  noVerdicts = false;
  const stmt = (text: string, binds: unknown[] = []): unknown => {
    const ran = () => {
      if (/^\s*(insert|update|delete)\b/i.test(text)) writes.push(text);
      return Promise.resolve({ results: rowsFor(text, binds), meta: { changes: 0 } });
    };
    return {
      bind: (...b: unknown[]) => stmt(text, b),
      all: ran,
      run: ran,
      first: () => ran().then((r) => r.results[0] ?? null),
    };
  };
  env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: {
      prepare: (text: string) => stmt(text),
      batch: (all: { run: () => Promise<unknown> }[]) => Promise.all(all.map((s) => s.run())),
    } as unknown as D1Database,
    SOURCES: {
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
  server = createServer((req, res) => {
    if (req.url!.startsWith("/admin/run-marker")) {
      // Not this file's subject (run-marker.test.ts): this run always has it.
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ held: true, expiryMinutes: 10 }));
      return;
    }
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const ask = JSON.parse(body) as {
        limit?: number;
        dry_run?: boolean;
        meeting_ids?: number[];
      };
      const old = req.url!.endsWith("/reshape") && oldApi(ask.limit);
      if (old) delete ask.meeting_ids;
      if (req.url!.endsWith("/reshape") && ask.limit !== 1) pages.push(ask.dry_run!);
      const page = req.url!.endsWith("/reshape") && ask.limit !== 1;
      if (page ? busy > 0 : busyFirst > 0) {
        if (page) busy--;
        else busyFirst--;
        res.statusCode = 503;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "the database is busy", error_kind: "db_overloaded" }));
        return;
      }
      void post(req.url!, ask, req.headers.authorization).then(async (r) => {
        res.statusCode = r.status;
        res.setHeader("content-type", "application/json");
        const text = await r.text();
        const sent = old ? text.replace(/"limitedTo":null,/, "") : text;
        res.end(noVerdicts ? sent.replace(/"verdicts":\{[^}]*\},/, "") : sent);
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});

afterEach(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function post(path: string, body: unknown, auth = `Bearer ${TEST_ADMIN_KEY}`): Promise<Response> {
  return Promise.resolve(
    app.request(
      path,
      {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    ),
  );
}

function run(...args: string[]): Promise<{ status: number | null; out: string; err: string }> {
  const port = (server.address() as AddressInfo).port;
  return new Promise((done) => {
    const p = spawn(process.execPath, [script, "--keep-dropped", ...args], {
      env: {
        PATH: process.env["PATH"],
        GAPMAP_API_URL: `http://127.0.0.1:${port}`,
        ADMIN_SECRET: TEST_ADMIN_KEY,
        RESHAPE_TEST_BUSY_WAIT_MS: "10",
      },
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (c: Buffer) => (out += c.toString()));
    p.stderr.on("data", (c: Buffer) => (err += c.toString()));
    p.on("close", (status) => done({ status, out, err }));
  });
}

const readGate = () => JSON.parse(readFileSync(file, "utf8")) as ReshapeGate;
const judge = (verdict: "right" | "wrong"): ReshapeGate => {
  const g = readGate();
  const done = { ...g, sample: g.sample.map((x) => ({ ...x, verdict })) };
  writeFileSync(file, JSON.stringify(done));
  return done;
};

describe("scripts/agenda-items-reshape.mjs gate", () => {
  it(
    "dry run writes the sample; apply waits for the verdicts, stores the gate, then writes",
    async () => {
      const dry = await run("--gate", file);
      expect(dry.status, dry.err).toBe(0);
      expect(JSON.parse(dry.out)).toMatchObject({
        sectionsLost: 0,
        sectionsByTenant: [{ tenant: "example", moved: 1, gained: 2 }],
      });
      expect(dry.err).toContain(
        "moved 1: example meeting 1 item 2 snapshot 7: OLD => CONSENT AGENDA",
      );
      expect(readGate().sample.map((x) => x.kind)).toEqual(["moved", "gained", "gained"]);
      expect((await run("--gate", file)).err).toContain("name a new gate file");
      pages = [];

      const unread = await run("--apply", "--gate", file);
      expect(unread.status).toBe(2);
      expect(unread.err).toContain("1 sampled moved rows have no verdict; nothing was written");
      judge("wrong");
      expect((await run("--apply", "--gate", file)).status).toBe(2);
      expect((await run("--apply")).err).toContain("--apply needs --gate FILE");
      expect(pages).toEqual([]);
      expect(writes).toEqual([]);

      judge("right");
      const done = await run("--apply", "--gate", file);
      expect(done.status, done.err).toBe(0);
      expect(pages).toEqual([true, false]);
      const { gateId } = JSON.parse(done.out) as { gateId: string };
      expect(objects.has(`gates/agenda-reshape/${gateId}.json`)).toBe(true);
      expect(writes.length).toBeGreaterThan(0);
    },
    SPAWNS_MS,
  );

  it(
    "stops before writing a page with a row changed in another way than judged",
    async () => {
      await run("--gate", file);
      judge("right");
      pages = [];
      // The same counts as the dry run, but another section is replaced.
      sections = ["ANOTHER", null, null];
      const r = await run("--apply", "--gate", file);
      expect(r.status).toBe(1);
      expect(r.out).toContain("1 rows on this page change in a way");
      expect(pages).toEqual([true]);
      expect(writes).toEqual([]);
    },
    SPAWNS_MS,
  );
});

describe("scripts/agenda-items-reshape.mjs --ids", () => {
  const list = (text: string) => {
    const path = join(dir, "ids.txt");
    writeFileSync(path, text);
    return path;
  };

  it(
    "limits the dry run and the write to the list, and needs the same list for both",
    async () => {
      const ids = list("1\n");
      const dry = await run("--gate", file, "--ids", ids);
      expect(dry.status, dry.err).toBe(0);
      expect(JSON.parse(dry.out)).toMatchObject({ limitedTo: 1, scanned: 1, meetingsChanged: 1 });
      expect(readGate()).toMatchObject({ meetingIds: [1], complete: true });
      judge("right");
      const wide = await run("--apply", "--gate", file);
      expect(wide.status).toBe(2);
      expect(wide.err).toContain("not limited to the same meetings; nothing was written");
      expect(writes).toEqual([]);
      const done = await run("--apply", "--gate", file, "--ids", ids);
      expect(done.status, done.err).toBe(0);
      expect(writes.length).toBeGreaterThan(0);
    },
    SPAWNS_MS,
  );

  it(
    "stops before a write when the api does not know the list, at the start or later",
    async () => {
      const ids = list("1\n");
      await run("--gate", file, "--ids", ids);
      judge("right");
      oldApi = () => true;
      const first = await run("--apply", "--gate", file, "--ids", ids);
      expect(first.status).toBe(1);
      expect(first.err).toContain("does not limit a reshape to --ids yet");
      // The probe (limit 1) meets the new api, the pages after it the old one.
      oldApi = (limit) => limit !== 1;
      const later = await run("--apply", "--gate", file, "--ids", ids);
      expect(later.status).toBe(1);
      expect(later.out).toContain("the api stopped limiting the reshape");
      expect(writes).toEqual([]);
    },
    SPAWNS_MS,
  );

  it(
    "refuses a list it cannot read whole, and one with a meeting the reshape does not read",
    async () => {
      for (const text of ["", "1\nx\n", "1,2"]) {
        const r = await run("--gate", file, "--ids", list(text));
        expect(r.status).toBe(2);
        expect(r.err).toContain("--ids needs a file of");
      }
      expect((await run("--gate", file, "--ids", join(dir, "none"))).status).toBe(2);
      expect((await run("--gate", file, "--ids")).status).toBe(2);
      expect((await run("--gate", file, `--ids=${join(dir, "ids.txt")}`)).status).toBe(2);
      expect(pages).toEqual([]);
      const r = await run("--gate", file, "--ids", list("1\n2\n"));
      expect(r.err).toContain("1 of the 2 meetings");
      expect(readGate().complete).toBe(false);
    },
    SPAWNS_MS,
  );
});

describe("scripts/agenda-items-reshape.mjs on a busy database", () => {
  it(
    "waits and goes on; at the third busy answer it stops, and is finished with --resume",
    async () => {
      busy = 2;
      const slow = await run("--gate", file);
      expect(slow.status, slow.err).toBe(0);
      expect(slow.err).toContain("the database is busy (2 of 3)");
      expect(readGate().complete).toBe(true);
      const whole = readGate();

      busy = 3;
      const part = join(dir, "part.json");
      const stop = await run("--gate", part);
      expect(stop.status).toBe(1);
      expect(stop.out).toContain(`resume later with --resume ${part}`);
      // Started past the first meetings: finishing it would call a gate whole that skipped them.
      busy = 3;
      const late = join(dir, "late.json");
      await run("--gate", late, "--after-id", "5000");
      expect((await run("--gate", join(dir, "x.json"), "--resume", late)).err).toContain(
        "its gate can never be whole",
      );
      expect((await run("--gate", join(dir, "x.json"), "--resume", file)).err).toContain(
        "needs the gate file of a dry run that stopped early",
      );
      const rest = join(dir, "rest.json");
      const done = await run("--gate", rest, "--resume", part);
      expect(done.status, done.err).toBe(0);
      expect(JSON.parse(readFileSync(rest, "utf8"))).toEqual(whole);
    },
    SPAWNS_MS,
  );

  it(
    "an apply stops at the third busy answer, says where to resume, and writes the rest then",
    async () => {
      await run("--gate", file);
      judge("right");
      busy = 3;
      const r = await run("--apply", "--gate", file);
      expect(r.status).toBe(1);
      expect(r.out).toContain("resume later with --after-id 0");
      expect(writes).toEqual([]);
      const done = await run("--apply", "--gate", file, "--after-id", "0");
      expect(done.status, done.err).toBe(0);
      expect(writes.length).toBeGreaterThan(0);
    },
    SPAWNS_MS,
  );
});

describe("scripts/agenda-items-reshape.mjs before its first page", () => {
  it(
    "waits for a busy database there too, and stops when it stays busy",
    async () => {
      busyFirst = 2;
      const r = await run("--gate", file);
      expect(r.status, r.err).toBe(0);
      busyFirst = 3;
      const stop = await run("--gate", join(dir, "x.json"));
      expect(stop.status).toBe(1);
      expect(stop.err).toContain("nothing was written; run it again later");
    },
    SPAWNS_MS,
  );

  it(
    "does not start on an api that would lose the verdicts",
    async () => {
      noVerdicts = true;
      const r = await run("--gate", file);
      expect(r.status).toBe(1);
      expect(r.err).toContain("verdicts yet (deploy first)");
      expect(pages).toEqual([]);
    },
    SPAWNS_MS,
  );
});

describe("a direct POST", () => {
  const reshape = (over: object) =>
    post("/admin/agenda-items/reshape", { dry_run: false, keep_dropped: true, ...over });
  const store = (gate: unknown, over: object = {}) =>
    post("/admin/agenda-items/reshape/gate", { gate, keep_dropped: true, ...over });

  it("cannot write without a gate, with one that failed, or in another mode", async () => {
    await run("--gate", file);
    expect((await reshape({})).status).toBe(400);
    expect((await store(readGate())).status).toBe(422);
    expect((await store(judge("wrong"))).status).toBe(422);
    expect((await store(null)).status).toBe(422);
    expect((await store(judge("right"), { platform: "agendacenter" })).status).toBe(400);
    expect((await post("/admin/agenda-items/reshape/gate", {}, "Bearer x")).status).toBe(401);
    expect([...objects.keys()]).toEqual(["answer"]);
    const { gate_id } = await (await store(judge("right"))).json<{ gate_id: string }>();
    expect((await reshape({ gate_id, keep_dropped: false })).status).toBe(400);
    expect((await reshape({ gate_id, platform: "civicclerk" })).status).toBe(400);
    expect((await reshape({ gate_id: gate_id.slice(1) })).status).toBe(400);
    expect(writes).toEqual([]);
  });

  it("cannot write past the meetings its gate is limited to", async () => {
    const path = join(dir, "ids.txt");
    writeFileSync(path, "1");
    await run("--gate", file, "--ids", path);
    const gate = judge("right");
    expect((await store(gate)).status).toBe(422);
    const { gate_id } = await (await store(gate, { meeting_ids: [1] })).json<{ gate_id: string }>();
    for (const over of [{}, { meeting_ids: [2] }, { meeting_ids: [1, 2] }, { meeting_ids: [] }])
      expect((await reshape({ gate_id, ...over })).status).toBe(400);
    expect(writes).toEqual([]);
    expect((await reshape({ gate_id, meeting_ids: [1] })).status).toBe(200);
  });

  it("answers 409 and writes nothing when a row is not as the gate has it", async () => {
    await run("--gate", file);
    const { gate_id } = await (await store(judge("right"))).json<{ gate_id: string }>();
    sections = ["OLD", "OLD", null];
    const r = await reshape({ gate_id });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ meetings_written: 0, next_after_id: 0 });
    expect(writes).toEqual([]);
    sections = ["OLD", null, null];
    expect((await reshape({ gate_id })).status).toBe(200);
    expect(writes.length).toBeGreaterThan(0);
  });
});
