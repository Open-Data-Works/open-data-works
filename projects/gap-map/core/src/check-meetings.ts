// The meetings side of the accuracy-check harness (check-harness.ts): which pages a drawn meeting
// source or meeting is judged on, and what a reader sees of them. Two questions, two check types:
//
// - `meeting_sources`: does the portal belong to THIS government? Judged on the portal as we read
//   it, the government's own website and one recent agenda (its header names who meets).
// - `meetings`: is the row right? Judged on the platform's own record of the meeting and on the
//   documents its agenda and minutes links open.
//
// Pure: scripts/check-harness.mjs fetches (check-fetch etiquette) and reads page 1 of each PDF.

import { extractOutboundLinksWithText } from "./html.js";
import { classifyDocText } from "./meetings-doc-text.js";
import {
  isMeetingPlatform,
  listedEventId,
  meetingListingUrl,
  parseMeetingListing,
  type MeetingPlatform,
  type ParsedMeeting,
} from "./meetings.js";
import { pageFeatures } from "./page-features.js";

/** What a page is evidence of; a packet names each page by its role. */
export const EVIDENCE_ROLES = ["portal", "site", "record", "agenda", "minutes"] as const;
export type EvidenceRole = (typeof EVIDENCE_ROLES)[number];

export interface EvidenceUrl {
  role: EvidenceRole;
  url: string;
}

/** One evidence page as fetched: check-fetch's outcome, the body, and a PDF's page 1 as text. */
export interface EvidencePage extends EvidenceUrl {
  outcome: string;
  finalUrl?: string;
  contentType?: string;
  file?: string;
  body?: string;
  /** Page 1's text layer when the answer is a PDF ("" for a scan: the reader opens `file`). */
  pdfText?: string;
}

/** Characters of a document's page 1 shown to a reader. */
export const PACKET_DOC_CHARS = 1500;
/** Characters of the head and of the foot (address, copyright) of a page. */
export const PACKET_SITE_HEAD = 1000;
export const PACKET_PORTAL_HEAD = 300;
export const PACKET_SITE_FOOT = 700;
/** Links on the government's own site into meetings, agendas or the platform. */
export const PACKET_SITE_LINKS = 8;
/** Events of a portal's listing shown to a reader. */
export const PACKET_PORTAL_EVENTS = 6;
/** Days before the source's latest meeting the portal listing is asked for. */
const PORTAL_WINDOW_DAYS = 45;

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const http = (v: unknown): string | null => {
  const s = text(v);
  return s !== null && /^https?:\/\//i.test(s) ? s : null;
};

function sourceOf(
  row: Record<string, unknown>,
): { platform: MeetingPlatform; tenant: string } | null {
  const platform = row["platform"];
  const tenant = text(row["tenant"]);
  return isMeetingPlatform(platform) && tenant !== null ? { platform, tenant } : null;
}

const pages = (list: [EvidenceRole, string | null][]): EvidenceUrl[] =>
  list.flatMap(([role, url]) => (url === null ? [] : [{ role, url }]));

/**
 * The pages a drawn meeting source is judged on. CivicClerk's and Legistar's portals are read
 * through the API the loader reads (the portal page is an empty script shell).
 */
export function meetingSourceEvidence(row: Record<string, unknown>): EvidenceUrl[] {
  const s = sourceOf(row);
  let portal = http(row["portal_url"]);
  if (s && (s.platform === "civicclerk" || s.platform === "legistar")) {
    const last = Date.parse(`${text(row["latest_date"]) ?? ""}T00:00:00Z`);
    const from = new Date((Number.isNaN(last) ? 0 : last) - PORTAL_WINDOW_DAYS * 86_400_000);
    portal = meetingListingUrl(s.platform, s.tenant, from.toISOString().slice(0, 10));
  }
  return pages([
    ["portal", portal],
    ["site", http(row["website_url"])],
    ["agenda", http(row["agenda_url"])],
  ]);
}

/** The pages a drawn meeting is judged on: the platform's record, then what its links open. */
export function meetingEvidence(row: Record<string, unknown>): EvidenceUrl[] {
  const s = sourceOf(row);
  const id = row["vendor_event_id"];
  let record: string | null = null;
  if (s && (typeof id === "string" || typeof id === "number")) {
    const e = encodeURIComponent(String(id));
    record =
      s.platform === "legistar"
        ? `https://webapi.legistar.com/v1/${encodeURIComponent(s.tenant)}/events/${e}`
        : s.platform === "civicclerk"
          ? `https://${s.tenant}.api.civicclerk.com/v1/Events/${e}`
          : s.platform === "agendacenter"
            ? http(row["portal_url"])
            : http(row["detail_url"]);
  }
  return pages([
    ["record", record],
    ["agenda", http(row["agenda_url"])],
    ["minutes", http(row["minutes_url"])],
  ]);
}

