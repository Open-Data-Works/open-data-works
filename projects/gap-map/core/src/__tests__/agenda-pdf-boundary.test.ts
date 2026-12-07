// The api worker imports @gap-map/core (index.ts) and must never carry pdf.js: PR #339 read
// agenda PDFs in the api and grew its bundle from 1.59 to 2.21 MB gzipped. PDFs are read only by
// container scripts, through the separate entry points `@gap-map/core/agenda-pdf` and
// `@gap-map/core/pdf-text`. This walks index.ts's static import graph and fails if either entry
// point, or unpdf itself, is reachable from it.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const PDF_ENTRY_POINTS = ["agenda-pdf.ts", "pdf-text.ts"];
const PDF_PACKAGES = ["unpdf", "pdfjs-dist"];
// Static (`import … from`, `export … from`), side-effect (`import "x"`) and dynamic imports.
const IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
/** Core's own PDF entry points named by package path (a self-import, or the built file). */
const PDF_SPECIFIER_RE = /(?:^|\/)(?:agenda-pdf|pdf-text)(?:\.js)?$|^(?:unpdf|pdfjs-dist)(?:\/|$)/;

/** Every module index.ts reaches (relative .ts files) and every package it names. */
function reachable(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const todo = [resolve(SRC, entry)];
  while (todo.length > 0) {
    const file = todo.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3]!;
      if (spec.startsWith(".")) todo.push(resolve(dirname(file), spec.replace(/\.js$/, ".ts")));
      else packages.add(spec);
    }
  }
  return { files, packages };
}

describe("the api's entry point never reaches a PDF reader", () => {
  const { files, packages } = reachable("index.ts");

  it("walks the real graph (agenda-items.ts is reached)", () => {
    expect(files.has(resolve(SRC, "agenda-items.ts"))).toBe(true);
    expect(files.size).toBeGreaterThan(20);
  });

  it("reaches neither agenda-pdf.ts nor pdf-text.ts", () => {
    for (const f of PDF_ENTRY_POINTS) expect(files.has(resolve(SRC, f)), f).toBe(false);
  });

  it("names neither unpdf nor pdf.js, nor a PDF entry point by package path", () => {
    for (const p of PDF_PACKAGES) expect(packages.has(p), p).toBe(false);
    expect([...packages].filter((p) => PDF_SPECIFIER_RE.test(p))).toEqual([]);
  });

  it("sees side-effect and dynamic imports too", () => {
    const found = (text: string) => [...text.matchAll(IMPORT_RE)].map((m) => m[1] ?? m[2] ?? m[3]);
    expect(found('import "./agenda-pdf.js";')).toEqual(["./agenda-pdf.js"]);
    expect(found('const m = await import("@gap-map/core/agenda-pdf");')).toEqual([
      "@gap-map/core/agenda-pdf",
    ]);
    expect(PDF_SPECIFIER_RE.test("@gap-map/core/dist/agenda-pdf.js")).toBe(true);
    expect(PDF_SPECIFIER_RE.test("unpdf/pdfjs")).toBe(true);
    expect(PDF_SPECIFIER_RE.test("./agenda-items.js")).toBe(false);
  });

  it("the PDF entry points do use pdf.js (the check would catch a re-export)", () => {
    expect(reachable("agenda-pdf.ts").packages.has("unpdf")).toBe(true);
    expect(reachable("pdf-text.ts").packages.has("unpdf")).toBe(true);
  });
});
