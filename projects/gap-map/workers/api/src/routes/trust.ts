// Trust pages: one plain HTML receipt per evidence item, and one status page (task
// odw-trust-receipt-status-pages). Server-rendered, no script, no framework. Every number comes
// from D1 (core/src/trust.ts) or the pilots' evidence files (data/pilot-evidence.json, generated
// from docs/research/*/ by scripts/trust-evidence.mjs), never typed by hand.
//
// NOT PUBLIC YET. The TRUST_PAGES var opens them: "public" serves them to anyone; anything else
// (the default: unset) requires the admin key, and with no admin key configured they are 404.
// Merging therefore publishes nothing; the principal decides when to set TRUST_PAGES = "public".
//
//   GET /status                          counts, coverage over time, hand checks, last update
//   GET /receipts/meeting/:id            one meeting row
//   GET /receipts/agenda-item/:id        one agenda item
//   GET /receipts/vote/:id               one recorded vote
//   GET /receipts/evidence/:rowId        one topic-pilot evidence row (dc-0001, ti-0042, ...)
//   GET /receipts/search/:id             one standard search that found no website (not_found)
//   GET /receipts/snapshot/:id[?bytes=a-b]  the stored copy's bytes (or one byte range): admin only
//
// Private individuals (rulings/odw-no-private-names): the stored bytes are whole platform answers
// and documents, which can name private people, so they stay behind the admin key even when the
// pages are public; receipts give their sha256, size, fetch date and official link instead. An
// agenda item's own text shows as published; in the "names" setting (core/src/screen-mode.ts), an
// item a pilot row cites prints that row's redacted quote instead.
import { Hono, type MiddlewareHandler } from "hono";
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import {
  AGENDA_CHECKS,
  RECEIPT_ID_RE,
  RECEIPT_LIST_LIMIT,
  RESEARCH_TOPICS,
  RESEARCH_TOPIC_LABELS,
  LIVE_CHECK_PHRASES,
  agendaItemReceipt,
  checkPhrases,
  DIRECTORY_ANSWER_LABELS,
  DIRECTORY_ANSWER_MEANINGS,
  SEARCH_FILE_MAX_BYTES,
  answerSplit,
  headlineText,
  laterLayerText,
  searchReceipt,
  searchRecordOf,
  groupHandChecks,
  parseCheckSample,
  pilotQuotesByAgendaItem,
  getSnapshot,
  getSnapshots,
  humanize,
  meetingReceipt,
  receiptPath,
  SCREEN_MODE,
  snapshotPath,
  trustStatus,
  voteReceipt,
  type PilotEvidence,
  type PilotQuote,
  type ReceiptAgendaItem,
  type ReceiptGovernment,
  type ReceiptMeeting,
  type ResearchTopic,
  type StatusHandCheck,
  type StoredSnapshot,
  type TrustStatus,
  PACKET_MINUTES_CHECK,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";
import { adminAuth, keyHashes } from "../middleware/admin-auth.js";

const log = createLogger({ service: "gap-map-api" });

/** The TRUST_PAGES value that opens the pages to everyone. Anything else keeps them closed. */
export const TRUST_PAGES_PUBLIC = "public";

/**
 * Where "Report a problem" will point once the pages are public. A placeholder until the
 * principal picks a channel (an email address or a form); the pages say so.
 */
export const REPORT_PROBLEM_URL: string | null = null;

/** Where the trackers' READMEs and the data card live (the repo's main branch). */
export const DOCS_BASE_URL = "https://github.com/Open-Data-Works/open-data-works/blob/main/";

/** How long one status read is reused in an isolate (it reads ~2M rows). */
export const STATUS_CACHE_MS = 15 * 60 * 1000;

// The pilots' rows (1.1 MB) load on first use, not at isolate start: cron and /admin never pay.
let pilotRows: Promise<PilotEvidence[]> | null = null;
let pilotIndex: Map<string, PilotEvidence> | null = null;
function loadPilotRows(): Promise<PilotEvidence[]> {
  pilotRows ??= import("../data/pilot-evidence.json").then(
    (m) => m.default as unknown as PilotEvidence[],
  );
  return pilotRows;
}
async function pilotRow(id: string): Promise<PilotEvidence | undefined> {
  pilotIndex ??= new Map((await loadPilotRows()).map((r) => [r.id, r]));
  return pilotIndex.get(id);
}

let quotesByItem: Promise<Map<number, PilotQuote[]>> | null = null;
/** The pilot rows citing an agenda item (empty when none does). */
async function pilotQuotes(itemId: number): Promise<PilotQuote[]> {
  if (SCREEN_MODE === "full") return []; // the platform's own words show as published
  quotesByItem ??= loadPilotRows().then(pilotQuotesByAgendaItem);
  return (await quotesByItem).get(itemId) ?? [];
}

let statusCache: { at: number; value: TrustStatus } | null = null;
/** Tests only: forget the cached status. */
export function resetTrustStatusCache(): void {
  statusCache = null;
}

/** Open to all when TRUST_PAGES = "public"; else the admin key; else (no keys listed) 404. */
export const trustGate: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (c.env.TRUST_PAGES === TRUST_PAGES_PUBLIC) return next();
  // Not public: never let a crawler index what an admin opens.
  c.header("X-Robots-Tag", "noindex, nofollow");
  // adminAuth lets everyone in when no key is listed (first deploy). Not here: closed means closed.
  if (keyHashes(c.env).length === 0) return c.json({ error: "Not found" }, 404);
  return adminAuth(c, next);
};

const trust = new Hono<{ Bindings: Env }>();
// Mounted at "/": gate only these paths ("*" would also gate /health and /admin/*).
trust.use("/status", trustGate);
trust.use("/receipts/*", trustGate);

/**
 * Stored bytes: the admin key always, public pages or not (closed, trustGate asked already).
 * No key configured: 404, as the closed pages are.
 */
