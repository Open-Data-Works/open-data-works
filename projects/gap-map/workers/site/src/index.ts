import { isNightlyDate, isNightlyFileName, publishedTopics } from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import { FACTS_PATH, serveFacts } from "./facts.js";
import { FINDINGS_PATH, renderFindingsPage } from "./findings-page.js";
import { TOPICS_FILE, TOPICS_PATH, addTopicsToSitemap, serveTopics } from "./topics-page.js";

const log = createLogger({ service: "gap-map-site" });

export interface Env {
  /** Static files (wrangler.toml [assets]). */
  ASSETS: Fetcher;
  /** Service binding to gap-map-api: the only way this worker reaches data. */
  API_SVC: Fetcher;
  /** R2 bucket civic-exports: the nightly public files (wrangler.toml [[r2_buckets]]). */
  EXPORTS: R2Bucket;
}

/**
 * The only API paths the site forwards: search, coverage counts, the field dictionary, one government, its export. Everything else under
 * /v1 (key-hash, future routes) and all of /admin stay unreachable from the site's address.
 */
export const PUBLIC_API_PATHS: readonly RegExp[] = [
  /^\/v1\/search$/,
  /^\/v1\/coverage$/,
  /^\/v1\/dictionary$/,
  /^\/v1\/governments\/[A-Za-z0-9]{1,20}$/,
  /^\/v1\/governments\/[A-Za-z0-9]{1,20}\/export$/,
  /^\/v1\/governments\/[A-Za-z0-9]{1,20}\/meetings$/,
  // "On the agenda": the api answers 404 while its TOWN_AGENDA switch is off.
  /^\/v1\/governments\/[A-Za-z0-9]{1,20}\/agenda$/,
  // Reports (Desk ruling odw-reports-and-sources-2026-12-20): the public list, and filing one.
  /^\/v1\/reports$/,
  // Explore (Desk spec 2026-12-14): the form's options, a live count, an instant download, and an
  // emailed export's link (a 48-hex token). Requests are the one POST (REQUEST_PATH below).
  /^\/v1\/explore\/(options|count|export)$/,
  /^\/v1\/explore\/download\/[0-9a-f]{48}$/,
  /^\/v1\/explore\/requests$/,
];

/** The paths that take a POST: asking for a large export by email, and filing a report. */
export const POST_PATHS: readonly string[] = ["/v1/explore/requests", "/v1/reports"];
/** Paths that take only a POST (the reports path also serves the public list on GET). */
const POST_ONLY_PATHS: readonly string[] = ["/v1/explore/requests"];

export function isPublicApiPath(pathname: string): boolean {
  return PUBLIC_API_PATHS.some((re) => re.test(pathname));
}

/**
 * The one path the site forwards a POST to: the analytics beacon (core/src/site-events.ts). The
 * api validates, size-caps and rate-limits it; the site only checks the method and path.
 */
export const EVENTS_PATH = "/v1/events";

/**
 * A government page, /g/<id>, or its full meetings list, /g/<id>/meetings, with an optional
 * trailing slash. The browser app reads the id itself.
 */
export const GOVERNMENT_PAGE = /^\/g\/[A-Za-z0-9]{1,20}(\/meetings)?\/?$/;

/** The public reports page (the browser app renders it from GET /v1/reports). */
export const REPORTS_PAGE = /^\/reports\/?$/;

/** /data/<latest|YYYY-MM-DD>/<file>: the nightly public files. */
export const DATA_FILE_PATH = /^\/data\/([^/]+)\/([^/]+)$/;

/** The static sitemap, plus the published topics. */
const SITEMAP_PATH = "/sitemap.xml";

