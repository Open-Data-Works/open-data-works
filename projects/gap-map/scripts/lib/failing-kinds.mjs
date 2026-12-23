// The retry rule of fact-finder-smoke.mjs, apart from it so a test can import it: the script
// itself restarts the process behind a proxy (proxy-relaunch.mjs).

/** Kinds still failing after one retry, each with its error. `ask(kinds | null)` returns the answer. */
export async function failingKinds(ask, wait = () => new Promise((r) => setTimeout(r, 20_000))) {
  const first = await ask(null);
  if (!Array.isArray(first?.errors) || !Array.isArray(first?.facts))
    throw new Error("fact-candidates gave no facts and errors lists");
  if (first.errors.length === 0) return { facts: first.facts, errors: [] };
  await wait();
  // "sources" is the citation lookup, not a kind: only a full run repeats it.
  const kinds = first.errors.map((e) => e.kind);
  const again = await ask(kinds.includes("sources") ? null : kinds);
  if (!Array.isArray(again?.errors)) throw new Error("fact-candidates gave no errors list");
  return { facts: first.facts, errors: again.errors };
}
