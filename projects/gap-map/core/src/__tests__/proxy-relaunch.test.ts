// scripts/lib/proxy-relaunch.mjs: with a proxy configured, a script runs itself again with
// NODE_USE_ENV_PROXY=1. The outer process must relay signals to that child and end the way it
// ended (tasks/odw-scripts-signal-forward: under spawnSync a SIGTERM to the outer process left the
// child running). Runs a fixture script as a real child process; the dummy proxy is never used.
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib");
const DIR = mkdtempSync(join(tmpdir(), "gapmap-relaunch-"));
const FIXTURE = join(DIR, "fixture.mjs");

// Imports the relaunch twice (via admin.mjs and directly), as a script importing admin.mjs and
// polite.mjs does. Modes: `exit` exits 7; `plain` has no handlers; `graceful` stops through
// onStopSignal like agenda-rollcalls.mjs (`selfstop` is already stopping, through markStopping): exit 3 300 ms (or argv[3] ms) after the first stop, 99 at once on a
// second. It also logs every raw delivery, to show when a signal did arrive twice.
writeFileSync(
  FIXTURE,
  `import ${JSON.stringify(pathToFileURL(join(LIB, "admin.mjs")).href)};
import { markStopping, onStopSignal } from ${JSON.stringify(pathToFileURL(join(LIB, "proxy-relaunch.mjs")).href)};
const mode = process.argv[2];
if (mode === "graceful") {
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.stdout.write("raw " + s + "\\n"));
  onStopSignal((s, n) => {
    process.stdout.write("stop " + s + " " + n + "\\n");
    if (n > 1) process.exit(99);
    setTimeout(() => process.exit(3), Number(process.argv[3] ?? 300));
  });
}
if (mode === "selfstop") {
  // Winding down on its own (like agenda-rollcalls at --max-minutes): exit 4 in 1.5 s.
  markStopping();
  setTimeout(() => process.exit(4), 1500);
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.stdout.write("raw " + s + "\\n"));
}
// Ready only once its handlers are in place.
process.stdout.write("ready " + process.pid + " flag=" + (process.env.NODE_USE_ENV_PROXY ?? "") + " parentEnv=" + (process.env.GAPMAP_RELAUNCH_PARENT ?? "") + "\\n");
if (mode === "exit") process.exit(7);
setInterval(() => {}, 1000);
`,
);

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

interface Run {
  proc: ChildProcessWithoutNullStreams;
  out: () => string;
  /** pid of the relaunched script, once it has printed its ready line. */
  ready: Promise<number>;
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function run(mode: string, opts: { group?: boolean } = {}): Run {
  const env: NodeJS.ProcessEnv = { ...process.env, HTTPS_PROXY: "http://127.0.0.1:9" };
  delete env.NODE_USE_ENV_PROXY;
  delete env.GAPMAP_RELAUNCH_PARENT;
  const proc = spawn(process.execPath, [FIXTURE, ...mode.split(" ")], {
    env,
    detached: opts.group ?? false,
  });
  let out = "";
  const ready = new Promise<number>((done, fail) => {
    proc.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      const m = /ready (\d+)/.exec(out);
      if (m) done(Number(m[1]));
    });
    proc.on("close", () => fail(new Error(`exited before ready: ${out}`)));
  });
  ready.catch(() => undefined);
  proc.stderr.on("data", (d: Buffer) => (out += d.toString()));
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((d) =>
    proc.on("close", (code, signal) => d({ code, signal })),
  );
  return { proc, out: () => out, ready, done };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number, ms = 3000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !alive(pid);
}

