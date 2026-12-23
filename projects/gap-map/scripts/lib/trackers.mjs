// Pure rules of the topic trackers (docs/research/trackers/README.md): search terms, change
// detection, quote checks, grouping and the published files. No network and no file access except
// readCsv's stream, so every rule is tested on small inputs.
import { createHash } from "node:crypto";

export const ROWS_FORMAT = "odw-tracker-rows/1";
export const META_FORMAT = "odw-tracker-meta/1";
export const NAME_MASK = "[name withheld]";
export const EVIDENCE_LEVELS = {
  document:
    "The quote is word for word in the government's own document (agenda, packet, minutes or matter record), stored with its sha256.",
  record:
    "The quote is word for word in the meeting platform's official answer for the meeting, stored with its sha256.",
  partial:
    "Found by keyword, by its fields or through scanned text, not word for word. Never shown.",
};
export const DECISIONS = ["keep", "drop", "repeat"];

export const oneLine = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** Rows of a CSV read as text chunks (RFC 4180), as objects keyed by the header. */
export async function* readCsv(chunks) {
  let header = null;
  let row = [];
  let field = "";
  let quoted = false;
  let pendingQuote = false; // a quote inside a quoted field: an escape or the field's end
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
      if (pendingQuote) {
        pendingQuote = false;
        if (chunk[i] === '"') {
          field += '"';
          i++;
          continue;
        }
        quoted = false;
      }
      if (quoted) {
        const q = chunk.indexOf('"', i);
        if (q < 0) {
          field += chunk.slice(i);
          break;
        }
        field += chunk.slice(i, q);
        pendingQuote = true;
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
  if (quoted && !pendingQuote) throw new Error("csv ends inside a quoted field");
  if (field !== "" || row.length) {
    const o = done();
    if (o) yield o;
  }
}

/** Compiles a topic's search groups. A pattern is case-insensitive unless it starts with "(=)". */
export function compileSearch(groups) {
  const re = (p) => (p.startsWith("(=)") ? new RegExp(p.slice(3)) : new RegExp(p, "i"));
  return groups.map((g) => ({
    name: g.name,
    platforms: g.platforms ?? null,
    any: (g.any ?? []).map(re),
    all: (g.all ?? []).map(re),
    none: (g.none ?? []).map(re),
  }));
}

/** The name of the first search group an item's title falls in, or null. */
export function matchSearch(compiled, item) {
  for (const g of compiled) {
    if (g.platforms && !g.platforms.includes(item.platform)) continue;
    if (g.any.length && !g.any.some((r) => r.test(item.title))) continue;
    if (!g.all.every((r) => r.test(item.title))) continue;
    if (g.none.some((r) => r.test(item.title))) continue;
    return g.name;
  }
  return null;
}

/** What a judgement was made on: a new title, outcome or action means the item is read again. */
export function contentHash(item) {
  return createHash("sha256")
    .update([item.title, item.outcome ?? "", item.action ?? ""].map(oneLine).join("\n"))
    .digest("hex")
    .slice(0, 12);
}

const normalize = (s) =>
  oneLine(
    String(s ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&#39;|&rsquo;|&lsquo;|&apos;/gi, "'")
      .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
      .replace(/&[a-z]+;|&#\d+;/gi, " ")
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[‐-―]/g, "-"),
  );
/** Letters, digits, $ and . only, lower case: what "word for word" compares. */
export const wordsOf = (s) =>
  normalize(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}$.]+/gu, " ")
    .trim();

/** The text of a stored platform answer: every string of a JSON answer, else the page itself. */
export function answerText(body) {
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    return wordsOf(body);
  }
  const out = [];
  const walk = (x) => {
    if (typeof x === "string") out.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") Object.values(x).forEach(walk);
  };
  walk(j);
  return wordsOf(out.join(" \n "));
}

/** Whether a quote is in an answer's text word for word; a masked name matches 1 to 8 words. */
export function quoteInText(quote, text) {
  const parts = String(quote).split(NAME_MASK).map(wordsOf);
  if (!parts.some((p) => p.length >= 8)) return false;
  const hay = ` ${text} `;
  if (parts.length === 1) return hay.includes(` ${parts[0]} `) || hay.includes(parts[0]);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = parts.map(esc).join("\\s*(?:\\S+\\s*){1,8}?");
  return new RegExp(body, "u").test(hay);
}

