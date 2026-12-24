import {
  MAX_CRAWL_DELAY_MS,
  PoliteGetter,
  siteSlots,
  type PoliteOptions,
  type RobotsRefusal,
} from "@gap-map/core/polite-get";
import {
  REFUSAL_RETRY_DAYS,
  isRefusalStatus,
  isSiteRefusal,
  isWorkerBlocked,
  siteHostOf,
  type SiteRefusal,
} from "@gap-map/core";

/** The api's entrypoint of that name (workers/api/src/site-refusals.ts). */
export interface SiteRefusals {
  refusing(): Promise<string[]>;
  note(met: { url: string; status?: number; body?: string; byHeader?: boolean }): Promise<void>;
}

export interface Env {
  OAUTH_KV: KVNamespace;
  API_SVC: Fetcher;
  SITE_REFUSALS: SiteRefusals;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function err(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

// ── Diagnostic URL fetch (runs in mcp; no api/data involved) ─────────────────
// This worker has network egress; the agent's container does not. This helper
// lets the agent inspect raw vendor-directory responses (Socrata, ArcGIS) to
// find/validate the correct endpoints. It touches no D1 or queue, so it lives
// entirely in mcp rather than as an api admin route — gated by mcp's OAuth, with
// no public surface. SSRF guards below keep it from reaching internal hosts.

// 15MB — comfortably fits a full Socrata catalog page (limit=1000 ≈ 10MB) so the
// diagnostic tool can pull and parse real pages, not just peek. The harness spills
// large tool results to a file, and a Worker has ~128MB memory, so this is safe.
const MAX_FETCH_BODY = 15_000_000;

// Blocks loopback / private / link-local / metadata / single-label hosts so an
// authenticated caller cannot pivot to internal services.
function isBlockedFetchHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$|\.+$/g, "");
  if (!h.includes(".") && !h.includes(":")) return true; // bare label, e.g. "localhost"
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".local")
  )
    return true;
  // IPv6 only (fcc.gov and fda.gov are not addresses): unspecified and loopback, link-local, private,
  // and any IPv4 address written as IPv6.
  if (h.includes(":") && /^(::|fe[89ab]|f[cd]|64:ff9b:)/.test(h)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local + cloud metadata
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }
  return false;
}

const guardedFetch: typeof fetch = (input, init) => {
  const at = new URL(input instanceof Request ? input.url : input);
  if (isBlockedFetchHost(at.hostname))
    return Promise.reject(new Error(`host not allowed (private/internal): ${at.hostname}`));
  return fetch(input, init);
};

/**
 * No request starts later than this. Right after another call, robots.txt and the page each wait
 * one Crawl-delay.
 */
const FETCH_BUDGET_MS = 2 * MAX_CRAWL_DELAY_MS + 5_000;

const REFUSAL_TEXT: Record<RobotsRefusal, string> = {
  disallowed: "the site's robots.txt does not allow us this address",
  robots_unreachable: "the site's robots.txt answered with a server error, so nothing may be read",
  crawl_delay: "the site's robots.txt asks for a longer wait than we make",
};