describe("proxy relaunch (scripts/lib/proxy-relaunch.mjs)", { timeout: 30_000 }, () => {
  it("runs the script once, in a child with the proxy flag, and passes its exit code on", async () => {
    const r = run("exit");
    const pid = await r.ready;
    expect(await r.done).toEqual({ code: 7, signal: null });
    expect(pid).not.toBe(r.proc.pid);
    expect(r.out().match(/ready /g)).toHaveLength(1); // the parent never ran the script body
    expect(r.out()).toMatch(/flag=1 parentEnv=\n/); // the marker is not passed further down
  }, 15_000);

  it("relays SIGTERM to the child, once, and exits with the child's code", async () => {
    const r = run("graceful");
    const pid = await r.ready;
    r.proc.kill("SIGTERM");
    expect(await r.done).toEqual({ code: 3, signal: null });
    expect(r.out().match(/raw SIGTERM/g)).toHaveLength(1);
    expect(r.out()).toContain("stop SIGTERM 1");
    expect(await gone(pid)).toBe(true);
  }, 15_000);

  it("a Ctrl-C to the whole process group arrives twice and counts as one stop", async () => {
    const r = run("graceful", { group: true });
    const pid = await r.ready;
    process.kill(-(r.proc.pid ?? 0), "SIGINT");
    expect(await r.done).toEqual({ code: 3, signal: null });
    // The terminal's and the relayed one (the kernel merges them if both land before the child
    // runs its handler).
    expect(r.out().match(/raw SIGINT/g)?.length).toBeGreaterThanOrEqual(1);
    expect(r.out()).toContain("stop SIGINT 1");
    expect(r.out()).not.toContain("stop SIGINT 2");
    expect(await gone(pid)).toBe(true);
  }, 15_000);

  it("pkill -f (a signal to both processes) counts as one stop", async () => {
    const r = run("graceful");
    const pid = await r.ready;
    process.kill(pid, "SIGTERM");
    r.proc.kill("SIGTERM");
    expect(await r.done).toEqual({ code: 3, signal: null });
    expect(r.out()).not.toContain("stop SIGTERM 2");
  }, 15_000);

  it("a second stop after the repeat window still means exit now", async () => {
    const r = run("graceful 5000");
    await r.ready;
    r.proc.kill("SIGTERM");
    await new Promise((d) => setTimeout(d, 1300));
    r.proc.kill("SIGINT");
    expect(await r.done).toEqual({ code: 99, signal: null });
    expect(r.out()).toContain("stop SIGTERM 1");
    expect(r.out()).toContain("stop SIGINT 2");
  }, 15_000);

  it("ends by the same signal when the child is killed by it", async () => {
    const r = run("plain");
    const pid = await r.ready;
    r.proc.kill("SIGINT");
    expect(await r.done).toEqual({ code: null, signal: "SIGINT" });
    expect(await gone(pid)).toBe(true);
  }, 15_000);

  it("relays SIGHUP too (a closed terminal)", async () => {
    const r = run("plain");
    const pid = await r.ready;
    r.proc.kill("SIGHUP");
    expect(await r.done).toEqual({ code: null, signal: "SIGHUP" });
    expect(await gone(pid)).toBe(true);
  }, 15_000);

  it("the child stops itself (SIGTERM, once) when the parent dies without relaying", async () => {
    const r = run("graceful");
    const pid = await r.ready;
    r.proc.kill("SIGKILL");
    await r.done; // closes once the child, which shares the parent's stdout, has exited too
    expect(await gone(pid, 5000)).toBe(true);
    expect(r.out()).toContain("stop SIGTERM 1");
    expect(r.out()).not.toContain("stop SIGTERM 2");
  }, 15_000);

  it("a child already stopping on its own is not signalled when the parent dies", async () => {
    const r = run("selfstop");
    const pid = await r.ready;
    r.proc.kill("SIGKILL");
    await r.done;
    expect(await gone(pid, 5000)).toBe(true);
    expect(r.out()).not.toContain("raw SIGTERM");
  }, 15_000);

  it("SIGTERM then SIGKILL to the parent: the child finishes its first, graceful stop", async () => {
    const r = run("graceful");
    const pid = await r.ready;
    r.proc.kill("SIGTERM");
    await new Promise((d) => setTimeout(d, 50));
    r.proc.kill("SIGKILL");
    await r.done;
    expect(await gone(pid, 5000)).toBe(true);
    expect(r.out()).toContain("stop SIGTERM 1");
    expect(r.out()).not.toContain("stop SIGTERM 2");
  }, 15_000);
});
