// node --test docs/research/minutes-in-packets/minutes-text.test.mjs   (synthetic text)
import assert from "node:assert/strict";
import { test } from "node:test";
import { datePattern, findMinutesPage, scannedPages } from "./minutes-text.mjs";

const MINUTES =
  "TOWN OF EXAMPLE\nMINUTES OF THE REGULAR MEETING\nMay 7, 2026\nThe Chair called the meeting to order at 7:00 p.m. Members present: all. It was moved and seconded to approve the agenda.";
const AGENDA =
  "TOWN OF EXAMPLE\nREGULAR MEETING AGENDA\nMay 21, 2026\n1. Call to order\n2. Roll call\n3. Approve the minutes of May 7, 2026\n4. Motion to adjourn";

test("finds the page, past the packet's own agenda", () => {
  assert.equal(findMinutesPage([AGENDA, "memo", MINUTES], "2026-05-07", "2026-05-21").page, 3);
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
  for (const s of ["May 17, 2026", "May 70", "15/07/2026", "May 7, 2025"])
    assert.doesNotMatch(s, datePattern("2026-05-07"), s);
  assert.match("Sept. 9, 2026", datePattern("2026-09-09"));
});
test("an ordinance's record of its vote is not the minutes", () => {
  const vote =
    "June 2, 2026\nBE IT ORDERED that the Code be amended.\nJune 2, 2026 Motion to approve by Councilor A, Second by Councilor B, Passed Unanimous";
  assert.equal(findMinutesPage([vote], "2026-06-02", "2026-06-16"), null);
});
test("counts pages with no text", () => {
  assert.equal(scannedPages(["", " \n ", MINUTES]), 2);
});