/** `politeOptions` is for tests: no real waiting. */
export async function safeFetch(
  args: Record<string, unknown>,
  refusals: SiteRefusals,
  politeOptions: PoliteOptions = {},
): Promise<ToolResult> {
  const url = typeof args["url"] === "string" ? args["url"].trim() : "";
  const method = typeof args["method"] === "string" ? args["method"].toUpperCase() : "GET";
  if (!url) return err("url is required");
  if (method !== "GET" && method !== "HEAD")
    return err(`method must be GET or HEAD, got ${method}`);

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err(`invalid url: ${url}`);
  }
  if (parsed.protocol !== "https:") return err(`only https:// is allowed (got ${parsed.protocol})`);
  if (isBlockedFetchHost(parsed.hostname))
    return err(`host not allowed (private/internal): ${parsed.hostname}`);

  if (parsed.hostname.toLowerCase().replace(/\.+$/, "") === "webapi.legistar.com")
    return err(
      "webapi.legistar.com is not fetched here: this tool cannot see which of its clients refused us. Use scripts/check-fetch.mjs, which can.",
    );

  // Our own name goes on every request, so a caller's User-Agent is left out, in any case.
  const headers: Record<string, string> = {};
  let accept = "*/*";
  if (typeof args["headers"] === "string" && args["headers"].trim()) {
    try {
      const extra = JSON.parse(args["headers"]) as Record<string, unknown>;
      for (const [k, v] of Object.entries(extra)) {
        const name = k.toLowerCase();
        if (name === "accept") accept = String(v);
        else if (name !== "user-agent") headers[k] = String(v);
      }
    } catch {
      return err("headers must be a JSON object string");
    }
  }

  // A site that refused one of our readers is not asked by another, and nothing is asked when we
  // cannot know. Later refusals are written down for every reader.
  let refusing: Set<string>;
  try {
    refusing = new Set(await refusals.refusing());
  } catch (e) {
    return err(`not fetched: could not look up which sites refused us (${String(e)})`);
  }
  const closed = (at: string): SiteRefusal | null =>
    refusing.has(siteHostOf(at) ?? "") || isWorkerBlocked(at)
      ? { reader: "worker", at: "", until: null }
      : null;
  const note = async (met: Parameters<SiteRefusals["note"]>[0]) => {
    try {
      await refusals.note(met);
      return `This refusal was written down: none of our readers asks this site for ${REFUSAL_RETRY_DAYS} days.`;
    } catch (e) {
      return `PROBLEM: this refusal was not written down (${String(e)}).`;
    }
  };

  try {
    // robots.txt first, then the site's turn. A redirect is surfaced, not followed, so it cannot
    // bounce the request to an internal host past the guard above; robots.txt redirects are
    // followed, so guardedFetch checks those.
    const got = await new PoliteGetter(guardedFetch, {
      slots: siteSlots,
      budgetMs: FETCH_BUDGET_MS,
      closed,
      ...politeOptions,
    }).get(parsed.toString(), { accept, timeoutMs: 20_000, method, headers, follow: false });
    if ("refused" in got)
      return err(`not fetched: ${REFUSAL_TEXT[got.refused]}: ${parsed.toString()}`);
    if (got.notAsked && !got.refusedNow)
      return err(
        `not fetched: ${closed(got.url) ? "this site" : "the site that keeps its robots.txt"} refused us before, and none of our readers asks it again until its wait is over: ${parsed.toString()}`,
      );
    const { res } = got;
    const respHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      respHeaders[k] = v;
    });
    const bodyText = method === "HEAD" ? "" : await res.text();
    const challenged =
      res.headers.get("cf-mitigated") === "challenge" ||
      /^(challenge|captcha)$/i.test(res.headers.get("x-amzn-waf-action") ?? "");
    const page = got.byRobotsTxt && got.said ? got.said : { status: res.status, body: bodyText };
    const contentType = got.byRobotsTxt ? null : res.headers.get("content-type");
    const noted = got.refusedNow
      ? await note({ url: got.refusedNow })
      : challenged || isSiteRefusal({ ...page, contentType })
        ? await note({
            ...{ url: got.url, status: page.status },
            ...(challenged ? { byHeader: true } : isRefusalStatus(page.status) ? {} : page),
          })
        : null;
    const truncated = bodyText.length > MAX_FETCH_BODY;
    return ok({
      url: parsed.toString(),
      status: res.status,
      statusText: res.statusText,
      ...(got.byRobotsTxt
        ? { note: "The site answered this for its robots.txt; the page itself was not asked for." }
        : {}),
      ...(got.refusedNow
        ? { note: `Not asked for: its robots.txt is kept at ${got.refusedNow}, which refused us.` }
        : {}),
      ...(noted ? { refusal: noted } : {}),
      redirected_to: respHeaders["location"] ?? null,
      headers: respHeaders,
      body_truncated: truncated,
      body: truncated ? bodyText.slice(0, MAX_FETCH_BODY) : bodyText,
    });
  } catch (e) {
    return err(`fetch failed: ${String(e)}`);
  }
}

// ── Tool definitions ─────────────────────────────────────────────────────────

export interface ToolAnnotations {
  /** Does not modify any state — safe to call without side effects. */
  readOnlyHint?: boolean;
  /** May perform destructive updates (delete/overwrite data). */
  destructiveHint?: boolean;
  /** Repeated calls with same args produce same result. */
  idempotentHint?: boolean;
  /** Interacts with external systems beyond this server. */
  openWorldHint?: boolean;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<
      string,
      { type: string; description: string; enum?: string[]; items?: { type: string } }
    >;
    required?: string[];
  };
  annotations?: ToolAnnotations;
  handler(args: Record<string, unknown>, env: Env): Promise<ToolResult>;
}

export const TOOLS: ToolDef[] = [
  {
    name: "gapmap_fetch_url",
    description:
      "Diagnostic: fetch an arbitrary HTTPS URL from the mcp worker (which has network egress the agent container lacks) and return status, headers, and body. GET/HEAD only, https only; private/internal hosts blocked; robots.txt is read first and obeyed (a closed address is not fetched); a site that refused any of our readers is not asked, and a new refusal is written down for all of them; with at least 2 seconds between requests to one site; redirects surfaced not followed; body capped at 15MB. Use to find and validate vendor-directory endpoints (Socrata catalog, ArcGIS Hub search) and inspect raw API responses before wiring them into discovery.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "Full https:// URL, e.g. https://api.us.socrata.com/api/catalog/v1/domains?limit=5",
        },
        method: { type: "string", description: "HTTP method (default GET)", enum: ["GET", "HEAD"] },
        headers: {
          type: "string",
          description:
            'Optional request headers as a JSON object string, e.g. \'{"X-App-Token":"..."}\'. The User-Agent is always ours.',
        },
      },
      required: ["url"],
    },
    handler: (args, env) => safeFetch(args, env.SITE_REFUSALS),
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));
