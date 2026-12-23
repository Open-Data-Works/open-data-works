// Agenda items to rows in the trackers' shape (docs/research/trackers/README.md, same fields).
import { readMatter } from "./outcome.mjs";
import {
  dollarAmounts,
  oneLine,
  quoteAround,
  quoteBoth,
  quoteStands,
  sha256,
  withoutSponsors,
  wordsOf,
} from "./text.mjs";

export const ROWS_FORMAT = "odw-tracker-rows/1";
export const META_FORMAT = "odw-tracker-meta/1";
export const EVIDENCE_LEVELS = {
  record:
    "The quote is word for word in the meeting platform's official answer for the meeting, stored with its sha256.",
};

/** What a title is known by when a re-read gives its item a new id: the key of a ruling. */
export const titleKey = (i) => sha256(`${i.government_id}|${wordsOf(i.title)}`).slice(0, 16);

const LISTING_WORDS =
  /\b(public hearing|hearing|(first|second|third|final|1st|2nd|3rd)( and final)? read(ing|er)|introduction|adoption|continued|tabled)\b/gi;
/** What a body does with a matter, before the matter's own words; repeated prefixes all go. */
const LEAD_IN =
  /^(\W*(\(?(wa|warrant article|article) \d+\)?[.:]?|presentation|discussion|possible (vote|action)|(review )?(and )?possible action|continued from \w+ \d+|public hearing|vote on|vote of|on|and|&|warrant)(?=\W))+\W*/i;
/** One matter across meetings: a Legistar file number, else the title without its stage. */
export function matterKey(i) {
  const file = i.platform === "legistar" ? oneLine(i.matter_file).toLowerCase() : "";
  if (file) return `${i.government_id}:file:${file}`;
  const own = oneLine(i.title);
  const bare = withoutSponsors(own.replace(LEAD_IN, ""));
  // A short remainder ("AI policy") could be two matters; the whole title then keeps them apart.
  const kept = wordsOf(bare).split(" ").length >= 8 ? bare : own;
  const title = wordsOf(kept.replace(LISTING_WORDS, " "));
  return `${i.government_id}:title:${sha256(title).slice(0, 16)}`;
}

/** A title that opens with the legal finding says what is bought only later. */
const FINDINGS = /^\W*(\d+[).] ?)?(under|determin\w+|find(ing)?s?|make findings)\b/i;
/** The quote without who brought the item, unless those very words are what put it on the list. */
export function quoteOf(title, focus, subject) {
  const shows = (q) => new RegExp(focus.source, focus.flags.replace("g", "")).test(q);
  const bare = withoutSponsors(title);
  const whole = shows(bare) ? bare : title;
  let cut = quoteAround(whole, focus);
  if (subject && FINDINGS.test(whole) && !subject.test(cut) && subject.test(whole))
    cut = quoteBoth(whole, focus, subject);
  const clean = withoutSponsors(cut);
  return shows(clean) ? clean : cut;
}

/**
 * Meetings whose vote on the whole consent agenda we hold: {meeting id: "passed"}. A meeting where
 * something was pulled, put off or excepted is left out: which item is then not known.
 */
export function consentVotes(items) {
  const passed = new Set();
  const doubt = new Set();
  for (const i of items) {
    const title = oneLine(i.title);
    const action = oneLine(i.action);
    if (
      /^\W*(approv\w+ (of )?|adopt\w* (of )?)?(the )?consent (agenda|calendar)\W*(items?)?\W*$/i.test(
        title,
      )
    ) {
      if (
        i.outcome === "passed" &&
        /^(motion to |to )?(approv|adopt|pass|carri)/i.test(action || "approved")
      )
        passed.add(i.meeting_id);
      if (
        /\b(except\w*|exclud\w*|minus|without|amend\w*|pull\w*|remov\w*|separate\w*)\b/i.test(
          action,
        )
      )
        doubt.add(i.meeting_id);
    } else if (
      /\b(remov|pull|withdr|tak|except)\w*\b.{0,40}\bconsent\b|\bconsent\b.{0,40}\bexcept/i.test(
        action,
      )
    )
      doubt.add(i.meeting_id);
    else if (
      /\bconsent\b/i.test(i.section ?? "") &&
      /\b(tabled|postponed|withdrawn|deferred|continued|pulled|removed)\b/i.test(action)
    )
      doubt.add(i.meeting_id);
  }
  return new Map([...passed].filter((m) => !doubt.has(m)).map((m) => [m, "passed"]));
}

