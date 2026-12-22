import { describe, expect, it } from "vitest";
import { docSaysCancelled } from "../doc-cancelled.js";

const D = "2026-12-09";
const says = (text: string) => docSaysCancelled(text, D) !== null;

describe("docSaysCancelled", () => {
  it.each([
    "NOTICE OF CANCELLATION The Sample City Council meeting of December 9, 2026 will not be held.",
    "Sample Board Agenda December 9, 2026 MEETING CANCELLED due to lack of quorum",
    "SAMPLE BOARD Regular Meeting CANCELED Wednesday, December 9, 2026 6:00 PM 1. Call to Order",
    "Sample Board. The regular meeting scheduled for December 9, 2026 has been cancelled.",
    "CANCELLED Sample Board Agenda 12/09/2026",
    "Notice of Cancellation of Regular Meeting of the Sample Board, 12/9/2026",
    "Cancellation Notice. December 9, 2026. The next meeting will be held January 13, 2027.",
  ])("cancelled: %s", (t) => expect(says(t)).toBe(true));

  it.each([
    "",
    "Sample Board Agenda December 9, 2026 1. Call to Order",
    // Another date's notice, or one this meeting only mentions.
    "NOTICE OF CANCELLATION The meeting of December 23, 2026 will not be held.",
    "Sample Board Agenda December 9, 2026 1. Call to Order 2. Roll Call 3. Announcements: the December 23, 2026 meeting has been cancelled",
    "Sample Board December 9, 2026. This replaces the meeting cancelled for lack of quorum",
    "Sample Board December 9, 2026. If the meeting is cancelled, notice will be posted",
    "Sample Board December 9, 2026. 1. Discuss meeting cancellation policy",
    // Cancelling something else.
    "Sample Board Agenda December 9, 2026 Notice of Cancellation of Contract",
    "Sample Board Agenda December 9, 2026 Cancelled checks report",
    // Moved, not cancelled.
    "Sample Board December 9, 2026 MEETING POSTPONED",
    // Far down the page.
    `Sample Board Agenda December 9, 2026 ${"1. Item ".repeat(100)} MEETING CANCELLED`,
  ])("not cancelled: %s", (t) => expect(says(t)).toBe(false));

  const HEAD = "Sample City Council Regular Meeting Agenda December 9, 2026 6:00 PM";
  it.each([
    `${HEAD} THIS MEETING IS NOT CANCELLED`,
    `${HEAD} MEETING HAS NOT BEEN CANCELED`,
    `${HEAD} The December 23 meeting has been cancelled.`,
    "Sample Board Special Meeting December 9, 2026. The December 2, 2026 meeting was cancelled and rescheduled to December 9, 2026.",
    `${HEAD} The work session has been cancelled.`,
    `${HEAD} The executive session was cancelled.`,
    `${HEAD} CLOSED SESSION CANCELLED`,
    `${HEAD} The Planning Commission meeting has been cancelled.`,
    "SAMPLE CITY COUNCIL AGENDA December 9, 2026 6:00 PM 5:00 PM WORKSHOP - CANCELLED 6:00 PM REGULAR MEETING",
    `${HEAD} The meeting will be cancelled if a quorum is not present.`,
    `${HEAD} Meeting cancelled unless a quorum is present.`,
    `${HEAD} Notice of Contract Cancellation`,
    `${HEAD} Notice of Lease Cancellation, 12 Main St`,
    `${HEAD} Cancellation notice from insurer`,
    "SAMPLE CITY COUNCIL AGENDA December 9, 2026 1. CANCELLED WARRANTS",
    "SAMPLE CITY COUNCIL AGENDA December 9, 2026 PUBLIC HEARING CANCELLED",
    "SAMPLE CITY COUNCIL AGENDA December 9, 2026 ITEM 5 CANCELED",
    `${HEAD} January meeting cancelled.`,
    `${HEAD} The 23rd meeting is cancelled.`,
  ])("held, whatever else is cancelled: %s", (t) =>
    expect(docSaysCancelled(t, D, "Regular Meeting City Council")).toBeNull(),
  );

  it("reads a part or a body as the meeting when the row is that part or body", () => {
    const work = "City Council Work Session Canceled. The work session for December 9, 2026";
    expect(docSaysCancelled(work, D, "Council Work Session")).not.toBeNull();
    const body = "December 9, 2026. The Planning Commission meeting has been cancelled.";
    expect(docSaysCancelled(body, D, "Planning Commission")).not.toBeNull();
  });

  it("stays fast on hostile input", () => {
    const t = Date.now();
    says(`December 9, 2026 ${"meeting ".repeat(50_000)}`);
    says(`December 9, 2026 notice of ${"a ".repeat(50_000)}`);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
