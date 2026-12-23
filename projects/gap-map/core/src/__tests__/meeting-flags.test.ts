import { describe, expect, it } from "vitest";
import {
  labelSaysCancelled,
  recordSaysCancelled,
  titleSaysCancelled,
  titleSaysNoMeeting,
} from "../meeting-flags.js";

const D = "2026-11-18";

// A title in a spelling only this rule reads and a document's label follow the same rules.
describe.each([
  ["titleSaysCancelled", titleSaysCancelled],
  ["labelSaysCancelled", labelSaysCancelled],
])("%s", (_name, saysCancelled) => {
  it.each([
    "Sample Board Meeting - CANCELLED",
    "Canceled",
    "Sample Board Meeting Cancelation Notice (PDF)",
    "Cancellled Sample Board Meeting",
    "Sample Board Meeting CANCELLD (PDF)",
    "Sample Subcommittee - CANCELE",
    "*OML_SAMPLE BOARD_CANCELED_November 18, 2026",
    "*OML_Sample Hearing_November 18, 2026CANCELED",
    "SAMPLE NOTICEOFCANCELLATION 11-18-26",
    "CXLD - Sample Board",
    "Sample Board Agenda for November 2026 - Cancel",
    "CANCEL - Sample Board November 18, 2026 Meeting",
    "Cancel Notice Sample Board Meeting",
    "Sample Board Notice to Cancel and Reschedule Meeting",
    "November Sample Board Meeting Cancellations (PDF)",
    "Cancelación de la reunión ordinaria (PDF)",
    "Notice of Cancellation of Regular Meeting",
    "Cancellation Notice for 11-18-2026 and 12-02-2026",
    // The body's own name holds a word for a thing that can be cancelled.
    "Notice of Cancellation of Board of Tax Assessment Meeting",
    "Cancellation of Assessment Appeals Board Meeting",
    "Notice of Cancellation of Election Commission Meeting",
    "Notice of Cancellation of Board of Elections",
    "Cancellation of Elections/Voter Registration Board Meeting",
    // A reason, not the thing cancelled.
    "Cancellation of Meeting Due to Election",
    "Notice of Cancellation of Meeting - Election Day",
    // Days without a year, and other ways to write one.
    "Cancelation Notice - November 18",
    "Notice of Cancelation 11/18",
    "Cancelation Notice 18 November 2026",
    "Cancelation Notice 20261118",
  ])("cancelled: %s", (t) => expect(saysCancelled(t, D)).toBe(true));

  it.each([
    null,
    "",
    "Sample Board Regular Meeting",
    // An item about cancelling something: the meeting is held.
    "Request for Cancellation of Taxes",
    "Public hearing on cancellation of the cable franchise agreement",
    // Another date's notice.
    "Sample Board CANCELLD October 6, 2026",
    "10.18.26 Cancelation Notice",
    "Sample Board Meeting Cancelation October",
    "Letter re cancel 11.4.2026 meeting and reschedule to 11.18.2026",
    "Cancelation Notice - November 4",
    "Notice of Cancelation 11/4",
    "Notice of Cancelation - 4 November 2026",
    "Cancelation Notice 20261104",
    "Cancelation Notice 11042026",
    "Cancelation Notice 110426",
    "Cancelation Notice 11 04 2026",
    // The other party to a contract is not the body that meets.
    "Cancellation of Contract between Sample City and Water Authority",
    // Words that only look like it.
    "Schedule of Agendas & Cancellations",
    "Cancel on aging meeting agenda",
    "Sample Board Meeting - Postponed",
    "Rescheduled from November 4, 2026",
  ])("not cancelled: %s", (t) => expect(saysCancelled(t, D)).toBe(false));

  it("reads a year typo as the meeting's own date, never another day", () => {
    expect(saysCancelled("Cancellation Notice 01.01.25", "2026-01-01")).toBe(true);
    expect(saysCancelled("Cancelation Notice 01.02.25", "2026-01-01")).toBe(false);
  });

  it("reads 'may' as a month only beside a number", () => {
    expect(saysCancelled("Cancelled; items may move", D)).toBe(true);
    expect(saysCancelled("Notice of Cancelation May 2026", D)).toBe(false);
  });
});