export const bytesGate: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  if (keyHashes(c.env).length === 0) return c.json({ error: "Not found" }, 404);
  return adminAuth(c, next);
};
trust.use("/receipts/snapshot/*", bytesGate);

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

const CSS = `
:root{--bg:#fff;--fg:#1b1b1b;--muted:#5c5c5c;--line:#ddd;--accent:#0b57d0;--ok:#146c2e;--bad:#b3261e;--box:#f6f7f9}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--fg:#ececec;--muted:#a6a6a6;--line:#333;--accent:#8ab4f8;--ok:#6dd58c;--bad:#f2b8b5;--box:#1e1f22}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:46rem;margin:0 auto;padding:16px}
h1{font-size:1.35rem;line-height:1.3;margin:.2rem 0 .6rem}
h2{font-size:1.05rem;margin:1.6rem 0 .5rem;padding-top:.8rem;border-top:1px solid var(--line)}
a{color:var(--accent);overflow-wrap:anywhere}
.muted,small{color:var(--muted)}
.kicker{font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
blockquote{margin:.5rem 0;padding:.6rem .8rem;border-left:4px solid var(--accent);background:var(--box);overflow-wrap:anywhere}
dl{display:grid;grid-template-columns:minmax(7rem,max-content) 1fr;gap:.3rem .9rem;margin:.4rem 0}
dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
code{font-size:.85em;overflow-wrap:anywhere}
.ok{color:var(--ok)}.bad{color:var(--bad)}
.table{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{text-align:right;padding:.3rem .4rem;border-bottom:1px solid var(--line);white-space:nowrap}
th:first-child,td:first-child{text-align:left}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr));gap:.6rem}
.card{background:var(--box);border-radius:8px;padding:.6rem .7rem}
.card b{display:block;font-size:1.3rem}
.checks{padding-left:1.1rem}.code{color:var(--muted);font-family:ui-monospace,monospace;font-size:.75em}
details{margin:.6rem 0}summary{cursor:pointer;color:var(--accent)}.checks li{margin:.35rem 0}
footer{margin-top:2rem;padding-top:.8rem;border-top:1px solid var(--line);font-size:.85rem;color:var(--muted)}
`;