/** Joins groups that list one title on one agenda (the hearing, then the vote). */
function joinSameAgenda(groups, joined) {
  const seen = new Map();
  for (const [key, items] of [...groups])
    for (const i of items) {
      const k = `${i.meeting_id}|${wordsOf(i.title.replace(LISTING_WORDS, " "))}`;
      const first = seen.get(k) ?? key;
      seen.set(k, first);
      if (first === key || !groups.has(first) || !groups.has(key)) continue;
      groups.get(first).push(...groups.get(key));
      groups.delete(key);
      joined.set(first, [...(joined.get(first) ?? []), key, ...(joined.get(key) ?? [])]);
      for (const [a, b] of seen) if (b === key) seen.set(a, first);
    }
  return groups;
}

/**
 * The matters of a topic: [{key, item, kind, detail, quote, outcome, outcome_text, dates, item_ids}].
 * `guard(text, item)` returns why a text may not be shown, or null (names, contact details).
 * `rulings` maps a title key to a reader's {drop} or {kind}.
 */
export function findMatters(topic, items, { isGoverning, guard, rulings = new Map(), siblings }) {
  const groups = new Map();
  for (const i of items) {
    const ruling = rulings.get(titleKey(i));
    if (ruling?.drop || topic.skip_body?.test(i.meeting.body ?? "")) continue;
    const c = topic.classify(oneLine(i.title));
    if (!c) continue;
    const k = matterKey(i);
    groups.set(k, [...(groups.get(k) ?? []), { ...i, found: { ...c, kind: ruling?.kind ?? c.kind } }]); // prettier-ignore
  }
  const joined = new Map();
  joinSameAgenda(groups, joined);
  const matters = [];
  const left = {};
  for (const [key, own] of groups) {
    // Listings of the same file whose title lost the topic's words still say what became of it.
    const ids = new Set(own.map((i) => i.item_id));
    const all = [
      ...own,
      ...[key, ...(joined.get(key) ?? [])]
        .flatMap((k) => siblings?.(k) ?? [])
        .filter((i) => !ids.has(i.item_id)),
    ];
    const read = readMatter(all, isGoverning);
    // The quote is the reported listing's own words when it names the topic, else no row: the link
    // must show what the quote says.
    const item = own.find((i) => i.item_id === read.item.item_id);
    const why = !item ? "vote_listed_under_other_words" : null;
    const quote = item ? quoteOf(item.title, item.found.focus, topic.subject) : "";
    const stop = why ?? guard(quote, item) ?? guard(read.text ?? "", item) ?? guard(item.meeting.body ?? "", item); // prettier-ignore
    if (stop) {
      left[stop] = (left[stop] ?? 0) + 1;
      continue;
    }
    matters.push({
      key,
      item,
      kind: item.found.kind,
      detail: item.found.detail,
      quote,
      outcome: read.outcome,
      outcome_text: read.text,
      dates: [...new Set(all.map((i) => i.meeting.meeting_date))].sort(),
      item_ids: all.map((i) => Number(i.item_id)).sort((a, b) => a - b),
    });
  }
  return { matters, left };
}

