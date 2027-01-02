// Reviewed exceptions of the PR gate's name rule, one mechanism for every file that needs one
// (docs/pr-gate.md, "Reviewed texts"). Some files hold public names the screen takes for private
// people and cannot carry `pr-gate: allow`: generated JSON, saved pages.
//
// scripts/names-reviewed.json lists, per file, each text that was read, what it is and why. A
// flagged string in that file passes only when it is a listed text, letter for letter. An entry
// marked `inside` may also stand within a longer string: it is taken out and the rest is screened
// again, so an official's name passes beside the office and in no other sentence. Everything else
// flagged still stops the push. Secrets, ids and emails have no exception.
//
// (The topic file is not here: its texts change with every refresh, so scripts/pr-gate-topics.mjs
// ties them to the generator's output.)

/** The files that may have a list, and what their entries may be. No kind is a private person. */
export const REVIEWED_FILES = {
  "projects/gap-map/workers/api/src/data/voter-turnout.json": ["place"],
  "projects/gap-map/workers/api/src/data/libraries.json": ["library"],
  "projects/gap-map/core/src/__tests__/fixtures/essentials-verify-pilot.json": [
    "official",
    "place",
    "agency",
    "ordinary words",
  ],
  "projects/gap-map/workers/api/src/data/city-electric.json": ["utility"],
  "projects/gap-map/workers/api/src/data/city-transit.json": ["transit agency"],
  "projects/gap-map/workers/api/src/data/pensions.json": ["place"],
  "projects/gap-map/workers/api/src/data/census-pensions.json": ["place"],
};

/** The list by file; throws on a file or an entry that does not say what it is and why. */
export function reviewedTexts(list) {
  return new Map(
    Object.entries(list.files).map(([file, entries]) => {
      const kinds = Object.hasOwn(REVIEWED_FILES, file) ? REVIEWED_FILES[file] : null;
      if (!kinds) throw new Error(`names-reviewed: ${file} is not a file that may have a list`);
      for (const e of entries)
        if (!e.text?.trim() || !kinds.includes(e.kind) || !e.why?.trim())
          throw new Error(
            `names-reviewed: an entry of ${file} has a text, a kind (${kinds.join(", ")}) and why`,
          );
      const inside = entries.filter((e) => e.inside === true).map((e) => e.text);
      return [
        file,
        {
          whole: new Set(entries.map((e) => e.text)),
          // The longest first, so one text cannot break up another that holds it.
          inside: inside.sort((a, b) => b.length - a.length),
        },
      ];
    }),
  );
}

/** The waiver scanAdded asks before it reports a name. `screen` is core's screenTitle. */
export function reviewedWaiver(texts, screen) {
  return ({ file, string }) => {
    const list = texts.get(file);
    if (!list) return false;
    if (list.whole.has(string)) return true;
    const rest = list.inside.reduce((s, text) => s.replaceAll(text, " ~ "), string);
    return rest !== string && !screen(rest).flagged;
  };
}
