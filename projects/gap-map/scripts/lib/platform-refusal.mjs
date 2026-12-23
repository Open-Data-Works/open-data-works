// The end of a run that may have met a platform refusing us (core/src/platform-refusal.ts), for the
// scripts that ask the meeting platforms.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isRobotsText, isWall, robotsAnswer } from "./polite.mjs";
import { isRefusal, isStrictPlatform, strictRobotsFailure } from "../../core/dist/index.js";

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
    try {
      await api?.("POST", "/admin/meetings/platform-refusal", {
        platform: p,
        script: basename(process.argv[1]),
        refusals: list.slice(0, 50),
      });
    } catch (err) {
      // An api older than this script: the line above still says it.
      process.stderr.write(`platform refusal not recorded: ${err.message}\n`);
    }
  }
  return stopped;
}

/** The refusal in a fetch's result ({failure, robotsRefused?}), or null. */
export const refusalOf = (platform, r) =>
  r.robotsRefused ?? (isRefusal(platform, r.failure) ? r.failure : null);

/**
 * Platforms where a 401, 403 or bot wall in place of robots.txt is still read as "no rules", as a
 * 404 is: nobody had looked at how it normally answers there. The refusing pages themselves still
 * stop a platform. The runs name these answers, and the chief decides from them (2026-12-23).
 */
const ROBOTS_WALL_IS_NO_RULES = new Set(["agendacenter", "legistar"]);
const MAX_ROBOTS_BODY = 5_000;
/** Each host's last robots.txt answer in this run: {platform, origin, status, walled, served, body}. */
const robotsSeen = new Map();

/**
 * {failure, robotsRefused} when a robots.txt answer refuses us, so nothing else is asked on that
 * host; null when it does not (a file, or a 404: no rules). Ask before looking at a 5xx: a challenge
 * page can be one. A 429 says to come back later, so the client itself failed nothing (`no_answer`).
 */
export function robotsRefusal(platform, page, origin) {
  const walled = [401, 403, 429].includes(page.status) || robotsAnswer(page) === "wall";
  robotsSeen.set(origin, {
    ...{ platform, origin, status: page.status, walled, served: false },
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
  if (page.status !== 429 && ROBOTS_WALL_IS_NO_RULES.has(platform)) return null;
  return {
    failure: page.status === 429 ? "no_answer" : `wall_${page.status}`,
    robotsRefused: `robots_wall_${page.status}`,
  };
}

/** The host served a page after its robots.txt was read. */
export function pageServed(origin) {
  const seen = robotsSeen.get(origin);
  if (seen) seen.served = true;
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
  const script = basename(process.argv[1], ".mjs");
  const file = join(
    outDir ?? tmpdir(),
    `robots-${script}-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${process.pid}.jsonl`,
  );
  let kept = `kept in ${file}`;
  try {
    writeFileSync(file, all.map((r) => `${JSON.stringify(r)}\n`).join(""));
  } catch (err) {
    kept = `not kept: ${err.message}`;
  }
  process.stdout.write(`robots.txt answers ${JSON.stringify(counts)}, ${kept}\n`);
  const open = all.filter((r) => r.walled && r.served);
  if (open.length > 0)
    process.stdout.write(
      `robots.txt refused, page served (${open.length}): ${open.map((r) => `${r.origin} ${r.status}`).join(", ")}\n`,
    );
}
