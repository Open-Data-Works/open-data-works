// The rules that find minutes inside a packet (scripts/lib/minutes-text.mjs), on synthetic text.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "vitest";

interface Rules {
  datePattern: (iso: string) => RegExp;
  scannedPages: (pages: string[]) => number;
  findMinutesPage: (
    pages: string[],
    iso: string,
    packetIso: string,
    board?: string,
  ) => { page: number } | null;
}
const { datePattern, findMinutesPage, scannedPages } = (await import(
  pathToFileURL(resolve(__dirname, "../../../scripts/lib/minutes-text.mjs")).href
)) as Rules;

const MINUTES =
  "TOWN OF EXAMPLE\nMINUTES OF THE REGULAR MEETING\nMay 7, 2026\nThe Chair called the meeting to order at 7:00 p.m. Members present: all. It was moved and seconded to approve the agenda.";
const AGENDA =
  "TOWN OF EXAMPLE\nREGULAR MEETING AGENDA\nMay 21, 2026\n1. Call to order\n2. Roll call\n3. Approve the minutes of May 7, 2026\n4. Motion to adjourn";

test("finds the page, past the packet's own agenda", () => {
  assert.equal(findMinutesPage([AGENDA, "memo", MINUTES], "2026-05-07", "2026-05-21")?.page, 3);
});
test("an agenda line about the minutes is not the minutes", () => {
  assert.equal(findMinutesPage([AGENDA], "2026-05-07", "2026-05-21"), null);
  const noDate = "AGENDA\nApproval of minutes: May 7, 2026\nMotion to adjourn. Members present:";
  assert.equal(findMinutesPage([noDate], "2026-05-07", "2026-05-21"), null);
});
test("another date's minutes are not this date's", () => {
  assert.equal(findMinutesPage([MINUTES], "2026-05-17", "2026-05-21"), null);
  assert.equal(
    findMinutesPage([MINUTES.replace("2026", "2025")], "2026-05-07", "2026-05-21"),
    null,
  );
});
test("dates are read in the usual forms", () => {
  for (const s of [
    "May 7, 2026",
    "MAY 7th 2026",
    "7th day of May, 2026",
    "05/07/2026",
    "5-7-26",
    "May 07",
  ])
    assert.match(s, datePattern("2026-05-07"), s);
  for (const s of ["May 17, 2026", "May 70", "15/07/2026", "May 7, 2025", "May 7th, 2025"])
    assert.doesNotMatch(s, datePattern("2026-05-07"), s);
  assert.match("Sept. 9, 2026", datePattern("2026-09-09"));
});
test("an ordinance's record of its vote is not the minutes", () => {
  const vote =
    "June 2, 2026\nBE IT ORDERED that the Code be amended.\nJune 2, 2026 Motion to approve by Councilor A, Second by Councilor B, Passed Unanimous";
  assert.equal(findMinutesPage([vote], "2026-06-02", "2026-06-16"), null);
});
test("minutes that approve this date's minutes belong to the other meeting", () => {
  const later =
    "MINUTES County Board 9:00 AM AUGUST 4, 2026. The Board met in regular session. Members present: 4. Chair called meeting to order. Approve Minutes from County Board Meeting (7-21-2026) A motion was made and seconded. Aye: 4";
  assert.equal(findMinutesPage([later], "2026-07-21", "2026-08-18"), null);
  assert.equal(findMinutesPage([later], "2026-08-04", "2026-08-18")?.page, 1);
});
test("a page under another meeting's running head is that meeting's", () => {
  const page =
    "Council Committee Minutes May 12, 2026 May 17, 2026: Market Days. May 18, 2026: Night at the Legion. May 19, 2026: Public meeting. A motion was made to adjourn and seconded. The meeting was called to order.";
  assert.equal(findMinutesPage([page], "2026-05-19", "2026-06-02", "City Council"), null);
  assert.equal(findMinutesPage([page], "2026-05-12", "2026-06-02", "Council Committee")?.page, 1);
});
test("another body's minutes and a ruling are not the board's minutes", () => {
  const body = " Members present: 5. The meeting was called to order. Motion by A, seconded by B.";
  const lib = "County Public Library Board of Directors Minutes March 24, 2026." + body;
  assert.equal(findMinutesPage([lib], "2026-03-24", "2026-04-07", "Board of Commissioners"), null);
  assert.equal(findMinutesPage([lib], "2026-03-24", "2026-04-07", "Library Board")?.page, 1);
  const after = "MINUTES May 7, 2026 Planning Commission." + body;
  assert.equal(findMinutesPage([after], "2026-05-07", "2026-05-21", "City Council"), null);
  const ruling = "FINDINGS OF FACT, DECISION OF THE BOARD. June 9, 2026." + body;
  assert.equal(findMinutesPage([ruling], "2026-06-09", "2026-06-23", "Town Council"), null);
});
test("counts pages with no text", () => {
  assert.equal(scannedPages(["", " \n ", MINUTES]), 2);
});
