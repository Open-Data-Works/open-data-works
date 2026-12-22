// The reshape script's gate, run as a process. Here and not in core: the script reads core/dist,
// which turbo builds before this package's tests.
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

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../scripts/agenda-items-reshape.mjs",
);
const loss = (id: string) => ({
  meetingId: 1,
  vendorItemId: id,
  snapshotId: 7,
  tenant: "example",
  before: "SECTION",
});

let server: Server;
let dir: string;
let file: string;
/** dry_run of every page the script asked for, after its probe. */
let pages: boolean[];
let lost: ReturnType<typeof loss>[];
let moved: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "gate-"));
  file = join(dir, "gate.json");
  pages = [];
  lost = [loss("a"), loss("b")];
  moved = 0;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const ask = JSON.parse(body) as { limit: number; dry_run: boolean };
      if (ask.limit !== 1) pages.push(ask.dry_run);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          scanned: 1,
          notFinal: 0,
          unreadable: 0,
          meetingsChanged: 1,
          rowsChanged: lost.length,
          rowsDropped: 0,
          rowsKept: 0,
          rowsListed: 0,
          keptIds: [],
          samples: [],
          sectionMoves: [{ tenant: "example", lost: lost.length, moved, gained: 0, dropped: 0 }],
          lostSections: lost,
          nextAfterId: null,
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});

afterEach(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function run(...args: string[]): Promise<{ status: number | null; out: string; err: string }> {
  const port = (server.address() as AddressInfo).port;
  return new Promise((done) => {
    const p = spawn(process.execPath, [script, "--keep-dropped", ...args], {
      env: {
        PATH: process.env["PATH"],
        GAPMAP_API_URL: `http://127.0.0.1:${port}`,
        ADMIN_SECRET: "x",
      },
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (c: Buffer) => (out += c.toString()));
    p.stderr.on("data", (c: Buffer) => (err += c.toString()));
    p.on("close", (status) => done({ status, out, err }));
  });
}

function judge(verdict: "right" | "wrong"): void {
  const g = JSON.parse(readFileSync(file, "utf8")) as ReshapeGate;
  writeFileSync(file, JSON.stringify({ ...g, sample: g.sample.map((x) => ({ ...x, verdict })) }));
}

describe("scripts/agenda-items-reshape.mjs gate", () => {
  it("dry run writes the sample; apply waits for the verdicts, then writes", async () => {
    const dry = await run("--gate", file);
    expect(dry.status, dry.err).toBe(0);
    expect(JSON.parse(dry.out)).toMatchObject({
      sectionsLost: 2,
      sectionsByTenant: [{ tenant: "example", lost: 2 }],
    });
    expect(dry.err).toContain("lost 2: example meeting 1 item");
    expect((await run("--gate", file)).err).toContain("name a new gate file");
    pages = [];

    const unread = await run("--apply", "--gate", file);
    expect(unread.status).toBe(2);
    expect(unread.err).toContain("2 sampled losses have no verdict; nothing was written");
    judge("wrong");
    expect((await run("--apply", "--gate", file)).status).toBe(2);
    expect((await run("--apply")).err).toContain("--apply needs --gate FILE");
    expect(pages).toEqual([]);

    judge("right");
    const done = await run("--apply", "--gate", file);
    expect(done.status, done.err).toBe(0);
    expect(pages).toEqual([true, false]);
  });

  it("stops before writing a page with a loss the dry run did not list", async () => {
    await run("--gate", file);
    judge("right");
    pages = [];
    lost = [...lost, loss("c")];
    const r = await run("--apply", "--gate", file);
    expect(r.status).toBe(1);
    expect(r.out).toContain("1 rows on this page lose a section");
    expect(pages).toEqual([true]);
  });

  it("stops before writing more moved sections than the dry run counted", async () => {
    lost = [];
    await run("--gate", file);
    pages = [];
    moved = 500;
    const r = await run("--apply", "--gate", file);
    expect(r.status).toBe(1);
    expect(r.out).toContain("more sections change than the gate's dry run counted in example");
    expect(pages).toEqual([true]);
  });
});
