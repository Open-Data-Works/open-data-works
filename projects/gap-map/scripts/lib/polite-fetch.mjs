// check-fetch's polite fetcher, shared with the directory pre-pass (directory-dossier.mjs): our
// real User-Agent, robots.txt read and obeyed BEFORE every request (each redirect hop included),
// at least 2 s per host (or its Crawl-delay), walls recorded and never worked around, no cookies
// or credentials. A URL robots.txt disallows is never fetched. See check-fetch.mjs for why.
import {
  allowed,
  isWall,
  parseRobots,
  robotsAnswer,
  sleep,
  MAX_CRAWL_DELAY_MS,
  USER_AGENT,
} from "./polite.mjs";
import { metRefusal } from "./polite-request.mjs";

const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
/** Most bytes read of one answer by default: a meeting video must not fill memory. */
export const MAX_BYTES_DEFAULT = 30_000_000;
/** Only this much of a non-PDF answer is decoded to look for a wall page. */
const WALL_SCAN_BYTES = 65_536;

/**
 * A fetcher with its own robots.txt cache and per-host clock. `politeFetch(url)` returns
 * {outcome, status?, body?, contentType?, finalUrl?, fetchedAt?, blockedUrl?}; outcome is
 * fetched | robots | robots_unreachable | robots_crawl_delay | wall_<status> | http_<status> |
 * no_answer | too_large | too_many_redirects | host_stopped | never_asked.
 *
 * `stopOnRefusal` (use it for any crawl of many pages): the first 401, 403, 429 or wall page from
 * a host, its robots.txt included, ends that host. Every later URL on it, queued or new, answers
 * `host_stopped` and sends nothing. `stopped` seeds the list from an earlier run, so a resumed run
 * does not ask again; `stoppedHosts()` and `robotsLog()` are what a run should save.
 * `stopList` (lib/stop-list.mjs) shares the list with other commands. A `host_stopped` answer
 * carries `stoppedBy`, the status of that first refusal.
 * `serviceOf(host)` names what one refusal ends when many hosts are one service (every tenant of a
 * vendor); `neverAsk(host)` true answers `never_asked`, and `refusedBefore(host)` true
 * (lib/refusing-sites.mjs) `host_stopped`. Both hold on every redirect hop too. (On
 * 2026-12-23 readers told to stop at a refusal went on; a rule in code cannot be missed.)
 */
