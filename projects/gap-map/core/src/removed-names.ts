// Finding a removed name in the text of a government's own website (takedowns.ts), whatever way the
// page writes it the next time: as a whole name, in any case, accents, spacing, quotes or dashes,
// with HTML codes or invisible characters in it, or cut off at the end of a long link text.

/** The extractor keeps this much of a link text (meetings-page.ts), so a name can be cut there. */
export const PAGE_TITLE_MAX = 300;
/** A cut name is taken out from this many characters of it. */
const CUT_NAME_MIN = 3;

const ENTITIES: Record<string, string> = {
  rsquo: "’",
  lsquo: "‘",
  sbquo: "‚",
  prime: "'",
  rdquo: "”",
  ldquo: "“",
  bdquo: "„",
  hellip: "…",
  bull: "•",
  middot: "·",
  szlig: "ß",
  oslash: "ø",
  aelig: "æ",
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

/** A stored text as a reader of the page sees it: HTML codes read, invisible characters gone. */
export function readableText(text: string): string {
  return text
    .replace(/&([a-z]+);/gi, (all, name: string) => {
      const accent = /^([a-z])(grave|acute|circ|tilde|uml|ring|caron|cedil)$/i.exec(name);
      if (accent) return (accent[1]! + ACCENTS[accent[2]!.toLowerCase()]!).normalize("NFC");
      const known = ENTITIES[name.toLowerCase()];
      if (known === undefined) return all;
      return /^[A-Z]/.test(name) ? known.toUpperCase() : known;
    })
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, "");
}

const unaccented = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");

/** A pattern for a whole name, or for its first letters where a text was cut. Reads NFD text. */
function pattern(name: string, cut = false): RegExp {
  const word = unaccented(readableText(name)).trim();
  const source = word
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\p{L}/gu, "$&\\p{M}*")
    .replace(/\s+/g, "\\s+")
    .replace(/['‘’ʼ`]/g, "['‘’ʼ`]")
    .replace(/["“”]/g, '["“”]')
    .replace(/[-‐‑–—]/g, "[-‐‑–—]");
  const before = /^[\p{L}\p{N}]/u.test(word) ? "(?<![\\p{L}\\p{M}\\p{N}])" : "";
  // An HTML code can be cut too ("O&rsq").
  const end = cut ? "(?:&[a-z]*)?\\s*$" : "";
  const after = !cut && /[\p{L}\p{N}]$/u.test(word) ? "(?![\\p{L}\\p{M}\\p{N}])" : "";
  return new RegExp(before + source + end + after, "giu");
}

/** Where the names stand in `text` (NFD): merged, so two that share a word go together. */
function placesOf(text: string, names: readonly string[], cut: boolean): [number, number][] {
  const found: [number, number][] = [];
  const add = (re: RegExp) => {
    for (const m of text.matchAll(re)) found.push([m.index, m.index + m[0].length]);
  };
  for (const n of names) {
    add(pattern(n));
    if (cut) for (let k = n.length - 1; k >= CUT_NAME_MIN; k--) add(pattern(n.slice(0, k), true));
  }
  const out: [number, number][] = [];
  for (const [from, to] of found.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from < last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** The name as `text` spells it, each time it is there. */
export function spellingsIn(text: string, name: string): string[] {
  const t = readableText(text).normalize("NFD");
  return placesOf(t, [name], false).map(([from, to]) => t.slice(from, to).normalize("NFC"));
}

/** `text` as a reader sees it, with `mask` in place of the names. */
export function removeNames(text: string, names: readonly string[], mask: string): string {
  const shown = readableText(text);
  if (names.length === 0) return shown;
  const t = shown.normalize("NFD");
  let out = "";
  let at = 0;
  for (const [from, to] of placesOf(t, names, text.length >= PAGE_TITLE_MAX)) {
    out += t.slice(at, from) + mask;
    at = to;
  }
  return at === 0 ? shown : (out + t.slice(at)).normalize("NFC");
}
