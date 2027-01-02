import { D1_EXPORTING_KIND, latestTakedown } from "@gap-map/core";

/**
 * Public answers kept at the edge, by address: a count or a search asked again within the api's
 * s-maxage (5 minutes, workers/api/src/shared-answers.ts) does not reach the api. The cache lives
 * here because it works on this worker's own domain, and is kept per Cloudflare location.
 */
export const EDGE_CACHED_PATHS: readonly string[] = ["/v1/search", "/v1/explore/count"];

/**
 * What a kept answer tells the browser. Cloudflare rewrites max-age on what the cache returns to the
 * zone's browser setting (4 hours on opendataworks.org, seen 2026-12-24): the api's 60 s again.
 */
export const EDGE_HIT_CACHE_CONTROL = "public, max-age=60";

/** The cache, or null where there is none (tests). */
const edge = (): Cache | null => (typeof caches === "undefined" ? null : caches.default);

export async function edgeCached(
  request: Request,
  load: () => Promise<Response>,
  ctx?: Pick<ExecutionContext, "waitUntil">,
  onError: (err: unknown) => void = () => undefined,
): Promise<Response> {
  const cache = edge();
  const url = new URL(request.url);
  if (!cache || request.method !== "GET" || !EDGE_CACHED_PATHS.includes(url.pathname))
    return load();
  url.searchParams.sort();
  // By address only: a visitor's headers never choose or change what is kept.
  const key = new Request(url.toString());
  const hit = await cache.match(key).catch((err: unknown) => {
    onError(err);
    return undefined;
  });
  if (hit) {
    const res = new Response(hit.body, hit); // the cache's own headers cannot be changed
    res.headers.set("Cache-Control", EDGE_HIT_CACHE_CONTROL);
    return res;
  }
  const res = await load();
  if (res.status !== 200 || !res.headers.get("Cache-Control")?.includes("s-maxage")) return res;
  const put = cache.put(key, res.clone()).catch(onError);
  if (ctx) ctx.waitUntil(put);
  else await put;
  return res;
}

/** Answers kept for the minutes of the daily backup, when the api cannot answer (d1-overload.ts). */
const KEPT_PATHS =
  /^\/v1\/(search|explore\/count|explore\/options|governments\/[A-Za-z0-9]{1,20}(\/meetings)?)$/;
/** No older than a day, as the nightly files. */
export const KEPT_SECONDS = 24 * 60 * 60;
/** On a kept copy: when it was asked for, ISO UTC. */
export const KEPT_AT_HEADER = "X-Kept-Copy-From";

async function isBackup(res: Response): Promise<boolean> {
  if (res.status !== 503) return false;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  return (body as { error_kind?: unknown } | null)?.error_kind === D1_EXPORTING_KIND;
}

/**
 * The api's answer; during the backup, the last good one kept at this Cloudflare location, if any.
 * Never after another failure, and never a copy asked for before the latest takedown: it can hold
 * the removed name. When that time cannot be read, no copy is shown. A page that is gone (404) takes
 * its copy with it.
 */
export async function keptDuringBackup(
  request: Request,
  load: () => Promise<Response>,
  bucket: R2Bucket,
  ctx?: Pick<ExecutionContext, "waitUntil">,
  onError: (err: unknown) => void = () => undefined,
): Promise<Response> {
  const cache = edge();
  const url = new URL(request.url);
  if (!cache || request.method !== "GET" || !KEPT_PATHS.test(url.pathname)) return load();
  if (url.pathname.startsWith("/v1/governments/")) url.search = ""; // it takes no parameters
  url.searchParams.sort();
  // An address of its own, so the copy never answers an ordinary request (edgeCached).
  url.pathname = `/kept${url.pathname}`;
  const key = new Request(url.toString());
  const askedAt = new Date().toISOString();
  const res = await load();
  if (res.status === 200) {
    const copy = new Response(res.clone().body, res);
    copy.headers.set("Cache-Control", `public, s-maxage=${KEPT_SECONDS}`);
    copy.headers.set(KEPT_AT_HEADER, askedAt);
    const put = cache.put(key, copy).catch(onError);
    if (ctx) ctx.waitUntil(put);
    else await put;
    return res;
  }
  if (res.status === 404) {
    const drop = cache.delete(key).catch(onError);
    if (ctx) ctx.waitUntil(drop);
    else await drop;
  }
  if (!(await isBackup(res))) return res;
  const kept = await cache.match(key).catch((err: unknown) => {
    onError(err);
    return undefined;
  });
  if (!kept) return res;
  const takedown = await latestTakedown(bucket).catch((err: unknown) => {
    onError(err);
    return Infinity;
  });
  if (!(Date.parse(kept.headers.get(KEPT_AT_HEADER) ?? "") > takedown)) return res;
  const out = new Response(kept.body, kept);
  out.headers.set("Cache-Control", EDGE_HIT_CACHE_CONTROL);
  return out;
}
