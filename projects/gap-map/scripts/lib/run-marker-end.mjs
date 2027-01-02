// Gives a run marker back (lib/run-marker.mjs starts this when its script exits):
//   GAPMAP_RUN_MARKER=<run id> node run-marker-end.mjs <script> [--api URL] [--secret-file FILE]
import { adminClient } from "./admin.mjs";

const [script, ...args] = process.argv.slice(2);
try {
  await adminClient(args, { timeoutMs: 10_000, waitExport: false })(
    "POST",
    "/admin/run-marker/end",
    {
      runId: process.env.GAPMAP_RUN_MARKER,
      script,
    },
  );
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
}
