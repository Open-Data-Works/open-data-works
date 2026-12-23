// The blind check's arithmetic: rounds of verdicts, and what they add up to.
export const PASS_BAR = 0.95;
export const ROUND_SIZE = 60;
/** Rows to judge on one unchanged file before its figure counts. */
export const CHECK_SIZE = 120;

/** Lines "<row id> ok" or "<row id> wrong <reason>"; every drawn row needs exactly one. */
export function readVerdicts(text, drawn) {
  const out = new Map();
  for (const line of text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const [id, verdict, ...why] = line.split(/\s+/);
    if (!drawn.includes(id)) throw new Error(`${id} was not drawn`);
    if (out.has(id)) throw new Error(`${id} is judged twice`);
    if (verdict !== "ok" && !(verdict === "wrong" && why.length))
      throw new Error(`${id}: write "ok", or "wrong" and what is wrong`);
    out.set(id, { ok: verdict === "ok", why: why.join(" ") });
  }
  const missing = drawn.filter((id) => !out.has(id));
  if (missing.length) throw new Error(`no verdict for ${missing.join(", ")}`);
  return out;
}

/** What a reader wrote after it can repeat the very name, and checks.json is in git. */
const PRIVATE_NAME = /\bprivate[_ ]name\b/i;

export function scoreRound(verdicts, { seed, on, pool, data_sha256 }) {
  const wrong = Object.fromEntries(
    [...verdicts]
      .filter(([, v]) => !v.ok)
      .map(([id, v]) => [id, PRIVATE_NAME.test(v.why) ? "private_name" : v.why]),
  );
  return {
    seed,
    checked_at: on,
    rows_to_draw_from: pool,
    data_sha256,
    n: verdicts.size,
    right: verdicts.size - Object.keys(wrong).length,
    private_names_found: Object.values(wrong).filter((w) => PRIVATE_NAME.test(w)).length,
    wrong,
    ids: [...verdicts.keys()],
  };
}

const METHOD =
  "We drew the rows at random. Two readers who did not write the rules each read every row against the official record we stored. A row counts as right only when both said so.";

/**
 * What the rounds add up to: {passed, data_sha256, block}, or null without rounds. All rounds made on
 * the last file count, and none before it: a round made before a change says nothing about the rows
 * after it. It takes CHECK_SIZE rows, or every row of a smaller file.
 */
export function poolChecks(checks, wilson, rowsInFile = Infinity) {
  const rounds = checks?.rounds ?? [];
  if (!rounds.length) return null;
  const last = rounds.at(-1);
  // Every round made on the last file, back to the change before it.
  const change = rounds.findLastIndex((r) => r.data_sha256 !== last.data_sha256);
  const used = rounds.slice(change + 1);
  const n = used.reduce((a, r) => a + r.n, 0);
  const right = used.reduce((a, r) => a + r.right, 0);
  const names = used.reduce((a, r) => a + r.private_names_found, 0);
  const before = rounds.length - used.length;
  const interval = wilson(right, n);
  return {
    passed: n > 0 && n >= Math.min(CHECK_SIZE, rowsInFile) && right / n >= PASS_BAR && names === 0,
    data_sha256: last.data_sha256,
    block: {
      data_sha256: last.data_sha256,
      checked_at: last.checked_at,
      seed: last.seed,
      n,
      right,
      ci_low: interval.low,
      ci_high: interval.high,
      private_names_found: names,
      checks: [
        "the topic and the kind of item",
        "the government, the body and the date",
        "the outcome and the amounts",
        "the quote, word for word",
        "no private person is named",
      ],
      method: `${METHOD}${used.length > 1 ? ` The figure joins ${used.length} rounds, made on the same file of different rows (seeds ${used.map((r) => r.seed).join(" and ")}).` : ""}${before ? ` ${before} earlier round${before === 1 ? " is" : "s are"} not in this figure: the rules were changed after ${before === 1 ? "it" : "them"}, and rows were drawn again.` : ""}`,
    },
  };
}
