// Scripts import core's dist, and turbo's `test` builds only the packages core depends on, not
// core itself (see essentials-scripts.test.ts). This builds core into a temporary copy of the
// scripts tree, never core/dist itself, which other packages' tests may be reading.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CORE = resolve(__dirname, "../..");

export function buildScriptTree(): { scripts: string; cleanup: () => void } {
  const tree = mkdtempSync(join(tmpdir(), "gapmap-scripts-"));
  cpSync(resolve(CORE, "../scripts"), join(tree, "scripts"), { recursive: true });
  cpSync(resolve(CORE, "../migrations"), join(tree, "migrations"), { recursive: true });
  cpSync(join(CORE, "package.json"), join(tree, "core/package.json"));
  symlinkSync(join(CORE, "node_modules"), join(tree, "core/node_modules"), "dir");
  const tsc = spawnSync(
    join(CORE, "node_modules/.bin/tsc"),
    ["--project", "tsconfig.json", "--outDir", join(tree, "core/dist")],
    { cwd: CORE, encoding: "utf8" },
  );
  if (tsc.status !== 0) throw new Error(`core build failed: ${tsc.stdout}${tsc.stderr}`);
  return {
    scripts: join(tree, "scripts"),
    cleanup: () => rmSync(tree, { recursive: true, force: true }),
  };
}

/** The data dictionary the nightly script packs into every zip (the repo's generated file). */
export const DICTIONARY = resolve(CORE, "../../../release/v1/DATA-DICTIONARY.md");
