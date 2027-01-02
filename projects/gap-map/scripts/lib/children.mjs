// For a script that waits for one it started and that asks other people's sites: when the first is
// stopped, the second stops too, or sites are asked by a run nobody watches.
const running = new Set();

/** Stops the child when this script ends, however it ends short of SIGKILL. Returns the child. */
export function endWithUs(child) {
  running.add(child);
  child.once("exit", () => running.delete(child));
  return child;
}

/** Call once: a signal that stops this script lets it stop its children first. */
export function endsWithItsChildren() {
  process.on("exit", () => {
    for (const child of running) child.kill();
  });
  process.once("SIGTERM", () => process.exit(143));
  process.once("SIGHUP", () => process.exit(129));
  process.once("SIGINT", () => process.exit(130));
}
