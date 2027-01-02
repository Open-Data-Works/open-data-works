// scripts/trackers.mjs from the public files to the committed ones, run for real on a small export
// that prints names as published. Nothing it writes for the repository may hold a private name.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
beforeAll(() => {
  tree = buildScriptTree();
}, 180_000);
const NAME = "Zelmira Zquorvath"; // pr-gate: allow (invented name)
const root = mkdtempSync(join(tmpdir(), "trackers-run-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  tree?.cleanup();
});

const dir = join(root, "work");
const home = join(root, "home");
const run = (...args: string[]) =>
  execFileSync(
    "node",
    [join(tree.scripts, "trackers.mjs"), ...args, "--dir", dir, "--home", home, "--topic", "demo"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ADMIN_SECRET: "test",
        GAPMAP_API_URL: "http://127.0.0.1:1",
        NODE_NO_WARNINGS: "1",
      },
    },
  );
const committed = () =>
  readdirSync(join(home, "demo"))
    .map((f) => readFileSync(join(home, "demo", f), "utf8"))
    .join("\n");

describe("trackers.mjs", { timeout: 30_000 }, () => {
  it("masks every item text read from the public files, before a reader or a ledger sees it", () => {
    const files = join(root, "export");
    mkdirSync(files);
    const said = `Appeal by ${NAME}`;
    writeFileSync(join(files, "manifest.json"), JSON.stringify({ build_date: "2026-12-24", files: [] })); // prettier-ignore
    writeFileSync(join(files, "odw-agenda-items.csv"), `item_id,meeting_id,government_id,agenda_check,section,title,matter_file,action\n1,2,3,not_checked,${said},"${said}, 12 Elm Street, of the ordinance",${said},Approve the appeal by ${NAME}\n`); // prettier-ignore
    writeFileSync(join(files, "odw-meetings.csv"), `meeting_id,body,title\n2,${said},${said}\n`);
    writeFileSync(join(files, "odw-governments.csv"), "government_id,name,state,population\n3,TOWN,OH,10\n"); // prettier-ignore
    const url = pathToFileURL(join(tree.scripts, "lib/trackers-export.mjs")).href;
    // In a process of its own: vitest cannot import from a folder outside the repository.
    const code = `const { readExport } = await import(${JSON.stringify(url)}); console.log(JSON.stringify((await readExport(${JSON.stringify(files)}, () => true)).items));`; // prettier-ignore
    const out = execFileSync("node", ["--input-type=module", "-e", code], { encoding: "utf8" });
    const items = JSON.parse(out) as { title: string }[];
    expect(items).toHaveLength(1);
    expect(items[0]!.title).toContain("Appeal by [name withheld]");
    expect(items[0]).toMatchObject({ label: "agenda_not_matched" });
    expect(JSON.stringify(items)).not.toMatch(/Zquorvath|Elm Street/);
  });
  it("writes no private name: not from a title, a stored motion, a reader's reason or a verdict", () => {
    const keep = `Appeal by ${NAME}, 12 Elm Street, of the ordinance on data centers that the commission adopted`;
    const drop = `Appeal by ${NAME} about data centers`;
    mkdirSync(join(dir, "stored"), { recursive: true });
    mkdirSync(home);
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ build_date: "2026-12-24", files: [] })); // prettier-ignore
    const item = (id: number, title: string) =>
      `${id},2,3,civicclerk,matched,Hearings,"${title}",,,,9\n`;
    writeFileSync(join(dir, "odw-agenda-items.csv"), `item_id,meeting_id,government_id,platform,agenda_check,section,title,matter_file,action,outcome,snapshot_id\n${item(1, keep)}${item(4, drop)}`); // prettier-ignore
    writeFileSync(join(dir, "odw-meetings.csv"), "meeting_id,body,title,meeting_date,detail_url\n2,City Council,Regular,2026-05-01,https://example.gov/1\n"); // prettier-ignore
    writeFileSync(join(dir, "odw-governments.csv"), "government_id,name,state,population\n3,CITY OF EXAMPLE,OH,10\n"); // prettier-ignore
    const body = JSON.stringify([{ agendaObjectItemName: keep, minutesItemVotes: [{ motionName: `Approve the appeal by ${NAME}`, passFail: 1, yesVotes: 5, noVotes: 0 }] }]); // prettier-ignore
    writeFileSync(join(dir, "stored/9.json"), JSON.stringify({ source_url: "https://example.gov/api", body })); // prettier-ignore
    const topic = { id: "demo", prefix: "dm", title: "Demo", definition: "Demo", categories: { rule: "Rule" }, detail_labels: {}, facets: {}, limits: [], search: [{ name: "dc", any: ["data centers?"] }] }; // prettier-ignore
    writeFileSync(join(home, "topics.json"), JSON.stringify({ topics: [topic] }));

    run("candidates");
    const packets = readFileSync(join(dir, "demo/read.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { n: number; item_ids: number[]; title: string }); // prettier-ignore
    expect(packets).toHaveLength(2);
    const answers = join(root, "answers.txt");
    writeFileSync(answers, packets.map((p) => (p.item_ids[0] === 1 ? `${p.n} rule` : `${p.n} - Appeal by ${NAME}`)).join("\n")); // prettier-ignore
    run("judge", "--answers", answers);
    run("build");
    const rows = (JSON.parse(readFileSync(join(home, "demo/rows.json"), "utf8")) as { rows: Record<string, unknown>[] }).rows; // prettier-ignore
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "shown", outcome: "passed" });
    expect(rows[0]!["quote"]).toContain("Appeal by [name withheld]");
    expect(rows[0]!["outcome_text"]).toContain("[name withheld]");
    expect(committed()).not.toMatch(/Zquorvath|Elm Street/);

    run("sample", "--seed", "7", "--n", "1");
    const verdicts = join(root, "verdicts.txt");
    writeFileSync(verdicts, `${String(rows[0]!["id"])} wrong private_name ${NAME} is named`);
    try {
      run("tally", "--seed", "7", "--verdicts", verdicts, "--on", "2026-12-24");
    } catch {
      // A failed check may end the run with an error; what it wrote is what counts.
    }
    expect(committed()).toContain("private_name");
    expect(committed()).not.toContain("Zquorvath");

    // Items the public files still leave out come from a file of their own, and pass the same mask.
    const extra = join(root, "extra.json");
    const more = { item_id: "8", meeting_id: "2", government_id: "3", platform: "civicclerk", section: `Appeal by ${NAME}`, title: `Second appeal by ${NAME} about data centers`, matter_file: "", action: `Deny the appeal by ${NAME}`, outcome: "failed", snapshot_id: "9", topic_id: "demo", label: "agenda_not_matched", meeting: { meeting_id: "2", body: "City Council", title: "Regular", meeting_date: "2026-06-01", detail_url: "https://example.gov/2" }, government: { government_id: "3", name: "CITY OF EXAMPLE", state: "OH", population: "10" } }; // prettier-ignore
    writeFileSync(extra, JSON.stringify({ items: [more] }));
    run("candidates", "--extra", extra);
    expect(readFileSync(join(dir, "demo/read.jsonl"), "utf8")).toContain("Second appeal by");
    expect(readFileSync(join(dir, "demo/read.jsonl"), "utf8")).not.toContain("Zquorvath");
    expect(committed()).not.toContain("Zquorvath");
  }, 60_000);
});