/** Rows with lasting ids: a matter keeps the id it had in `previous`. */
export function toRows(topic, matters, { stored, asOf, previous = [], lastId = 0 }) {
  const idOf = new Map(previous.map((r) => [r.matter_key, r]));
  let last = Math.max(lastId, 0, ...previous.map((r) => Number(r.id.split("-")[1])));
  const sorted = [...matters].sort(
    (a, b) =>
      a.item.government.state.localeCompare(b.item.government.state) ||
      a.item.government.name.localeCompare(b.item.government.name) ||
      a.item.meeting.meeting_date.localeCompare(b.item.meeting.meeting_date) ||
      (a.key < b.key ? -1 : 1),
  );
  const missing = [];
  const rows = [];
  for (const m of sorted) {
    const { item } = m;
    const copy = stored.get(Number(item.snapshot_id));
    const url = item.meeting.detail_url || item.meeting.agenda_url;
    if (!copy || !url || !quoteStands(m.quote, copy.words)) {
      missing.push(m);
      continue;
    }
    const old = idOf.get(m.key);
    // A cut quote that leaves out one of the item's amounts could show the wrong one.
    const shown = dollarAmounts(m.quote);
    const amounts = shown.length === dollarAmounts(item.title).length ? shown : [];
    rows.push({
      id: old?.id ?? `${topic.prefix}-${String(++last).padStart(4, "0")}`,
      topic: topic.id,
      gov_id: item.government_id,
      government: item.government.name,
      state: item.government.state,
      population: Number(item.government.population) || null,
      date: item.meeting.meeting_date,
      body: oneLine(item.meeting.body) || null,
      platform: item.platform,
      category: m.kind,
      title: topic.categories[m.kind],
      detail: m.detail,
      outcome: m.outcome,
      outcome_text: m.outcome_text,
      outcome_basis: m.outcome ? "platform" : null,
      amount_usd: amounts.length ? Math.max(...amounts) : null,
      amounts,
      quote: m.quote,
      record_url: url,
      source_url: copy.source_url,
      sha256: copy.sha256,
      stored_copy: Number(item.snapshot_id),
      item_ids: m.item_ids,
      dates: m.dates,
      matter_key: m.key,
      evidence: "record",
      status: "shown",
      hold_reason: null,
      added_on: old?.added_on ?? asOf,
    });
  }
  return { rows, missing, lastId: last };
}

const countBy = (rows, f) => {
  const c = {};
  for (const r of rows) c[f(r)] = (c[f(r)] ?? 0) + 1;
  return Object.fromEntries(
    Object.entries(c).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
  );
};

export function countRows(rows) {
  const people = new Map(rows.map((r) => [r.gov_id, r.population ?? 0]));
  const dates = rows.map((r) => r.date).sort();
  return {
    rows: rows.length,
    matters: new Set(rows.map((r) => r.matter_key)).size,
    governments: people.size,
    states: new Set(rows.map((r) => r.state)).size,
    population: [...people.values()].reduce((a, b) => a + b, 0),
    held_rows: 0,
    first_date: dates[0] ?? null,
    last_date: dates.at(-1) ?? null,
    by_category: countBy(rows, (r) => r.category),
    by_state: countBy(rows, (r) => r.state),
    by_outcome: countBy(rows, (r) => r.outcome ?? "none_recorded"),
    by_evidence: countBy(rows, (r) => r.evidence),
    with_amount: rows.filter((r) => r.amount_usd !== null).length,
  };
}

/** One row per line, so a change shows as the rows it touches. */
export function rowsFile(topic, asOf, rows, lastId) {
  const head = { format: ROWS_FORMAT, topic: topic.id, as_of: asOf, last_id: lastId };
  return `${JSON.stringify(head).slice(0, -1)},"rows":[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]}\n`;
}

/** Everything a page says around the rows. A candidate is never publishable: the chief decides. */
export function metaFile(topic, { asOf, rows, rowsText, searched, limits, check, missed = null }) {
  const holds = check?.passed && check.data_sha256 === sha256(rowsText);
  return `${JSON.stringify(
    {
      format: META_FORMAT,
      topic: topic.id,
      title: topic.title,
      definition: topic.definition,
      as_of: asOf,
      publishable: false,
      searched: { ...searched, platforms: ["Legistar", "CivicClerk", "eScribe"] },
      categories: topic.categories,
      detail_labels: topic.detail_labels,
      evidence_levels: EVIDENCE_LEVELS,
      counts: countRows(rows),
      accuracy: holds ? check.block : null,
      missed,
      limits: [...limits, ...topic.limits],
    },
    null,
    2,
  )}\n`;
}
