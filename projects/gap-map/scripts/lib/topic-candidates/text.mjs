// Text helpers of the topic candidates (docs/research/topic-candidates/README.md). Pure functions.
import { createHash } from "node:crypto";

export const oneLine = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

const plain = (s) =>
  String(s ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&[rl]squo;|&apos;/gi, "'")
    .replace(/&quot;|&[rl]dquo;/gi, '"')
    .replace(/&[a-z]+;|&#\d+;/gi, " ")
    .replace(/[‘’]/g, "'");

/** Letters, digits, $ and . only, lower case: what "word for word" compares. */
export const wordsOf = (s) =>
  plain(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}$.]+/gu, " ")
    .trim();

/** The words of a stored platform answer: every string of a JSON answer, else the page itself. */
export function answerWords(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return wordsOf(body);
  }
  const out = [];
  const walk = (x) => {
    if (typeof x === "string") out.push(x);
    else if (x && typeof x === "object") Object.values(x).forEach(walk);
  };
  walk(parsed);
  return wordsOf(out.join(" \n "));
}

export const CUT = "...";
export const QUOTE_MAX = 300;
/** What a cut quote keeps on each side of the words that put the item on the list. */
const AROUND = 30;

/** "$75,000" cut before "per year" reads as the whole price: such a cut leaves the amount out too. */
const wholeAmount = (kept, rest) => {
  const amount = /\s*(\b(in )?(an amount|the amount)\b.{0,30})?\$[\d.,]+( (per|each|a|every))?$/i;
  const end = amount.exec(kept);
  const after = end ? `${end[4] ?? ""}${rest}` : "";
  return /^\W*(per|each|a|every) (year|month|week|hour|day|unit)|^\W*(annually|monthly|yearly|thousand|million|billion)\b/i.test(after) // prettier-ignore
    ? kept.slice(0, end.index)
    : kept;
};

/**
 * The record's words around the first match of `re`: the whole text when it is short, else a window
 * cut at words and marked "...". Short on purpose: it leaves out names that stand elsewhere.
 */
export function quoteAround(text, re, max = QUOTE_MAX) {
  const t = oneLine(text);
  if (t.length <= max) return t;
  const m = new RegExp(re.source, re.flags.replace("g", "")).exec(t);
  const at = m?.index ?? 0;
  const end = at + (m?.[0].length ?? 0);
  const upTo = (n) => t.slice(0, t.lastIndexOf(" ", n)).trim();
  if (end <= max - 60) {
    const kept = upTo(max - CUT.length - 1);
    return `${wholeAmount(kept, t.slice(kept.length))} ${CUT}`;
  }
  // A long title: its opening words say what the item is, the window says why it is listed.
  const head = upTo(Math.max(120, max - (end - at) - 2 * AROUND - 2 * CUT.length - 4));
  const size = max - head.length - 2 * CUT.length - 4;
  let a = Math.max(
    head.length,
    Math.min(at - Math.round((size - (end - at)) / 2), t.length - size),
  );
  if (end > a + size) a = at;
  a = t.indexOf(" ", a) + 1 > at ? at : t.indexOf(" ", a) + 1;
  // Never cut between "not" and what it denies.
  const denied = /\b(not|no|non|never|without|nor)\W+(\w+\W+)?$/i.exec(t.slice(0, a));
  if (denied && denied.index >= head.length) a = denied.index;
  let b = Math.min(a + size, t.length);
  if (b < t.length) b = t.lastIndexOf(" ", b);
  return `${head} ${CUT} ${wholeAmount(t.slice(a, b).trim(), t.slice(b))}${b < t.length ? ` ${CUT}` : ""}`;
}

/** The same for two matches: each with the words after it, in the order of the title. */
export function quoteBoth(text, a, b, max = QUOTE_MAX) {
  const t = oneLine(text);
  const at = [a, b].map(
    (re) => new RegExp(re.source, re.flags.replace("g", "")).exec(t)?.index ?? 0,
  );
  const [first, second] = at.sort((x, y) => x - y);
  const part = (from, size) => {
    const end = from + size >= t.length ? t.length : t.lastIndexOf(" ", from + size);
    return t.slice(from, end).trim() + (end < t.length ? ` ${CUT}` : "");
  };
  const size = Math.floor((max - 4 * CUT.length - 6) / 2);
  if (second - first < size) return `${first ? `${CUT} ` : ""}${part(first, 2 * size)}`;
  return `${first ? `${CUT} ` : ""}${part(first, size)} ${part(second, size)}`;
}

const TITLED = /^(council ?(member|man|woman|or)|commissioner|alder\w*|mayor|supervisor|director|chief|deputy|assistant|manager|city|county|town|et|al|tmm ?\d*|of|and|the|for)\.?$/i; // prettier-ignore
/**
 * A quote without the brackets that say who brought the item: "(Councilmember Sample)", "(Doe,
 * TMM3, et al.)", "[Pat Sample, Director]". Cutting one too many, such as "(Police)", costs nothing.
 */
