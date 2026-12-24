// The end of a run that may have met a platform refusing us (core/src/platform-refusal.ts), for the
// scripts that ask the meeting platforms.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { adminClient, hasAdmin } from "./admin.mjs";
import { withRetry, withoutExportWait } from "./retry.mjs";
import { isRobotsText, isWall, robotsAnswer } from "./polite.mjs";
import {
  OWN_SITE_PLATFORM,
  RefusalStop,
  SHARED_API_HOST,
  SHARED_API_PLATFORM,
  isRefusal,
  isStrictPlatform,
  remembersRefusals,
  strictRobotsFailure,
  urlMatchesTenant,
} from "../../core/dist/index.js";

const REREAD_STATE_MS = 5 * 60_000;

const script = () => basename(process.argv[1]);

const REMEMBERED = `${SHARED_API_PLATFORM} and ${OWN_SITE_PLATFORM}`;
function leaveRemembered(refusals) {
  for (const p of [SHARED_API_PLATFORM, OWN_SITE_PLATFORM]) refusals.leave(p);
}

/**
 * The run's RefusalStop. Where refusals are remembered (core client-refusals.ts) it starts with who
 * refused an earlier run, ours or another session's, and writes each new refusal down at once,
 * so it holds even when this run is killed. In a dry run too: it asks the platform all the same.
 * Without a key for our api nobody can say who refused, and that platform is not asked.
 */
export async function startRefusals(args) {
  const admin = hasAdmin(args) ? adminClient(args) : null;
  const api = (method, path, body) =>
    withRetry(`${method} ${path}`, () => admin(method, path, body));
  const record = async (platform, path, body) => {
    try {
      await api("POST", `/admin/meetings/${path}`, body);
    } catch (err) {
      // Not written down, the next run would ask again: ask nobody else either, and say so.
      refusals.leave(platform);
      process.exitCode = 1;
      process.stderr.write(`PROBLEM a refusal by ${platform} was not recorded: ${err.message}\n`);
    }
  };
  const refusals = new RefusalStop({
    onClient: (platform, client, reason) => {
      process.stdout.write(
        `${platform} ${client} refused us (${reason}): left alone from now on\n`,
      );
      return record(platform, "client-refusal", { platform, client, reason, script: script() });
    },
    onStop: (platform) =>
      record(platform, "platform-refusal", {
        platform,
        script: script(),
        refusals: refusals.refusals(platform).slice(0, 50),
        passed_on: refusals.passedOn(platform).slice(0, 50),
      }),
  });
  if (!admin) {
    leaveRemembered(refusals);
    process.stderr.write(
      `${REMEMBERED} are not asked: without GAPMAP_API_URL and ADMIN_SECRET nobody can say which clients refused us\n`,
    );
    return refusals;
  }
  const read = async (first) => {
    const { closed, clients, again } = await api("GET", "/admin/meetings/client-refusals");
    for (const c of closed) {
      if (refusals.stopped(c.platform)) continue;
      refusals.leave(c.platform);
      process.stdout.write(`${c.platform} refused us: not asked before ${c.until}\n`);
    }
    for (const c of clients)
      if (!refusals.refused(c.platform, c.client)) refusals.leave(c.platform, c.client);
    // An api older than this script does not say.
    for (const c of again ?? []) refusals.expect(c.platform, c.client);
    if (first && clients.length > 0)
      process.stdout.write(`${clients.length} clients refused us in the last days: not asked\n`);
  };
  await read(true);
  // A hand check in another session may be refused while a long load goes on. A failed look is made
  // up for by the next.
  setInterval(
    () => void withoutExportWait(() => read(false)).catch(() => undefined),
    REREAD_STATE_MS,
  ).unref();
  return refusals;
}

/**
 * Puts back what no answer settled, says which platforms were stopped and records each once.
 * `api` is null in a dry run, which has an `outDir`. Returns the stopped platforms.
 */
export async function endRefusals(refusals, api, outDir) {
  reportRobots(outDir);
  await refusals.settle();
  const unsettled = refusals.drop();
  const stopped = refusals.platforms();
  for (const [p, n] of Object.entries(unsettled))
    if (!stopped.includes(p))
      process.stdout.write(
        `${p}: ${n} refusals at the end of the run with no answer after them: not recorded, still due\n`,
      );
  for (const p of stopped) {
    const list = refusals.refusals(p);
    process.stdout.write(
      `PROBLEM ${p} refused us (${list.map((r) => `${r.tenant} ${r.reason}`).join(", ")}): not asked again in this run; recorded for the platform, not for its sources\n`,
    );
    // Recorded when it happened (startRefusals).
    if (remembersRefusals(p)) continue;
    try {
      await api?.("POST", "/admin/meetings/platform-refusal", {
        platform: p,
        script: script(),
        refusals: list.slice(0, 50),
      });
    } catch (err) {
      // An api older than this script: the line above still says it.
      process.stderr.write(`platform refusal not recorded: ${err.message}\n`);
    }
  }
  return stopped;
}

