import { describe, expect, it } from "vitest";
import { publicPageBody, publicPageTitle } from "../page-meeting-names.js";

describe("publicPageBody", () => {
  // Real headings from the 2026-12-23 check.
  it.each([
    ["Archived Village Council", "Village Council"],
    ["Approved City Council", "City Council"],
    ["Links to Board", "Board"],
    ["View the 2026 County Board", "County Board"],
    ["August 2026 - Port Matilda Borough Council", "Port Matilda Borough Council"],
    ["April 2026 – Beer Board", "Beer Board"],
    ["Archived City Council Agendas & Minutes & Planning Commission", null],
    ["Board of Trustees", "Board of Trustees"],
    ["Archived", null],
    ["", null],
    [null, null],
  ])("%s -> %s", (body, shown) => {
    expect(publicPageBody(body, "October 5, 2026")).toBe(shown);
  });

  it("shows none when the link text names another board", () => {
    expect(publicPageBody("City Council", "Agenda Water and Sewer Committee Meeting")).toBeNull();
    expect(
      publicPageBody(
        "Zoning and Planning Board",
        "Zoning Board of Appeals_Meeting Minutes_12/9/25",
      ),
    ).toBeNull();
  });

  it("keeps the board when the link text names it, or none", () => {
    expect(publicPageBody("Council", "City Council Agenda – April 1st, 2025")).toBe("Council");
    expect(publicPageBody("Trustees", "09-04-2025-town_board_meeting_agenda")).toBe("Trustees");
    expect(publicPageBody("County Salary Board", "SALARY BOARD AGENDA - 4/16/2025")).toBe(
      "County Salary Board",
    );
    expect(publicPageBody("Town Board", null)).toBe("Town Board");
  });
});

it("publicPageTitle keeps the text as published, on one line", () => {
  expect(publicPageTitle(" ↓  Agenda\n(PDF, 18KB) ")).toBe("↓ Agenda (PDF, 18KB)");
  expect(publicPageTitle(" ")).toBeNull();
  expect(publicPageTitle(null)).toBeNull();
});
