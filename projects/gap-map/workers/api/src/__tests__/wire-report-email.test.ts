import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// .github/scripts/wire-report-email.mjs fills the report destination at deploy time, or removes
// the send_email binding; it runs against the real committed wrangler.toml.
const root = new URL("../../../../../../", import.meta.url).pathname;
const script = join(root, ".github/scripts/wire-report-email.mjs");
const committed = readFileSync(join(root, "projects/gap-map/workers/api/wrangler.toml"), "utf8");

function wire(address: string | undefined) {
  const file = join(mkdtempSync(join(tmpdir(), "wire-")), "wrangler.toml");
  writeFileSync(file, committed);
  const env = { ...process.env };
  delete env.ANALYTICS_EMAIL_TO;
  if (address !== undefined) env.ANALYTICS_EMAIL_TO = address;
  try {
    execFileSync("node", [script, file], { env, stdio: "pipe" });
  } catch (e) {
    return { out: null, err: String((e as { stderr?: Buffer }).stderr) };
  }
  return { out: readFileSync(file, "utf8"), err: null };
}

describe("wire-report-email.mjs", () => {
  it("keeps only a placeholder in git: no e-mail address in wrangler.toml", () => {
    expect(committed).toContain("ANALYTICS_EMAIL_TO_PLACEHOLDER");
    expect(committed).toContain("[[send_email]]");
    // The only addresses in the file are the project's own senders (REPORT_FROM, and the Explore
    // export sender), never a destination.
    const addresses = committed.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
    expect([...new Set(addresses)].sort()).toEqual([
      "exports@mail.opendataworks.org",
      "reports@opendataworks.org",
    ]);
  });

  it("removes only the report binding when there is no destination; the Explore EMAIL binding stays", () => {
    for (const address of ["", "principal@example.org"]) {
      const { out } = wire(address);
      expect(out).toContain('name = "EMAIL"');
      expect(out).toContain('allowed_sender_addresses = ["exports@mail.opendataworks.org"]');
    }
    const { out } = wire("");
    expect(out).not.toContain("REPORT_EMAIL");
    expect(out?.match(/\[\[send_email\]\]/g)).toHaveLength(1);
  });

  it("fills the binding and REPORT_TO with the address", () => {
    const { out } = wire("principal@example.org");
    expect(out).not.toContain("PLACEHOLDER");
    expect(out).toContain('destination_address = "principal@example.org"');
    expect(out).toContain('REPORT_TO = "principal@example.org"');
    expect(out).toContain("[[send_email]]");
  });

  it("degrades safely with no address: binding removed, REPORT_TO empty, the rest intact", () => {
    for (const none of [undefined, "", "  "]) {
      const { out } = wire(none);
      expect(out).not.toContain("PLACEHOLDER");
      expect(out).not.toContain("REPORT_EMAIL");
      expect(out).toContain('REPORT_TO = ""');
      expect(out).toContain("[observability]");
      expect(out).toContain('name = "EVENTS_LIMITER"');
    }
  });

  it("refuses something that is not a plain address", () => {
    for (const bad of ['a"b@x.org', "x@y", "two@x.org,three@x.org", "a b@x.org"]) {
      const { out, err } = wire(bad);
      expect(out, bad).toBeNull();
      expect(err).toContain("not a plain e-mail address");
    }
  });
});
