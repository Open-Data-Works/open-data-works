import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACCURACY_EXTRAS,
  ACCURACY_EXTRAS_EARLIER,
  ACCURACY_EXTRA_BAR,
  ACCURACY_UNMEASURED,
  accuracyStatus,
  renderAccuracyPage,
} from "../accuracy-page.js";
import { ACCURACY_MIN_JUDGED, accuracyBenchmarksOf, renderTrustPage } from "../release-v1.js";
import { wilson } from "../trust.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const benchDir = join(root, "docs/benchmarks");
const files = readdirSync(benchDir)
  .filter((f) => f.endsWith(".json"))
  .map((file) => ({
    file,
    json: JSON.parse(readFileSync(join(benchDir, file), "utf8")) as unknown,
  }));

const bench = (over: Record<string, unknown> = {}) => ({
  kind: "accuracy",
  dataset: "meetings",
  scope: "Scope <b>one</b>",
  measure: "Measure",
  sample: "seed1",
  checked_on: "2026-12-01",
  drawn: 100,
  judged: 100,
  correct: 99,
  bar: 0.95,
  method: "m",
  source: "s",
  ...over,
});

describe("accuracyStatus", () => {
  it("passes only when the Wilson lower bound clears the bar", () => {
    expect(accuracyStatus({ correct: 100, judged: 100, bar: 0.95 })).toBe("pass");
    // 96/100 has a point estimate above 95% but a lower bound below it.
    expect(accuracyStatus({ correct: 96, judged: 100, bar: 0.95 })).toBe("beta");
    expect(accuracyStatus({ correct: 90, judged: 100, bar: 0.95 })).toBe("below");
    expect(accuracyStatus({ correct: 30, judged: 30, bar: null })).toBe("spot");
    expect(accuracyStatus({ correct: 0, judged: 0, bar: 0.95 })).toBe("unjudged");
    // The bound is not rounded up to the bar: 1000/1000 has a lower bound of 99.617, under 99.62.
    expect(accuracyStatus({ correct: 1000, judged: 1000, bar: 0.9962 })).toBe("beta");
  });

  it("gates nothing on fewer than ACCURACY_MIN_JUDGED judged rows, unless the point is already below", () => {
    expect(ACCURACY_MIN_JUDGED).toBe(60);
    // 39/40 meets 95% on the point estimate, but 40 judged is too few to gate.
    expect(accuracyStatus({ correct: 39, judged: 40, bar: 0.95 })).toBe("few");
    expect(accuracyStatus({ correct: 59, judged: 59, bar: 0.5 })).toBe("few");
    // Below the bar on the point estimate stays below, however few were judged.
    expect(accuracyStatus({ correct: 46, judged: 55, bar: 0.95 })).toBe("below");
    // At exactly the minimum the interval decides again.
    expect(accuracyStatus({ correct: 59, judged: 60, bar: 0.95 })).toBe("beta");
    expect(accuracyStatus({ correct: 60, judged: 60, bar: 0.9 })).toBe("pass");
    // A spot check is never gated.
    expect(accuracyStatus({ correct: 30, judged: 30, bar: null })).toBe("spot");
  });
});

describe("accuracy page registry", () => {
  it("points every registered result at an existing benchmark file holding its counts", () => {
    for (const e of ACCURACY_EXTRAS) {
      const path = join(benchDir, e.file);
      expect(existsSync(path), e.id).toBe(true);
      expect(readFileSync(path, "utf8"), e.id).toContain(e.quote);
      expect(e.correct, e.id).toBeLessThanOrEqual(e.judged);
      // The report must show the registered count, so a changed count cannot pass unnoticed.
      expect(readFileSync(path, "utf8"), e.id).toMatch(new RegExp(`\\b${e.correct}\\b`));
      expect(e.quote, e.id).toMatch(/\d/);
    }
    expect(new Set(ACCURACY_EXTRAS.map((e) => e.id)).size).toBe(ACCURACY_EXTRAS.length);
  });

  it("claims no pass for a registered result below its bar", () => {
    for (const e of ACCURACY_EXTRAS) {
      const ci = wilson(e.correct, e.judged);
      const s = accuracyStatus({ correct: e.correct, judged: e.judged, bar: ACCURACY_EXTRA_BAR });
      if (s === "pass") expect(ci!.low).toBeGreaterThanOrEqual(ACCURACY_EXTRA_BAR * 100);
    }
    const page = renderAccuracyPage(files);
    for (const e of ACCURACY_EXTRAS) expect(page).toContain(e.file);
    for (const e of ACCURACY_EXTRAS_EARLIER) {
      expect(existsSync(join(benchDir, e.file)), e.file).toBe(true);
      expect(page).toContain(e.file);
    }
  });

  it("names where each unmeasured field is documented", () => {
    for (const u of ACCURACY_UNMEASURED)
      expect(existsSync(join(root, u.where)), u.field).toBe(true);
  });
});

