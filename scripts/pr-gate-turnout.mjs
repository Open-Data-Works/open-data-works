// The second reviewed exception of the PR gate's name rule (docs/pr-gate.md, "The turnout data").
// voter-turnout.json is generated JSON, so it cannot carry `pr-gate: allow`, and it holds the
// federal election survey's own row names, some of which the screen takes for people.
//
// A flagged text there passes only when it is, letter for letter, in
// scripts/turnout-places-reviewed.json, where each entry says why it is a place. Everything else
// flagged in the file still stops the push.
export const TURNOUT_FILE = "projects/gap-map/workers/api/src/data/voter-turnout.json";

/** The reviewed texts; throws on an entry that does not say why it is a place. */
export function reviewedPlaces(list) {
  for (const e of list.entries)
    if (!e.text?.trim() || e.kind !== "place" || !e.why?.trim())
      throw new Error(
        "turnout-places-reviewed: an entry is a place, with its text and why it is one",
      );
  return new Set(list.entries.map((e) => e.text));
}

/** The waiver scanAdded asks before it reports a name in the turnout file. */
export function turnoutWaiver(places) {
  return ({ file, string }) => file === TURNOUT_FILE && places.has(string);
}
