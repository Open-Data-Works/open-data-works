// Which of a consent section's motions decided which of its items. CivicClerk records them all on the
// section: "approve Items 1-6 and 8-10", then "approve Item 7". An item takes the motions that name it,
// else those on the whole section that do not leave it out, else none. Whatever cannot be told gives
// no result: a missing one is a gap, a wrong one a false public record.

/** "8.H", "8H", "8(h)" -> "8.h", so a motion's words and an outline number compare. */
const canon = (n: string): string =>
  n
    .toLowerCase()
    .replace(/(\d)(?=[a-z])|([a-z])(?=\d)/g, "$&.")
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "");

/** An item's number: "4", "5.12", "7a", "5(b)", "VI.2", "B1", or one letter. */
const TOKEN =
  /^[\s"'“”‘’(#]*((?:[ivx]{1,5}|[a-z])\.(?:\d{1,3}(?!\d)|[a-z](?![a-z0-9]))|[a-z]\d{1,3}(?![a-z0-9])|\d{1,3}(?!\d)(?:\.+\d{1,3}(?!\d))*(?:\.?[a-z](?![a-z])|\([a-z]\))?(?:\.\d{1,3}(?!\d))?|[a-z](?![a-z0-9]))/i;
/** "10 F": a letter set apart from its number, in capitals only ("item 4 a new one"). */
const SPACED = /^ ([A-Z])(?![A-Za-z0-9])/;
/** What may follow a lone letter, or a later number: "2, 5 year lease" does not name item 5. */
const ENDS =
  /^(?:["'”’).,;:/(-]|$|\s+(?:["(&–-]|(?:and|or|on|in|of|by|with|for|from|through|thru|to|as|but|less|minus|except|excluding|until|is|are|was|were|be|which|separately|pulled|removed|tabled|held|back|together|separate|only)(?![a-z])))/i;
const JOIN =
  /^["'”’).\s]*(?:\([^)]{0,60}\)\s*)?(?:(?:,|;|&|\/)\s*(?:and\s|&)?|and\s|(through|thru|to|-|–|—)(?=\s*["“(]?(?:\d|[a-z](?![a-z])|[ivx]{1,5}\.)))/i;

/** The items a list after "item(s)" names, with ranges written out, and where it ends. `doubt`: a number that may be one. */
function readList(text: string): { names: string[]; doubt: string[]; end: number } {
  const names: string[] = [];
  const doubt: string[] = [];
  let at = /^[\s:.]*/.exec(text)![0].length;
  let from: string | null = null;
  let end = at;
  while (names.length < 300) {
    const t = TOKEN.exec(text.slice(at));
    if (!t) break;
    let raw = t[1]!;
    let next = at + t[0].length;
    const apart = /\d$/.test(raw) ? SPACED.exec(text.slice(next)) : null;
    if (apart) {
      raw += apart[1]!;
      next += apart[0].length;
    }
    let name = canon(raw);
    if ((names.length > 0 || /^[a-z]$/i.test(raw)) && !ENDS.test(text.slice(next))) {
      if (names.length > 0) doubt.push(name);
      break;
    }
    if (from !== null) {
      const a = from.split(".");
      const b = name.split(".");
      if (b.length < a.length) b.unshift(...a.slice(0, a.length - b.length)); // "7a-f"
      name = b.join(".");
      const lo = a.pop()!;
      const hi = b.pop()!;
      const digits = /^\d+$/.test(lo) && /^\d+$/.test(hi);
      if (a.join(".") === b.join(".") && (digits || (/^[a-z]$/.test(lo) && /^[a-z]$/.test(hi)))) {
        const num = (s: string) => (digits ? Number(s) : s.charCodeAt(0));
        for (let i = num(lo) + 1; i < num(hi) && i - num(lo) < 200; i++)
          names.push([...a, digits ? String(i) : String.fromCharCode(i)].join("."));
      }
    }
    names.push(name);
    at = next;
    end = at;
    const join = JOIN.exec(text.slice(at));
    if (!join) break;
    from = join[1] ? name : null;
    at += join[0].length;
  }
  return { names, doubt, end };
}

const MONTH =
  "(?:january|february|march|april|may|june|july|august|september|october|november|december)";
const DATE = `(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,? )?${MONTH} \\d{1,2}(?:st|nd|rd|th)? ?,?(?: \\d{4},?)?`;
const LEAD = "(?:(?:a |the )?motion (?:(?:is |was )?made )?|moved |move (?=to ))?(?:to |for )?";
/** An act that settles the items it names. */
const ACT =
  "(?:approv(?:e|ed|al)|adopt(?:ed|ion)?|accept(?:ed|ance)?|pass(?:ed)?|enact|ratify|grant|authorize|confirm|deny|reject|table|defer|postpone|continue|remand|refer)";
