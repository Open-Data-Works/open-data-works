// The setup of the test files that run a loader or crawler as a child process (*-script(s).test.ts):
// a copy of the scripts with core's build beside it, and a way to run one. Call scriptRig() at the
// top of the file. Never the scripts folder itself (script-tree.ts says why).
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { endRunMarker, holdRunMarker, parseRunMarker, type RunMarkerInput } from "../run-marker.js";
import type { ClientRefusals } from "../client-refusals.js";
import { copyCoreBuild } from "./script-tree.js";
import { migratedD1 } from "./sqlite-d1.js";

const CORE = resolve(__dirname, "../..");

/** The environment without the egress proxy, so fetches reach 127.0.0.1 directly. */
export function localEnv(): NodeJS.ProcessEnv {
  // The link sweep waits 10 s between two requests to one site: a test sets its own time.
  const env: NodeJS.ProcessEnv = { GAPMAP_LINK_SITE_DELAY_MS: "0", ...process.env };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  return env;
}

export function runNode(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
  onStart: (kill: (signal: NodeJS.Signals) => void) => void = () => {},
): Promise<{ code: number | null; stdout: string; stderr: string; ms: number }> {
  const t0 = Date.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...localEnv(), ...env } });
    onStart((signal) => void child.kill(signal));
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("close", (code) => done({ code, stdout, stderr, ms: Date.now() - t0 }));
  });
}

export interface ScriptRig {
  /** <tmp>/scripts (a copy of projects/gap-map/scripts) next to <tmp>/core/dist. */
  TREE: string;
  SCRIPTS: string;
  /** The database behind answersRunMarker, once the file's tests run. */
  markers: () => Awaited<ReturnType<typeof migratedD1>>;
  /**
   * Answers a script's run marker calls as the api does, on one real database for all of a file's
   * tests: a script that ends without giving the marker back stops the next one here.
   */
  answersRunMarker: (req: IncomingMessage, res: ServerResponse) => boolean;
  /**
   * Who may not be asked (core client-refusals.ts), as answersRunMarker tells a script, and the
   * refusals it was sent. Emptied before each test.
   */
  refusals: ClientRefusals & { sent: Record<string, unknown>[] };
  /**
   * The environment of a dry run: our api's key, and an api that answers answersRunMarker only.
   * Without them Legistar and AgendaCenter are not asked.
   */
  keyed: () => NodeJS.ProcessEnv;
}

/** Registers the file's setup and teardown. */
export function scriptRig(): ScriptRig {
  const TREE = mkdtempSync(join(tmpdir(), "gapmap-scripts-"));
  const SCRIPTS = join(TREE, "scripts");
  let markers: Awaited<ReturnType<typeof migratedD1>>;
  let api: Server;
  beforeAll(async () => {
    cpSync(resolve(CORE, "../scripts"), SCRIPTS, { recursive: true });
    copyCoreBuild(join(TREE, "core"));
    markers = await migratedD1();
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      res.statusCode = 404;
      res.end("{}");
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  }, 60_000);
  afterAll(() => {
    api.closeAllConnections();
    api.close();
    rmSync(TREE, { recursive: true, force: true });
  });
  const refusals: ScriptRig["refusals"] = { closed: [], clients: [], again: [], sent: [] };
  beforeEach(() => void Object.assign(refusals, { closed: [], clients: [], again: [], sent: [] }));

  const answersRunMarker = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url === "/admin/meetings/client-refusals") {
      res.setHeader("content-type", "application/json");
      const { closed, clients, again } = refusals;
      res.end(JSON.stringify({ closed, clients, again }));
      return true;
    }
    if (req.url === "/admin/meetings/client-refusal") {
      let sent = "";
      req.on("data", (d: Buffer) => (sent += d.toString()));
      req.on("end", () => {
        refusals.sent.push(JSON.parse(sent) as Record<string, unknown>);
        res.setHeader("content-type", "application/json");
        res.end('{"recorded":true}');
      });
      return true;
    }
    if (req.url === "/admin/server-use") {
      req.resume(); // no other run is on
      res.setHeader("content-type", "application/json");
      res.end('{"others":{}}');
      return true;
    }
    if (!req.url?.startsWith("/admin/run-marker")) return false;
    const { db } = markers;
    let text = "";
    req.on("data", (d: Buffer) => (text += d.toString()));
    req.on("end", () => {
      const input = parseRunMarker(JSON.parse(text)) as RunMarkerInput;
      void (
        req.url!.endsWith("/end")
          ? endRunMarker(db, input.runId, new Date())
          : holdRunMarker(db, input, new Date())
      ).then((answer) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(answer));
      });
    });
    return true;
  };
  const keyed = () => ({
    ADMIN_SECRET: "x",
    GAPMAP_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
  });
  return { TREE, SCRIPTS, markers: () => markers, answersRunMarker, refusals, keyed };
}
