import { createLogger } from "@open-data-works/logger";

const log = createLogger({ service: "gap-map-site" });

export interface Env {
  /** Static files (wrangler.toml [assets]). */
  ASSETS: Fetcher;
  /** Service binding to gap-map-api: the only way this worker reaches data. */
  API_SVC: Fetcher;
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
];

export function isPublicApiPath(pathname: string): boolean {
  return PUBLIC_API_PATHS.some((re) => re.test(pathname));
}

/**
 * The one path the site forwards a POST to: the analytics beacon (core/src/site-events.ts). The
 * api validates, size-caps and rate-limits it; the site only checks the method and path.
 */
export const EVENTS_PATH = "/v1/events";

/** A government page: /g/<id>, with an optional trailing slash. The browser app reads the id itself. */
export const GOVERNMENT_PAGE = /^\/g\/[A-Za-z0-9]{1,20}\/?$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/g/")) {
      // The app shell for a well-formed id; any other /g/ path goes to the assets, which have no
      // such file and answer with 404.html and a real 404 status.
      return GOVERNMENT_PAGE.test(url.pathname)
        ? env.ASSETS.fetch(new Request(new URL("/", url), request))
        : env.ASSETS.fetch(request);
    }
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
    if (request.method !== "GET" && request.method !== "HEAD") {
      return Response.json(
        { error: "Method not allowed" },
        { status: 405, headers: { Allow: "GET, HEAD" } },
      );
    }
    if (!isPublicApiPath(url.pathname))
      return Response.json({ error: "Not found" }, { status: 404 });
    return forward(request, env);
  },
} satisfies ExportedHandler<Env>;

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
