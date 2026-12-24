// Shared by the ops scripts: where the api lives and how to authenticate to its /admin routes.
//
// The admin key is read from (first found): --secret-file <path>, $ADMIN_SECRET_FILE,
// $ADMIN_SECRET, or ~/.config/gap-map/admin_secret. Keeping it in a file lets the scripts run as
// `node projects/gap-map/scripts/<name>.mjs ...` with no key on the command line, which is what
// the allow rules in .claude/settings.json match.
//
// $ADMIN_SECRET here is only the name of the local environment variable the scripts read; it is
// not the api worker's retired ADMIN_SECRET secret (the api accepts only keys whose hash is listed
// in ADMIN_KEY_SHA256). In a cloud session the real key is a network secret the egress proxy
// injects, so run with a placeholder: `ADMIN_SECRET=proxy-injected node ...`.
// Runs the script again with NODE_USE_ENV_PROXY=1 when a proxy is configured (see the module).
import "./proxy-relaunch.mjs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { waitOutExport } from "./retry.mjs";

/**
 * Per-request bound for the lane-B scripts' api calls (essentials-crawl, essentials-verify), below
 * withRetry's per-attempt deadline (lib/retry.mjs). Opt-in: other scripts' calls (source loads)
 * may legitimately run longer.
 */
export const API_TIMEOUT_MS = 120_000;

/**
 * Where the api lives, read from (first found): --api <url>, $GAPMAP_API_URL, or
 * ~/.config/gap-map/api_url. The worker's workers.dev hostname names the Cloudflare account's
 * subdomain, so it is configuration, not code (ops-admin skill, "Status at a glance").
 */
export function apiBase(args) {
  const api = findApi(args);
  if (api) return api;
  process.stderr.write(
    "api url not found: put it in ~/.config/gap-map/api_url, set $GAPMAP_API_URL, or pass --api " +
      "(https://gap-map-api.<subdomain>.workers.dev)\n",
  );
  process.exit(2);
}

function findApi(args) {
  const configured =
    option(args, "api", undefined) || process.env.GAPMAP_API_URL || readConfig("api_url");
  return configured?.trim().replace(/\/+$/, "");
}

/** Whether an api url and an admin key are configured, for a script that can do without them. */
export function hasAdmin(args) {
  return Boolean(findApi(args) && findSecret(args));
}

function readConfig(name) {
  try {
    return readFileSync(join(homedir(), ".config", "gap-map", name), "utf8");
  } catch {
    return undefined;
  }
}

/** Value of `--name <value>` in argv, or the fallback. */
export function option(args, name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}

export function adminSecret(args) {
  const secret = findSecret(args);
  if (secret) return secret;
  process.stderr.write(
    "admin key not found: put it in ~/.config/gap-map/admin_secret (or pass --secret-file)\n",
  );
  process.exit(2);
}

function findSecret(args) {
  const file =
    option(args, "secret-file", undefined) ??
    process.env.ADMIN_SECRET_FILE ??
    (process.env.ADMIN_SECRET ? undefined : join(homedir(), ".config", "gap-map", "admin_secret"));
  if (file) {
    try {
      return readFileSync(file, "utf8").trim();
    } catch {
      // fall through to the environment
    }
  }
  return process.env.ADMIN_SECRET?.trim();
}

/**
 * A JSON call to the api's /admin routes; throws with the response on a non-2xx. While the database
 * is exported for its backup it waits (lib/retry.mjs waitOutExport), unless `waitExport` is false:
 * for a call that must end soon, or may not be repeated by itself (a paid one).
 */
export function adminClient(args, { timeoutMs, waitExport = true } = {}) {
  const api = apiBase(args);
  const secret = adminSecret(args);
  const once = async (method, path, body) => {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      // Bounds the whole exchange, body included (res.json() below aborts with it).
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  return (method, path, body) =>
    waitExport
      ? waitOutExport(`${method} ${path}`, () => once(method, path, body))
      : once(method, path, body);
}
