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

/** Answers kept for the minutes when the api cannot answer (the daily backup, core d1-overload.ts). */
const KEPT_PATHS =
  /^\/v1\/(search|explore\/count|explore\/options|governments\/[A-Za-z0-9]{1,20}(\/meetings)?)$/;
/** No older than a day, as the nightly files: a name taken out of a page is not shown for longer. */
export const KEPT_SECONDS = 24 * 60 * 60;
/** On a kept copy: when it was kept, ISO UTC. */
export const KEPT_AT_HEADER = "X-Kept-Copy-From";

/**
 * The api's answer; when it fails (5xx), the last good one kept at this Cloudflare location, if any.
 */
export async function keptOnFailure(
  request: Request,
  load: () => Promise<Response>,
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
  const res = await load();
  if (res.status === 200) {
    const copy = new Response(res.clone().body, res);
    copy.headers.set("Cache-Control", `public, s-maxage=${KEPT_SECONDS}`);
    copy.headers.set(KEPT_AT_HEADER, new Date().toISOString());
    const put = cache.put(key, copy).catch(onError);
    if (ctx) ctx.waitUntil(put);
    else await put;
    return res;
  }
  if (res.status < 500) return res;
  const kept = await cache.match(key).catch((err: unknown) => {
    onError(err);
    return undefined;
  });
  if (!kept) return res;
  const out = new Response(kept.body, kept);
  out.headers.set("Cache-Control", EDGE_HIT_CACHE_CONTROL);
  return out;
}