/** The client an address belongs to, where refusals are remembered: {platform, client}, or null. */
function clientAt(url) {
  const { hostname, origin, pathname } = new URL(url);
  // /v1/<client>/…
  if (hostname === SHARED_API_HOST)
    return { platform: SHARED_API_PLATFORM, client: pathname.split("/")[2]?.toLowerCase() ?? "" };
  // A website's AgendaCenter pages; its other pages are another reader's (essentials).
  return urlMatchesTenant(OWN_SITE_PLATFORM, origin, url)
    ? { platform: OWN_SITE_PLATFORM, client: origin }
    : null;
}

/**
 * For createPoliteFetcher in a hand check: who may not be asked, and where a refusal is written down.
 * Our api is asked when an address or a redirect first leads to such a client (clientAt).
 */
export function clientRefusals(args) {
  let started = null;
  const start = () =>
    (started ??= startRefusals(args).catch((err) => {
      process.exitCode = 1;
      process.stderr.write(`${REMEMBERED} are not asked: ${err.message}\n`);
      const none = new RefusalStop();
      leaveRemembered(none);
      return none;
    }));
  return {
    async closed(url) {
      const at = clientAt(url);
      if (!at) return false;
      const refusals = await start();
      return refusals.stopped(at.platform) || refusals.refused(at.platform, at.client);
    },
    /**
     * A website answered, so the refusals before it were their sites' own. On the shared host a hand
     * check never looked at that: there every refusal counts.
     */
    async answered(url) {
      const at = clientAt(url);
      if (at?.platform !== OWN_SITE_PLATFORM) return;
      (await start()).note(at.platform, at.client, null);
    },
    /** `url` was wanted, and it or its robots.txt answered with a refusal. */
    async met(url, status, robots = false) {
      const at = clientAt(url);
      if (!at) return;
      const refusals = await start();
      // A shared host's robots.txt is the vendor's, not the client's.
      const client = robots && at.platform === SHARED_API_PLATFORM ? "robots.txt" : at.client;
      refusals.note(at.platform, client, `${robots ? "robots_" : ""}wall_${status}`);
      await refusals.settle();
    },
  };
}

/** The refusal in a fetch's result ({failure, robotsRefused?}), or null. */
export const refusalOf = (platform, r) =>
  r.robotsRefused ?? (isRefusal(platform, r.failure) ? r.failure : null);

const MAX_ROBOTS_BODY = 5_000;
/** Each host's last robots.txt answer in this run: {platform, origin, status, walled, body}. */
const robotsSeen = new Map();

/**
 * {failure, robotsRefused} when a robots.txt answer refuses us, so nothing else is asked on that
 * host; null when it does not (a file, or a 404: no rules). Ask before looking at a 5xx: a challenge
 * page can be one. A 429 says to come back later, so the client itself failed nothing (`no_answer`).
 */
export function robotsRefusal(platform, page, origin) {
  const walled = [401, 403, 429].includes(page.status) || robotsAnswer(page) === "wall";
  robotsSeen.set(origin, {
    ...{ platform, origin, status: page.status, walled },
    body: page.body.slice(0, MAX_ROBOTS_BODY),
  });
  const strict = strictRobotsFailure(platform, {
    status: page.status,
    isFile: isRobotsText(page),
    wall: isWall(page),
    body: page.body,
  });
  if (strict)
    return {
      failure: strict,
      robotsRefused: strict.startsWith("wall_") ? `robots_${strict}` : strict,
    };
  if (isStrictPlatform(platform) || !walled) return null;
  return {
    failure: page.status === 429 ? "no_answer" : `wall_${page.status}`,
    robotsRefused: `robots_wall_${page.status}`,
  };
}

/** Says how the hosts' robots.txt answered, and keeps every answer in a file beside the run's output. */
function reportRobots(outDir) {
  if (robotsSeen.size === 0) return;
  const all = [...robotsSeen.values()];
  const counts = {};
  for (const r of all) {
    const key = `${r.platform} ${r.status}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const name = basename(process.argv[1], ".mjs");
  const file = join(
    outDir ?? tmpdir(),
    `robots-${name}-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${process.pid}.jsonl`,
  );
  let kept = `kept in ${file}`;
  try {
    writeFileSync(file, all.map((r) => `${JSON.stringify(r)}\n`).join(""));
  } catch (err) {
    kept = `not kept: ${err.message}`;
  }
  process.stdout.write(`robots.txt answers ${JSON.stringify(counts)}, ${kept}\n`);
}