const PLAIN_ACT =
  "(?:approv(?:e|ed|al|ing)|adopt(?:ed|ion|ing)?|accept(?:ed|ance|ing)?|pass(?:ed)?|enact|combine and approve|move forward)(?: of)?";
const AGENDA = "consent (?:agenda|calendar|docket)";
/** Words after a motion's object that change nothing about which items it is on. */
const PLAIN_TAIL = [
  "(?:as )?(?:presented|submitted|written|printed|published|posted|amended|adjusted|present|stated|is|listed|recommended|proposed|read|shown|discussed|corrected|revised|noted)",
  "as it has been presented",
  "including (?:the )?(?:all )?sub-?items",
  "including the amendments? to items? \\d{1,3}",
  "(?:by|with) (?:a |an )?(?:unanimous|roll call|voice) (?:consent|vote)",
  "without (?:any )?(?:objections?|exceptions?|discussion|changes?)",
  "in its entirety",
  "as a whole",
  `(?:(?:on|of|in|from) the )?${AGENDA}`,
  `(?:for|of|dated|until) (?:the )?${DATE}`,
  "back to staff",
].join("|");
const TAIL = new RegExp(
  `^(?:[\\s.,;:"'”’)]*(?:and )?(?:${PLAIN_TAIL})(?![a-z]))*[\\s.,;:"'”’)]*$`,
  "i",
);
/** The whole section: "approve the April 7, 2026 Consent Calendar", "approve the items on the Consent Agenda". */
const WHOLE = new RegExp(
  `^\\W*${LEAD}${PLAIN_ACT} (?:the )?(?:entire |full |(?:balance|remainder|rest) of (?:the )?|remaining )?` +
    `(?:${DATE} )?(?:(?:all )?(?:the )?items (?:on|in) (?:the )?)?(?:entire |remaining )?(?:(?:all )?consent (?:agendas?|calendar|docket)(?: items)?|(?:all )?consent items)(?![a-z])(?! *#?(?:numbers?|nos?|\\d))`,
  "i",
);
/** The motion's title only, or said of itself: "Consent Agenda", "All items on the Consent Agenda were approved". */
const TITLE = new RegExp(
  `^\\W*(?:all (?:the )?items on )?(?:the )?${AGENDA}(?: (?:is|was|were) approved)?(?: as (?:presented|submitted|amended))?\\W*$`,
  "i",
);
const BARE = new RegExp(`^\\W*${LEAD}(?:approv|adopt|accept|pass)(?:e|ed|al|ion)?(?![a-z])`, "i");
/** Named items: "approve Consent Agenda Items", "table Item", "Consent Items". */
const NAMED = new RegExp(
  `^\\W*(?:${LEAD}(?:${ACT} (?:and ${ACT} )?|combine and approve )(?:the )?(?:following )?(?:(?:${AGENDA}|consent),? )?|consent )` +
    "items?(?![a-z])(?: (?:numbers?|nos?[.,]?|letters?)(?![a-z]))?[\\s:.]*",
  "i",
);
const ITEM_WORD =
  "(?:(?:agenda )?(?:items?|ite,)(?: (?:numbers?|nos?[.,]*|letters?))?|numbers?|nos?\\.?,?|#)";
/** What leaves items out, up to the first one: "less items", "with the exception of", "except #". */
const LESS = new RegExp(
  "^[\\s,;]*(?:(?:with |by )?(?:the )?(?:exceptions? of|removal of|absence of)|with [a-z. ]{1,40}? (?:removing|pulling|requesting(?: removal of)?)|" +
    "(?:with )?(?:commissioner [a-z]{1,30}|an? (?:member|commissioner)) request(?:ed|ing)(?: removal of| to remove)?|(?:and )?(?:to )?(?:removing|remove|pulling|pull|tabling|table|deleting|omitting|withdrawing)|" +
    `less|minus|except(?:ing)?(?: for)?|excluding|absent|without|but not|not including) (?:the )?(?:${ITEM_WORD}[\\s:.]*)?(?=["“'(#]*(?:\\d|[a-z](?![a-z])|[ivx]{1,5}\\.))`,
  "i",
);
/** "with item (a) pulled for a separate vote", "with all festival agreements, items k and l pulled". */
const WITH = new RegExp(`^[\\s,;]*(?:with|and move) (?:[a-z -]{1,60}, )?${ITEM_WORD}[\\s:.]*`, "i");
const TAKEN_OFF =
  "(?:(?:to )?be(?:ing)? |is |are |was |were )?(?:pulled|removed|tabled|withdrawn|deleted|omitted|excluded|held out|(?:voted|considered|taken|acted)(?: up| on)? (?:separately|individually))";
