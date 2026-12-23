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
const ITEMS =
  /\b(?:items?|ite,)(?:(?<=,)|\b)(?:\s+(?:numbers?|nos?\b[.,]?|letters?))?(?=[\s"'“”‘’(#:.]*(?:\d|[a-z](?![a-z])|[ivx]{1,5}\.))/gi;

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

/** Words that leave an item out of the motion, or send it elsewhere. */
const OUT_WORDS =
  "less|minus|except\\w*|exclud\\w*|remov\\w*|pull\\w*|without|absent|absence|withh[eo]ld\\w*|withdr[ae]w\\w*|delet\\w*|" +
  "omit\\w*|strik\\w*|tabl(?:e|ed|ing)|postpon\\w*|defer\\w*|continu(?:e|ed|ing)|separate\\w*|individual\\w*|discuss\\w*|but not|not including|" +
  "set aside|hold(?:ing)?|held (?:for|over|out|back)|request\\w*|mov(?:e|ed|ing)(?! (?:to|by|for|that)\\b)";
const OUT = new RegExp(`\\b(?:${OUT_WORDS})\\b`, "i");
/** Said of the item the words before name: "item (a) pulled for a separate vote". */
const OUT_NEXT =
  /^[^a-z]*(?:(?:to|be|is|was|are|were|for|further|consideration|voted|taken|considered|up|on|an?) )*(?:pulled|removed|tabled|separate\w*|individual\w*|discuss\w*|held|withheld|withdrawn|deleted|omitted|stricken|excluded|postponed|deferred|continued|moved|requested)\b/i;
/** An idiom with one of those words that leaves nothing out. */
const NOTHING_OUT =
  /\b(?:without|no) (?:any )?(?:objections?|exceptions?|discussion|changes?|further \w+|reading\w*)\b/gi;
/** An item only spoken of: "including the amendments to Item 9", "a member recused on item 3". */
const ONLY_MENTIONED =
  /\b(?:includ\w*|amend\w*|correct\w*|revis\w*|recus\w*|abstain\w*|conflict\w*)\b/i;

/** The words between the motion's verb and its items: "approve the Consent Agenda Items 1-3". */
const DIRECT =
  /^\W*(?:motion )?(?:(?:is )?made )?(?:to )?(?:(\w+) )?(?:and (\w+) )?(?:(?:the|all|consent|agenda|calendar|docket|business|following|regular|for|of)\W+)*$/i;
/** Acts that only take an item off the consent vote. */
const TAKES_OFF =
  /^(?:remov|pull|mov|delet|withh|withdr|consider|discuss|hold|separat|open|transfer|omit|strik|amend)/i;
const APPROVES = /\b(?:approv|adopt|accept|pass|enact)\w*/i;
const BARE_APPROVAL = /^\W*(?:motion )?(?:to )?(?:approv|adopt|accept|pass)\w*\W*(?:as \w+\W*)?$/i;
const AMENDS = /^\W*(?:motion )?(?:to )?(?:approve (?:an|the) )?amend(?!ed)/i;

export interface MotionScope {
  /**
   * named: only `names`. whole: the section but `out`. bare: "Approve", with no word on what.
   * unclear: the section but something it does not number. other: not a motion on these items.
   */
  kind: "named" | "whole" | "bare" | "unclear" | "other";
  names: string[];
  /** Items the motion takes off the vote, or may. */
  out: string[];
}

/** What a consent section's motion covers, by its own words. */
export function consentMotionScope(motion: string): MotionScope {
  const text = motion.replace(NOTHING_OUT, " ");
  const lists: { names: string[]; start: number; end: number }[] = [];
  const doubt: string[] = [];
  let read = 0;
  for (const m of text.matchAll(ITEMS)) {
    if (m.index < read) continue;
    const start = m.index + m[0].length;
    const l = readList(text.slice(start));
    if (l.names.length === 0) continue;
    doubt.push(...l.doubt);
    read = start + l.end;
    lists.push({ names: l.names, start: m.index, end: read });
  }
  const first = lists[0];
  const all = lists.flatMap((l) => l.names);
  const scope = (kind: MotionScope["kind"], names: string[], out: string[]): MotionScope => ({
    kind,
    names,
    out: [...new Set([...out, ...doubt])],
  });
  const before = first ? text.slice(0, first.start) : text;
  const direct = first ? DIRECT.exec(before) : null;
  if (first && direct) {
    const after = text.slice(first.end);
    // "approve the Consent Agenda, item 3 to be voted on separately" is on the agenda, not item 3.
    const agendaFirst = /\bconsent (?:agenda|calendar|docket)\W*[^\w\s]\W*$/i.test(before);
    const takesOff = TAKES_OFF.test(direct[1] ?? "") || TAKES_OFF.test(direct[2] ?? "");
    const apart = OUT_NEXT.test(after) || (lists.length === 1 && first.names.length === 1);
    if (!agendaFirst || !apart) {
      if (takesOff || OUT_NEXT.test(after)) return scope("other", [], all);
      // Lists after a word that leaves out are left out; the others are named too.
      const cut = OUT.exec(after);
      const end = cut ? first.end + cut.index : Infinity;
      const left = [
        ...lists.filter((l) => l.start > end).flatMap((l) => l.names),
        ...(cut ? loose(after.slice(cut.index)) : []),
      ];
      const names = lists.filter((l) => l.start < end).flatMap((l) => l.names);
      return scope(
        "named",
        [...new Set(names)].filter((n) => !left.includes(n)),
        left,
      );
    }
  }
  if (!APPROVES.test(text) || AMENDS.test(text))
    return scope("other", [], OUT.test(text) ? all : []);
  if (BARE_APPROVAL.test(text)) return scope("bare", [], []);
  const cut = OUT.exec(text);
  if (
    !/\bconsent\b/i.test(first && !cut ? before : text) &&
    !(first && cut && cut.index < first.start)
  )
    return scope("other", [], cut ? all : []);
  if (cut) {
    const out = [...new Set([...all, ...loose(text.slice(cut.index))])];
    return out.length > 0 ? scope("whole", [], out) : scope("unclear", [], []);
  }
  const mentioned = lists.filter(
    (l, i) => !ONLY_MENTIONED.test(text.slice(lists[i - 1]?.end ?? 0, l.start)),
  );
  return scope(
    "whole",
    [],
    mentioned.flatMap((l) => l.names),
  );
}

/** Every number after a word that leaves out, with or without "item": "except #3 and 5.3". */
function loose(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(
    /(?<![\w$.])\d{1,3}(?!\d)(?:\.\d{1,3}(?!\d))*(?:\.?[a-z](?![a-z])| [A-Z](?![A-Za-z0-9]))?/gi,
  ))
    out.push(canon(m[0]));
  return out;
}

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
 * under the section. The section's only motion is on every item unless its words say otherwise.
 */
export function consentMotionsFor<T>(
  motions: readonly T[],
  nameOf: (motion: T) => string | null,
  section: string | null,
  numbers: readonly string[],
): (number: string | null) => T[] {
  const own = section ? canon(section).split(".") : [];
  const scopes = motions.map((motion) => {
    const text = nameOf(motion) ?? "";
    const s = consentMotionScope(text);
    const out = new Set(s.out.filter((n) => n !== own.join(".")));
    let kind = s.kind;
    // "Approve Item 5, Consent Agenda" as section 5's only motion is on the section.
    const itself =
      motions.length === 1 &&
      s.names.length === 1 &&
      [own.join("."), own.at(-1)].includes(s.names[0]);
    const names = new Set(s.names);
    if (kind === "named" && (itself || !s.names.some((n) => fits(n, section, numbers))))
      kind = out.size === 0 && motions.length === 1 ? "whole" : "other";
    // It leaves out something not numbered as these items are.
    if (kind === "whole" && s.out.length > 0 && ![...out].some((n) => fits(n, section, numbers)))
      kind = "unclear";
    return { motion, kind, names, out };
  });
  const only = scopes.length === 1 ? scopes[0]! : null;
  if (only?.kind === "other" && only.out.size === 0 && !OUT.test(nameOf(only.motion) ?? ""))
    return () => [...motions];
  const left = new Set(scopes.flatMap((s) => [...s.out]));
  const whole = scopes.filter((s) => s.kind === "whole" || s.kind === "bare");
  // "Approve" beside a motion that leaves items out may be on those items or on all.
  const unclear =
    scopes.some((s) => s.kind === "unclear") ||
    (whole.some((s) => s.kind === "bare") && whole.some((s) => s.out.size > 0));
  return (number) => {
    const named = scopes.filter(
      (s) => s.kind === "named" && number !== null && isNamed(number, section, s.names),
    );
    if (named.length > 0) return named.map((s) => s.motion);
    if (unclear || (number === null ? left.size > 0 : isNamed(number, section, left))) return [];
    return whole.map((s) => s.motion);
  };
}
