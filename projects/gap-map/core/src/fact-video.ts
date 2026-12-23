// Pure pieces of the daily fact video (Desk task odw-daily-fact-video): the frame layout as HTML,
// the text the speech synthesizer reads, and the review manifest. scripts/fact-video.mjs does the
// rendering (Chromium screenshots, ffmpeg + flite); nothing here touches a network or a file.
import { US_STATE_TILES, type Fact } from "./fact-finder.js";

export const FACT_VIDEO_WIDTH = 1080;
export const FACT_VIDEO_HEIGHT = 1920;

/** A review entry: the fact, the video made from it and a person's verdict after checking it. */
export interface FactVideoEntry {
  n: string;
  fact: Fact;
  video?: string;
  seconds?: number;
  hand_check: { verdict: "pending" | "pass" | "fail"; note: string };
}

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

/** The tile map: every state a square, the fact's states lit. */
export function stateTileMapSvg(states: readonly string[]): string {
  const lit = new Set(states);
  const size = 74;
  const gap = 8;
  const cells = Object.entries(US_STATE_TILES)
    .map(([code, t]) => {
      const x = t.col * (size + gap);
      const y = t.row * (size + gap);
      const on = lit.has(code);
      return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="10" fill="${on ? "#f59e0b" : "#1e293b"}"/>
<text x="${x + size / 2}" y="${y + size / 2 + 9}" text-anchor="middle" font-size="26" font-weight="700" fill="${on ? "#111827" : "#64748b"}">${code}</text>`;
    })
    .join("\n");
  const w = 12 * (size + gap) - gap;
  const h = 8 * (size + gap) - gap;
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="Inter, DejaVu Sans, sans-serif">${cells}</svg>`;
}

function barsHtml(fact: Fact): string {
  if (fact.bars.length === 0) return "";
  const max = Math.max(...fact.bars.map((b) => b.value), 1);
  const rows = fact.bars
    .map(
      (b) => `<div class="bar${b.highlight ? " hi" : ""}">
  <div class="bl">${escapeHtml(b.label)}</div>
  <div class="bt"><div class="bf" style="width:${Math.max(2, (b.value / max) * 100).toFixed(1)}%"></div></div>
  <div class="bv">${escapeHtml(b.display)}</div>
</div>`,
    )
    .join("\n");
  return `<div class="bars"><div class="bh">${escapeHtml(fact.bars_title)}</div>${rows}</div>`;
}

/**
 * One 1080x1920 frame: headline, subject, the map and/or bar chart, then either `caption` (the
 * sentence being spoken) or, with `end`, the caveat and the dataset link; the source line is on
 * every frame.
 */
export function factFrameHtml(
  fact: Fact,
  caption: string,
  opts: { end?: boolean; date?: string } = {},
): string {
  const visual = [
    fact.map_states.length > 0 ? `<div class="map">${stateTileMapSvg(fact.map_states)}</div>` : "",
    barsHtml(fact),
  ].join("");
  const body = opts.end
    ? `<div class="end">
  <div class="eh">Check it yourself</div>
  <div class="ec">${escapeHtml(fact.caveat)}</div>
  <div class="el">Data: ${escapeHtml(fact.dataset_link)}</div>
</div>`
    : `<div class="cap">${escapeHtml(caption)}</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; }
body { width: ${FACT_VIDEO_WIDTH}px; height: ${FACT_VIDEO_HEIGHT}px; background: #0b1220; color: #f8fafc;
  font-family: Inter, "DejaVu Sans", sans-serif; display: flex; flex-direction: column;
  padding: 88px 60px 72px; gap: 30px; overflow: hidden; }
.top { display: flex; justify-content: space-between; color: #94a3b8; font-size: 30px;
  font-weight: 700; letter-spacing: 3px; text-transform: uppercase; }