function page(title: string, body: Html): Html {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>${title} · Open Data Works</title>
        <style>
          ${raw(CSS)}
        </style>
      </head>
      <body>
        <main>
          ${body}
          <footer>
            Open Data Works. Every value on this page is read from our database or our published
            evidence files when the page loads; nothing is typed in by hand.
            <a href="/status">Status of all datasets</a>.
          </footer>
        </main>
      </body>
    </html>`;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "unknown");
const pct = (k: number, n: number) => (n > 0 ? `${((100 * k) / n).toFixed(1)}%` : "n/a");

function link(url: string | null | undefined, text?: string): Html {
  if (!url) return html`<span class="muted">none</span>`;
  // Only web links become anchors: a stored value is data, never a javascript: URL.
  if (!/^https?:\/\//i.test(url) && !url.startsWith("/")) return html`<code>${url}</code>`;
  return html`<a href="${url}" rel="nofollow noopener">${text ?? url}</a>`;
}

/** A check code in plain words, each followed by its code in small grey text. */
function phrased(code: string | null, table?: Record<string, string>): Html {
  const parts = checkPhrases(code, table);
  if (parts.length === 0) return html`<span class="muted">not recorded</span>`;
  return html`${parts.map(
    (p, i) => html`${i ? "; " : ""}${p.phrase} <small class="code">${p.code}</small>`,
  )}`;
}

/** A hand-check sample's name as a reader would say it: "Meeting pages, page-v8, IL OH PA TX". */
function sampleLabel(h: StatusHandCheck): string {
  const what = h.target === "meeting_pages" ? "Meeting pages" : "Meetings";
  const p = parseCheckSample(h.sample);
  return p ? `${what}, page-v${p.version}, ${p.states.join(" ")}` : what;
}

function handCheckLine(h: StatusHandCheck): Html {
  return html`<b>${pct(h.correct, h.n)}</b> correct of ${fmt(h.n)}
    checked${h.ci ? html` <small>(range ${h.ci.low}–${h.ci.high}%)</small>` : ""}<br />
    <small
      >${sampleLabel(h)},
      ${day(h.lastAt)}${h.unclear || h.dead
        ? html`, ${fmt(h.unclear)} unclear, ${fmt(h.dead)} dead link`
        : ""}
      · <code>${h.sample}</code></small
    >`;
}

function reportProblem(kind: string, id: string | number): Html {
  const subject = `Problem with ${kind} ${id}`;
  if (REPORT_PROBLEM_URL) {
    const href = `${REPORT_PROBLEM_URL}${REPORT_PROBLEM_URL.includes("?") ? "&" : "?"}subject=${encodeURIComponent(subject)}`;
    return html`<h2>Something wrong?</h2>
      <p>${link(href, "Report a problem with this item")}</p>`;
  }
  return html`<h2>Something wrong?</h2>
    <p>
      <a href="#report" id="report">Report a problem</a>
      <small>(reporting opens when these pages go public; quote “${subject}”)</small>
    </p>`;
}

/**
 * A stored copy's facts. The bytes links show only while the pages are closed (whoever sees them
 * holds the key); public pages say how to ask instead.
 */
function storedCopy(s: StoredSnapshot | null, env: Env, expectSha?: string | null): Html {
  if (!s) return html`<p class="muted">No stored copy is recorded for this row.</p>`;
  const shaNote =
    expectSha && expectSha !== s.sha256
      ? html` <span class="bad"
          >(differs from the sha256 the evidence file records: ${expectSha})</span
        >`
      : expectSha
        ? html` <span class="ok">(matches the evidence file)</span>`
        : "";
  return html`<dl>
    <dt>Snapshot</dt>
    <dd>#${s.id} <small>(${s.source})</small></dd>
    <dt>Fetched</dt>
    <dd>${s.fetchedAt}</dd>
    <dt>From</dt>
    <dd>${link(s.sourceUrl)}</dd>
    <dt>sha256</dt>
    <dd><code>${s.sha256}</code>${shaNote}</dd>
    <dt>Size</dt>
    <dd>${fmt(s.bytes)} bytes</dd>
    <dt>Our copy</dt>
    <dd>
      Kept byte for byte. The stored copy is available to verified researchers on
      request${env.TRUST_PAGES === TRUST_PAGES_PUBLIC
        ? "."
        : html`. <small>Admin only:</small> ${link(snapshotPath(s.id), "Open the stored bytes")} ·
            ${link(snapshotPath(s.id, "0-65535"), "first 64 KB")}`}
    </dd>
  </dl>`;
}

function governmentLine(g: ReceiptGovernment): Html {
  return html`${g.name},
  ${g.state}${g.population !== null ? html` <small>(population ${fmt(g.population)})</small>` : ""}`;
}

function meetingFacts(m: ReceiptMeeting, g: ReceiptGovernment): Html {
  return html`<dl>
    <dt>Government</dt>
    <dd>${governmentLine(g)}</dd>
    <dt>Meeting</dt>
    <dd>
      ${link(
        receiptPath("meeting", m.id),
        `${m.body ?? "Meeting"}, ${m.date}${m.time ? ` ${m.time}` : ""}`,
      )}${m.cancelled ? html` <span class="bad">(cancelled)</span>` : ""}
    </dd>
    <dt>Platform</dt>
    <dd>${m.platform}</dd>
    <dt>Official page</dt>
    <dd>${link(m.detailUrl ?? m.portalUrl)}</dd>
    <dt>Agenda</dt>
    <dd>${link(m.agendaUrl)}</dd>
    <dt>Minutes</dt>
    <dd>${link(m.minutesUrl)}</dd>
  </dl>`;
}

const badId = (c: { json: (b: unknown, s: 400) => Response }) =>
  c.json({ error: "id must be a positive integer" }, 400);
const notFound = (kind: string, id: string): Html =>
  page(
    "Not found",
    html`<h1>No ${kind} ${id}</h1>
      <p>We hold no ${kind} with that id.</p>`,
  );

trust.get("/receipts/meeting/:id", async (c) => {
  const id = c.req.param("id");
  if (!RECEIPT_ID_RE.test(id)) return badId(c);
  const r = await meetingReceipt(c.env.GAPMAP_DB, Number(id));
  if (!r) return c.html(notFound("meeting", id), 404);
  const { meeting: m, government: g } = r;
  return c.html(
    page(
      `Meeting ${m.id}`,
      html`<p class="kicker">Receipt · meeting ${m.id}</p>
        <h1>${g.name} listed a ${m.body ?? "public"} meeting on ${m.date}</h1>
        <h2>What we claim</h2>
        <p>
          ${m.platform} lists this
          meeting${m.time ? ` at ${m.time} (local time)` : ""}${m.cancelled
            ? ", marked cancelled"
            : ""}.
          The platform's own title:
        </p>
        <blockquote>${m.title ?? "(no title given)"}</blockquote>
        ${meetingFacts(m, g)}
        ${r.documents.length
          ? html`<p>Documents the platform lists:</p>
              <ul>
                ${r.documents.map(
                  (d) => html`<li>${d.kind}: ${link(d.url, d.label ?? "document")}</li>`,
                )}
              </ul>`
          : ""}
        ${r.packetMinutes.map(
          (d) =>
            html`<p>
              ${d.label} ${link(d.url, "Open the packet")}. In our check,
              ${PACKET_MINUTES_CHECK.right} of ${PACKET_MINUTES_CHECK.read} such finds were right
              (${Math.round((100 * PACKET_MINUTES_CHECK.right) / PACKET_MINUTES_CHECK.read)}%).
            </p>`,
        )}
        <h2>Our stored copy</h2>
        <p>The platform's answer we read this row from, kept byte for byte:</p>
        ${storedCopy(r.snapshot, c.env)}
        <h2>How it was checked</h2>
        <ul>
          <li>
            Machine: read from the platform's own listing; first seen ${day(m.firstSeenAt)}, last
            updated ${day(m.updatedAt)}.
          </li>
          ${r.handChecks.length
            ? r.handChecks.map(
                (h) =>
                  html`<li>
                    By hand:
                    <b class="${h.verdict === "correct" ? "ok" : "bad"}">${h.verdict}</b> on
                    ${day(h.checkedAt)} (sample ${h.sample}) against
                    ${link(h.checkedUrl)}${h.note ? html` <small>${h.note}</small>` : ""}
                  </li>`,
              )
            : html`<li>By hand: not in a hand-check sample.</li>`}
        </ul>
        ${reportProblem("meeting", m.id)}`,
    ),
  );
});

/**
 * What an agenda item says. When pilot rows cite it, their redacted quotes stand in for the
 * platform's title, which can name the private individuals they removed.
 */
function itemText(i: ReceiptAgendaItem, quotes: PilotQuote[]): Html {
  if (!quotes.length) return html`<blockquote>${i.title}</blockquote>`;
  return html`${quotes.map(
      (q) =>
        html`<blockquote>${q.quote}</blockquote>
          <p>
            <small>As quoted in evidence row ${link(receiptPath("evidence", q.id), q.id)}.</small>
          </p>`,
    )}
    <p class="muted">
      Names of private individuals are removed, and the platform's own title, section, file number,
      action and motion text are not shown here. The official record has them.
    </p>`;
}

trust.get("/receipts/agenda-item/:id", async (c) => {
  const id = c.req.param("id");
  if (!RECEIPT_ID_RE.test(id)) return badId(c);
  const r = await agendaItemReceipt(c.env.GAPMAP_DB, Number(id));
  if (!r) return c.html(notFound("agenda item", id), 404);
  const { item: i, meeting: m, government: g } = r;
  const quotes = await pilotQuotes(i.id);
  // One tally per motion; a misattributed vote (taken on an item outside this meeting) is listed
  // but never counted, as everywhere else.
  const tallies = new Map<number, Map<string, number>>();
  for (const v of r.votes) {
    if (v.attribution === "misattributed") continue;
    const t = tallies.get(v.motionSeq) ?? new Map<string, number>();
    t.set(v.vote, (t.get(v.vote) ?? 0) + 1);
    tallies.set(v.motionSeq, t);
  }
  const tallyText = [...tallies]
    .sort((a, b) => a[0] - b[0])
    .map(
      ([seq, t]) =>
        `${tallies.size > 1 ? `motion ${seq + 1}: ` : ""}${[...t].map(([k, n]) => `${k} ${n}`).join(", ")}`,
    )
    .join("; ");
  return c.html(
    page(
      `Agenda item ${i.id}`,
      html`<p class="kicker">Receipt · agenda item ${i.id}</p>
        <h1>${g.name}: item ${i.itemNumber ?? "(unnumbered)"} on the ${m.date} agenda</h1>
        ${i.supersededAt
          ? html`<p class="bad">
              A later read no longer lists this item (${day(i.supersededAt)}). It is kept as
              evidence and left out of every count.
            </p>`
          : ""}
        <h2>What we claim</h2>
        <p>
          The ${m.body ?? "meeting"}
          agenda${i.section && !quotes.length ? html` lists under “${i.section}”` : " lists"}:
        </p>
        ${itemText(i, quotes)}
        <dl>
          ${i.matterFile && !quotes.length
            ? html`<dt>File</dt>
                <dd>${i.matterFile}${i.matterType ? ` (${i.matterType})` : ""}</dd>`
            : ""}
          ${quotes.length
            ? ""
            : html`<dt>Action</dt>
                <dd>${i.action ?? html`<span class="muted">none recorded</span>`}</dd>`}
          <dt>Result of the motion</dt>
          <dd>
            ${i.outcomeText ?? html`<span class="muted">none recorded</span>`}${i.outcomeRaw &&
            !quotes.length
              ? html` <small>(platform: ${i.outcomeRaw})</small>`
              : ""}
          </dd>
          ${r.votes.length
            ? html`<dt>Votes</dt>
                <dd>
                  ${tallyText || "none counted"}${r.votes.length >= RECEIPT_LIST_LIMIT
                    ? ` (first ${RECEIPT_LIST_LIMIT})`
                    : ""}:
                  ${r.votes.map(
                    (v, n) =>
                      html`${n ? ", " : ""}${link(
                        receiptPath("vote", v.id),
                        `${v.person} (${v.vote}${v.attribution === "misattributed" ? ", not counted" : ""})`,
                      )}`,
                  )}
                </dd>`
            : ""}
        </dl>
        ${meetingFacts(m, g)}
        <h2>Our stored copy</h2>
        <p>
          ${i.platform === "agendacenter"
            ? "Our reading of the agenda PDF linked below, kept byte for byte. We do not keep the PDF: the sha256 and size are the reading's."
            : "The platform's answer we read this item from, kept byte for byte:"}
        </p>
        ${storedCopy(r.snapshot, c.env)}
        <h2>How it was checked</h2>
        <ul>
          <li>
            Machine:
            ${i.platform === "agendacenter"
              ? "read from the text of the published agenda PDF"
              : "read from the platform's API"};
            first seen ${day(i.firstSeenAt)}, last updated ${day(i.updatedAt)}.
          </li>
          ${i.platform === "civicclerk"
            ? html`<li>
                Machine: the meeting's items compared with its agenda PDF:
                ${r.crosscheck?.verdict === "stale"
                  ? html`<b class="bad">needs a fresh check</b> (the items or the agenda changed
                      since the last comparison, ${day(r.crosscheck.ranAt)})`
                  : r.crosscheck
                    ? html`<b class="${r.crosscheck.verdict === "match" ? "ok" : "bad"}"
                          >${r.crosscheck.verdict}</b
                        >
                        on ${day(r.crosscheck.ranAt)}`
                    : html`<span class="muted">not yet compared</span>`}.
              </li> `
            : ""}
          ${r.publishable
            ? html`<li>
                Its <code>agenda_check</code> label in the public files is
                <code>${r.agendaCheck}</code>: ${AGENDA_CHECKS[r.agendaCheck]}. The files leave out
                some meetings, such as those the platform no longer lists.
              </li>`
            : ""}
          <li>
            Publishing gate today:
            ${r.publishable ? html`<b class="ok">passes</b>` : html`<b class="bad">held back</b>`}.
          </li>
          <li>By hand: no hand check of this item is stored in our database.</li>
        </ul>
        ${reportProblem("agenda item", i.id)}`,
    ),
  );
});

/**
 * A standard search that found no official website (rulings/directory-not-found v2): what the
 * download's `not_found_record` links to. The steps and queries come from the stored research
 * file; the file's session link and the researcher's note are never shown, and the stored copy is
 * described without its source_url (a private session link).
 */
trust.get("/receipts/search/:id", async (c) => {
  const id = c.req.param("id");
  if (!RECEIPT_ID_RE.test(id)) return badId(c);
  const r = await searchReceipt(c.env.GAPMAP_DB, Number(id));
  if (!r) return c.html(notFound("search", id), 404);
  const g = r.government;
  let record = null;
  let unread: string | null = r.snapshot ? null : "no stored research file is recorded for it";
  if (r.snapshot) {
    try {
      const head = await c.env.SOURCES.head(r.snapshot.r2Key);
      if (!head) unread = "its stored research file is missing";
      else if (head.size > SEARCH_FILE_MAX_BYTES)
        unread = "its stored research file is too large to read here";
      else {
        const obj = await c.env.SOURCES.get(r.snapshot.r2Key);
        record = obj ? searchRecordOf(JSON.parse(await obj.text()), g.id) : null;
        if (!record) unread = "its stored research file holds no record for this government";
      }
    } catch (err) {
      log.warn("search record unreadable", {
        run_id: r.runId,
        error: err,
        error_kind: "integrity",
      });
      unread = "its stored research file could not be read";
    }
  }
  const answer = DIRECTORY_ANSWER_LABELS[r.currentAnswer];
  return c.html(
    page(
      `Search ${r.runId}`,
      html`<p class="kicker">Receipt · standard search ${r.runId}</p>
        <h1>No official website found for ${g.name}, ${g.state} (searched ${day(r.searchedAt)})</h1>
        <h2>What we claim</h2>
        <p>
          The standard search ran in full on ${day(r.searchedAt)} and found no official website. Not
          found means ${DIRECTORY_ANSWER_MEANINGS.not_found}; it is not proof that none exists, and
          a reported site is checked sooner.
        </p>
        <dl>
          <dt>Government</dt>
          <dd>
            ${governmentLine(g)}
            <small>(${g.govType}${g.county ? `, ${g.county} County` : ""})</small>
          </dd>
          <dt>Searched</dt>
          <dd>${r.searchedAt} <small>(recorded ${r.recordedAt})</small></dd>
          <dt>Search version</dt>
          <dd>${r.version ?? html`<span class="muted">not recorded</span>`}</dd>
          <dt>Answer today</dt>
          <dd class="${r.currentAnswer === "not_found" ? "" : "ok"}">
            ${answer}${r.counts ? "" : html` <small>(this search is due to be run again)</small>`}
          </dd>
        </dl>
        <h2>What was checked</h2>
        ${record
          ? html`<p>Web searches run (step 4):</p>
              <ol>
                ${record.queries.map((q) => html`<li><code>${q}</code></li>`)}
              </ol>
              ${record.steps.map(
                (st) =>
                  html`<details>
                    <summary>
                      ${st.step}:
                      ${st.checked === null
                        ? "not recorded"
                        : html`${fmt(st.checked)} checked`}${st.answered === null
                        ? ""
                        : html`, ${fmt(st.answered)} answered`}${st.gaps
                        ? html`, ${fmt(st.gaps)} could not be looked at`
                        : ""}
                    </summary>
                    ${st.naming.length
                      ? html`<p>Pages that name the government but are not its own site:</p>
                          <ul>
                            ${st.naming.map((u) => html`<li>${link(u)}</li>`)}
                          </ul>`
                      : ""}
                    ${st.walls.length
                      ? html`<p>Blocked (recorded, never worked around):</p>
                          <ul>
                            ${st.walls.map((u) => html`<li>${link(u)}</li>`)}
                          </ul>`
                      : ""}
                  </details>`,
              )}
              <p><small>Counts and addresses only; the stored file has the full record.</small></p>`
          : html`<p class="muted">
              The steps cannot be shown:
              ${unread}.${r.queryCount !== null
                ? ` The search recorded ${r.queryCount} web searches.`
                : ""}
            </p>`}
        <h2>Our stored copy</h2>
        ${r.snapshot
          ? html`<dl>
              <dt>Snapshot</dt>
              <dd>#${r.snapshot.id} <small>(${r.snapshot.source})</small></dd>
              <dt>Stored</dt>
              <dd>${r.snapshot.fetchedAt}</dd>
              <dt>sha256</dt>
              <dd><code>${r.snapshot.sha256}</code></dd>
              <dt>Size</dt>
              <dd>${fmt(r.snapshot.bytes)} bytes</dd>
            </dl>`
          : html`<p class="muted">No stored copy is recorded for this search.</p>`}
        ${reportProblem("search", r.runId)}`,
    ),
  );
});

trust.get("/receipts/vote/:id", async (c) => {
  const id = c.req.param("id");
  if (!RECEIPT_ID_RE.test(id)) return badId(c);
  const r = await voteReceipt(c.env.GAPMAP_DB, Number(id));
  if (!r) return c.html(notFound("vote", id), 404);
  const { vote: v, item: i, meeting: m, government: g } = r;
  const quotes = await pilotQuotes(i.id);
  const attribution: Record<string, string> = {
    direct: "taken on this item",
    inherited: "taken on another item of the same meeting (a shared vote, such as a consent block)",
    misattributed:
      "the platform returned a vote taken on an item outside this meeting; kept as evidence, left out of every count",
  };
  return c.html(
    page(
      `Vote ${v.id}`,
      html`<p class="kicker">Receipt · vote ${v.id}</p>
        <h1>${v.person} voted ${v.vote} on item ${i.itemNumber ?? i.id} (${m.date})</h1>
        <h2>What we claim</h2>
        <p>The platform records this vote by ${v.person} on:</p>
        ${itemText(i, quotes)}
        <dl>
          <dt>Vote</dt>
          <dd>${v.vote}${v.voteRaw ? html` <small>(platform: ${v.voteRaw})</small>` : ""}</dd>
          ${v.officialId !== null
            ? html`<dt>Who</dt>
                <dd>
                  ${link(
                    `https://opendataworks.org/g/${encodeURIComponent(g.id)}#official-${v.officialId}`,
                    `${v.person}, office and term`,
                  )}
                </dd>`
            : ""}
          ${v.motion && !quotes.length
            ? html`<dt>Motion</dt>
                <dd>${v.motion}</dd>`
            : ""}
          <dt>Item</dt>
          <dd>${link(receiptPath("agenda-item", i.id), `Agenda item ${i.id}`)}</dd>
          ${v.attribution
            ? html`<dt>Taken on</dt>
                <dd class="${v.attribution === "misattributed" ? "bad" : ""}">
                  ${attribution[v.attribution] ?? v.attribution}${v.sourceVendorItemId
                    ? html` <small>(platform item ${v.sourceVendorItemId})</small>`
                    : ""}
                </dd>`
            : ""}
        </dl>
        ${meetingFacts(m, g)}
        <h2>Our stored copy</h2>
        ${storedCopy(r.snapshot, c.env)}
        <h2>How it was checked</h2>
        <ul>
          <li>Machine: read from the platform's roll call; last updated ${day(v.updatedAt)}.</li>
          <li>By hand: no hand check of this vote is stored in our database.</li>
        </ul>
        ${reportProblem("vote", v.id)}`,
    ),
  );
});

