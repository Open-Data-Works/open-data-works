// Scripts import core's dist, and turbo's `test` builds only the packages core depends on, not
// core itself. The global setup (global-build.ts) builds core once into a temporary folder; this
// copies that build next to a copy of the scripts. A test that runs or imports a script loading
// core's dist must use this copy, never core/dist: turbo may be rewriting it at that moment
// (2026-12-22: "does not provide an export named ..." at random in the gate).
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CORE = resolve(__dirname, "../..");
/** Names the folder of the build the global setup made. */
export const CORE_BUILD_ENV = "GAPMAP_TEST_CORE_BUILD";

/** Puts a core package with its own copy of the build at `to` (`<tree>/core`). */
export function copyCoreBuild(to: string): void {
  const build = process.env[CORE_BUILD_ENV];
  if (!build) throw new Error("no build of core: vitest's global setup (global-build.ts) did not run"); // prettier-ignore
  cpSync(join(CORE, "package.json"), join(to, "package.json"));
  symlinkSync(join(CORE, "node_modules"), join(to, "node_modules"), "dir");
  cpSync(build, join(to, "dist"), { recursive: true });
}

/** `repo` stands for the repository root, at the depth the scripts expect: repo/projects/gap-map. */
export function buildScriptTree(): { repo: string; scripts: string; cleanup: () => void } {
  const repo = mkdtempSync(join(tmpdir(), "gapmap-scripts-"));
  const tree = join(repo, "projects/gap-map");
  cpSync(resolve(CORE, "../scripts"), join(tree, "scripts"), { recursive: true });
  cpSync(resolve(CORE, "../migrations"), join(tree, "migrations"), { recursive: true });
  // The scripts' own packages (hyparquet).
  symlinkSync(resolve(CORE, "../node_modules"), join(tree, "node_modules"), "dir");
  copyCoreBuild(join(tree, "core"));
  return {
    repo,
    scripts: join(tree, "scripts"),
    cleanup: () => rmSync(repo, { recursive: true, force: true }),
  };
}

/** The data dictionary the nightly script packs into every zip (the repo's generated file). */
export const DICTIONARY = resolve(CORE, "../../../release/v1/DATA-DICTIONARY.md");
