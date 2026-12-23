// Scripts import core's dist, and turbo's `test` builds only the packages core depends on, not
// core itself (see essentials-scripts.test.ts). This builds core into a temporary copy of the
// scripts tree, never core/dist itself, which other packages' tests may be reading. A test that runs
// or imports a script loading core's dist must use this copy: turbo may be rewriting core/dist
// at that moment (2026-12-22: "does not provide an export named ..." at random in the gate).
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CORE = resolve(__dirname, "../..");

/** `repo` stands for the repository root, at the depth the scripts expect: repo/projects/gap-map. */
export function buildScriptTree(): { repo: string; scripts: string; cleanup: () => void } {
  const repo = mkdtempSync(join(tmpdir(), "gapmap-scripts-"));
  const tree = join(repo, "projects/gap-map");
  cpSync(resolve(CORE, "../scripts"), join(tree, "scripts"), { recursive: true });
  cpSync(resolve(CORE, "../migrations"), join(tree, "migrations"), { recursive: true });
  cpSync(join(CORE, "package.json"), join(tree, "core/package.json"));
  symlinkSync(join(CORE, "node_modules"), join(tree, "core/node_modules"), "dir");
  // The scripts' own packages (hyparquet).
  symlinkSync(resolve(CORE, "../node_modules"), join(tree, "node_modules"), "dir");
  const tsc = spawnSync(
    join(CORE, "node_modules/.bin/tsc"),
    ["--project", "tsconfig.json", "--outDir", join(tree, "core/dist")],
    { cwd: CORE, encoding: "utf8" },
  );
  if (tsc.status !== 0) throw new Error(`core build failed: ${tsc.stdout}${tsc.stderr}`);
  return {
    repo,
    scripts: join(tree, "scripts"),
    cleanup: () => rmSync(repo, { recursive: true, force: true }),
  };
}

/** The data dictionary the nightly script packs into every zip (the repo's generated file). */
export const DICTIONARY = resolve(CORE, "../../../release/v1/DATA-DICTIONARY.md");
