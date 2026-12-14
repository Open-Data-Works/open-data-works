#!/usr/bin/env node
// Wires the api worker's daily analytics report e-mail in wrangler.toml without a real address in
// git. The committed file carries a placeholder in the restricted [[send_email]] binding's
// destination_address and in the REPORT_TO var. With ANALYTICS_EMAIL_TO set (a GitHub secret
// holding the principal's already-verified Email Routing destination) both are filled in. Without
// it the binding is removed and REPORT_TO emptied, so the worker still deploys, and the report is
// recorded as `not_configured` in flow_runs (see core/src/site-events.ts runDailyReport).
// Usage: ANALYTICS_EMAIL_TO=<address or empty> node .github/scripts/wire-report-email.mjs <wrangler.toml>
import { readFileSync, writeFileSync } from "node:fs";

export const PLACEHOLDER = "ANALYTICS_EMAIL_TO_PLACEHOLDER";
const ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** The wrangler.toml text wired for `address` (empty or undefined: degraded, binding removed). */
export function wire(toml, address) {
  if (!toml.includes(PLACEHOLDER)) throw new Error(`no ${PLACEHOLDER} in the file`);
  const to = (address ?? "").trim();
  if (to === "") {
    return (
      toml
        // Only the report binding: the api has another send_email binding (EMAIL, Explore exports).
        .replace(/\[\[send_email\]\]\nname = "REPORT_EMAIL"[^\[]*?(?=\n\[|\n#|$)/s, "")
        .split(PLACEHOLDER)
        .join("")
    );
  }
  if (!ADDRESS.test(to)) throw new Error("ANALYTICS_EMAIL_TO is not a plain e-mail address");
  return toml.split(PLACEHOLDER).join(to);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: wire-report-email.mjs <wrangler.toml>");
    process.exit(1);
  }
  const to = process.env.ANALYTICS_EMAIL_TO ?? "";
  writeFileSync(file, wire(readFileSync(file, "utf8"), to));
  console.log(
    to.trim() === ""
      ? "ANALYTICS_EMAIL_TO is not set: report e-mail binding removed (report will be not_configured)."
      : "Report e-mail destination wired.",
  );
}