const PILOT_ID_RE = /^[a-z]{2}-\d{1,6}$/;

trust.get("/receipts/evidence/:rowId", async (c) => {
  const rowId = c.req.param("rowId");
  if (!PILOT_ID_RE.test(rowId)) return c.json({ error: "rowId must look like dc-0001" }, 400);
  const r = await pilotRow(rowId);
  if (!r) return c.html(notFound("evidence row", rowId), 404);
  const ids = r.copies.map((s) => s.snapshotId).filter((s): s is number => s !== null);
  const snaps = await getSnapshots(c.env.GAPMAP_DB, ids);
  const pilot = RESEARCH_TOPICS[r.topic].pilot;
  return c.html(
    page(
      `Evidence ${r.id}`,
      html`<p class="kicker">Receipt · ${RESEARCH_TOPIC_LABELS[r.topic]} · ${r.id}</p>
        <h1>${r.government}, ${r.state}${r.date ? `, ${r.date}` : ""}</h1>
        <h2>What we claim</h2>
        <p>${r.claim}</p>
        <p>The record says:</p>
        <blockquote>${r.quote}</blockquote>
        <dl>
          <dt>Official record</dt>
          <dd>${link(r.evidenceUrl)}</dd>
          <dt>Read from</dt>
          <dd>${link(r.sourceFile)}</dd>
          ${r.agendaItemIds.length
            ? html`<dt>Agenda items</dt>
                <dd>
                  ${r.agendaItemIds
                    .slice(0, RECEIPT_LIST_LIMIT)
                    .map(
                      (a, n) =>
                        html`${n ? ", " : ""}${link(receiptPath("agenda-item", a), String(a))}`,
                    )}
                </dd>`
            : ""}
          <dt>Tracker</dt>
          <dd>
            ${link(
              `${DOCS_BASE_URL}docs/research/${pilot}/README.md`,
              `${RESEARCH_TOPIC_LABELS[r.topic]} README`,
            )}
          </dd>
        </dl>
        <h2>Our stored copy</h2>
        ${r.copies.length
          ? r.copies.map(
              (s) =>
                html`<p><b>${humanize(s.label)}</b></p>
                  ${s.snapshotId !== null
                    ? storedCopy(snaps.get(s.snapshotId) ?? null, c.env, s.sha256)
                    : html`<p class="muted">
                        Not in our
                        archive${s.sha256
                          ? html`; the file we read had sha256 <code>${s.sha256}</code>`
                          : ""}.
                      </p>`}`,
            )
          : html`<p class="muted">No stored copy is recorded for this row.</p>`}
        <h2>How it was checked</h2>
        <ul>
          <li>
            Machine: ${phrased(r.storedCheck)}.
            <small
              >Each stored copy above shows when it was fetched; the tracker README defines each
              check.</small
            >
          </li>
          ${r.liveCheck ? html`<li>Machine: ${phrased(r.liveCheck, LIVE_CHECK_PHRASES)}.</li>` : ""}
          <li>
            By hand: the pilot's hand checks are described in its README; they are not stored per
            row.
          </li>
        </ul>
        ${reportProblem("evidence row", r.id)}`,
    ),
  );
});

