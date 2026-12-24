// The one reviewed exception of the PR gate's name rule (docs/pr-gate.md, "The topic pages' data").
// workers/site/src/data/topics.json is generated JSON, so it cannot carry `pr-gate: allow`, and it
// quotes public records that name places and firms the screen takes for people.
//
// A flagged name there passes only when all of these hold:
//   - the file is byte for byte what topic-pages.mjs writes from docs/research/trackers;
//   - topic + name is in scripts/topic-names-reviewed.json, entered by a reader as what it is
//     (REVIEW_KINDS), never a person; or it is an official named beside their own public office
//     (core's officeHolders, the rule the tracker build masks by);
//   - the text holds no email, phone number or street address: those are never waived.
import { createHash } from "node:crypto";

export const TOPICS_FILE = "projects/gap-map/workers/site/src/data/topics.json";
/** What a reviewed entry may be. There is no kind for a person, and there must not be one. */
export const REVIEW_KINDS = ["place", "agency", "company", "statute", "ordinary words"];

export function topicNameKey(topic, name) {
  const plain = name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return createHash("sha256").update(`${topic}|${plain}`).digest("hex").slice(0, 16);
}

/** The reviewed list as a set of keys; throws on an entry that does not say what it is. */
export function reviewedKeys(list) {
  for (const e of list.entries) {
    if (!/^[0-9a-f]{16}$/.test(e.key) || !e.topic) throw new Error("topic-names-reviewed: bad entry"); // prettier-ignore
    if (!REVIEW_KINDS.includes(e.kind))
      throw new Error(`topic-names-reviewed: kind must be one of ${REVIEW_KINDS.join(", ")}`);
  }
  return new Set(list.entries.map((e) => e.key));
}

/** The topic each line of the generated file belongs to (one topic header, then one row a line). */
export function topicsByLine(content) {
  let topic = null;
  return content.split("\n").map((line) => {
    topic = /^\{"id":"([a-z-]+)","data_sha256":/.exec(line)?.[1] ?? topic;
    return topic;
  });
}

const MASK = "[name withheld]";
/** The spans the screen masked in `text`; null when the two texts cannot be lined up. */
export function flaggedSpans(text, masked) {
  const parts = masked.split(MASK);
  if (!text.startsWith(parts[0])) return null;
  const out = [];
  let at = parts[0].length;
  for (const [i, part] of parts.slice(1).entries()) {
    const last = i === parts.length - 2;
    const next = last ? text.length - part.length : part ? text.indexOf(part, at) : -1;
    if (next < at || !text.startsWith(part, next)) return null;
    out.push(text.slice(at, next).trim());
    at = next + part.length;
  }
  return out;
}

/**
 * Builds the waiver scanAdded asks before it reports a name in the generated file.
 * `identical`: the file is what the generator writes. `contact(text)`: a contact detail or null.
 * `rescreen(text)`: the text masked again, names beside their own public office kept.
 */
export function topicWaiver({ content, identical, reviewed, contact, rescreen = null }) {
  const topics = topicsByLine(content);
  return ({ file, line, string, masked }) => {
    if (file !== TOPICS_FILE || !identical || contact(string) !== null) return false;
    const topic = topics[line - 1];
    const spans = topic ? flaggedSpans(string, rescreen ? rescreen(string) : masked) : null;
    // A span that is the mask itself was already taken out of the file.
    return spans?.every((s) => s === MASK || reviewed.has(topicNameKey(topic, s))) ?? false;
  };
}