describe("labelSaysCancelled reads notices only", () => {
  it.each([
    "Cancelled Checks Report",
    "Cancellation Policy (PDF)",
    "Contract Cancellation Letter",
    "Tax Cancellation Request",
    "Resolution Declaring Election Cancelled",
    "Cancelled Check Register - Council",
    "Resolution - Cancellation of Holiday Week Meeting",
    "Report - Cancelled Projects",
    "Public Hearing on cancelled contract",
    "Resolution approving cancellation of the interlocal",
    "Cancellation Notice - November 4",
  ])("not a notice of this meeting: %s", (t) => expect(labelSaysCancelled(t, D)).toBe(false));
  it.each([
    "Sample Committee Cancellation 11-18-26",
    "Cancellation Due to Lack of Quorum",
    "Cancellation Notice of November 18, 2026",
    "SAMPLE CITY NOTICE OF CANCELLATION OF SPECIAL CITY COUNCIL MEETING ON NOVEMBER 18, 2026",
  ])("a notice: %s", (t) => expect(labelSaysCancelled(t, D)).toBe(true));
});

describe("a title in today's spelling, against a label", () => {
  it.each([
    "Request for Cancellation of Taxes || CANCELLED",
    "Notice of Cancellation of Planning and Permit Hearing",
  ])("flags a title that also names a thing: %s", (t) =>
    expect(titleSaysCancelled(t, D)).toBe(true),
  );

  it("stays fast on hostile input", () => {
    const start = Date.now();
    labelSaysCancelled(`cancelled ${"!".repeat(100_000)}x`, D);
    titleSaysCancelled(`cancellation of ${"a ".repeat(50_000)}`, D);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it.each(["Cancelled. Next meeting January 6, 2027", "CANCELLED - POSTED 11/12/2026 @ 1:41 PM"])(
    "flags the title whatever dates it names, never the label: %s",
    (t) => {
      expect(titleSaysCancelled(t, D)).toBe(true);
      expect(labelSaysCancelled(t, D)).toBe(false);
    },
  );
});

describe("recordSaysCancelled", () => {
  it("reads a body only when the word is set off at its end or it is a notice's name", () => {
    expect(recordSaysCancelled({ date: D, body: "*Sample Committee - CANCELLED" })).toBe(true);
    expect(recordSaysCancelled({ date: D, body: "NOTICE OF MEETING CANCELLATION" })).toBe(true);
    expect(recordSaysCancelled({ date: D, body: "Agendas & Cancellations" })).toBe(false);
    expect(recordSaysCancelled({ date: D, body: "Cancelled Debt Review Board" })).toBe(false);
  });

  it("reads the labels of the meeting's documents, held to its date", () => {
    const record = (label: string | null) => ({
      date: D,
      title: "Sample Board",
      documentLabels: ["Agenda (PDF)", label],
    });
    expect(recordSaysCancelled(record("Notice of Cancellation"))).toBe(true);
    expect(recordSaysCancelled(record("Cancellation Notice 11-16-26"))).toBe(false);
    expect(recordSaysCancelled(record(null))).toBe(false);
  });
});

describe("titleSaysNoMeeting", () => {
  it.each([
    "Sample Board - NO MEETING",
    "Sample Council--No Meeting",
    "Sample Board Meeting-NO MEETING",
    "No Meeting",
    "Sample Board (No Meeting)",
    "NO SAMPLE BOARD MEETING",
    "No November Meeting",
    "NO NOVEMBER 2026 SAMPLE BOARD MEETING",
    "No November 18, 2026 Sample Commission Meeting",
    "There will be no Sample Board Regular Legislative Session Meeting",
    "There is no Sample Board meeting for November 18, 2026.",
    "Sample Council Work Study Session, NO MEETING Fall Break",
    "NO NEW APPLICATIONS/NO MEETING",
    "NOT HELD_Sample Committee Regular Meeting",
    "Sample Board Agenda Packet *NOT HELD-INCLEMENT WEATHER*",
    "Sample Board Work Session (not held due to lack of quorum)",
    "This meeting did not occur due to a lack of quorum",
    "The Sample Board will not meet on Nov. 18, 2026. The next regular meeting is December 2, 2026.",
    "The Sample Board will not meet on November 11 or November 18, 2026.",
  ])("says so: %s", (title) => {
    expect(titleSaysNoMeeting(title, D)).toBe(true);
    expect(titleSaysCancelled(title, D)).toBe(true);
  });

  it.each([
    // Another gathering is held.
    "Sample Commission Work Session - No Regular Meeting",
    "Executive Session & Work Session (NO Sample Council Meeting)",
    "Regular Session Sample Council meeting, starting with a Public Hearing. No Budget meeting",
    // The meeting lacks something else.
    "There is no agenda for this meeting, please view the minutes.",
    "No Meeting Agenda 11.18.26",
    "Sample Board No Meeting Agenda",
    "Sample Board / Public Hearing THERE IS NO VIDEO FOR THIS MEETING",
    "Sample Council Regular meeting. There is no workshop prior to the council meeting.",
    "SAMPLE BOARD MEETING - NO MINUTES NO DECISIONS AT THIS MEETING",
    "Sample Board Meeting. *Due to a lack of quorum, no meeting minutes were produced.*",
    "Sample Board Special Meeting (No Public Comments)",
    "Sample Board - no in-person meeting, join by phone",
    "Sample Board - No quorum",
    // Numbers.
    "Tax Incremental District No 6 Meeting",
    "Sample TIRZ No. 4 Board Meeting",
    "Sample District No IV Meeting",
    // Another date.
    "Sample Board Agenda for November 18, 2026 - No Sample Board meeting held in October 2026.",
    "The Sample Board will not meet on November 11. The next meeting is November 18, 2026.",
    "11/18/2026 Sample Board Special Meeting for 11/12/2026 Meeting Not Held Due to the Weather",
    "Sample Board NO MEETING SCHEDULED 12-02-2026",
    "No meeting on Nov 11; meeting moved to Nov 18",
    "No Meeting Nov 11, Meeting Nov 18",
    "No meeting on 11/11 - rescheduled to 11/18",
    "No Oct Meeting - Regular Meeting November 18",
    "Will not meet Nov 11, will meet Nov 18",
    "Meeting not held on November 4 rescheduled to November 18",
    "Sample Council Regular Meeting November 18, 2026 - No Meeting Next Wednesday",
    "Sample Council Meeting - No Meeting on Thanksgiving",
    "Sample Council Meeting - No Second Meeting in November",
    // Another body or gathering.
    "Regular Sample Council Meeting (No Sample Commission Meeting)",
    "Sample Council Regular Meeting November 18, 2026 (No Sample Commission Meeting)",
    "Sample Board Special Called Meeting - No Regular Meeting",
    "Joint Meeting - No Regular Meeting",
    "Sample Council Meeting - No Closed Session Meeting",
    "Sample Council Regular Meeting (Executive Session - Not Held)",
    "Sample Council Meeting - Sample Works Committee will not meet",
    // The place, the time, the way to meet, a document.
    "Sample Council Meeting Not Held at City Hall",
    "Sample Council will not meet until 7:30 PM",
    "Sample Council will not meet virtually",
    "Sample Council Meeting - No Recording of Meeting",
    "Sample Council No Meeting Summary",
    "Sample Council - No Webex Meeting",
    "Sample District No One Board Meeting",
    "The Sample Board will not meet at its usual time. The meeting starts at 10:00 a.m.",
    null,
  ])("does not: %s", (title) => {
    expect(titleSaysNoMeeting(title, D)).toBe(false);
  });
});
