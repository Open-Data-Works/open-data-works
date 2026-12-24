// The third reviewed exception of the PR gate's name rule (docs/pr-gate.md, "The saved essentials
// pages"). essentials-verify-pilot.json holds the text of real government pages. Private people in
// it read [Name]; what is left names officials beside their office, and places.
//
// scripts/essentials-names-reviewed.json lists those texts, each with what it is and why. They are
// taken out, letter for letter, and the rest is screened again: anything still flagged stops the
// push. So an official's name passes beside the office only, not in another sentence.
export const ESSENTIALS_FILE =
  "projects/gap-map/core/src/__tests__/fixtures/essentials-verify-pilot.json";
/** What an entry may be. There is no kind for a private person, and there must not be one. */
export const ESSENTIALS_KINDS = ["official", "place", "agency", "ordinary words"];

/** The reviewed texts; throws on an entry that does not say what it is and why. */
export function reviewedTexts(list) {
  for (const e of list.entries)
    if (!e.text?.trim() || !ESSENTIALS_KINDS.includes(e.kind) || !e.why?.trim())
      throw new Error(
        `essentials-names-reviewed: an entry has a text, a kind (${ESSENTIALS_KINDS.join(", ")}) and why`,
      );
  return list.entries;
}

/** The waiver scanAdded asks before it reports a name in that file. `screen` is core's screenTitle. */
export function essentialsWaiver(entries, screen) {
  const whole = new Set(entries.filter((e) => e.alone).map((e) => e.text));
  // The longest first, so one text cannot break up another that holds it.
  const phrases = entries
    .filter((e) => !e.alone)
    .map((e) => e.text)
    .sort((a, b) => b.length - a.length);
  return ({ file, string }) => {
    if (file !== ESSENTIALS_FILE) return false;
    if (whole.has(string)) return true;
    const rest = phrases.reduce((s, p) => s.replaceAll(p, " ~ "), string);
    return rest !== string && !screen(rest).flagged;
  };
}
