// The sites a session may not ask, for a script whose addresses do not come from a queue that leaves
// them out (core/src/site-refusals.ts): a site that refused one of our readers is not asked by
// another. core/src/__tests__/scripts-refusals.test.ts names every script and where it asks.
import { adminClient, hasAdmin } from "./admin.mjs";
import { leaveAlone } from "./polite.mjs";
import { whenRefused } from "./polite-request.mjs";
import {
  MAX_REFUSAL_PAGE_CHARS,
  MAX_REFUSING_GOVERNMENTS,
  REFUSAL_RETRY_DAYS,
  SHARED_API_HOST,
  isRefusalStatus,
  isWorkerBlocked,
  siteHostOf,
} from "../../core/dist/index.js";

const sending = [];
let written = 0;
/** The end of a dry run's report: what it did write down. */
export async function dryRunWrote() {
  await refusalsRecorded();
  return sending.length === 0
    ? "dry run: nothing posted"
    : `dry run: no result posted, but ${written} of ${sending.length} refusal(s) met written down`;
}
/** Before a process.exit, which would cut off a refusal still being written down. */
export const refusalsRecorded = () => Promise.all(sending);

const idsOf = (items) => items.map((it) => it.governmentId).filter(Boolean);
const isLocal = (url) => /^(localhost$|127\.)/.test(siteHostOf(url) ?? "");

/**
 * A function of an address or host: may we not ask it? `governmentIds` are those the addresses belong
 * to; without them only the refusals on record for some government's website are known. For more
 * governments than one request answers for give `items` instead, each government with its addresses: a
 * site that answered us since it refused is open only in the request that names its government, so one
 * that any request called closed is asked about again by its own governments. `retry(label, fn)` makes
 * each request (lib/retry.mjs withRetry); without it a failed one ends the run. Needs our api:
 * without it nothing but `urls` on this machine may be asked, and the run ends. From then on every
 * site that refuses this run is closed for the rest of it, and written down for every reader.
 */
export async function refusingSites(
  args,
  { items = null, retry = (_, fn) => fn(), ...given } = {},
) {
  const { governmentIds = [], urls = null } = items
    ? { governmentIds: idsOf(items), urls: items.flatMap((i) => i.urls) }
    : given;
  if (urls?.every(isLocal)) return () => false;
  if (!hasAdmin(args)) {
    process.stderr.write(
      "this script asks our api which sites refused us before it asks any site: set GAPMAP_API_URL " +
        "and ADMIN_SECRET (in a cloud session ADMIN_SECRET=proxy-injected)\n",
    );
    process.exit(2);
  }
  const call = adminClient(args);
  const closedFor = async (governments) => {
    const ids = [...new Set(governments.map(String))];
    const closed = new Set();
    let i = 0;
    do {
      const government_ids = ids.slice(i, i + MAX_REFUSING_GOVERNMENTS);
      const got = await retry("which sites refused us", () =>
        call("POST", "/admin/sites/refusing", { government_ids }),
      );
      for (const s of got.sites) closed.add(s);
      i += MAX_REFUSING_GOVERNMENTS;
    } while (i < ids.length);
    return { closed, requests: Math.ceil(i / MAX_REFUSING_GOVERNMENTS) };
  };
  const { closed: sites, requests } = await closedFor(governmentIds);
  if (items && requests > 1) {
    const isClosed = (url) => sites.has(siteHostOf(url));
    const doubtful = items.filter((it) => it.governmentId && it.urls.some(isClosed));
    if (doubtful.length > 0) {
      // Only a refusal on record for the host, which every request knows of, can be out of date here.
      // A site closed only by some government's own log stays closed. (Not seen: a refusal of a host
      // on record that is also, and later, in the log of a government we have at another address;
      // every refusal since 2026-12-24 is noted for its host.)
      const { closed: onRecord } = await closedFor([]);
      const { closed } = await closedFor(idsOf(doubtful));
      for (const site of new Set(doubtful.flatMap((it) => it.urls.map(siteHostOf))))
        if (onRecord.has(site) && !closed.has(site)) sites.delete(site);
    }
  }
  whenRefused((url, { status, body, wafAction }) => {
    const site = siteHostOf(url);
    // On that host each client answers for itself (lib/platform-refusal.mjs clientRefusals).
    if (site === null || site === SHARED_API_HOST || sites.has(site)) return;
    sites.add(site);
    // In a dry run too: the site said no to all of us, whatever this run was for.
    process.stderr.write(
      `refused by ${site}${status ? ` (HTTP ${status})` : ""}: to be written down, dry run or not; none of our readers asks it for ${REFUSAL_RETRY_DAYS} days\n`,
    );
    // A challenge named by its header may show a harmless page: sent without it, as what it is.
    const page = wafAction
      ? { challenge_header: true }
      : status && !isRefusalStatus(status) && body
        ? { body: String(body).slice(0, MAX_REFUSAL_PAGE_CHARS) }
        : {};
    sending.push(
      call("POST", "/admin/sites/refused", { url, ...(status ? { status } : {}), ...page }).then(
        () => void written++,
        (err) => {
          process.exitCode = 1;
          process.stderr.write(`PROBLEM a refusal by ${site} was not recorded: ${err.message}\n`);
        },
      ),
    );
  });
  return (url) => sites.has(siteHostOf(url)) || isWorkerBlocked(url);
}

/**
 * The items less those with an address on a site we may not ask; from now on lib/polite.mjs `get`
 * follows no redirect to such a site either. For a queue's items too: the queue sees no redirects.
 */
export async function withoutRefusing(args, items, { id, urls }) {
  const asked = items.map((item) => urls(item).filter(Boolean));
  const refuses = await refusingSites(args, {
    items: items.map((item, i) => ({ governmentId: id(item), urls: asked[i] })),
  });
  leaveAlone(refuses);
  const open = items.filter((_, i) => !asked[i].some(refuses));
  if (open.length < items.length)
    process.stderr.write(`${items.length - open.length} left out: their site refused us\n`);
  return open;
}