export function createPoliteFetcher({
  maxBytes = MAX_BYTES_DEFAULT,
  minDelayMs = 0,
  stopOnRefusal = false,
  stopped = {},
  serviceOf = (host) => host,
  stopList = null,
  neverAsk = () => false,
  refusedBefore = () => false,
  shared = null,
} = {}) {
  /** service (a host, by default) -> {status, url, at}: those that refused us. */
  const stops = new Map(Object.entries(stopped).map(([h, why]) => [serviceOf(h), why]));
  /** origin -> {status, at}: what each robots.txt request answered (status null: no answer). */
  const robotsSeen = new Map();
  const stop = (url, status) => {
    const service = serviceOf(new URL(url).host);
    if (!stopOnRefusal || stops.has(service)) return;
    const why = { status, url, at: new Date().toISOString() };
    stops.set(service, why);
    stopList?.add(service, why);
  };
  const robotsByOrigin = new Map();
  const lastHit = new Map();

  async function raw(url, accept) {
    // TIMEOUT_MS bounds the wait for headers and then each pause in the body, not the whole
    // transfer: a 200 MB packet through the egress proxy can take minutes and is not a no_answer.
    const abort = new AbortController();
    let timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    const stillAlive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    };
    let res = null;
    try {
      res = await fetch(url, {
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT, Accept: accept },
        signal: abort.signal,
      });
      stillAlive();
      // Read at most maxBytes + 1 bytes, then stop: a 600 MB meeting video once crashed the run
      // (2026-12-02) when the whole answer was decoded to a string.
      const chunks = [];
      let size = 0;
      let tooLarge = false;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          stillAlive();
          size += value.byteLength;
          if (size > maxBytes) {
            tooLarge = true;
            await reader.cancel().catch(() => undefined);
            break;
          }
          chunks.push(value);
        }
      }
      const buf = Buffer.concat(chunks);
      return { status: res.status, headers: res.headers, buf, tooLarge, size };
    } catch {
      // A refusal is one from its first line, even when its page breaks off or stalls.
      if (stopOnRefusal && res && isWall({ status: res.status, body: "" }))
        return { status: res.status, headers: res.headers, buf: Buffer.alloc(0), size: 0 };
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The origin's robots rules, or {failure}. Read once per origin, before any other request. */
  async function robotsFor(origin, url) {
    if (!robotsByOrigin.has(origin)) {
      const r = await raw(`${origin}/robots.txt`, "text/plain,*/*;q=0.5");
      lastHit.set(origin, Date.now());
      robotsSeen.set(origin, { status: r?.status ?? null, at: new Date().toISOString() });
      const seen = r && { status: r.status, body: r.buf.toString("utf8") };
      if (seen && (isWall({ ...seen, body: "" }) || robotsAnswer(seen) === "wall")) {
        stop(`${origin}/robots.txt`, r.status);
        await shared?.met(url, r.status, true);
        // A plain 401 or 403 here only says there is no robots.txt (polite.mjs robotsAnswer).
        if (robotsAnswer(seen) === "wall") metRefusal(origin, seen);
      }
      let rules;
      if (!r) rules = { failure: "no_answer" };
      else if (r.status >= 500) rules = { failure: "robots_unreachable" };
      else {
        const text = r.buf.toString("utf8");
        rules = parseRobots(r.status === 200 && !/<html/i.test(text.slice(0, 500)) ? text : "");
      }
      robotsByOrigin.set(origin, rules);
    }
    return robotsByOrigin.get(origin);
  }

  // One request at a time per origin, robots.txt included, so callers may run concurrently
  // (directory-dossier.mjs --concurrency) and the per-host spacing still holds.
  const originQueues = new Map();
  function exclusive(origin, fn) {
    const run = (originQueues.get(origin) ?? Promise.resolve()).then(fn);
    originQueues.set(
      origin,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  /** Every hop is checked against its own robots.txt. */
  async function politeFetch(url) {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const origin = new URL(url).origin;
      const step = await exclusive(origin, async () => {
        const refused = () => {
          if (!stopOnRefusal) return null;
          const service = serviceOf(new URL(url).host);
          const why = stops.get(service) ?? stopList?.get(service);
          return why ? { outcome: "host_stopped", stoppedBy: why.status, finalUrl: url } : null;
        };
        if (neverAsk(new URL(url).host)) return { done: { outcome: "never_asked", finalUrl: url } };
        if (refusedBefore(new URL(url).host))
          return { done: { outcome: "host_stopped", stoppedBy: 403, finalUrl: url } };
        if (await shared?.closed(url)) return { done: { outcome: "host_stopped", finalUrl: url } };
        const before = refused();
        if (before) return { done: before };
        const robots = await robotsFor(origin, url);
        const atRobots = refused();
        if (atRobots) return { done: atRobots };
        if (robots.failure) return { done: { outcome: robots.failure } };
        if (robots.delayMs > MAX_CRAWL_DELAY_MS) return { done: { outcome: "robots_crawl_delay" } };
        if (!allowed(robots, url))
          return { done: { outcome: "robots", blockedUrl: url, finalUrl: url } };
        const wait = (lastHit.get(origin) ?? 0) + Math.max(robots.delayMs, minDelayMs) - Date.now();
        if (wait > 0) await sleep(wait);
        // Another origin of the same service may have been refused while this one waited.
        const meanwhile = refused();
        if (meanwhile) return { done: meanwhile };
        const res = await raw(url, "text/html,application/pdf,application/json,*/*;q=0.8");
        lastHit.set(origin, Date.now());
        // Judged inside the queue, so a request already waiting for this host is not sent.
        if (res && isWall({ status: res.status, body: wallText(res) })) {
          metRefusal(url, { status: res.status, body: wallText(res) });
          stop(url, res.status);
          await shared?.met(url, res.status);
        } else if (res && res.status < 500) await shared?.answered(url);
        return { r: res };
      });
      if (step.done) return step.done;
      const r = step.r;
      const fetchedAt = new Date().toISOString();
      if (!r) return { outcome: "no_answer" };
      const location = r.headers.get("location");
      if (r.status >= 300 && r.status < 400 && location) {
        url = new URL(location, url).toString();
        continue;
      }
      const contentType = r.headers.get("content-type") ?? "";
      const text = wallText(r);
      // finalUrl: the address that answered, after redirects (a stale domain may now redirect
      // to someone else's wall).
      if (isWall({ status: r.status, body: text }))
        return { outcome: `wall_${r.status}`, finalUrl: url };
      if (r.status !== 200) return { outcome: `http_${r.status}`, status: r.status, finalUrl: url };
      if (r.tooLarge) return { outcome: "too_large", finalUrl: url, bytes: r.size };
      return {
        outcome: "fetched",
        status: 200,
        body: r.buf,
        contentType,
        finalUrl: url,
        fetchedAt,
      };
    }
    return { outcome: "too_many_redirects" };
  }

  return {
    politeFetch,
    stoppedHosts: () => Object.fromEntries(stops),
    robotsLog: () => Object.fromEntries(robotsSeen),
  };
}

/** The part of an answer read to look for a wall page: nothing of a PDF, video or office file. */
function wallText(r) {
  const contentType = r.headers.get("content-type") ?? "";
  return /pdf|octet-stream|video|audio|officedocument|msword/i.test(contentType)
    ? ""
    : r.buf.subarray(0, WALL_SCAN_BYTES).toString("utf8");
}

/** The file extension a fetched answer is saved under, so a reader picks the right converter. */
export function extensionOf(contentType, url) {
  if (/pdf/i.test(contentType)) return "pdf";
  if (/wordprocessingml/i.test(contentType)) return "docx";
  if (/msword/i.test(contentType)) return "doc";
  if (/json/i.test(contentType)) return "json";
  if (/html|text\/plain/i.test(contentType)) return "html";
  const fromUrl = /\.(pdf|docx?|rtf|odt|txt|mp4|mp3)$/i.exec(new URL(url).pathname)?.[1];
  return fromUrl ? fromUrl.toLowerCase() : "bin";
}
