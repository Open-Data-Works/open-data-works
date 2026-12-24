/**
 * Agendas that print entries without a number (Desk: AgendaCenter by rules, step 2, 2026-12-24):
 * plain headings with numbers only under them ("CALL TO ORDER", "NEW BUSINESS / 1. ..."), and
 * numbered headings over bullets or plain lines ("7. OLD BUSINESS / • Harbor grant").
 *
 * The numbered outline is read first (agenda-pdf.ts). This reader goes over every line it left out,
 * from the first entry to the adjournment, and must say of each what it is: an entry, a heading, a
 * notice, a line under an entry. One line it cannot place, and the whole agenda stays unread.
 *
 * An entry read here has no number, and its id says so: "u1", "u2", ... (isUnnumberedAgendaId).
 */
import {
  ACT_START_RE,
  ADJOURN_RE,
  AGENDA_WORD_RE,
  COMMENT_SLOT_RE,
  GROUP_NAME_RE,
  headingTitle,
  lineRight,
  lineText,
  memberLine,
  MINUTES_RE,
  misshapen,
  noRoomFor,
  NOTICE_RE,
  OPEN_END_RE,
  sectionName,
  stripLeader,
  withoutBlank,
} from "./agenda-pdf.js";
import type { OutlineEntry, OutlineTrace, PdfLine } from "./agenda-pdf.js";
import type { ParsedAgendaItem } from "./agenda-items.js";

/** Whether an AgendaCenter item was printed without a number (its id is ours: "u3"). */
export function isUnnumberedAgendaId(id: string): boolean {
  return /^u\d+$/.test(id);
}

/** What opens or closes a meeting: never a heading over business, never under one. */
const PROCEDURE_RE =
  /^(?:(?:the )?(?:meeting )?call(?:ing|ed)?(?: of)?(?: the)?(?: \w+)?(?: meeting)? to order|(?:open|opening of|convene)(?: the)?(?: \w+)? (?:meeting|session)(?! (?:agenda|\w+ agenda|minutes))|roll call|call (?:of|the) (?:the )?roll|attendance|establish(?:ment of)?(?: a)? quorum|quorum|(?:the )?pledge|invocation|opening prayer|prayer|moment of silence|(?:open )?(?:public )?meetings? (?:act |law )?statement|(?:sunshine|adequate notice)|(?:flag )?salute|(?:motion (?:to|for) )?adjourn\w*|closing prayer)\b/i;
/** Entries every agenda has, known by name wherever they stand. */
const SLOT_ENTRY_RE =
  /^(?:(?:public|citizens?['\u2019]?s?|audience|visitors?['\u2019]?|open|community)(?: and \w+)? (?:comments?|participation|forum|input|communications?)|(?:approval|approve|adoption|adopt|acceptance|accept|review|reading)\b.{0,40}\b(?:minutes|agenda)|minutes\b|(?:council|board|commission(?:er)?s?|committee|trustees?|selectm[ae]n|supervisors?|mayor|chair\w*|president|staff|department|manager|administrator|clerk|treasurer|attorney|engineer|director|city|town|village|township|county)[A-Za-z'\u2019&/, ]{0,40}\b(?:reports?|comments?|updates?|remarks|announcements|communications|concerns|matters)$|announcements?|reports?|correspondence|(?:executive|closed) session|(?:date of )?next meeting|future agenda items|good of the order|bills|payment of (?:bills|claims)|treasurer['\u2019]?s report)/i;
/** The agenda's tail: how it was posted, who to call. Nothing after it is an entry. */
const TAIL_RE =
  /^(?:\*+\s*)?(?:(?:declaration|certificat\w*|affidavit|proof|notice|date) of (?:posting|publication)|certificat(?:e|ion)$|posted\b|posting\b|this is to certify|i,? .{0,60}(?:certify|posted)|i (?:hereby )?certify|dated? (?:posted|this)|meeting notice$|appeal notice|ada (?:notice|statement|compliance)|(?:\* ?)?(?:indicates|denotes) |the (?:next|foregoing)\b|next (?:regular|scheduled|meeting|board|council)|upcoming meetings|future meetings|note:|notice:|in (?:accordance|compliance) with|pursuant to|americans with|persons? (?:with|who|needing|requiring)|individuals (?:with|who|needing)|if (?:you|any)|any(?:one)? (?:person|individual|writings?|citizen|wishing|requiring)|to (?:request|arrange|join|participate|attend)|attachments?:?$|accommodations?\b|all (?:meetings|facilities|interested)|copies of|for (?:more|further|additional) information|disability information|this (?:meeting|agenda|facility|page)|agenda (?:is )?subject to)/i;
/** What stands over an agenda's first entry: whose meeting, when, where, who sits on it. */
const MASTHEAD_RE =
  /\b(?:20\d\d|\d{1,2}:\d{2}|\d{1,2}\s*[ap]\.?m|agenda|meeting|session|hall|room|building|center|chambers?|street|st\.|avenue|ave|road|rd|drive|floor|city|town|village|township|county|borough|parish|board|council|commission|committee|authority|zoom|phone|fax|members?|mayor|chair\w*|trustees?|clerk|manager|present|absent|notice|public)\b|https?:|www\.|@/i;