.top b { color: #f59e0b; }
.head { font-size: 62px; line-height: 1.12; font-weight: 800; }
.sub { font-size: 36px; color: #cbd5e1; margin-top: -16px; }
.map svg { width: 80%; height: auto; display: block; margin: 0 auto; }
.bars { display: flex; flex-direction: column; gap: 16px; }
.bh { font-size: 28px; color: #94a3b8; }
.bar { display: grid; grid-template-columns: 300px 1fr 190px; gap: 16px; align-items: center;
  font-size: 28px; color: #cbd5e1; }
.bl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bt { height: 34px; background: #1e293b; border-radius: 8px; overflow: hidden; }
.bf { height: 100%; background: #475569; }
.bar.hi { color: #fff; font-weight: 700; }
.bar.hi .bf { background: #f59e0b; }
.bv { text-align: right; }
.spacer { flex: 1 1 0; min-height: 0; }
.src, .cap, .end { flex-shrink: 0; }
.cap { background: rgba(15, 23, 42, 0.92); border: 2px solid #334155; border-radius: 24px;
  padding: 28px 34px; font-size: 42px; line-height: 1.3; font-weight: 600; }
.end { display: flex; flex-direction: column; gap: 28px; }
.eh { font-size: 56px; font-weight: 800; color: #f59e0b; }
.ec { font-size: 38px; line-height: 1.3; color: #e2e8f0; }
.el { font-size: 44px; font-weight: 700; }
.src { font-size: 26px; line-height: 1.35; color: #94a3b8; border-top: 2px solid #1e293b;
  padding-top: 20px; }
</style></head><body>
<div class="top"><span><b>Fact</b> from the data</span><span>${escapeHtml(opts.date ?? "")}</span></div>
<div class="head">${escapeHtml(fact.headline)}</div>
<div class="sub">${escapeHtml(fact.subject)}</div>
${visual}
<div class="spacer"></div>
${body}
<div class="src">${escapeHtml(fact.source_line)}</div>
</body></html>`;
}

/** Text flite reads well: no symbols it would spell out, quotes dropped, one line. */
export function speakable(sentence: string): string {
  return sentence
    .replace(/\$(\d[\d,]*(?:\.\d+)?)(\s+(?:thousand|million|billion|trillion))?/gi, "$1$2 dollars")
    .replace(/\$/g, "")
    .replace(/%/g, " percent")
    .replace(/[“”"]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The review queue as Markdown: every video with its fact, SQL, sources and hand check. */
export function factManifestMarkdown(entries: readonly FactVideoEntry[], asOf: string): string {
  const lines = [
    `# Fact videos for review — ${asOf}`,
    "",
    "Nothing here has been posted. A video may leave review only when its hand check is `pass`.",
    "",
  ];
  for (const e of entries) {
    const sources = e.fact.sources
      .map((s) => `snapshot ${s.snapshot_id} (${s.source}) ${s.source_url} → R2 \`${s.r2_key}\``)
      .join("; ");
    lines.push(
      `## ${e.n}. ${e.fact.headline}`,
      "",
      `- Video: \`${e.video ?? "(not rendered)"}\`${e.seconds ? ` (${e.seconds} s)` : ""}`,
      `- Fact id: \`${e.fact.id}\``,
      `- Narration: ${e.fact.narration.join(" ")}`,
      `- Caveat: ${e.fact.caveat}`,
      `- Sources: ${sources}`,
      `- Hand check: **${e.hand_check.verdict}**${e.hand_check.note ? ` — ${e.hand_check.note}` : ""}`,
      "",
      "```sql",
      e.fact.sql,
      "```",
      `Parameters: ${JSON.stringify(e.fact.params)}`,
      "",
    );
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- review page

/** One video on the review page: the render's entry, its asset URL and the day it was added. */
export interface ReviewQueueEntry extends FactVideoEntry {
  url?: string;
  added: string;
  /** Which section of the page: "v1" (rank leaders, before the novelty rule) or "v2". */
  series?: ReviewSeries;
  /** What a later check decided about posting it. The video and its fact stay on the page. */
  mark?: ReviewMark;
  /** When and where a person posted it, as they reported it. Unset = no posting recorded. */
  posted?: ReviewPosting;
}
export interface ReviewPosting {
  date: string;
  where: string;
}
/** Marks a video can carry, with the label shown on its card. */
export const REVIEW_MARKS = {
  do_not_post: "Do not post",
  wait: "Wait before posting",
  note: "Before posting",
} as const;
export interface ReviewMark {
  status: keyof typeof REVIEW_MARKS;
  why: string;
  date: string;
}
/** A video no mark holds back: a note alone does not. */
const isPostable = (v: ReviewQueueEntry): boolean =>
  v.hand_check.verdict === "pass" && (!v.mark || v.mark.status === "note");
/** Page sections. Entries saved before series existed are v1. */
export const REVIEW_SERIES = ["v1", "v2"] as const;
export type ReviewSeries = (typeof REVIEW_SERIES)[number];
export const CURRENT_REVIEW_SERIES: ReviewSeries = "v2";
export const seriesOf = (v: Pick<ReviewQueueEntry, "series">): ReviewSeries => v.series ?? "v1";
/** The review page's data, embedded in the page itself so a later session can read it back. */
export interface ReviewQueue {
  version: 1;
  videos: ReviewQueueEntry[];
  /** Facts whose hand check failed: never shown, never picked again. */
  skipped?: { id: string; added: string; note: string }[];
}

const QUEUE_SCRIPT_ID = "fact-video-queue";
/** An uploaded artifact asset (served at /_blob/<id>) — the only video source the page plays. */
const ASSET_URL = /^\/_blob\/[0-9a-f]{32}$/;

export function emptyReviewQueue(): ReviewQueue {
  return { version: 1, videos: [] };
}

/** Fact ids already on the page: pass them to the renderer as --used so no fact repeats. */
export function reviewQueueUsedIds(queue: ReviewQueue): string[] {
  return [...queue.videos.map((v) => v.fact.id), ...(queue.skipped ?? []).map((x) => x.id)];
}

/** The page's videos, oldest first, with the day each was added: the novelty rule's history. */
export function reviewQueueHistory(queue: ReviewQueue): { fact: Fact; added: string }[] {
  return queue.videos.map((v) => ({ fact: v.fact, added: v.added }));
}

/**
 * Adds the render's entries whose hand check passed, numbered after the last video, with their
 * asset URLs (by video file name). A fact already on the page is refused: the daily run must
 * pick with --used.
 */
export function appendToReviewQueue(
  queue: ReviewQueue,
  entries: readonly FactVideoEntry[],
  urls: Readonly<Record<string, string>>,
  added: string,
  series: ReviewSeries = CURRENT_REVIEW_SERIES,
): ReviewQueue {
  const used = new Set(reviewQueueUsedIds(queue));
  const videos = [...queue.videos];
  const skipped = [...(queue.skipped ?? [])];
  for (const e of entries) {
    if (used.has(e.fact.id)) throw new Error(`fact ${e.fact.id} is already on the review page`);
    if (e.hand_check.verdict === "pending") continue;
    used.add(e.fact.id);
    if (e.hand_check.verdict === "fail") {
      skipped.push({ id: e.fact.id, added, note: e.hand_check.note });
      continue;
    }
    // Only an uploaded asset of the page itself; anything else is dropped, never played.
    const given = e.video ? urls[e.video] : undefined;
    const url = given && ASSET_URL.test(given) ? given : undefined;
    videos.push({
      ...e,
      n: String(videos.length + 1).padStart(2, "0"),
      added,
      series,
      ...(url ? { url } : {}),
    });
  }
  return { version: 1, videos, ...(skipped.length > 0 ? { skipped } : {}) };
}

/**
 * Marks videos already on the page, by fact id. Nothing is removed: a marked fact still counts as
 * used, so no later day picks it again. A new mark replaces the old one.
 */
export function markReviewQueue(
  queue: ReviewQueue,
  marks: Readonly<Record<string, { status: string; why: string }>>,
  date: string,
): ReviewQueue {
  const on = new Set(queue.videos.map((v) => v.fact.id));
  for (const [id, m] of Object.entries(marks)) {
    if (!on.has(id)) throw new Error(`fact ${id} is not on the review page`);
    if (!Object.hasOwn(REVIEW_MARKS, m.status))
      throw new Error(
        `unknown mark "${m.status}" for ${id}. Valid: ${Object.keys(REVIEW_MARKS).join(", ")}`,
      );
    if (typeof m.why !== "string" || !m.why.trim()) throw new Error(`mark for ${id} needs a why`);
  }
  return {
    ...queue,
    videos: queue.videos.map((v) => {
      const m = Object.hasOwn(marks, v.fact.id) ? marks[v.fact.id] : undefined;
      return m
        ? { ...v, mark: { status: m.status as ReviewMark["status"], why: m.why.trim(), date } }
        : v;
    }),
  };
}

/**
 * Records when and where videos were posted, by fact id. Only what a person says they posted:
 * nothing here posts, and no run infers it.
 */
export function recordPosted(
  queue: ReviewQueue,
  posted: Readonly<Record<string, { date: string; where: string }>>,
): ReviewQueue {
  const on = new Set(queue.videos.map((v) => v.fact.id));
  for (const [id, p] of Object.entries(posted)) {
    if (!on.has(id)) throw new Error(`fact ${id} is not on the review page`);
    const day = typeof p.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.date);
    if (!day || Number.isNaN(Date.parse(p.date)))
      throw new Error(`posting of ${id} needs a date as YYYY-MM-DD`);
    if (typeof p.where !== "string" || !p.where.trim())
      throw new Error(`posting of ${id} needs where it was posted`);
  }
  return {
    ...queue,
    videos: queue.videos.map((v) => {
      const p = Object.hasOwn(posted, v.fact.id) ? posted[v.fact.id] : undefined;
      return p ? { ...v, posted: { date: p.date, where: p.where.trim() } } : v;
    }),
  };
}

/** The queue embedded in a review page, or null when the page has none. */
export function readReviewQueue(html: string): ReviewQueue | null {
  const m = new RegExp(
    `<script type="application/json" id="${QUEUE_SCRIPT_ID}">([\\s\\S]*?)</script>`,
  ).exec(html);
  if (!m?.[1]) return null;
  const q = JSON.parse(m[1]) as ReviewQueue;
  return q.version === 1 && Array.isArray(q.videos) ? q : null;
}

const KIND_LABELS: Record<string, string> = {
  finance_debt_per_resident: "Debt",
  employment_per_resident: "Staffing",
  permits_most_homes: "Housing",
  water_health_violation_share: "Water",
  water_lead_above_action_level: "Lead",
  opioid_paid_national: "Opioid money",
  opioid_paid_state: "Opioid money",
  agenda_keyword: "Agendas",
  agenda_odd_item: "Odd agenda item",
  agenda_recurring_item: "Keeps coming back",
  agenda_only_one: "The only one",
  agenda_close_vote: "Close vote",
  agenda_unanimous_vote: "Unanimous vote",
  small_town_debt_per_resident: "Small-town debt",
  small_town_employees_per_resident: "Small-town staff",
  town_vs_town_debt: "Town vs town: debt",
  town_vs_town_employees: "Town vs town: staff",
  water_small_town_violations: "Small-town water",
};

const SERIES_INTRO: Record<ReviewSeries, { title: string; note: string }> = {
  v2: {
    title: "v2: a surprise about one place",
    note: "Picked by the novelty rule: no fact kind twice in 7 days; never the same table, state or shape twice in a row; big cities at most 1 in 5.",
  },
  v1: {
    title: "v1: rank leaders",
    note: "The first batch, before the novelty rule. Kept as made.",
  },
};

function reviewCard(v: ReviewQueueEntry): string {
  const f = v.fact;
  const url = v.url && ASSET_URL.test(v.url) ? v.url : null;
  const src = f.sources
    .map((s) => {
      let https: string | null = null;
      let host = s.source;
      if (/^https:\/\//.test(s.source_url)) {
        try {
          host = new URL(s.source_url).hostname;
          https = s.source_url;
        } catch {
          // Not a parseable URL: show the source name, link nothing.
        }
      }
      const link = https
        ? `<a href="${escapeHtml(https)}">${escapeHtml(host)}</a>`
        : escapeHtml(host);
      return `<li>${link} · snapshot ${s.snapshot_id}<br><code>${escapeHtml(s.r2_key)}</code></li>`;
    })
    .join("");
  const verdict = escapeHtml(v.hand_check.verdict);
  return `<article class="card" id="v${escapeHtml(v.n)}">
  <div class="vid">${url ? `<video controls preload="metadata" playsinline src="${url}"></video>` : `<div class="novid">Video not uploaded</div>`}</div>
  <div class="body">
    <div class="meta"><span class="n">${escapeHtml(v.n)}</span><span>${escapeHtml(KIND_LABELS[f.kind] ?? f.kind)}</span><span>${v.seconds ?? ""} s</span><span>added ${escapeHtml(v.added)}</span><span>${v.posted ? `posted on ${escapeHtml(v.posted.date)}: ${escapeHtml(v.posted.where)}` : "no posting recorded"}</span><span class="verdict ${verdict}">Hand check: ${verdict}</span></div>
${
  v.mark
    ? `    <p class="mark ${escapeHtml(v.mark.status)}"><b>${escapeHtml(REVIEW_MARKS[v.mark.status] ?? v.mark.status)}</b> ${escapeHtml(v.mark.why)} <span>(${escapeHtml(v.mark.date)})</span></p>
`
    : ""
}    <h2>${escapeHtml(f.headline)}</h2>
    <p class="subj">${escapeHtml(f.subject)}</p>
    <p class="narr">${escapeHtml(f.narration.join(" "))}</p>
    <p class="check">${escapeHtml(v.hand_check.note)}</p>
    <p class="cav">Caveat on screen: ${escapeHtml(f.caveat)}</p>
    <details><summary>Source and SQL</summary>
      <ul class="src">${src}</ul>
      <div class="scroll"><pre>${escapeHtml(f.sql)}</pre></div>
      <p class="params">Parameters: <code>${escapeHtml(JSON.stringify(f.params))}</code></p>
    </details>
  </div>
</article>`;
}

/** The private review page (Artifact content: no doctype or head; the viewer wraps it). */
export function reviewPageHtml(queue: ReviewQueue): string {
  const passed = queue.videos.filter((v) => v.hand_check.verdict === "pass").length;
  const postable = queue.videos.filter(isPostable).length;
  const held = queue.videos.length - postable;
  const posted = queue.videos.filter((v) => v.posted).length;
  const last =
    queue.videos
      .map((v) => v.added)
      .sort()
      .pop() ?? "";
  const json = JSON.stringify(queue).replace(/</g, "\\u003c");
  return `<title>Fact Video Review</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@700&family=Inter:wght@400;600&display=swap" rel="stylesheet">
<style>
/* VOICE work: a review queue one person reads on a phone
   IDEA a newsroom video desk: each clip on its own slip with the check written on it
   PICTURE the vertical videos themselves, one per slip
   COLOUR transit green band, white ground, lime accent, coral for a failed check
   TYPE Inter Tight 700 + Inter
   LAYOUT band with the counts; slips with video left, notes right; phones stack */
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#0d1412);--ink:light-dark(#10201c,#e8efe9);--soft:light-dark(#51625d,#9fb1aa);--line:light-dark(#dfe6e3,#24322e);--band:#00463c;--lime:#e6f5c8;--coral:#ff6f59;--panel:light-dark(#f4f8f6,#141f1c)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{background:var(--bg);color:var(--ink);font:16px/1.55 Inter,system-ui,sans-serif;margin:0;overflow-x:clip}
.band{padding-block:clamp(28px,4vw,56px);padding-left:max(5vw,16px,env(safe-area-inset-left,0px));padding-right:max(5vw,16px,env(safe-area-inset-right,0px))}
.top{background:var(--band);color:#fff;margin-top:calc(-1*env(safe-area-inset-top,0px));padding-top:calc(env(safe-area-inset-top,0px) + 2.5rem)}
.top .in{max-width:1240px;margin:0 auto;display:grid;gap:20px}
h1{font:700 clamp(32px,5vw,48px)/1.05 "Inter Tight",Inter,sans-serif;letter-spacing:-.02em;margin:0;max-width:20ch}
.lede{color:var(--lime);font-size:17px;max-width:62ch;margin:0}
.figs{display:grid;grid-template-columns:repeat(auto-fit,minmax(9em,1fr));gap:12px;border-top:1px solid #ffffff33;padding-top:16px}
.figs b{display:block;font:700 34px/1 "Inter Tight",Inter,sans-serif}
.figs span{font-size:14px;color:#cfe3da}
.list{max-width:1240px;margin:0 auto;display:grid;gap:24px}
.card{display:grid;grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:24px;border:1px solid var(--line);border-radius:14px;padding:18px;background:var(--panel)}
.vid video,.novid{width:100%;aspect-ratio:9/16;border-radius:10px;background:#0b1220;display:block}
.novid{display:grid;place-items:center;color:#94a3b8}
.meta{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;font-size:14px;color:var(--soft)}
.n{font:700 18px "Inter Tight",Inter,sans-serif;color:var(--ink)}
.verdict{font-weight:600;padding:2px 10px;border-radius:99px;background:var(--lime);color:#173d2f}
.verdict.fail{background:var(--coral);color:#fff}
.verdict.pending{background:var(--line);color:var(--ink)}
h2{font:700 26px/1.15 "Inter Tight",Inter,sans-serif;letter-spacing:-.01em;margin:10px 0 2px}
.mark{margin:12px 0 0;padding:10px 12px;border-radius:8px;border:2px solid var(--band)}
.mark.do_not_post{background:var(--coral);border-color:var(--coral);color:#10201c}
.mark span{font-size:14px}
.subj{color:var(--soft);margin:0 0 10px}
.narr{margin:0 0 12px}
.check{margin:0 0 10px;padding-left:12px;border-left:3px solid var(--band)}
.cav{font-size:14px;color:var(--soft);margin:0 0 10px}
details{font-size:14px}
summary{cursor:pointer;font-weight:600;min-height:44px;display:flex;align-items:center}
.src{padding-left:18px;margin:6px 0}
code{overflow-wrap:anywhere;font-size:13px}
.scroll{overflow-x:auto}
pre{font-size:13px;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:12px;margin:8px 0}
a{color:inherit}
.series{max-width:1240px;margin:0 auto 48px}
.sh{border-bottom:2px solid var(--band);margin-bottom:20px;padding-bottom:8px}
.st{font:700 clamp(24px,3.4vw,32px)/1.1 "Inter Tight",Inter,sans-serif;margin:0}
.st span{font:600 15px Inter,sans-serif;color:var(--soft);margin-left:8px}
.sh p{margin:6px 0 0;color:var(--soft);font-size:15px;max-width:70ch}
.foot{max-width:1240px;margin:0 auto;font-size:14px;color:var(--soft)}
@media(max-width:640px){.card{grid-template-columns:minmax(0,1fr)}.vid{max-width:320px;margin:0 auto;width:100%}}
</style>
<header class="band top"><div class="in">
  <h1>${postable} fact videos ready for review${held > 0 ? `, ${held} held back` : ""}</h1>
  <p class="lede">${posted > 0 ? `${posted} recorded as posted.` : "No posting is recorded."} Each clip is 30 to 60 seconds, 1080 by 1920, voiced with the open-source flite synthesizer. The public source file is named under each one.</p>
  <div class="figs"><div><b>${passed} of ${queue.videos.length}</b><span>passed the first hand check${held > 0 ? `; ${held} later held back` : ""}</span></div><div><b>${escapeHtml(last)}</b><span>last added</span></div></div>
</div></header>
<main class="band">${[...REVIEW_SERIES]
    .reverse()
    .map((series) => {
      const vids = queue.videos.filter((v) => seriesOf(v) === series);
      if (vids.length === 0) return "";
      const intro = SERIES_INTRO[series];
      return `<section class="series" id="${series}"><div class="sh"><h2 class="st">${escapeHtml(intro.title)} <span>${vids.length} videos</span></h2><p>${escapeHtml(intro.note)}</p></div><div class="list">${vids.map(reviewCard).join("\n")}</div></section>`;
    })
    .join("\n")}</main>
<footer class="band"><p class="foot">Private review queue for Open Data Works. The last frame of each video shows a dataset link placeholder until the dataset has a public home.</p></footer>
<script type="application/json" id="${QUEUE_SCRIPT_ID}">${json}</script>`;
}