const OFF_TAIL = new RegExp(
  `^[\\s,;"'”’)]*(?:${TAKEN_OFF}|to the regular agenda|to (?:an )?action items?)?(?: (?:separately|individually|from the ${AGENDA}|for (?:an? |further )?(?:separate|individual)?\\s*(?:vote|consideration|discussion|action)))*[\\s.,;]*$`,
  "i",
);
const BECOMES =
  /^[\s,]*which (?:becomes|became|was pulled|was removed)(?: item)?(?: \d{1,3}[\w. ]{0,6})?[\s,.]*$/i;
/** A motion that only takes items off the consent vote: "pull item 3 from the Consent Agenda". */
const OFF = new RegExp(
  `^\\W*${LEAD}(?:remove|pull|move|withdraw|delete|omit|consider|discuss|hold|separate|take) ${ITEM_WORD}[\\s:.]*`,
  "i",
);
const TAKES_OFF =
  /\b(?:pull|remov|withdr|mov(?:e|ing) |tabl(?:e|ing)|delet|omit|separate|defer|postpon|strik|hold\b|set aside)/i;
/** No motion on any item. */
const HOUSEKEEPING = /^\W*(?:to )?change the order of (?:business|the agenda)\b/i;

export interface MotionScope {
  /**
   * named: only `names`. whole: the section but `out`. bare: "Approve", with no word on what.
   * off: takes `out` off the vote. none: no motion on items. unread: not understood to the end.
   */
  kind: "named" | "whole" | "bare" | "off" | "none" | "unread";
  names: string[];
  out: string[];
  /** Words after its one item were not read: they may be on another item too. */
  partial?: boolean;
}

