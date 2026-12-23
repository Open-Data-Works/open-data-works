// Which of a consent section's motions decided which of its items. CivicClerk records them all on the
// section: "approve Items 1-6 and 8-10", then "approve Item 7". An item takes the motions that name it,
// else those on the whole section that do not leave it out, else none: a result is never guessed.

/** "8.H", "8H", "(8) h." -> "8.h", so a motion's words and an outline number compare. */
const canon = (n: string): string =>
  n
    .toLowerCase()
    .replace(/(\d)(?=[a-z])|([a-z])(?=\d)/g, "$&.")
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "");

const TOKEN =
  /^[\s"'“”‘’(#]*(\d{1,3}(?:\.+\d{1,3})*(?:\.?[a-z](?![a-z]))?(?:\.\d{1,3})?|[a-z](?![a-z0-9]))/i;
/** "10 F": a letter set apart from its number, in capitals only ("item 4 a new one"). */
const SPACED = /^ ([A-Z])(?![A-Za-z0-9])/;
/** After a lone letter only punctuation or one of these: "item a resolution" names no item. */
const LETTER_ENDS =
  /^(?:["'”’).,;:-]|$|\s+(?:and|or|on|with|for|from|through|thru|to|as|less|until|is|was|be|which|separately|pulled|removed|[&–-])(?![a-z]))/i;
const JOIN =
  /^["'”’).\s]*(?:(?:,|;|&)\s*(?:and\s|&)?|and\s|(through|thru|to|-|–|—)(?=\s*["“(]?(?:\d|[a-z](?![a-z]))))/i;
const ITEMS =
  /\b(?:items?|ite,)(?:(?<=,)|\b)(?:\s+(?:numbers?|nos?\b[.,]?|letters?))?(?=[\s"'“”‘’(#:.]*(?:\d|[a-z](?![a-z])))/gi;

/** The items a list after "item(s)" names, ranges written out, and where the list ends. */
function readList(text: string): { names: string[]; end: number } {
  const names: string[] = [];
  let at = /^[\s:.]*/.exec(text)![0].length;
  let from: string | null = null;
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
    if (/^[a-z]$/i.test(raw) && !LETTER_ENDS.test(text.slice(next))) break;
    let name = canon(raw);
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
    const join = JOIN.exec(text.slice(at));
    if (!join) break;
    from = join[1] ? name : null;
    at += join[0].length;
  }
  return { names, end: at };
}

const LEFT_OUT_BEFORE =
  /\b(?:less|minus|except\w*|exclud\w*|remov\w*|pull\w*|without|absen\w+|withhold\w*|request\w*)\b/i;
const LEFT_OUT_AFTER = /^[^;]{0,200}?\b(?:pulled|removed|withdrawn)\b/i;
/** The item is only mentioned: "including the amendments to Item 9", "which becomes item 11 B". */
const ONLY_MENTIONED =
  /\b(?:including|amendments?|conflict|with|conditions?|becom\w*|request\w*)\b/i;
const APPROVES = /\b(?:approv|adopt|accept|pass)\w*/i;
const BARE_APPROVAL = /^\W*(?:motion )?(?:to )?(?:approv|adopt|accept|pass)\w*\W*(?:as \w+\W*)?$/i;
const AMENDS = /^\W*(?:motion )?(?:to )?(?:approve (?:an|the) )?amend(?!ed)/i;

export interface MotionScope {
  /** named: only `names`. whole: the section but `names`. other: not a motion on these items. */
  kind: "named" | "whole" | "other";
  names: string[];
}

/** What a consent section's motion covers, by its own words. */
export function consentMotionScope(motion: string): MotionScope {
  const lists: { names: string[]; before: string; after: string }[] = [];
  let read = 0;
  for (const m of motion.matchAll(ITEMS)) {
    if (m.index < read) continue;
    const start = m.index + m[0].length;
    const { names, end } = readList(motion.slice(start));
    if (names.length === 0) continue;
    lists.push({ names, before: motion.slice(read, m.index), after: motion.slice(start + end) });
    read = start + end;
  }
  const out = (l: (typeof lists)[number]) =>
    LEFT_OUT_BEFORE.test(l.before) || LEFT_OUT_AFTER.test(l.after.split(/\bitems?\b/i)[0]!);
  const first = lists[0];
  if (first && !out(first) && !ONLY_MENTIONED.test(first.before)) {
    const left = new Set(
      lists
        .slice(1)
        .filter(out)
        .flatMap((l) => l.names),
    );
    return { kind: "named", names: first.names.filter((n) => !left.has(n)) };
  }
  const covers =
    BARE_APPROVAL.test(motion) ||
    (APPROVES.test(motion) &&
      !AMENDS.test(motion) &&
      (/\bconsent\b/i.test(motion) || (!!first && out(first))));
  return covers
    ? { kind: "whole", names: lists.filter(out).flatMap((l) => l.names) }
    : { kind: "other", names: [] };
}

/**
 * Whether an item's outline number is one of `names`, or sits under one ("5.B.1" under "5B"). A motion
 * gives the whole number or the part after the section's own ("item b" of V.1.b, in section V.1).
 */
function isNamed(number: string, section: string | null, names: ReadonlySet<string>): boolean {
  const parts = canon(number).split(".");
  const base = section ? canon(section).split(".") : [];
  const under = parts.length > base.length && base.every((p, i) => parts[i] === p);
  const top = under ? base.length : 0;
  if (names.has(parts[top]!)) return true;
  for (let i = top + 1; i <= parts.length; i++)
    if (names.has(parts.slice(0, i).join("."))) return true;
  return !under && names.has(parts.at(-1)!);
}

/**
 * The motions of a consent section that decided one item. `numbers` are the outline numbers printed
 * under the section: a motion naming none of them counts its items another way. Where the section's
 * only motion cannot be read, it is taken as on the whole section.
 */
export function consentMotionsFor<T>(
  motions: readonly T[],
  nameOf: (motion: T) => string | null,
  section: string | null,
  numbers: readonly string[],
): (number: string | null) => T[] {
  const scopes = motions.map((motion) => {
    const s = consentMotionScope(nameOf(motion) ?? "");
    const names = new Set(s.names);
    const known = s.kind !== "named" || numbers.some((n) => isNamed(n, section, names));
    return { motion, names, kind: known ? s.kind : ("other" as const) };
  });
  if (scopes.length === 1 && scopes[0]!.kind === "other") return () => [...motions];
  return (number) => {
    const has = (s: (typeof scopes)[number]) =>
      number !== null && isNamed(number, section, s.names);
    const own = scopes.filter((s) => s.kind === "named" && has(s));
    if (own.length > 0) return own.map((s) => s.motion);
    return scopes
      .filter((s) => s.kind === "whole" && !has(s) && (number !== null || s.names.size === 0))
      .map((s) => s.motion);
  };
}
