// The PR gate's exception for the generated topic file (scripts/pr-gate-topics.mjs), on the real
// name screen: an official beside their own public office passes, anyone else still stops the push.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { contactDetail } from "../topics.js";
import { officeHolders, screenTitle } from "../name-screen.js";

const SCRIPTS = resolve(__dirname, "../../../../../scripts");
const OFFICIAL = "Jane Quorvath, Planning & Zoning Director"; // pr-gate: allow (invented name)

/** The findings for one row of the topic file that holds `quote`. */
let findings: (quote: string, more?: { file?: string; identical?: boolean }) => string[];
beforeAll(async () => {
  const load = (f: string) => import(pathToFileURL(resolve(SCRIPTS, f)).href);
  const { topicWaiver, TOPICS_FILE } = (await load("pr-gate-topics.mjs")) as {
    TOPICS_FILE: string;
    topicWaiver: (o: object) => (o: object) => boolean;
  };
  const { scanAdded } = (await load("pr-gate.mjs")) as {
    scanAdded: (added: object[], screen: object, topics: object) => { rule: string }[];
  };
  findings = (quote, { file = TOPICS_FILE, identical = true } = {}) => {
    const row = JSON.stringify({ id: "x-1", quote });
    const waives = topicWaiver({
      content: `{"id":"data-centers","data_sha256":"0"\n${row}`,
      identical,
      reviewed: new Set(),
      contact: contactDetail,
      rescreen: (s: string) => screenTitle(s, officeHolders(s)).masked,
    });
    const topics = { waives, contact: contactDetail };
    return scanAdded([{ file, line: 2, text: row }], (s: string) => screenTitle(s), topics).map(
      (f) => f.rule,
    );
  };
});

describe("the topic file's names at the PR gate", () => {
  it("passes an official beside their own public office", () => {
    expect(screenTitle(`Moratorium (${OFFICIAL})`).flagged).toBe(true); // the plain screen stops it
    expect(findings(`Moratorium (${OFFICIAL})`)).toEqual([]);
    expect(
      findings("Agreement With Jane Quorvath in Official Capacity as Example County Sheriff"), // pr-gate: allow (invented name)
    ).toEqual([]);
  });
  it("stops everyone else", () => {
    for (const quote of [
      "Appeal by Jane Quorvath, Hollis & Sons Director", // pr-gate: allow (invented name)
      "Appeal by Jane Quorvath in her capacity as trustee of the estate", // pr-gate: allow (invented name)
      `Appeal by Mary Hollister (${OFFICIAL})`, // pr-gate: allow (invented name)
      "Planning & Zoning Director report on the appeal by Jane Quorvath", // pr-gate: allow (invented name)
    ])
      expect(findings(quote), quote).toEqual(["name"]);
  });
  it("gives an official no pass in another file, a hand-edited one, or beside a contact detail", () => {
    expect(findings(`Moratorium (${OFFICIAL})`, { identical: false })).toEqual(["name"]);
    expect(findings(`Moratorium (${OFFICIAL})`, { file: "projects/x/src/data/y.json" })).toEqual(["name"]); // prettier-ignore
    expect(findings(`Moratorium (${OFFICIAL}), 202-555-0100`)).toContain("contact"); // pr-gate: allow (invented)
  });
});