/** The platform's own record of a drawn meeting as today's parser reads it, or null. */
export function liveMeeting(row: Record<string, unknown>, body: string): ParsedMeeting | null {
  const s = sourceOf(row);
  // eScribe's, Municode's and iQM2's record is the meeting's own page, not a listing to parse.
  if (!s || ["escribe", "municode_meetings", "iqm2"].includes(s.platform)) return null;
  const id = listedEventId(String(row["vendor_event_id"]));
  try {
    // A single event is parsed as a listing of one.
    const listing =
      s.platform === "legistar"
        ? `[${body}]`
        : s.platform === "civicclerk"
          ? `{"value":[${body}]}`
          : body;
    const { meetings } = parseMeetingListing(s.platform, s.tenant, listing);
    return meetings.find((m) => m.vendorEventId === id) ?? null;
  } catch {
    return null;
  }
}

/** The stored fields of a meeting that differ from the platform's live record. */
export function meetingDifferences(row: Record<string, unknown>, live: ParsedMeeting): string[] {
  const same = (k: string, v: unknown) => (row[k] ?? null) === v;
  return [
    ["body", live.body],
    ["title", live.title],
    ["meeting_date", live.meetingDate],
    ["meeting_time", live.meetingTime],
    ["agenda_url", live.agendaUrl],
    ["minutes_url", live.minutesUrl],
  ]
    .filter(([k, v]) => !same(k as string, v))
    .map(([k]) => k as string);
}

/**
 * Shadow rule `meeting_record_and_agenda`: every stored field equals the platform's live record and
 * the agenda link opens a document whose page 1 names the meeting's date and contradicts nothing
 * (classifyDocText). It only ever calls a row right, and only without a minutes link: which
 * meeting's minutes a link opens is a reader's question.
 */
export function meetingRecordAndAgenda(
  row: Record<string, unknown>,
  evidence: readonly EvidencePage[],
): boolean {
  const record = evidence.find((p) => p.role === "record");
  const agenda = evidence.find((p) => p.role === "agenda");
  if (!record?.body || !agenda?.pdfText || text(row["minutes_url"]) !== null) return false;
  const live = liveMeeting(row, record.body);
  if (live === null || live.cancelled || meetingDifferences(row, live).length > 0) return false;
  const verdict = classifyDocText(
    {
      meeting_date: String(row["meeting_date"]),
      title: text(row["title"]),
      body: text(row["body"]),
    },
    {
      name: text(row["name"]) ?? "",
      gov_type: text(row["gov_type"]) ?? "",
      state: text(row["state"]) ?? "",
    },
    agenda.pdfText,
    "agenda",
  );
  return verdict.verdict === "fits";
}

// ── What a reader sees ──────────────────────────────────────────────────────────────────────

const plain = (html: string): string =>
  html
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?(<\/\1>|$)/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();