/** A byte range as R2 takes it, from "a-b", "a-" or "-n" (inclusive, like an HTTP Range). */
export function parseByteRange(spec: string): R2Range | null {
  const m = /^(\d{0,15})-(\d{0,15})$/.exec(spec.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") return { suffix: Number(m[2]) };
  const offset = Number(m[1]);
  if (m[2] === "") return { offset };
  const end = Number(m[2]);
  return end < offset ? null : { offset, length: end - offset + 1 };
}

const TEXT_EXT = new Set(["json", "txt", "html", "htm", "csv", "xml", "tsv"]);

/** A content type that cannot run on our origin: text shown as text, PDF as PDF, else a download. */
export function safeContentType(r2Key: string): string {
  const ext = r2Key.split("/").pop()?.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "application/pdf";
  if (TEXT_EXT.has(ext)) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

trust.get("/receipts/snapshot/:id", async (c) => {
  const id = c.req.param("id");
  if (!RECEIPT_ID_RE.test(id)) return badId(c);
  // ?bytes= is ours: a bad one is an error. A Range header we cannot serve (several ranges,
  // another unit) is ignored and the whole file sent, as HTTP allows.
  const query = c.req.query("bytes");
  const header = c.req.header("Range");
  let range: R2Range | null | undefined;
  if (query !== undefined) {
    range = parseByteRange(query);
    if (range === null) return c.json({ error: "bytes must be a-b, a- or -n" }, 400);
  } else if (header?.startsWith("bytes=")) {
    range = parseByteRange(header.slice(6)) ?? undefined;
  }
  const snap = await getSnapshot(c.env.GAPMAP_DB, Number(id));
  if (!snap) return c.json({ error: "Not found" }, 404);
  const head = await c.env.SOURCES.head(snap.r2Key);
  if (!head) {
    log.warn("stored copy missing from R2", { snapshot_id: snap.id, error_kind: "integrity" });
    return c.json({ error: "Stored copy not found" }, 404);
  }
  let offset = 0;
  let length = head.size;
  if (range) {
    if ("suffix" in range) {
      length = Math.min(range.suffix, head.size);
      offset = head.size - length;
    } else {
      offset = range.offset ?? 0;
      length = Math.min(range.length ?? head.size - offset, head.size - offset);
    }
    if (offset >= head.size || length <= 0) {
      return c.body(null, 416, { "Content-Range": `bytes */${head.size}` });
    }
  }
  const obj = await c.env.SOURCES.get(snap.r2Key, range ? { range: { offset, length } } : {});
  if (!obj) return c.json({ error: "Stored copy not found" }, 404);
  const name = snap.r2Key.split("/").pop() ?? `snapshot-${snap.id}`;
  const headers: Record<string, string> = {
    "Content-Type": safeContentType(snap.r2Key),
    "Content-Length": String(length),
    "Content-Disposition": `inline; filename="${name.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    // Only the key gets these bytes, so no shared cache may hand them on.
    "Cache-Control": "private, no-store",
    "X-Snapshot-Sha256": snap.sha256,
  };
  // Stored pages are someone else's HTML: never let them run as our origin.
  if (!headers["Content-Type"]!.startsWith("application/pdf")) {
    headers["Content-Security-Policy"] = "sandbox; default-src 'none'";
  }
  if (range) headers["Content-Range"] = `bytes ${offset}-${offset + length - 1}/${head.size}`;
  return c.body(obj.body, range ? 206 : 200, headers);
});

interface PilotSummary {
  topic: ResearchTopic;
  rows: number;
  governments: number;
  states: number;
  stored: number;
  checks: [string, number][];
  liveExact: number;
  liveChecked: number;
}

/** The pilots' counts, from the bundled evidence rows. */
export function pilotSummaries(rows: PilotEvidence[]): PilotSummary[] {
  const by = new Map<ResearchTopic, PilotEvidence[]>();
  for (const r of rows) by.set(r.topic, [...(by.get(r.topic) ?? []), r]);
  return [...by].map(([topic, rs]) => {
    const checks = new Map<string, number>();
    for (const r of rs) {
      const k = r.storedCheck ?? "";
      checks.set(k, (checks.get(k) ?? 0) + 1);
    }
    const live = rs.filter((r) => r.liveCheck !== null && r.liveCheck !== "not_rechecked");
    return {
      topic,
      rows: rs.length,
      governments: new Set(rs.map((r) => r.govId ?? r.government)).size,
      states: new Set(rs.map((r) => r.state)).size,
      stored: rs.filter((r) => r.copies.some((s) => s.snapshotId !== null)).length,
      checks: [...checks].sort((a, b) => b[1] - a[1]),
      liveExact: live.filter((r) => r.liveCheck === "exact").length,
      liveChecked: live.length,
    };
  });
}

const DATASET_LABELS: Record<string, { label: string; doc: string }> = {
  websites: { label: "Official websites", doc: "docs/data-card.md" },
  meetings: { label: "Public meetings", doc: "docs/adr/0026-meetings-index-depth-trial.md" },
  agenda_items: { label: "Agenda items", doc: "docs/data-card.md" },
  votes: { label: "Recorded votes", doc: "docs/data-card.md" },
};

trust.get("/status", async (c) => {
  const now = Date.now();
  if (!statusCache || now - statusCache.at > STATUS_CACHE_MS) {
    statusCache = { at: now, value: await trustStatus(c.env.GAPMAP_DB, new Date(now)) };
  }
  const s = statusCache.value;
  const pilots = pilotSummaries(await loadPilotRows());
  const groups = groupHandChecks(s.handChecks);
  // Running totals counted back from today's totals, so rows older than the window still count.
  let cumMeetings = s.datasets.find((d) => d.key === "meetings")?.rows ?? 0;
  let cumItems = s.datasets.find((d) => d.key === "agenda_items")?.rows ?? 0;
  const months = [...s.months]
    .reverse()
    .map((m) => {
      const row = { ...m, cumMeetings, cumItems };
      cumMeetings -= m.meetings;
      cumItems -= m.agendaItems;
      return row;
    })
    .reverse();
  const cc = s.crosscheck;
  const ccJudged = cc.match + cc.mismatch;
  const dir = answerSplit(s.directory.governments);
  return c.html(
    page(
      "Status",
      html`<p class="kicker">Status</p>
        <h1>What Open Data Works holds today</h1>
        <p class="muted">
          Counted ${s.generatedAt.replace("T", " ").slice(0, 16)} UTC. Newest stored source file:
          ${s.lastSnapshotAt ?? "none"}. The directory's base is all ${fmt(dir.base)}
          general-purpose governments in the Census of Governments, including
          ${fmt(dir.counts.dissolved)} since dissolved or merged; later layers are measured against
          the ${fmt(dir.counts.website)} with a website. The per-state table counts the
          ${fmt(s.totals.governments)} active governments.
        </p>

        <h2>Website directory</h2>
        <p><b>${headlineText(dir)}</b></p>
        <p class="muted">
          By population: ${headlineText(answerSplit(s.directory.population), "people")} Base: every
          government in the Census of Governments; it never shrinks. Still to answer:
          ${fmt(dir.counts.not_searched)} governments not yet searched with the standard search.
          Dissolved or merged since the Census: ${fmt(dir.counts.dissolved)}, counted on the base
          but neither answered nor open.
        </p>

        <h2>Datasets</h2>
        <div class="cards">
          ${s.datasets.map((d) => {
            const meta = DATASET_LABELS[d.key] ?? { label: d.key, doc: "docs/data-card.md" };
            return html`<div class="card">
              <small>${meta.label}</small><b>${fmt(d.rows)}</b>
              ${d.governmentsWithWebsite !== null
                ? html`<small
                      >${laterLayerText(
                        "Found",
                        d.governmentsWithWebsite,
                        dir.counts.website,
                        dir.base,
                      )}</small
                    ><br />`
                : html`<small
                      >${fmt(dir.counts.website)} governments with a website
                      (${pct(dir.counts.website, dir.base)} of all ${fmt(dir.base)})</small
                    ><br />`}
              ${d.key === "agenda_items" && d.publishable !== null
                ? html`<small>${fmt(d.publishable)} pass the publishing gate</small><br />`
                : ""}
              <small
                >Updated ${day(d.updatedAt)} · ${link(DOCS_BASE_URL + meta.doc, "data card")}</small
              >
            </div>`;
          })}
        </div>

        <h2>Topic trackers</h2>
        <p class="muted">
          Each row is one item quoted from an official record, with a link to the record and to our
          stored copy.
        </p>
        <div class="table">
          <table>
            <tr>
              <th>Tracker</th>
              <th>Items</th>
              <th>Govts</th>
              <th>Stored</th>
            </tr>
            ${pilots.map(
              (p) =>
                html`<tr>
                  <td>
                    ${link(
                      `${DOCS_BASE_URL}docs/research/${RESEARCH_TOPICS[p.topic].pilot}/README.md`,
                      RESEARCH_TOPIC_LABELS[p.topic],
                    )}
                  </td>
                  <td>${fmt(p.rows)}</td>
                  <td>${fmt(p.governments)}</td>
                  <td>${pct(p.stored, p.rows)}</td>
                </tr>`,
            )}
          </table>
        </div>

        <h2>Measured accuracy</h2>
        <p>
          Hand checks: a person opened the official page for each sampled row and compared it with
          ours. The latest check of each dataset comes first.
        </p>
        <p class="muted">
          Range: the true rate is very likely between these two numbers (a 95% Wilson interval).
        </p>
        ${s.handChecks.length
          ? html`<ul class="checks">
                ${groups.current.map((h) => html`<li>${handCheckLine(h)}</li>`)}
              </ul>
              ${groups.earlier.length
                ? html`<details>
                    <summary>Earlier checks (${groups.earlier.length})</summary>
                    <ul class="checks">
                      ${groups.earlier.map(
                        (e) =>
                          html`<li>
                            ${e.dropAudit
                              ? html`<small
                                    ><b>Check of rows a newer version removed.</b> Here “wrong”
                                    means the removal was right; this is not an accuracy
                                    rate.</small
                                  ><br />`
                              : e.replacedBy
                                ? html`<small
                                      ><b>Replaced by</b> ${sampleLabel(
                                        groups.current.find((c) => c.sample === e.replacedBy) ??
                                          e.check,
                                      )}.</small
                                    ><br />`
                                : ""}
                            ${handCheckLine(e.check)}
                          </li>`,
                      )}
                    </ul>
                  </details>`
                : ""}`
          : html`<p class="muted">No hand checks are stored yet.</p>`}
        <p class="muted">
          Agenda items and votes: hand checks so far are written up in the trackers' notes, not
          stored in the database, so this page does not show them.
        </p>
        <p>
          Machine check, CivicClerk agenda items against the agenda PDF: ${fmt(cc.match)} of
          ${fmt(ccJudged)} meetings match (${pct(cc.match, ccJudged)}); ${fmt(cc.template)} more are
          the platform's unedited agenda template, held and not counted as a mismatch;
          ${fmt(cc.unreadable)} unreadable, ${fmt(cc.stale)} need a fresh check,
          ${fmt(cc.unchecked)} not yet checked.
        </p>
        <p>Topic trackers, how each quote was confirmed (machine checks, every row):</p>
        <ul class="checks">
          ${pilots.map(
            (p) =>
              html`<li>
                <b>${RESEARCH_TOPIC_LABELS[p.topic]}</b>
                <ul>
                  ${p.checks.map(
                    ([k, n]) => html`<li>${fmt(n)} ${n === 1 ? "row" : "rows"}: ${phrased(k)}</li>`,
                  )}
                  ${p.liveChecked
                    ? html`<li>
                        ${fmt(p.liveExact)} of ${fmt(p.liveChecked)} re-fetched from the official
                        site: quote still there word for word
                      </li>`
                    : ""}
                </ul>
              </li>`,
          )}
        </ul>

        <h2>Growth</h2>
        <p class="muted">
          Rows first collected each month, and the running total at the month's end (months with no
          new rows are left out).
        </p>
        <div class="table">
          <table>
            <tr>
              <th>Month</th>
              <th>Meetings</th>
              <th>Agenda items</th>
            </tr>
            ${months.map(
              (m) =>
                html`<tr>
                  <td>${m.month}</td>
                  <td>${fmt(m.cumMeetings)} <small>+${fmt(m.meetings)}</small></td>
                  <td>${fmt(m.cumItems)} <small>+${fmt(m.agendaItems)}</small></td>
                </tr>`,
            )}
          </table>
        </div>

        <h2>By state</h2>
        <div class="table">
          <table>
            <tr>
              <th>State</th>
              <th>Govts</th>
              <th>Websites</th>
              <th>Meetings</th>
              <th>Items</th>
              <th>Votes</th>
            </tr>
            ${s.states.map(
              (r) =>
                html`<tr>
                  <td>${r.state}</td>
                  <td>${fmt(r.governments)}</td>
                  <td>${pct(r.websites, r.governments)}</td>
                  <td>${fmt(r.meetings)}</td>
                  <td>${fmt(r.agendaItems)}</td>
                  <td>${fmt(r.votes)}</td>
                </tr>`,
            )}
          </table>
        </div>`,
    ),
  );
});

export default trust;