/** Dollar amounts written in a text, in order and without repeats. */
export function dollarAmounts(text) {
  const out = [];
  const re = /\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s*-?\s*(thousand|million|billion|M|B|K)\b)?/gi;
  for (const m of String(text ?? "").matchAll(re)) {
    const n = Number(m[1].replace(/,/g, ""));
    const u = (m[2] ?? "").toLowerCase();
    const x = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, billion: 1e9, b: 1e9 }[u] ?? 1;
    const v = Math.round(n * x * 100) / 100;
    if (v > 0 && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Facet values (vendor, instrument, ...) whose pattern a text matches. */
export function facetsOf(facets, text) {
  const out = {};
  for (const [name, f] of Object.entries(facets ?? {})) {
    const hits = f.values.filter((v) => new RegExp(v.pattern, v.case ? "" : "i").test(text));
    if (hits.length) out[name] = f.many ? hits.map((v) => v.value).join("; ") : hits[0].value;
  }
  return out;
}

/** Groups one matter across meetings: a Legistar file number, else the title. */
export function matterKey(item) {
  const file = item.platform === "legistar" ? oneLine(item.matter_file) : "";
  return file
    ? `${item.government_id}:file:${file.toLowerCase()}`
    : `${item.government_id}:title:${createHash("sha256").update(wordsOf(item.title)).digest("hex").slice(0, 16)}`;
}

export function countRows(rows) {
  const shown = rows.filter((r) => r.status === "shown");
  const by = (f) => {
    const c = {};
    for (const r of shown) for (const k of [f(r)].flat()) if (k) c[k] = (c[k] ?? 0) + 1;
    return Object.fromEntries(
      Object.entries(c).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
    );
  };
  const people = new Map(shown.map((r) => [r.gov_id, r.population ?? 0]));
  const dates = shown.map((r) => r.date).sort();
  return {
    rows: shown.length,
    matters: new Set(shown.map((r) => r.matter_key)).size,
    governments: people.size,
    states: new Set(shown.map((r) => r.state)).size,
    population: [...people.values()].reduce((a, b) => a + b, 0),
    held_rows: rows.length - shown.length,
    first_date: dates[0] ?? null,
    last_date: dates.at(-1) ?? null,
    by_category: by((r) => r.category),
    by_state: by((r) => r.state),
    by_outcome: by((r) => r.outcome ?? "none_recorded"),
    by_evidence: by((r) => r.evidence),
    with_amount: shown.filter((r) => r.amount_usd !== null).length,
  };
}

const ROW_KEYS = [
  "id", "topic", "gov_id", "government", "state", "population", "date", "body", "platform",
  "category", "title", "detail", "outcome", "outcome_text", "outcome_basis", "amount_usd",
  "amounts", "quote", "record_url", "source_url", "sha256", "stored_copy", "item_ids", "dates",
  "matter_key", "evidence", "status", "hold_reason", "added_on",
]; // prettier-ignore

/** Problems that make a row unfit to write: the format's contract, checked on every build. */
export function rowProblems(row, topic) {
  const p = [];
  const need = (ok, what) => ok || p.push(what);
  for (const k of ROW_KEYS) need(k in row, `no ${k}`);
  for (const k of Object.keys(row)) need(ROW_KEYS.includes(k), `unknown field ${k}`);
  need(row.topic === topic.id, "topic");
  need(/^\d{4}-\d{2}-\d{2}$/.test(row.date), "date");
  need(row.category in topic.categories, `category ${row.category}`);
  need([null, "passed", "failed", "other"].includes(row.outcome), `outcome ${row.outcome}`);
  need(
    (row.outcome === null) === (row.outcome_basis === null) &&
      [null, "platform", "document"].includes(row.outcome_basis),
    "outcome_basis",
  );
  need(row.evidence in EVIDENCE_LEVELS, `evidence ${row.evidence}`);
  need(["shown", "held"].includes(row.status), `status ${row.status}`);
  need((row.status === "held") === (row.hold_reason !== null), "hold_reason");
  if (row.status === "shown") {
    need(row.evidence !== "partial", "a partial row is shown");
    need(oneLine(row.quote).length >= 8, "quote");
    need(/^https:\/\//.test(row.record_url ?? ""), "record_url");
    need(/^[0-9a-f]{64}$/.test(row.sha256 ?? ""), "sha256");
  }
  return p;
}

/** The rows file: one row per line, keys in the documented order. */
export function rowsFile(topic, asOf, rows) {
  const seen = new Set();
  for (const r of rows) {
    const p = rowProblems(r, topic);
    if (seen.has(r.id)) p.push("repeated id");
    seen.add(r.id);
    if (p.length) throw new Error(`${r.id}: ${p.join(", ")}`);
  }
  const line = (r) => JSON.stringify(Object.fromEntries(ROW_KEYS.map((k) => [k, r[k]])));
  const head = { format: ROWS_FORMAT, topic: topic.id, as_of: asOf };
  return `${JSON.stringify(head).slice(0, -1)},"rows":[\n${rows.map(line).join(",\n")}\n]}\n`;
}

/** The meta file: everything a page says around the rows. `checks` null = not checked yet. */
export function metaFile(topic, { asOf, rows, searched, checks }) {
  const facets = Object.fromEntries(
    Object.entries(topic.facets ?? {}).map(([k, f]) => [k, f.label]),
  );
  const first = rows.map((r) => r.date).sort()[0] ?? null;
  return `${JSON.stringify(
    {
      format: META_FORMAT,
      topic: topic.id,
      title: topic.title,
      definition: topic.definition,
      as_of: asOf,
      publishable: checks?.accuracy?.passed === true,
      searched: { ...searched, platforms: ["Legistar", "CivicClerk", "eScribe"], first_row: first },
      categories: topic.categories,
      detail_labels: {
        recipient: "Recipient",
        settlement_share: "Share paid from settlement money",
        term: "Term",
        jobs: "Jobs",
        ...facets,
      },
      evidence_levels: EVIDENCE_LEVELS,
      counts: countRows(rows),
      accuracy: checks?.accuracy ?? null,
      missed: checks?.missed ?? null,
      limits: topic.limits,
    },
    null,
    2,
  )}\n`;
}