function parsed(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

/** The fields of a platform's event record that say what it is, as the platform gives them. */
const EVENT_FIELDS = [
  "EventBodyName",
  "EventDate",
  "EventTime",
  "EventLocation",
  "EventAgendaStatusName",
  "EventComment",
  "EventAgendaFile",
  "EventMinutesFile",
  "eventName",
  "categoryName",
  "eventCategoryName",
  "startDateTime",
  "eventDescription",
  "eventLocation",
  "publishedFiles",
] as const;

function eventFields(e: unknown): Record<string, unknown> {
  const r = (typeof e === "object" && e !== null ? e : {}) as Record<string, unknown>;
  return Object.fromEntries(
    EVENT_FIELDS.filter((k) => r[k] !== undefined && r[k] !== null && r[k] !== "").map((k) => [
      k,
      k === "publishedFiles" && Array.isArray(r[k])
        ? (r[k] as Record<string, unknown>[]).map((f) => ({
            type: f?.["type"],
            name: f?.["name"],
            fileId: f?.["fileId"],
          }))
        : r[k],
    ]),
  );
}

/** The AgendaCenter row that lists the meeting, as text, under its board's heading. */
function agendaCenterRow(html: string, id: string): string | null {
  const at = html.search(new RegExp(`/AgendaCenter/ViewFile/\\w+/_\\d{8}-${id}(?!\\d)`, "i"));
  if (at < 0) return null;
  const from = html.lastIndexOf('class="catAgendaRow"', at);
  const next = html.indexOf('class="catAgendaRow"', at);
  const start = from < 0 ? at : html.indexOf(">", from) + 1;
  return plain(html.slice(start, next < 0 ? at + 4000 : next).replace(/<[^>]*$/, "")).slice(0, 600);
}

function documentView(p: EvidencePage): Record<string, unknown> {
  const base = { role: p.role, url: p.url, outcome: p.outcome };
  if (p.outcome !== "fetched") return base;
  const shown = p.pdfText ?? (/html|text/i.test(p.contentType ?? "") ? plain(p.body ?? "") : null);
  return {
    ...base,
    ...(p.finalUrl && p.finalUrl !== p.url ? { finalUrl: p.finalUrl } : {}),
    contentType: p.contentType ?? null,
    file: p.file ?? null,
    page1: shown === null ? null : shown.slice(0, PACKET_DOC_CHARS),
    ...(shown === null || shown.trim() === ""
      ? { note: "no text layer: open the saved file in the check's folder" }
      : {}),
  };
}

function siteView(p: EvidencePage, tenant: string | null): Record<string, unknown> {
  const base = { role: p.role, url: p.url, outcome: p.outcome };
  if (p.outcome !== "fetched" || p.body === undefined) return base;
  const all = plain(p.body);
  const slug = (tenant ?? "").toLowerCase().replace(/^https?:\/\//, "");
  const f = pageFeatures(p.body);
  return {
    ...base,
    finalUrl: p.finalUrl ?? p.url,
    title: f.title,
    headings: f.headings.slice(0, 12),
    head: all.slice(0, PACKET_SITE_HEAD),
    foot: all.length > PACKET_SITE_HEAD ? all.slice(-PACKET_SITE_FOOT) : "",
    links: extractOutboundLinksWithText(p.body, p.finalUrl ?? p.url)
      .filter(
        (l) =>
          /agenda|minutes|meeting|legistar|civicclerk|escribe/i.test(`${l.text} ${l.url}`) ||
          (slug !== "" && !slug.includes(".") && l.url.toLowerCase().includes(slug)),
      )
      .slice(0, PACKET_SITE_LINKS)
      .map((l) => `${l.text || "(no text)"} -> ${l.url}`),
  };
}

function portalView(p: EvidencePage): Record<string, unknown> {
  const base = { role: p.role, url: p.url, outcome: p.outcome };
  if (p.outcome !== "fetched" || p.body === undefined) return base;
  const v = parsed(p.body);
  const events = Array.isArray(v)
    ? (v as unknown[])
    : typeof v === "object" && v !== null && Array.isArray((v as Record<string, unknown>)["value"])
      ? ((v as Record<string, unknown>)["value"] as unknown[])
      : null;
  // A portal page (AgendaCenter, eScribe): who runs it is in its title, head and foot; its boards
  // are the row's `bodies`.
  if (events === null) {
    const all = plain(p.body);
    return {
      ...base,
      finalUrl: p.finalUrl ?? p.url,
      title: pageFeatures(p.body).title,
      head: all.slice(0, PACKET_PORTAL_HEAD),
      foot: all.length > PACKET_PORTAL_HEAD ? all.slice(-PACKET_SITE_FOOT) : "",
    };
  }
  return {
    ...base,
    events: events
      .slice(-PACKET_PORTAL_EVENTS)
      .map((e) =>
        Object.fromEntries(Object.entries(eventFields(e)).filter(([k]) => k !== "publishedFiles")),
      ),
  };
}

const storedOf = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => k !== "row_id" && k !== "k" && k !== "n"));

/** What a reader sees for a drawn meeting source. */
export function meetingSourcePacket(
  n: number,
  row: Record<string, unknown>,
  evidence: readonly EvidencePage[],
): Record<string, unknown> {
  const tenant = text(row["tenant"]);
  return {
    n,
    stored: storedOf(row),
    pages: evidence.map((p) =>
      p.role === "portal"
        ? portalView(p)
        : p.role === "site"
          ? siteView(p, tenant)
          : documentView(p),
    ),
  };
}

/** What a reader sees for a drawn meeting: our row, the platform's record, the linked documents. */
export function meetingPacket(
  n: number,
  row: Record<string, unknown>,
  evidence: readonly EvidencePage[],
): Record<string, unknown> {
  return {
    n,
    stored: storedOf(row),
    pages: evidence.map((p) => {
      if (p.role !== "record") return documentView(p);
      const base = { role: p.role, url: p.url, outcome: p.outcome };
      if (p.outcome !== "fetched" || p.body === undefined) return base;
      if (row["platform"] === "agendacenter")
        return {
          ...base,
          row: agendaCenterRow(p.body, listedEventId(String(row["vendor_event_id"]))),
          board: liveMeeting(row, p.body)?.body ?? null,
        };
      const v = parsed(p.body);
      return v === null
        ? { ...base, text: plain(p.body).slice(0, PACKET_DOC_CHARS) }
        : { ...base, event: eventFields(v) };
    }),
  };
}