export function withoutSponsors(quote) {
  const plain = oneLine(quote)
    .replace(/^MOTION, (submitted|sponsored) by [^.;]{3,120}?, (?=WE MOVE|to )/, `${CUT} `)
    .replace(
      /[\s,.;(–-]*(?:(?:\b[Tt]his )?\b[Ii]tem (?:is )?)?\b(?:(?:[Rr]equested|[Ss]ubmitted|[Ss]ponsored|[Pp]repared|[Pp]resentation) [Bb]y|[Pp]resenter:?) (?!the\b)(?!.*\b(?:regarding|about|to)\b)\p{Lu}[^;]{2,160}$/u,
      ` ${CUT}`,
    );
  const cut = plain.replace(
    /[([]([^()[\]]{3,400})[)\]](?=[\s.*]*(\.\.\.)?[\s.*]*$)|[([]([^()[\]]*(?:TMM ?\d|et al)[^()[\]]*)[)\]]/g,
    (all, a, _b, c) => {
      // prettier-ignore
      const words = (a ?? c).split(/[\s,;:/-]+/).filter(Boolean);
      const names = words.filter((w) => TITLED.test(w) || /^\p{Lu}[\p{L}'’.]*$/u.test(w));
      return c !== undefined || (names.length === words.length && !/^[A-Z]{2,}$/.test(a))
        ? CUT
        : all;
    },
  );
  // "... is a sole source item - Pat Sample": who presents it.
  const said1 = cut.replace(
    /(?<=\bitems?\.?)\s*[-–—]\s*\p{Lu}[\p{L}'’]+ \p{Lu}[\p{L}'’]+$/u,
    ` ${CUT}`,
  );
  // "... - Zoning Official Pat Sample": who presents it, after a dash at the end.
  const said = said1.replace(
    /\s[-–—]\s*(?=[^-–—]*\b(?:Administrator|Official|Director|Manager|Planner|Chief|Sheriff|Superintendent|Supt|Officer|Attorney)\b)(?:(?:\p{Lu}[\p{L}'’.&,]*|and|of|the)\s*){2,9}$/u,
    ` ${CUT}`,
  );
  return said
    .replace(/(\s*\.\.\.[\s.*]*)+$/, ` ${CUT}`)
    .replace(/(\.\.\. ?){2,}/g, `${CUT} `)
    .trim();
}

/** Whether every part of a quote stands in the stored words. Under 4 words proves nothing. */
export function quoteStands(quote, storedWords) {
  const parts = quote.split(CUT).map(wordsOf).filter(Boolean);
  const hay = ` ${storedWords} `;
  return (
    parts.join(" ").length >= 8 &&
    parts.every((p) => hay.includes(` ${p} `) || hay.includes(` ${p.replace(/\.$/, "")} `))
  );
}

/** Dollar amounts written in a text, in order and without repeats. */
export function dollarAmounts(text) {
  const out = [];
  // "$500,000 K Street" and "$250,000 M-1 zoning" are not thousands and millions.
  const re =
    /\$\s?(?!\d[\d,]*\.\d+\.\d)(\d[\d,]*(?:\.\d+)?)(?:\s*-?\s*(thousand|million|billion)\b|(?:(M|B|K)|(?<!,\d{3})\s(M|B|K)(?!-\d))\b)?/gi;
  for (const m of String(text ?? "").matchAll(re)) {
    const unit = (m[2] ?? m[3] ?? m[4] ?? "").toLowerCase();
    const x = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, billion: 1e9, b: 1e9 }[unit] ?? 1;
    const v = Math.round(Number(m[1].replace(/,/g, "")) * x * 100) / 100;
    if (v > 0 && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Rows of a CSV read as text chunks (RFC 4180), as objects keyed by the header. */
export async function* readCsv(chunks) {
  let header = null;
  let row = [];
  let field = "";
  let quoted = false;
  let endQuote = false; // a quote inside a quoted field: an escape, or the field's end
  const done = () => {
    row.push(field);
    field = "";
    const r = row;
    row = [];
    if (!header) {
      header = r;
      return null;
    }
    if (r.length === 1 && r[0] === "") return null;
    if (r.length !== header.length)
      throw new Error(`csv row has ${r.length} fields, the header ${header.length}`);
    return Object.fromEntries(header.map((h, i) => [h, r[i]]));
  };
  for await (const chunk of chunks) {
    let i = 0;
    while (i < chunk.length) {
      if (endQuote) {
        endQuote = false;
        if (chunk[i] === '"') {
          field += '"';
          i++;
          continue;
        }
        quoted = false;
      }
      if (quoted) {
        const q = chunk.indexOf('"', i);
        field += chunk.slice(i, q < 0 ? undefined : q);
        if (q < 0) break;
        endQuote = true;
        i = q + 1;
        continue;
      }
      const c = chunk[i];
      if (c === '"' && field === "") quoted = true;
      else if (c === ",") {
        row.push(field);
        field = "";
      } else if (c === "\n") {
        const o = done();
        if (o) yield o;
      } else if (c !== "\r") {
        let j = i + 1;
        while (j < chunk.length && !',\n\r"'.includes(chunk[j])) j++;
        field += chunk.slice(i, j);
        i = j;
        continue;
      }
      i++;
    }
  }
  if (quoted && !endQuote) throw new Error("csv ends inside a quoted field");
  if (field !== "" || row.length) {
    const o = done();
    if (o) yield o;
  }
}