async function serveSitemap(request: Request, env: Env): Promise<Response> {
  const published = publishedTopics(TOPICS_FILE);
  if (!published.length || request.method !== "GET") return env.ASSETS.fetch(request);
  // Asked for plainly: a conditional request could answer 304 for the file without the topics.
  const res = await env.ASSETS.fetch(new Request(new URL(SITEMAP_PATH, request.url)));
  if (!res.ok) return res;
  return new Response(addTopicsToSitemap(await res.text(), published), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const CONTENT_TYPES: Record<string, string> = {
  zip: "application/zip",
  json: "application/json; charset=utf-8",
};

/**
 * Serves one published file from R2. `latest` resolves through latest.json, which the nightly
 * script moves only after every file of a build is stored. Only names the script publishes are
 * served, so a key outside the folder layout is never read.
 */
export async function serveDataFile(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return Response.json(
      { error: "Method not allowed" },
      { status: 405, headers: { Allow: "GET, HEAD" } },
    );
  }
  // The Zenodo record's DOIs (zenodo-deposit.mjs writes it); the Data page shows the concept DOI.
  if (url.pathname === "/data/zenodo.json") {
    try {
      const object =
        request.method === "HEAD"
          ? await env.EXPORTS.head("zenodo.json")
          : await env.EXPORTS.get("zenodo.json");
      if (!object) return Response.json({ error: "Not deposited yet" }, { status: 404 });
      return new Response(request.method === "HEAD" ? null : (object as R2ObjectBody).body, {
        headers: {
          "Content-Type": CONTENT_TYPES["json"]!,
          "Cache-Control": "public, max-age=300",
          "Access-Control-Allow-Origin": "*",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (err) {
      log.error("zenodo state read failed", { error: err, error_kind: "r2_read" });
      return Response.json({ error: "Briefly unavailable. Try again." }, { status: 503 });
    }
  }
  const match = DATA_FILE_PATH.exec(url.pathname);
  const folder = match?.[1];
  const file = match?.[2];
  if (
    !folder ||
    !file ||
    !isNightlyFileName(file) ||
    (folder !== "latest" && !isNightlyDate(folder))
  )
    return Response.json({ error: "Not found" }, { status: 404 });
  try {
    let date = folder;
    if (folder === "latest") {
      const pointer = await env.EXPORTS.get("latest.json");
      const parsed = pointer ? await pointer.json<{ date?: unknown }>() : null;
      if (typeof parsed?.date !== "string" || !isNightlyDate(parsed.date))
        return Response.json({ error: "No data file has been published yet." }, { status: 404 });
      date = parsed.date;
    }
    // A folder is public only once its manifest exists: the script writes the manifest last, so
    // a half-uploaded build (a failed run) is never served.
    if (file !== "manifest.json" && !(await env.EXPORTS.head(`${date}/manifest.json`)))
      return Response.json({ error: "Not found" }, { status: 404 });
    const key = `${date}/${file}`;
    const object =
      request.method === "HEAD" ? await env.EXPORTS.head(key) : await env.EXPORTS.get(key);
    if (!object) return Response.json({ error: "Not found" }, { status: 404 });
    const headers = new Headers({
      "Content-Type": CONTENT_TYPES[file.split(".").pop() ?? ""] ?? "application/octet-stream",
      "Content-Length": String(object.size),
      ETag: object.httpEtag,
      // Short for both: a same-day re-run rewrites its dated folder.
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    });
    if (file.endsWith(".zip")) headers.set("Content-Disposition", `attachment; filename="${file}"`);
    if (folder === "latest") headers.set("X-Data-Date", date);
    return new Response(request.method === "HEAD" ? null : (object as R2ObjectBody).body, {
      headers,
    });
  } catch (err) {
    log.error("data file read failed", { error: err, error_kind: "r2_read", path: url.pathname });
    return Response.json(
      { error: "The data files are briefly unavailable. Try again." },
      { status: 503 },
    );
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // /findings is rendered from the checked-in registry (core/src/findings.ts), not a static file.
    if (url.pathname === FINDINGS_PATH || url.pathname === `${FINDINGS_PATH}/`) {
      if (request.method !== "GET" && request.method !== "HEAD")
        return Response.json(
          { error: "Method not allowed" },
          { status: 405, headers: { Allow: "GET, HEAD" } },
        );
      return new Response(request.method === "HEAD" ? null : renderFindingsPage(), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    // Topic trackers: only those whose hand check passed on the data file in this bundle
    // (core/src/topics.ts). Anything else here is the assets' ordinary 404 page.
    if (url.pathname === TOPICS_PATH || url.pathname.startsWith(`${TOPICS_PATH}/`))
      return serveTopics(request, url) ?? env.ASSETS.fetch(request);
    if (url.pathname === SITEMAP_PATH) return serveSitemap(request, env);
    // The home page's rotating facts: findings from the registry plus live coverage counts.
    if (url.pathname === FACTS_PATH)
      return serveFacts(request, env.API_SVC, (err) =>
        log.error("coverage for facts failed", { error: err, error_kind: "service_binding" }),
      );
    if (REPORTS_PAGE.test(url.pathname))
      return env.ASSETS.fetch(new Request(new URL("/", url), request));
    if (url.pathname.startsWith("/g/")) {
      // The app shell for a well-formed id; any other /g/ path goes to the assets, which have no
      // such file and answer with 404.html and a real 404 status.
      return GOVERNMENT_PAGE.test(url.pathname)
        ? env.ASSETS.fetch(new Request(new URL("/", url), request))
        : env.ASSETS.fetch(request);
    }
    // "/data/" alone is the Data page (the assets redirect it); only a path below it is a file.
    if (url.pathname.startsWith("/data/") && url.pathname !== "/data/")
      return serveDataFile(request, env, url);
    if (!url.pathname.startsWith("/v1/")) return env.ASSETS.fetch(request);
    if (url.pathname === EVENTS_PATH) {
      if (request.method !== "POST") {
        return Response.json(
          { error: "Method not allowed" },
          { status: 405, headers: { Allow: "POST" } },
        );
      }
      return forward(request, env);
    }
    if (!isPublicApiPath(url.pathname))
      return Response.json({ error: "Not found" }, { status: 404 });
    const readOnly = request.method === "GET" || request.method === "HEAD";
    const takesPost = POST_PATHS.includes(url.pathname);
    const postOnly = POST_ONLY_PATHS.includes(url.pathname);
    const allowed = (takesPost && request.method === "POST") || (!postOnly && readOnly);
    if (!allowed) {
      return Response.json(
        { error: "Method not allowed" },
        {
          status: 405,
          headers: { Allow: postOnly ? "POST" : takesPost ? "GET, HEAD, POST" : "GET, HEAD" },
        },
      );
    }
    if (EDGE_CACHED_PATH.test(url.pathname) && request.method === "GET")
      return forwardCached(request, env, ctx, url);
    return forward(request, env);
  },
} satisfies ExportedHandler<Env>;

/**
 * "On the agenda" reads tens of thousands of rows for the largest places, so one answer serves every
 * view from the same Cloudflare location until its own max-age (5 minutes) runs out. The cached copy
 * carries its Age, so a browser does not keep it longer than that either: a name taken down, or the
 * section closed, is gone everywhere within the 5 minutes the page was always allowed.
 */
const EDGE_CACHED_PATH = /^\/v1\/governments\/[A-Za-z0-9]{1,20}\/agenda$/;

async function forwardCached(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  // No query string in the key: the route takes none, and one would get past the cache.
  const key = new Request(new URL(url.pathname, url));
  const hit = await caches.default.match(key).catch((err: unknown) => {
    log.error("edge cache read failed", { error: err, error_kind: "cache" });
    return undefined;
  });
  if (hit) return hit;
  const res = await forward(request, env);
  if (res.status === 200)
    ctx.waitUntil(
      caches.default.put(key, res.clone()).catch((err: unknown) => {
        log.error("edge cache write failed", { error: err, error_kind: "cache" });
      }),
    );
  return res;
}

async function forward(request: Request, env: Env): Promise<Response> {
  try {
    return await env.API_SVC.fetch(request);
  } catch (err) {
    log.error("api call failed", {
      error: err,
      error_kind: "service_binding",
      path: new URL(request.url).pathname,
    });
    return Response.json(
      { error: "The directory is briefly unavailable. Try again." },
      { status: 503 },
    );
  }
}