/** Item lists up to the end of what they say: quoted titles are skipped, `rest` is what follows. */
function readLists(text: string): { names: string[]; rest: string; sure: boolean } {
  const names: string[] = [];
  let rest = text;
  let sure = true;
  for (;;) {
    const quoted = /^\s*["“]/.test(rest);
    const l = readList(rest);
    if (l.names.length === 0) return { names, rest, sure: false };
    names.push(...l.names);
    sure &&= l.doubt.length === 0;
    rest = rest.slice(l.end);
    // "c. Appointment to the Library Board": the title goes to its closing quote.
    if (quoted && /^[.)]?\s+[^"”]/.test(rest)) rest = rest.replace(/^[^"”]*["”]?/, "");
    const more = new RegExp(`^["'”’).\\s]*,?\\s*(?:and|&)?\\s*${ITEM_WORD}[\\s:.]*`, "i").exec(
      rest,
    );
    if (!more || more[0].trim() === "") return { names, rest, sure };
    rest = rest.slice(more[0].length);
  }
}

/** What a consent section's motion covers. Only a motion read from its first word to its last counts. */
export function consentMotionScope(motion: string): MotionScope {
  const text = motion.replace(/\s+/g, " ").trim();
  const scope = (kind: MotionScope["kind"], names: string[] = [], out: string[] = []) => ({
    kind,
    names,
    out,
  });
  if (HOUSEKEEPING.test(text) && !/\b(?:items?|from)\b|[#\d]/i.test(text)) return scope("none");
  const off = OFF.exec(text);
  if (off) {
    const l = readLists(text.slice(off[0].length));
    return l.sure && OFF_TAIL.test(l.rest) ? scope("off", [], l.names) : scope("unread");
  }
  const named = NAMED.exec(text);
  const l = readLists(named ? text.slice(named[0].length) : "");
  if (l.names.length > 0) {
    if (!l.sure) return scope("unread");
    const agendaToo = /\bconsent \w+\W*, *(?:agenda )?items?/i.test(named![0]);
    if (TAIL.test(l.rest)) return scope("named", l.names);
    if (OFF_TAIL.test(l.rest))
      // "approve the Consent Agenda, item 3 to be voted on separately" is on the agenda as well.
      return scope(agendaToo && l.names.length === 1 ? "whole" : "off", [], l.names);
    const more = l.rest.replace(new RegExp(`^\\W*(?:on|of|in|from) the ${AGENDA}`, "i"), "");
    const out = leftOut(more);
    if (out)
      return scope(
        "named",
        l.names.filter((n) => !out.includes(n)),
        out,
      );
    // One item, then its title or what was said of it, unless a second act or item follows.
    return l.names.length === 1 &&
      !agendaToo &&
      !/\b(?:items?|consent|rest|remain\w*|balance|others?)\b/i.test(
        more.replace(/\bline item\b/gi, ""),
      ) &&
      !new RegExp(
        `^[^a-z]*(?:for |to |is |was |be |being )*(?:${TAKEN_OFF}|separate|held|not |moved|placed|sent|returned|taken|added)`,
        "i",
      ).test(more)
      ? { ...scope("named", l.names), partial: true }
      : scope("unread");
  }
  if (TITLE.test(text)) return scope("whole");
  const whole = WHOLE.exec(text) ?? BARE.exec(text);
  if (!whole) return scope("unread");
  const rest = text.slice(whole[0].length);
  if (TAIL.test(rest)) return scope(/\bconsent\b/i.test(whole[0]) ? "whole" : "bare");
  // "as presented except for item 6.7"
  const said = new RegExp(`^(?:[\\s,]*(?:${PLAIN_TAIL})(?![a-z]))*`, "i").exec(rest)![0];
  const out = leftOut(rest.slice(said.length));
  const noObject =
    !/\bconsent\b/i.test(whole[0]) &&
    /^\W*(?:and |to )*(?:remov|pull|tabl|delet|omit|withdr)/i.test(rest);
  return out && !noObject ? scope("whole", [], out) : scope("unread");
}

/** The items left out by the words after a motion's object, or null when they are not all read. */
function leftOut(text: string): string[] | null {
  const less = LESS.exec(text);
  if (less) {
    const l = readLists(text.slice(less[0].length));
    return l.sure && (TAIL.test(l.rest) || OFF_TAIL.test(l.rest) || BECOMES.test(l.rest))
      ? l.names
      : null;
  }
  const withItems =
    WITH.exec(text) ?? new RegExp(`^[\\s,;]*(?:and )?${ITEM_WORD}[\\s:.]*`, "i").exec(text);
  if (!withItems || withItems[0].trim() === "") return null;
  const l = readLists(text.slice(withItems[0].length));
  // "with item (i), the Minutes of June 11, 2026, pulled for a separate vote"
  const rest =
    l.names.length === 1
      ? l.rest.replace(/^\)?, (?:the|an?) [^;]{1,200}, (?=pulled |removed |tabled )/i, " ")
      : l.rest;
  return l.sure && rest.trim() !== "" && !/^[\s.,;]*$/.test(rest) && OFF_TAIL.test(rest)
    ? l.names
    : null;
}

/** Every number that may be an item's, whatever stands before it. */
const NUMBERS = /(?<![\w$.-])\d{1,3}(?![\d-])(?:\.\d{1,3}(?!\d))*(?:\.?[a-z](?![a-z]))?/gi;

/** An item's number as its parts, and how many of them are the section's own. */
function placeOf(number: string, section: string | null): { parts: string[]; top: number } {
  const parts = canon(number).split(".");
  const base = section ? canon(section).split(".") : [];
  const under = parts.length > base.length && base.every((p, i) => parts[i] === p);
  return { parts, top: under ? base.length : -1 };
}

/**
 * Whether an item's outline number is one of `names`, or sits under one ("5.B.1" under "5B"). A motion
 * gives the whole number or the part after the section's own ("item b" of V.1.b, in section V.1).
 */
function isNamed(number: string, section: string | null, names: ReadonlySet<string>): boolean {
  const { parts, top } = placeOf(number, section);
  if (top >= 0 && names.has(parts[top]!)) return true;
  for (let i = Math.max(top, 0) + 1; i <= parts.length; i++)
    if (names.has(parts.slice(0, i).join("."))) return true;
  return top < 0 && names.has(parts.at(-1)!);
}

/** Whether a name is written as this section's numbers are, listed there today or not. */
function fits(name: string, section: string | null, numbers: readonly string[]): boolean {
  const kind = (s: string) => (/^\d+$/.test(s) ? "digits" : "letters");
  const parts = name.split(".");
  return numbers.some((n) => {
    const { parts: row, top } = placeOf(n, section);
    const at = top < 0 ? row.length - 1 : top;
    if (parts.length === 1) return kind(parts[0]!) === kind(row[at]!);
    return (
      parts.length > at &&
      row.slice(0, at).every((p, i) => parts[i] === p) &&
      kind(parts[at]!) === kind(row[at]!)
    );
  });
}

/**
 * The motions of a consent section that decided one item. `numbers` are the outline numbers printed
 * under the section; `decidedBelow`: one of those rows has a motion of its own.
 */
export function consentMotionsFor<T>(
  motions: readonly T[],
  nameOf: (motion: T) => string | null,
  section: string | null,
  numbers: readonly string[],
  decidedBelow = false,
): (number: string | null) => T[] {
  const sectionParts = section ? canon(section).split(".") : [];
  const scopes = motions
    .map((motion) => ({ motion, text: nameOf(motion) ?? "" }))
    // A motion with no words says nothing of its items.
    .filter(({ text }) => motions.length === 1 || text.trim() !== "")
    .map(({ motion, text }) => {
      const s = consentMotionScope(text);
      const names = new Set(s.names);
      const out = new Set(s.out);
      const listed = [...names, ...out];
      let kind = s.kind;
      if (listed.length > 0 && !listed.every((n) => fits(n, section, numbers))) kind = "unread";
      // "Approve Item 5, Consent Agenda", the only motion of section 5, is on the section.
      if (
        motions.length === 1 &&
        s.kind === "named" &&
        s.names.length === 1 &&
        [sectionParts.join("."), sectionParts.at(-1)].includes(s.names[0]) &&
        /\bconsent\b/i.test(text)
      )
        // Unless a row under it ends in the same number (5.5).
        kind = numbers.some((n) => canon(n).split(".").at(-1) === sectionParts.at(-1))
          ? "unread"
          : "whole";
      return { motion, text, kind, names, out, partial: s.partial === true };
    })
    .filter((s) => s.kind !== "none");
  const off = new Set(scopes.flatMap((s) => (s.kind === "off" ? [...s.out] : [])));
  const left = new Set(scopes.flatMap((s) => [...s.out]));
  const whole = scopes.filter((s) => s.kind === "whole" || s.kind === "bare");
  // Beside a motion not understood, or "Approve" beside one that leaves items out, a motion on the
  // whole section may not have decided this item.
  // But a whole-section motion that lists what it leaves out says where one more motion belongs.
  const unread = scopes.filter((s) => s.kind === "unread");
  const named = scopes.filter((s) => s.kind === "named");
  const leftByWhole = new Set(whole.flatMap((s) => [...s.out]));
  const apart = [...leftByWhole].filter((n) => !named.some((s) => s.names.has(n)));
  // An item taken off in words not read may still stand in a list.
  const onConsent = unread.some((s) => /\bconsent\b/i.test(s.text));
  const takenOff = onConsent || unread.some((s) => TAKES_OFF.test(s.text));
  // One that takes something off afterwards, or gives another item's number, is on another item.
  const elsewhere = scopes.some(
    (s, i) =>
      s.kind === "unread" &&
      ((TAKES_OFF.test(s.text) && scopes.slice(0, i).some((w) => whole.includes(w))) ||
        [...s.text.replace(new RegExp(DATE, "gi"), "").matchAll(NUMBERS)].some((m) => {
          const n = canon(m[0]);
          return fits(n, section, numbers) && !isNamed(n, section, leftByWhole);
        })),
  );
  const doubt =
    named.some((s) => s.partial && ![...s.names].every((n) => leftByWhole.has(n))) ||
    // "The remaining items", with nothing that says which were taken off.
    (!decidedBelow &&
      left.size === 0 &&
      named.length === 0 &&
      whole.some((s) => /\b(?:remain\w*|balance|remainder|rest)\b/i.test(s.text))) ||
    onConsent ||
    elsewhere ||
    unread.length > apart.length ||
    (whole.some((s) => s.kind === "bare") && left.size > 0);
  return (number) => {
    if (number !== null) {
      const own = named.filter(
        (s) => isNamed(number, section, s.names) && !isNamed(number, section, s.out),
      );
      // Taken off the vote, then in a list again: only a motion on it alone is surely its own.
      const mine = own
        .filter((s) => s.names.size === 1 || (!takenOff && !isNamed(number, section, off)))
        .filter(
          (s) =>
            ![...off].some(
              (o) =>
                [...s.names].some((n) => o.startsWith(`${n}.`)) &&
                isNamed(number, section, new Set([o])),
            ),
        );
      if (named.some((s) => isNamed(number, section, s.names))) return mine.map((s) => s.motion);
    }
    if (doubt || (number === null ? left.size > 0 : isNamed(number, section, left))) return [];
    return whole.map((s) => s.motion);
  };
}
