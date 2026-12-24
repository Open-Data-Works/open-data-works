// Finding a removed name in the text of a government's own website (takedowns.ts), whatever way the
// page writes it the next time. Both sides are reduced to plain letters first: case, accents,
// ligatures, kinds of quote, dash and space, HTML codes and invisible characters make no difference.
// Only whole names count, or one cut off at the end of a long link text.

/** The extractor keeps this much of a link text (meetings-page.ts), so a name can be cut there. */
export const PAGE_TITLE_MAX = 300;
/** A cut name is taken out from this many characters of it. */
const CUT_NAME_MIN = 3;

const ENTITIES: Record<string, string> = {
  rsquo: "’",
  lsquo: "‘",
  sbquo: "‚",
  prime: "′",
  acute: "´",
  rdquo: "”",
  ldquo: "“",
  bdquo: "„",
  hellip: "…",
  bull: "•",
  middot: "·",
  minus: "−",
  szlig: "ß",
  oslash: "ø",
  aelig: "æ",
  oelig: "œ",
  thinsp: " ",
  ensp: " ",
  emsp: " ",
  shy: "",
  zwj: "",
  zwnj: "",
};
const ACCENTS: Record<string, string> = {
  grave: "\u0300",
  acute: "\u0301",
  circ: "\u0302",
  tilde: "\u0303",
  uml: "\u0308",
  ring: "\u030a",
  caron: "\u030c",
  cedil: "\u0327",
};
const INVISIBLE = /[\p{Cf}\p{Cc}\u034f\ufe00-\ufe0f]/u;

function entity(all: string, name: string): string {
  if (name[0] === "#") {
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    // Not the marks of HTML itself: a text must not turn into a tag here.
    return code >= 32 && code < 0x110000 && code !== 60 && code !== 62
      ? String.fromCodePoint(code)
      : all;
  }
  const accent = /^([a-z])(grave|acute|circ|tilde|uml|ring|caron|cedil)$/i.exec(name);
  if (accent) return (accent[1]! + ACCENTS[accent[2]!.toLowerCase()]!).normalize("NFC");
  const known = ENTITIES[name.toLowerCase()];
  if (known === undefined) return all;
  return /^[A-Z]/.test(name) ? known.toUpperCase() : known;
}

/** A stored text as a reader of the page sees it: HTML codes read, invisible characters gone. */
export function readableText(text: string): string {
  return text
    .replace(/&(?:amp;)+(?=(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});)/gi, "&")
    .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/gi, entity)
    .replace(new RegExp(INVISIBLE.source, "gu"), (c) => (/\s/.test(c) ? c : ""));
}

/** Letters that do not come apart into a plain letter and an accent. */
const PLAIN: Record<string, string> = {
  ß: "ss",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  æ: "ae",
  œ: "oe",
  ı: "i",
};

/** One character in plain letters; nothing for an accent on its own. */
function plain(char: string): string {
  if (/['‘’‚‛ʹʻʼʽˈ`´′＇]/u.test(char)) return "'";
  if (/["“”„‟″＂]/u.test(char)) return '"';
  if (/[\p{Pd}−⁃]/u.test(char)) return "-";
  if (/\s/u.test(char)) return " ";
  if (INVISIBLE.test(char)) return "";
  const letters = char.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  return PLAIN[letters] ?? letters;
}

/** A text in plain letters, and for each of them which characters of the text it stands for. */
function reduce(text: string): { letters: string; from: number[]; to: number[] } {
  let letters = "";
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const char of text) {
    const end = at + char.length;
    const p = plain(char);
    if (p === "" || (p === " " && letters.endsWith(" "))) {
      // An accent belongs to the letter before it, and a run of spaces is one.
      if (to.length > 0) to[to.length - 1] = end;
    } else {
      letters += p;
      for (let i = 0; i < p.length; i++) {
        from.push(at);
        to.push(end);
      }
    }
    at = end;
  }
  return { letters, from, to };
}

/** A name as it is compared; "" when it holds no letter or digit, so nothing to look for. */
export function plainName(name: string): string {
  const p = reduce(readableText(name)).letters.trim();
  return /[\p{L}\p{N}]/u.test(p) ? p : "";
}

const WORD = /[\p{L}\p{N}]/u;

/** Where the names stand in a readable text: merged, so two that share a word go together. */
function placesOf(text: string, names: readonly string[], cut: boolean): [number, number][] {
  const { letters, from, to } = reduce(text);
  const found: [number, number][] = [];
  const startsWord = (i: number) => !WORD.test(letters[i]!) || !WORD.test(letters[i - 1] ?? " ");
  const endsWord = (i: number) => !WORD.test(letters[i - 1]!) || !WORD.test(letters[i] ?? " ");
  // An HTML code can be cut too ("O&rsq").
  const tail = letters.replace(/(?:&[a-z0-9#]*)?\s*$/, "");
  for (const name of names.map(plainName)) {
    if (name === "") continue;
    for (let i = letters.indexOf(name); i >= 0; i = letters.indexOf(name, i + 1))
      if (startsWord(i) && endsWord(i + name.length))
        found.push([from[i]!, to[i + name.length - 1]!]);
    if (!cut) continue;
    for (let k = name.length - 1; k >= CUT_NAME_MIN; k--) {
      const start = name.slice(0, k).trimEnd();
      const i = tail.length - start.length;
      if (i >= 0 && tail.endsWith(start) && startsWord(i)) {
        found.push([from[i]!, text.length]);
        break;
      }
    }
  }
  const out: [number, number][] = [];
  for (const [a, b] of found.sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a < last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** The name as `text` spells it, each time it is there. */
export function spellingsIn(text: string, name: string): string[] {
  const shown = readableText(text);
  return placesOf(shown, [name], false).map(([a, b]) => shown.slice(a, b));
}

/** `text` as a reader sees it, with `mask` in place of the names. */
export function removeNames(text: string, names: readonly string[], mask: string): string {
  const shown = readableText(text);
  let out = "";
  let at = 0;
  if (names.length > 0)
    for (const [a, b] of placesOf(shown, names, text.length >= PAGE_TITLE_MAX)) {
      out += shown.slice(at, a) + mask;
      at = b;
    }
  return out + shown.slice(at);
}