/** The form a clerk fills in at the meeting: "Motion by ___ Second by ___", "Ayes: ___". */
const FORM_LINE_RE =
  /^(?:(?:motion|moved|second(?:ed)?|1st|2nd|ayes?|nays?|yeas?|vote|votes|abstain\w*|time|in favor|opposed|roll call vote|all in favor)\b[\s:]*(?:by\b|to approve$|made by|and second|_|:|$)|_+$|\(?(?:discussion|action|information|vote|voice vote|motion)(?:[ /&]+(?:discussion|action|information|vote|item|only|needed|required))*\)?$)/i;
/** The same with nothing but blanks after its labels. */
const FORM_EMPTY_RE =
  /^(?:[\s:_,/()&.-]|\b(?:motion|moved|second(?:ed)?|1st|2nd|ayes?|nays?|yeas?|votes?|abstain\w*|time|in favor|opposed|roll call|all in favor|by|to approve|made|and|discussion|action|information|voice|item|only|needed|required|no|yes|absent|am|pm)\b)*$/i;
/** A sentence of the notices printed between entries; it speaks to the reader or of the meeting. */
const NOTE_START_RE =
  /^[("*\u201c]*(?:th(?:e|is|ese|ose)|all|any(?:one)?|if|each|at this time|members of|persons?|individuals|speakers?|citizens (?:may|who|are|wish)|residents (?:may|who|are|wish)|please|note|no (?:action|formal|person)|items (?:on|listed|not|may|of)|under|you|we|in (?:accordance|compliance|order)|those|comments (?:are|will|may|must|from)|public comment (?:is|will|may|shall)|to (?:address|speak|participate)|matters (?:listed|on|not)|when|unless|unused|there)\b/i;
/** A name with its office or none: "Rebecca Moodie, President", "John A. Smith". */
const PERSON_RE =
  /^(?:(?:mr|mrs|ms|dr|hon)\.? )?[A-Z][a-z\u2019']+(?: [A-Z]\.?)?(?: (?:Mc|Mac|O['\u2019])?[A-Z][a-z\u2019']+){1,2}(?:, .{2,40})?$/;
/** Words a name does not hold: "Water Treatment Plant" is no person. */
const THING_RE =
  /\b(?:plan|plant|water|sewer|street|road|park|project|update|report|budget|grant|policy|contract|agreement|review|hearing|application|permit|fund|building|fire|police|library|committee|commission|board|zoning|ordinance|resolution|election|meeting|minutes|program|service|services|business|discussion|bids?|audit|school|equipment|vacan\w*|seats?|center|day|week|month|bank|insurance|training|repairs?|lease|sale|purchase|license|tax|town|city|county|village|department|planning|development|district|system|center|agenda|event|festival|maintenance|community|public|financial|finance|sign|signs|goals|training|schedule|calendar|holiday)\b/i;
/** Entries by the hour, amounts, phones and addresses alone: no plain title. */
const NO_TITLE_RE =
  /^(?:\d{1,2}:\d{2}|\$[\d,.]+$|\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}|[\d\s./-]+$)|\.(?:pdf|docx?)\b|\bdocuments?:$|_{3}|https?:|www\.|@/i;

/** A heading or an entry with nothing in it: "OLD BUSINESS: NONE", "Nothing at this time". */
const EMPTY_RE =
  /(?:^|[\s:\u2013\u2014(-])(?:none|n\/a|nothing(?: at this time)?|no items?(?: at this time)?)\s*\)?\.?$/i;

/** The signs a bulleted line starts with; "o" when a capital follows. */
const BULLET_RE =
  /^(?:[\u2022\u25aa\u25cf\u25e6\u2023\u2043\u25a0\u25a1\u25cb\u2013\u2014\u2219\u27a2\u27a4\u2713\uf0b7\uf0a7\uf0d8*-]\s*|o\s+(?=[A-Z]))/;
/** What a public body's comment period or opening is followed by: rules, names, a statement. */
const COMMENT_PERIOD_RE =
  /\b(?:comments?|participation|forum|input|audience|visitors?|citizens?)\b/i;

const DATE_ONLY_RE = /^(?:[a-z]+day,? )?[A-Z][a-z]{2,8}\.? \d{1,2}(?:st|nd|rd|th)?(?:,? 20\d\d)?$/;

/** US Letter, in points: what every agenda we read is printed on. */
const PAGE_WIDTH = 612;
const words = (t: string) => t.split(/\s+/).length;
/** Names of members, one or several on a line: "Meta Janowitz Eileen MacMahon-Strasser". */
const rosterLine = (t: string) =>
  !THING_RE.test(t) &&
  !PROCEDURE_RE.test(t) &&
  !SLOT_ENTRY_RE.test(t) &&
  !GROUP_NAME_RE.test(t.replace(/:$/, "")) &&
  t
    .split(/[\s,_:\u2013\u2014-]+/)
    .every((w) => /^(?:[A-Z][\w.'\u2019]*|and|of|\(.*\)|\d{1,2}|#\d|)$/.test(w)) &&
  words(t) >= 2;
/** A line that would do as an entry: starts like one, no longer than one, no sentence. */
const titleLike = (t: string) =>
  /^["\u201c(]?[A-Z0-9]/.test(t) &&
  words(t) <= 16 &&
  !/[.!?]$/.test(t) &&
  !DATE_ONLY_RE.test(t) &&
  !(PERSON_RE.test(t) && !THING_RE.test(t));
/** Speaks to the public or lays down a rule. */
const RULE_RE =
  /\b(?:you|your|may|shall|will|must|please|should|can|cannot|asked|we|they|limited|limit|wish\w*)\b/;
const capitals = (t: string) => /[A-Z]{3}/.test(t) && !/[a-z]{2}/.test(t);

/** An entry or a heading on the agenda's own level. */
interface Node {
  title: string;
  /** Text and edge it was printed with, to tell its level from what stands under it. */
  x: number;
  caps: boolean;
  font: string | undefined;
  /** Where it goes in the list, once known to be an entry. */
  item: ParsedAgendaItem | null;
  /** Something was read under it. */
  used: boolean;
  /** A group ("NEW BUSINESS") or a name in capitals: what stands under it are its entries. */
  group: boolean;
  numbered: boolean;
}

/** All entries of the agenda, or null when one line of it has no place. */
export function readPlainEntries(
  lines: readonly PdfLine[],
  trace: OutlineTrace,
): ParsedAgendaItem[] | null {
  const texts = lines.map((l) => stripLeader(lineText(l)));
  const owner = new Map<number, OutlineEntry>();
  for (const e of trace.entries) for (const i of e.at) owner.set(i, e);
  const lastNumbered = Math.max(-1, ...owner.keys());

  const start = firstEntry(lines, texts, trace, owner);
  if (start === null) return null;

  const out: ParsedAgendaItem[] = [];
  const nodes: Node[] = [];
  let node = null as Node | null;
  /** The numbered entry or the plain one the next line may belong to. */
  let open = null as {
    line: PdfLine;
    x: number;
    plain: ParsedAgendaItem | null;
    bullet: boolean;
    /** Its title as printed so far. */
    raw: string;
  } | null;
  /** The edge of the plain or bulleted entries under the heading being read. */
  let child = null as { x: number; bullet: boolean; pitch: number | null } | null;
  let note = null as PdfLine | null;
  let plain = 0;
  /** The right margin; on a page of short lines alone no line reaches it. */
  const right = (page: number) =>
    Math.max(
      trace.right(page),
      PAGE_WIDTH - Math.min(...lines.filter((k) => k.page === page).map((k) => k.parts[0]!.x), 108),
    );
  let ended = false;
  let topBullet: number | null = null;

  const add = (title: string, section: string | null): ParsedAgendaItem => {
    plain++;
    const item = plainItem(title, section, plain);
    out.push(item);
    return item;
  };
  /** "Topics" with entries under it was a heading after all. */
  const heads = (n: Node) => {
    n.used = true;
    if (!n.item || n.numbered || words(n.title) > 4) return;
    if (PROCEDURE_RE.test(n.title) || SLOT_ENTRY_RE.test(n.title) || ACT_START_RE.test(n.title))
      return;
    out.splice(out.indexOf(n.item), 1);
    n.item = null;
  };
  /** A heading with nothing under it was an entry of its own: "OLD BUSINESS". */
  const settle = () => {
    if (node && !node.item && !node.used && !node.numbered && !EMPTY_RE.test(node.title)) {
      const at = nodeAt.get(node)!;
      plain++;
      const item = plainItem(node.title, null, plain);
      out.splice(at, 0, item);
      node.item = item;
    }
  };
  const lastTitle = () => out[out.length - 1]?.title ?? "";
  /** How the plain entries under this heading are printed. */
  let childCaps: boolean | null = null;
  let childFont: string | undefined;
  let childStreet = false;
  const nodeAt = new Map<Node, number>();
  const begin = (n: Node) => {
    settle();
    node = n;
    nodeAt.set(n, out.length);
    nodes.push(n);
    child = null;
    childCaps = null;
    childFont = undefined;
  };

  for (let i = start; i < lines.length; i++) {
    if (trace.edge[i]) continue;
    const l = lines[i]!;
    const text = texts[i]!;
    const entry = owner.get(i);
    if (entry) {
      if (entry.at[0] !== i) {
        if (open) open = { ...open, line: l };
        continue;
      }
      note = null;
      const n: Node | null = node;
      if (
        entry.item &&
        PERSON_RE.test(entry.title) &&
        !THING_RE.test(entry.title) &&
        /\b(?:roll|quorum|attendance|members|present)\b/i.test(lastTop(nodes)?.title ?? "")
      )
        return refuse("numbered_name", text);
      if (
        entry.top &&
        n &&
        !n.numbered &&
        n.group &&
        nodes.some((k) => k.numbered) &&
        (PROCEDURE_RE.test(entry.title) || SLOT_ENTRY_RE.test(entry.title))
      )
        return refuse("numbered_after_heading", text);
      if (entry.top) {
        // The section it was given is the plain heading it stands under, and no other.
        const under: Node | null = n && !n.numbered ? n : lastPlain(nodes);
        const said = entry.item?.section ?? null;
        if (entry.item && said !== null) {
          if (!under || !sameName(under.title, said)) return refuse("section", said);
          if (!headsNumbers(under.title, entry.title)) return refuse("slot_section", said);
        } else if (entry.item && under && under.group && !under.item) {
          // "CONSENT CALENDAR:", a paragraph about it, "1. Approve ...": it is under it all the same.
          if (!headsNumbers(under.title, entry.title)) return refuse("no_section", text);
          entry.item.section = sectionName(under.title) || null;
          under.used = true;
        }
        if (under && said !== null) under.used = true;
        if (under && said !== null && under.item) return refuse("section_of_entry", said);
      }
      if (entry.heading || (entry.top && !n)) {
        if (entry.top || entry.heading) {
          begin({
            title: entry.title,
            x: entry.x,
            caps: capitals(entry.title),
            font: l.parts[0]!.f,
            item: entry.item,
            used: entry.children > 0 || entry.item !== null,
            group: entry.heading,
            numbered: true,
          });
        }
      } else if (n?.numbered && !entry.top) {
        n.used = true;
      } else if (entry.top) {
        begin({
          title: entry.title,
          x: entry.x,
          caps: capitals(entry.title),
          font: l.parts[0]!.f,
          item: entry.item,
          used: true,
          group: false,
          numbered: true,
        });
      }
      if (entry.item) out.push(entry.item);
      open = { line: l, x: entry.titleX, plain: null, bullet: false, raw: entry.title };
      if (ADJOURN_RE.test(entry.title) && i < lastNumbered) return refuse("after_end", text);
      if (ADJOURN_RE.test(entry.title)) {
        if (businessAfter(lines, texts, trace, i)) return refuse("after_end", text);
        ended = true;
        break;
      }
      continue;
    }

    const x = l.parts[0]!.x;
    const near: boolean =
      open !== null &&
      open.line.page === l.page &&
      open.line.y - l.y > 0 &&
      open.line.y - l.y <= l.h * 1.7;
    // The rest of a notice.
    if (note !== null) {
      const goesOn =
        (note.page !== l.page || note.y - l.y <= l.h * 1.7) &&
        (lineRight(note) >= right(note.page) - 120 || /^[a-z(]/.test(text)) &&
        !PROCEDURE_RE.test(text) &&
        !BULLET_RE.test(text) &&
        !capitals(text);
      if (goesOn) {
        // The notice ended with its line, and this one could be the next entry.
        if (
          titleLike(text) &&
          !RULE_RE.test(text) &&
          (/[.!?)*]$/.test(lineText(note)) || ACT_START_RE.test(text))
        )
          return refuse("after_note", text);
        note = l;
        continue;
      }
      note = null;
    }
    // Minutes, not an agenda: what was moved and who seconded.
    if (MINUTES_RE.test(text) || /\bsecond(?:ed)? by:? [A-Z]/.test(text)) {
      return refuse("minutes", text);
    }
    if (FORM_LINE_RE.test(text)) {
      if (!FORM_EMPTY_RE.test(text) || BULLET_RE.test(text)) return refuse("form_filled", text);
      open = null;
      continue;
    }
    const slot: Node | null = node;
    const roll =
      slot !== null &&
      !slot.used &&
      /^(?:(?:the )?(?:\w+ )?call|roll|attendance|(?:establish\w* )?.{0,20}quorum)/i.test(
        slot.title,
      ) &&
      PROCEDURE_RE.test(slot.title);
    if (roll && !capitals(text) && rosterLine(text)) {
      open = null;
      continue;
    }
    // Two columns: which goes with which is a guess.
    if (
      l.parts.some(
        (p, k) => k > 0 && p.x - (l.parts[k - 1]!.x + l.parts[k - 1]!.w) > Math.max(30, 2.5 * l.h),
      )
    )
      return refuse("columns", text);

    // The line before ran on, or could have.
    if (open && near && open.plain) {
      const full = noRoomFor(lineRight(open.line), l, text, right(l.page));
      const inTitle = x >= open.x - 3 && x <= open.x + 24;
      const goesOn = OPEN_END_RE.test(open.raw.replace(/:$/, "")) || /^[a-z](?![A-Z])/.test(text);
      if (inTitle && full && !goesOn && ACT_START_RE.test(text)) return refuse("wrap_act", text);
      if (
        inTitle &&
        !BULLET_RE.test(text) &&
        (goesOn || (full && x > open.x - 3 && !PROCEDURE_RE.test(text)))
      ) {
        if (
          !goesOn &&
          !(open.bullet && x > open.line.parts[0]!.x + 3) &&
          Math.abs(x - open.x) <= 3
        ) {
          // As wide as the page allows, and the next starts on the same edge: one title or two.
          return refuse("wrap", text);
        }
        open.plain.title = `${open.raw} ${text}`;
        open = { ...open, raw: open.plain.title, line: l };
        continue;
      }
    }

    if (open && near && !open.plain && /^(?:AND|OF|FOR|TO|WITH|OR)\b/.test(text)) {
      return refuse("wrap_heading", text);
    }
    // A heading as wide as the page, and capitals under it: its end, or another.
    if (
      open &&
      near &&
      !open.plain &&
      capitals(text) &&
      capitals(open.raw) &&
      noRoomFor(lineRight(open.line), l, text, right(l.page))
    )
      return refuse("wrap_heading", text);

    if (
      TAIL_RE.test(text.replace(BULLET_RE, "")) &&
      i > lastNumbered &&
      !entryAhead(lines, texts, trace, i)
    ) {
      // No adjournment above it: what follows could still be business.
      return refuse("tail", text);
    }
    if (NO_TITLE_RE.test(text)) return refuse("no_title", text);

    const bullet = BULLET_RE.test(text) && !/^[\u2013\u2014-]\d/.test(text);
    const t = text
      .replace(BULLET_RE, "")
      .replace(/^\u00b7\s*/, "")
      .trim();
    if (!/[A-Za-z]{2}/.test(t)) {
      if (t === "") return refuse("bare_bullet", text);
      return refuse("wordless", text);
    }
    const style = { x, caps: capitals(t), font: l.parts[0]!.f };
    const titled: string = withoutBlank(t).replace(/[\s:\-\u2013\u2014]+$/, "");

    // A notice: a sentence to the reader.
    if (
      !SLOT_ENTRY_RE.test(t) &&
      !PROCEDURE_RE.test(t) &&
      (NOTICE_RE.test(t) || NOTE_START_RE.test(t)) &&
      (words(t) >= 6 || /^[("*]/.test(t))
    ) {
      // A notice runs on or ends in a stop; a short line could be an entry that sounds like one.
      if (
        titleLike(t) &&
        !/^[("*]/.test(t) &&
        (bullet || !RULE_RE.test(t) || ACT_START_RE.test(t) || /\bhearing\b/i.test(t)) &&
        (lineRight(l) < right(l.page) - 60 || /\bhearing\b/i.test(t))
      )
        return refuse("notice_title", text);
      if (bullet && node !== null && node.group) return refuse("notice_bullet", text);
      note = l;
      open = null;
      continue;
    }

    // A name under the roll call, a date alone under anything: no entry.
    if (bullet && ((roll && rosterLine(t)) || DATE_ONLY_RE.test(t))) {
      open = null;
      continue;
    }
    if (bullet && /^(?:date )?posted\b/i.test(t)) return refuse("posted_bullet", text);
    if (bullet && EMPTY_RE.test(t) && words(t) <= 5 && node !== null) {
      node.used = true;
      open = null;
      continue;
    }
    // A list whose own entries are bulleted: "• Call to Order", "• Old Business".
    if (bullet && i === start) topBullet = x;
    const onTop = bullet && topBullet !== null && Math.abs(x - topBullet) <= 4;
    if (bullet && !onTop) {
      if (!node) return refuse("bullet_alone", text);
      const under: Node = node;
      if (COMMENT_PERIOD_RE.test(under.title) && !under.group) {
        return refuse("comment_bullet", text);
      }
      if (child && !child.bullet) {
        // "• 25 x 30 garage" under a plain entry: more about it.
        if (!holdsDetail(lastTitle())) return refuse("deep_bullet", text);
        open = null;
        continue;
      }
      if (child && x > child.x + 6) {
        if (!holdsDetail(lastTitle())) return refuse("deep_bullet", text);
        open = null;
        continue;
      }
      if (child && x < child.x - 6) return refuse("bullet_edge", text);
      if (PROCEDURE_RE.test(t) || (SLOT_ENTRY_RE.test(t) !== false && !under.group)) {
        if (PROCEDURE_RE.test(t)) return refuse("bullet_procedure", text);
      }
      if (/[.!?]$/.test(t) && words(t) >= 14) return refuse("bullet_sentence", text);
      child ??= { x, bullet: true, pitch: null };
      heads(under);
      const item = add(titled, sectionName(under.title) || null);
      open = { line: l, x: bulletTextX(l), plain: item, bullet: true, raw: t };
      continue;
    }

    // "None" alone under a heading.
    if (
      EMPTY_RE.test(t) &&
      node !== null &&
      (words(t) === 1 || /^(?:nothing|no items?)/i.test(t))
    ) {
      node.used = true;
      open = null;
      continue;
    }
    if (EMPTY_RE.test(t) && words(t) <= 10 && !child) {
      begin({ title: titled, ...style, item: null, used: true, group: false, numbered: false });
      open = null;
      continue;
    }
    if (memberLine(t)) return refuse("member", text);
    const top = lastPlain(nodes) ?? lastTop(nodes);
    const named =
      PROCEDURE_RE.test(t) ||
      SLOT_ENTRY_RE.test(t) ||
      GROUP_NAME_RE.test(titled) ||
      /\bbusiness$/i.test(titled);
    // "Treasurer's report" printed as the entries under NEW BUSINESS are is one of them.
    const beside =
      child !== null &&
      !child.bullet &&
      node !== null &&
      node.group &&
      Math.abs(x - child.x) <= 3 &&
      !GROUP_NAME_RE.test(titled) &&
      !/\bbusiness$/i.test(titled) &&
      !/^(?:public|citizens?|audience|open|community|executive|closed)\b/i.test(t) &&
      (x > node.x + 6 || (node.caps && !style.caps));
    if (
      named &&
      !child &&
      node !== null &&
      node.group &&
      !node.used &&
      !node.numbered &&
      node.caps &&
      !style.caps &&
      !/\bbusiness$/i.test(titled)
    )
      return refuse("first_named", text);
    const known = named && !beside;
    // On the heading's own edge, in other print: one of its entries, or the next heading.
    if (
      known &&
      child !== null &&
      !child.bullet &&
      node !== null &&
      node.group &&
      node.caps &&
      !style.caps &&
      Math.abs(x - child.x) <= 3
    )
      return refuse("beside", text);
    const looks = nodes.some((n) => !n.numbered && Math.abs(n.x - x) <= 6 && sameStyle(style, n));
    const deeper = top !== null && x > top.x + 6;
    // Under the plain entries of a heading: more about the one above.
    if (child && !child.bullet && x > child.x + 6 && !known) {
      if (near && open?.plain && noRoomFor(lineRight(open.line), l, text, right(l.page))) {
        return refuse("child_wrap", text);
      }
      if (/^[a-z]/.test(t)) return refuse("child_wrap", text);
      if (!holdsDetail(lastTitle())) return refuse("deep_line", text);
      open = null;
      continue;
    }
    if (known && !(deeper && node !== null && node.group && !PROCEDURE_RE.test(t))) {
      if (words(t) > 25) return refuse("long_known", text);
      begin({
        title: titled,
        ...style,
        item: null,
        used: false,
        group: isGroup(titled),
        numbered: false,
      });
      const n = node as unknown as Node;
      if (EMPTY_RE.test(t)) n.used = true;
      else if (!n.group || PROCEDURE_RE.test(t)) {
        n.item = add(titled, null);
      }
      open = n.item
        ? { line: l, x, plain: n.item, bullet: false, raw: t }
        : { line: l, x, plain: null, bullet: false, raw: t };
      if (ADJOURN_RE.test(t) && i > lastNumbered) {
        if (
          /\b(?:regular|special|and|reconvene)\b/i.test(t) ||
          businessAfter(lines, texts, trace, i)
        ) {
          return refuse("after_end", text);
        }
        ended = true;
        break;
      }
      continue;
    }
    if (!node) return refuse("before", text);
    const under: Node = node;
    if (onTop) {
      const n: Node = {
        title: titled,
        ...style,
        item: null,
        used: false,
        group: isGroup(titled),
        numbered: false,
      };
      begin(n);
      n.item = n.group ? null : add(titled, null);
      open = { line: l, x: bulletTextX(l), plain: n.item, bullet: true, raw: t };
      continue;
    }
    // Another heading of the agenda's own level, by its print.
    if (looks && !deeper && (style.caps || /:$/.test(t))) {
      if (PERSON_RE.test(titled) || /\bward\b|,\s*(?:vice )?president/i.test(t))
        return refuse("person_heading", text);
      if (words(t) > 12) return refuse("long_heading", text);
      begin({ title: titled, ...style, item: null, used: false, group: true, numbered: false });
      open = { line: l, x, plain: null, bullet: false, raw: t };
      if (EMPTY_RE.test(t)) node.used = true;
      continue;
    }
    // The rules of a comment period, or what is said at the opening.
    if (
      !under.group &&
      words(t) >= 8 &&
      !ACT_START_RE.test(t) &&
      (COMMENT_PERIOD_RE.test(under.title) || PROCEDURE_RE.test(under.title))
    ) {
      if (titleLike(t) && !RULE_RE.test(t) && !rosterLine(t)) return refuse("slot_text", text);
      note = l;
      open = null;
      continue;
    }
    // Text under a numbered entry, or under one with numbers of its own.
    if (!under.group && under.numbered && x > under.x + 3) {
      // Only a sentence of some length that lays down a rule is surely no entry.
      if (!DATE_ONLY_RE.test(t) && (!RULE_RE.test(t) || words(t) < 8))
        return refuse("numbered_text", text);
      open = null;
      continue;
    }
    if (under.used && !child) return refuse("beside_numbers", text);
    if (!under.group && !(x > under.x + 6)) {
      // One more entry of a plain list: printed as the ones around it, short and whole.
      if (
        !looks ||
        deeper ||
        under.numbered ||
        words(t) > 14 ||
        !/^[A-Z0-9]/.test(t) ||
        /[.!?,;]$/.test(t) ||
        (PERSON_RE.test(titled) && !THING_RE.test(titled)) ||
        /, (?:vice )?(?:chair\w*|president|clerk|secretary|director|mayor|member)\b/i.test(t) ||
        /^(?:[A-Z][a-z]+ \d{1,2},? 20\d\d|\d)/.test(t)
      ) {
        return refuse("under_entry", text);
      }
      begin({ title: titled, ...style, item: null, used: false, group: false, numbered: false });
      node.item = add(titled, null);
      open = { line: l, x, plain: node.item, bullet: false, raw: t };
      continue;
    }
    // An entry under a heading.
    if (!deeper && looks) return refuse("same_level", text);
    if (child && (child.bullet || Math.abs(x - child.x) > 3)) return refuse("child_edge", text);
    if (PERSON_RE.test(titled) && !THING_RE.test(titled)) return refuse("person", text);
    if (/^[a-z(,;]/.test(t)) return refuse("lowercase", text);
    if (/[.!?]$/.test(t) && words(t) >= 10 && !ACT_START_RE.test(t))
      return refuse("sentence", text);
    if (child && open?.plain && open.line.page === l.page) {
      const pitch = (open.line.y - l.y) / l.h;
      // Entries of several lines each: "1328 Ransom Rd / 12 x 16 Shed".
      if (child.pitch !== null && Math.abs(pitch - child.pitch) > 0.35)
        return refuse("pitch", text);
      child.pitch ??= pitch;
    }
    // PLANNING / Oak Street variance / HIGHWAY / Salt bids: headings of their own.
    if (/:$/.test(t) || (childCaps !== null && childCaps !== style.caps)) {
      return refuse("child_print", text);
    }
    if (childFont !== undefined && style.font !== undefined && childFont !== style.font) {
      return refuse("child_print", text);
    }
    // "Application 26-4" / "14 Elm Street, side yard": one entry on two lines.
    const street = /^\d+[A-Z]? [A-Z]/.test(t);
    if (child && street !== childStreet) return refuse("child_mix", text);
    if (/\bagenda\b/i.test(t) && /\b(?:20\d\d|\d{1,2})\b/.test(t)) return refuse("page_head", text);
    childStreet = street;
    childCaps = style.caps;
    childFont = style.font;
    child ??= { x, bullet: false, pitch: null };
    heads(under);
    const item = add(titled, sectionName(under.title) || null);
    open = { line: l, x, plain: item, bullet: false, raw: t };
  }
  settle();
  // Without its last entry nothing says where the agenda stops and a staff report starts.
  if (!ended) return refuse("no_end", "");
  return accepted(out, plain) ? renumbered(out) : null;
}

/** Why a reading was refused, for whoever tunes the rules. */
function refuse(_why: string, _text: string): null {
  return null;
}

function accepted(out: readonly ParsedAgendaItem[], plain: number): boolean {
  if (plain === 0 || out.length < 4) return refuse("few", "") !== null;
  const agendaWords = out.filter((k) => AGENDA_WORD_RE.test(`${k.title} ${k.section ?? ""}`));
  if (agendaWords.length < 2) return refuse("no_agenda_words", "") !== null;
  const names = out.filter((k) => k.section === null).map((k) => k.title.toLowerCase());
  // "ROLL CALL" after every motion: a script for the meeting, not its list of entries.
  if (new Set(names).size < names.length) return refuse("twice", "") !== null;
  for (const k of out) {
    if (
      /^(?:council |board |commission |committee )?members\b|\b(?:present|attendance|attending|absent)$|\bupcoming\b|\bevents$/i.test(
        k.section ?? "",
      )
    ) {
      return refuse("members", k.title) !== null;
    }
    if (k.title.length < 3 || misshapen(k.title, k.section)) {
      return refuse("shape", k.title) !== null;
    }
    if (NOTICE_RE.test(k.title) && !(k.title.length < 110 && COMMENT_SLOT_RE.test(k.title))) {
      return refuse("notice", k.title) !== null;
    }
  }
  return true;
}

function plainItem(title: string, section: string | null, n: number): ParsedAgendaItem {
  return {
    vendorItemId: `u${n}`,
    itemNumber: null,
    sequence: 0,
    section,
    title,
    matterId: null,
    matterFile: null,
    matterType: null,
    matterStatus: null,
    action: null,
    outcome: null,
    outcomeRaw: null,
    votes: [],
    attachments: [],
  };
}

/** Ids in print order: "u1", "u2", ... */
function renumbered(out: readonly ParsedAgendaItem[]): ParsedAgendaItem[] {
  let n = 0;
  return out.map((k, i) => ({
    ...k,
    vendorItemId: isUnnumberedAgendaId(k.vendorItemId) ? `u${++n}` : k.vendorItemId,
    sequence: i + 1,
  }));
}

/** Where the entries start, or null when a line above them may be one we do not know. */
function firstEntry(
  lines: readonly PdfLine[],
  texts: readonly string[],
  trace: OutlineTrace,
  owner: ReadonlyMap<number, OutlineEntry>,
): number | null {
  let title = -1;
  for (let i = 0; i < lines.length; i++) {
    if (trace.edge[i]) continue;
    const t = texts[i]!.replace(BULLET_RE, "").trim();
    if (
      /\b(?:agenda|a\s+g\s+e\s+n\s+d\s+a)\b/i.test(t) &&
      words(t) <= 12 &&
      !/approv|adopt|review|consent|accept/i.test(t)
    )
      title = i;
    const opening = PROCEDURE_RE.test(t) && words(t) <= 25;
    if (
      !owner.has(i) &&
      !opening &&
      !(SLOT_ENTRY_RE.test(t) && words(t) <= 12) &&
      !GROUP_NAME_RE.test(t.replace(/:$/, ""))
    )
      continue;
    const opens = opening || (owner.has(i) && PROCEDURE_RE.test(owner.get(i)!.title));
    const left = Math.min(
      ...lines.filter((l) => l.page === lines[i]!.page).map((l) => l.parts[0]!.x),
    );
    // Every line since the agenda's name is part of its head.
    for (let j = title < 0 ? 0 : title + 1; j < i; j++) {
      if (trace.edge[j]) continue;
      if (
        opens &&
        /\b(?:work ?session|workshop|hearing|interviews?|study session)\b/i.test(texts[j]!)
      ) {
        if (!/\bagenda\b/i.test(texts[j]!) || /\d:\d\d/.test(texts[j]!))
          return refuse("before_opening", texts[j]!);
      }
      if (
        opens &&
        ACT_START_RE.test(texts[j]!) &&
        THING_RE.test(texts[j]!) &&
        !/\b(?:agenda|meeting|notice|session)\b/i.test(texts[j]!)
      )
        return refuse("before_opening", texts[j]!);
      if (MASTHEAD_RE.test(texts[j]!) || NOTICE_RE.test(texts[j]!)) continue;
      // Set in the middle of the page, or an address: "Hiawatha, KS 66434".
      if (
        (lines[j]!.parts[0]!.x > left + 60 &&
          words(texts[j]!) <= 8 &&
          !ACT_START_RE.test(texts[j]!)) ||
        /^\d+ [A-Z]|\b[A-Z]{2},? \d{5}|^p\.?\s?o\.? box|\b(?:virtual\w*|hybrid|location|join|director|agency|department)\b/i.test(
          texts[j]!,
        )
      ) {
        continue;
      }
      if (words(texts[j]!) >= 10 || PERSON_RE.test(texts[j]!) || !/[A-Za-z]{2}/.test(texts[j]!))
        continue;
      // Over the opening only what reads like business counts: a work session, a hearing.
      if (opens && !THING_RE.test(texts[j]!) && !ACT_START_RE.test(texts[j]!)) continue;
      return refuse("masthead", texts[j]!);
    }
    return i;
  }
  return refuse("no_first", "");
}

/** Whether a meeting goes on below its adjournment: another one, an executive session, a vote. */
function businessAfter(
  lines: readonly PdfLine[],
  texts: readonly string[],
  trace: OutlineTrace,
  at: number,
): boolean {
  for (let i = at + 1; i < lines.length && lines[i]!.page <= lines[at]!.page + 1; i++) {
    if (trace.edge[i]) continue;
    // Older minutes attached: they open and adjourn on their own.
    if (/\bminutes\b/i.test(texts[i]!) && lines[i]!.page > lines[at]!.page) return false;
    const t = texts[i]!.replace(BULLET_RE, "").replace(/^\(?\w{1,4}[.)]\s+/, "");
    if (words(t) > 8) continue;
    if (
      ADJOURN_RE.test(t) ||
      PROCEDURE_RE.test(t) ||
      /^(?:re-?convene|return to|executive session|closed session|public hearing)/i.test(t) ||
      /^(?:rules (?:for|of)|(?:work|special|budget|study) (?:session|meeting)|workshop)/i.test(t) ||
      GROUP_NAME_RE.test(t.replace(/:$/, ""))
    )
      return true;
  }
  return false;
}

/** Whether an entry known by name still stands below a line that looks like the agenda's tail. */
function entryAhead(
  lines: readonly PdfLine[],
  texts: readonly string[],
  trace: OutlineTrace,
  at: number,
): boolean {
  for (let i = at + 1; i < lines.length && lines[i]!.page <= lines[at]!.page + 1; i++) {
    if (trace.edge[i]) continue;
    const t = texts[i]!.replace(BULLET_RE, "");
    if (
      words(t) <= 8 &&
      (PROCEDURE_RE.test(t) || SLOT_ENTRY_RE.test(t) || GROUP_NAME_RE.test(t.replace(/:$/, "")))
    )
      return true;
  }
  return false;
}

/** An entry that says enough for the lines under it to be about it; "Public Works" does not. */
function holdsDetail(title: string): boolean {
  if (
    /\b(?:applications|resolutions|ordinances|bids|appointments|permits|requests|contracts|hearings|items|following|budget|projects)\b/i.test(
      title,
    )
  )
    return false;
  return words(title) >= 5 || (ACT_START_RE.test(title) && words(title) >= 3);
}

/** Whether a plain heading may stand over numbers: "ROLL CALL" over a list of contracts may not. */
function headsNumbers(heading: string, first: string): boolean {
  if (PROCEDURE_RE.test(heading)) return PROCEDURE_RE.test(first);
  return !/^(?:public comments?|citizens? comments?)/i.test(heading);
}

function isGroup(t: string): boolean {
  if (PROCEDURE_RE.test(t) || /\b(?:comments?|participation|forum|input)$/i.test(t)) return false;
  return GROUP_NAME_RE.test(t) || headingTitle(t) || /\bbusiness$/i.test(t);
}

function sameName(a: string, b: string): boolean {
  const f = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return f(a) === f(b);
}
function lastPlain(nodes: readonly Node[]): Node | null {
  for (let i = nodes.length - 1; i >= 0; i--) if (!nodes[i]!.numbered) return nodes[i]!;
  return null;
}
function lastTop(nodes: readonly Node[]): Node | null {
  return nodes[nodes.length - 1] ?? null;
}
function sameStyle(a: { caps: boolean; font: string | undefined }, b: Node | null): boolean {
  return b !== null && a.caps === b.caps && (a.font === b.font || a.caps);
}
function bulletTextX(l: PdfLine): number {
  const first = l.parts[0]!;
  return first.s.replace(BULLET_RE, "").trim() === "" && l.parts[1]
    ? (l.parts.slice(1).find((p) => p.s.trim() !== "")?.x ?? first.x)
    : first.x + l.h;
}
