/**
 * Public answers kept at the edge, by address: a count or a search asked again within the api's
 * s-maxage (5 minutes, workers/api/src/shared-answers.ts) does not reach the api. The cache lives
 * here because it works on this worker's own domain, and is kept per Cloudflare location.
 */
export const EDGE_CACHED_PATHS: readonly string[] = ["/v1/search", "/v1/explore/count"];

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
  if (hit) return hit;
  const res = await load();
  if (res.status !== 200 || !res.headers.get("Cache-Control")?.includes("s-maxage")) return res;
  const put = cache.put(key, res.clone()).catch(onError);
  if (ctx) ctx.waitUntil(put);
  else await put;
  return res;
}
