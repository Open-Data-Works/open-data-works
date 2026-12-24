import { describe, expect, it } from "vitest";
import type { ParsedAgenda, ParsedAgendaItem } from "../agenda-items.js";
import {
  REPLAY_FIELDS,
  diffParsedAgendas,
  sectionChangesOf,
  tallyReplay,
} from "../agenda-replay.js";

const item = (id: string, over: Partial<ParsedAgendaItem> = {}): ParsedAgendaItem => ({
  vendorItemId: id,
  itemNumber: "1.",
  sequence: 1,
  section: null,
  title: "x",
  matterId: null,
  matterFile: null,
  matterType: null,
  matterStatus: null,
  action: null,
  outcome: null,
  outcomeRaw: null,
  votes: [],
  attachments: [],
  ...over,
});
const agenda = (items: ParsedAgendaItem[]): ParsedAgenda => ({
  items,
  dropped: 0,
  recognized: true,
});

describe("sectionChangesOf", () => {
  it("names lost, moved and gained sections, and no dropped, added or unchanged row", () => {
    const before = [
      item("1", { section: "A" }),
      item("2", { section: "A" }),
      item("3"),
      item("4", { section: "A" }),
      item("5", { section: "A" }),
    ];
    const after = [
      item("1"),
      item("2", { section: "B" }),
      item("3", { section: "C" }),
      item("4", { section: "A" }),
      item("6", { section: "A" }),
    ];
    expect(sectionChangesOf(agenda(before), agenda(after))).toEqual([
      { vendorItemId: "1", kind: "lost", before: "A", after: null },
      { vendorItemId: "2", kind: "moved", before: "A", after: "B" },
      { vendorItemId: "3", kind: "gained", before: null, after: "C" },
    ]);
  });
});

describe("diffParsedAgendas", () => {
  it("names dropped, added and changed rows by field", () => {
    const d = diffParsedAgendas(
      agenda([
        item("1"),
        item("2"),
        item("3", { attachments: [{ vendorAttachmentId: "9", label: null, url: null }] }),
      ]),
      agenda([item("1"), item("3", { section: "CONSENT", itemNumber: "A.1" }), item("4")]),
    );
    expect(d.dropped).toEqual(["2"]);
    expect(d.added).toEqual(["4"]);
    expect([...d.changed]).toEqual([["3", ["itemNumber", "section", "attachments"]]]);
  });

  it("tells a null from an empty or 'null' text", () => {
    const d = diffParsedAgendas(
      agenda([item("1", { section: null }), item("2", { section: "" })]),
      agenda([item("1", { section: "null" }), item("2", { section: null })]),
    );
    expect(d.changed.size).toBe(2);
  });

  it("finds nothing between two equal readings", () => {
    const a = agenda([item("1", { section: "S" })]);
    const d = diffParsedAgendas(a, a);
    expect([d.dropped, d.added, d.changed.size]).toEqual([[], [], 0]);
  });
});

describe("tallyReplay", () => {
  it("adds up meetings, rows, fields and groups, and counts unreadable answers apart", () => {
    const one = diffParsedAgendas(
      agenda([item("1"), item("2")]),
      agenda([item("1", { section: "S" })]),
    );
    const two = diffParsedAgendas(
      agenda([item("1")]),
      agenda([item("1", { section: "T", itemNumber: "2." })]),
    );
    const none = diffParsedAgendas(agenda([item("1")]), agenda([item("1")]));
    const t = tallyReplay([
      { group: "a", diff: one },
      { group: "b", diff: two },
      { group: "a", diff: none },
      { group: "c", diff: "unreadable" },
      { group: "d", diff: "new_failed" },
    ]);
    expect(t).toMatchObject({
      answers: 5,
      unreadable: 1,
      newFailed: 1,
      meetingsChanged: 2,
      rowsDropped: 1,
      rowsAdded: 0,
      rowsChanged: 2,
    });
    expect(t.byField.section).toBe(2);
    expect(t.byField.itemNumber).toBe(1);
    expect(Object.keys(t.byField)).toEqual([...REPLAY_FIELDS]);
    expect(REPLAY_FIELDS).toContain("sequence");
    expect(t.byGroup.map((g) => g.group)).toEqual(["a", "b"]);
  });
});