describe("renderAccuracyPage", () => {
  const page = renderAccuracyPage(files);

  it("links every current benchmark result to its file, and every linked file exists", () => {
    const links = [...page.matchAll(/docs\/benchmarks\/([^"]+)"/g)].map((m) => m[1]!);
    expect(links.length).toBeGreaterThan(20);
    for (const f of links) expect(existsSync(join(benchDir, f)), f).toBe(true);
    for (const { file, json } of files)
      if (accuracyBenchmarksOf(json).length > 0) expect(links, file).toContain(file);
  });

  it("marks a row pass only when its interval clears the bar, in the page itself", () => {
    for (const row of page.split("<tr ").slice(1)) {
      const m = /^class="s-(\w+)"/.exec(row);
      const cells = [...row.matchAll(/<td>([^<]*)/g)].map((c) => c[1]!);
      const [correct, judged] = (cells[1] ?? "").split(" / ").map(Number);
      const bar = Number.parseInt(cells[4] ?? "", 10) / 100;
      if (m?.[1] === "pass") {
        expect(wilson(correct!, judged!)!.low, row.slice(0, 80)).toBeGreaterThanOrEqual(bar * 100);
      }
    }
  });

  it("shows a gated result with too few judged rows as such, in the page and in TRUST.md", () => {
    const few = { file: "few.json", json: bench({ judged: 40, drawn: 40, correct: 39 }) };
    const html = renderAccuracyPage([few]);
    expect(html).toContain('<tr class="s-few">');
    expect(html).toContain(`Too few judged (fewer than ${ACCURACY_MIN_JUDGED})`);
    const trust = renderTrustPage([few]);
    const row = trust.split("\n").find((l) => l.includes("few.json"))!;
    expect(row).toContain(`too few judged (< ${ACCURACY_MIN_JUDGED})`);
    expect(row).not.toContain("point passes");
  });

  it("shows below-bar and beta results honestly", () => {
    expect(page).toContain("Below the bar");
    expect(page).toContain("Beta: point estimate meets the bar, interval does not");
    expect(page).toContain("Civic essentials");
    expect(page).toContain("Private-name screen");
  });

  it("shows the latest result and lists a superseded one separately", () => {
    const html = renderAccuracyPage([
      { file: "old.json", json: bench({ scope: "Same thing", superseded_by: "new.json (fix)" }) },
      { file: "new.json", json: bench({ scope: "Same thing", correct: 100 }) },
    ]);
    expect(html).toContain("Earlier results, replaced");
    expect(html).toContain("replaced by <code>new.json (fix)</code>");
    expect(html.match(/<tr class="s-/g)).toHaveLength(1 + ACCURACY_EXTRAS.length);
  });

  /**
   * The field a result measures: its dataset, measure and scope without the "which check" tail
   * (", re-check on …", ", v1 directory audit", " (after …)", an extractor version), so two checks of one field match.
   */
  const fieldOf = (b: { dataset: string; measure: string; scope: string }): string =>
    [
      b.dataset,
      b.measure,
      b.scope
        .replace(/, re-check on .*$/, "")
        .replace(/, (v1 directory audit|both checks combined|rounds .*check|2026 import.*)$/, "")
        .replace(/ \(after .*\)$/, "")
        // Extractor versions and the document gate are versions of one self-hosted meetings check.
        .replace(/, extractor page-v\d+/, "")
        .replace(/, document gate \(.*\)$/, ""),
    ].join(" | ");
  // A pooled check replaces the per-platform checks of the same measure.
  const POOLED = "all four platforms pooled";

  it("points every superseded result at a check of the same field whose chain ends in a current one", () => {
    const byFile = new Map(files.map(({ file, json }) => [file, accuracyBenchmarksOf(json)]));
    for (const [file, results] of byFile)
      for (const b of results) {
        let next = b.superseded_by;
        let from = b;
        const seen = [file];
        while (next) {
          const target = next.split(" ")[0]!;
          const where = `${seen.join(" -> ")} -> ${target}`;
          expect(byFile.get(target)?.length, where).toBeTruthy();
          expect(seen, `cycle at ${target}`).not.toContain(target);
          seen.push(target);
          // A file can hold two results (directory-v1); follow the one of the same field.
          const same = byFile
            .get(target)!
            .find(
              (t) =>
                fieldOf(t) === fieldOf(from) ||
                (t.scope.includes(POOLED) &&
                  t.dataset === from.dataset &&
                  t.measure === from.measure),
            );
          expect(same, `${where}: measures another field`).toBeDefined();
          from = same!;
          next = same!.superseded_by;
        }
      }
  });

  it("shows at most one current result per field", () => {
    const current = files.flatMap(({ file, json }) =>
      accuracyBenchmarksOf(json)
        .filter((b) => !b.superseded_by)
        .map((b) => ({ file, field: fieldOf(b) })),
    );
    const dup = current.filter((c, i) => current.findIndex((d) => d.field === c.field) !== i);
    expect(dup).toEqual([]);
  });

  it("shows one current official-website result, the latest one", () => {
    const sites = files
      .flatMap(({ file, json }) => accuracyBenchmarksOf(json).map((b) => ({ file, b })))
      .filter(({ b }) => b.measure === "The URL is the government's official website");
    const current = sites.filter(({ b }) => !b.superseded_by);
    expect(current).toHaveLength(1);
    const latest = sites
      .map(({ b }) => b.checked_on)
      .sort()
      .at(-1);
    expect(current[0]!.b.checked_on).toBe(latest);
  });

  it("escapes text from the benchmark files", () => {
    const html = renderAccuracyPage([{ file: "a.json", json: bench() }]);
    expect(html).toContain("Scope &lt;b&gt;one&lt;/b&gt;");
    expect(html).not.toContain("<b>one</b>");
  });

  it("carries no email address", () => {
    expect(page).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });
});
