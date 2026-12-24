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
    ["Archived: City Council", "City Council"],
    ["2025-2026 City Council", "City Council"],
    ["Jan 2026 City Council", "City Council"],
    ["Links to the City Council", "City Council"],
    ["Draft Review Board", "Draft Review Board"],
    ["View Park Council", "View Park Council"],
    ["Marchand City Council", "Marchand City Council"],
    ["Archived", null],
    ["", null],
    [null, null],
  ])("%s -> %s", (body, shown) => {
    expect(publicPageBody(body, "October 5, 2026")).toBe(shown);
  });

  it.each([
    ["City Council", "Agenda Water and Sewer Committee Meeting"],
    ["Zoning and Planning Board", "Zoning Board of Appeals_Meeting Minutes_12/9/25"],
    ["City Council", "City Council Finance Committee Agenda 3/4/26"],
    ["Board", "Board of Zoning Appeals Agenda"],
    ["Board", "Board of Health Minutes"],
    ["Council", "Council on Aging Agenda"],
    ["Board of Trustees", "Board of Trustees of the Public Library"],
    ["Planning Commission", "City Commission Agenda"],
    ["Planning Commission", "Board of Commissioners Agenda"],
    ["Library Board", "Town Board Minutes"],
    ["Planning Board", "Board of Selectmen"],
    ["City Council", "Planning & Zoning Agenda 3-4-26"],
    ["City Council", "Planning Minutes"],
    ["City Council", "P&Z Agenda"],
    ["Town Board", "ZBA minutes"],
    ["Planning Commission", "Board of Trustees Minutes"],
    ["Planning Commission", "Selectboard Minutes"],
    ["Library Board", "Select Board Minutes"],
    ["Board of Commissioners", "Board of Equalization"],
    ["Village Board", "Liquor Commission"],
    ["City Council", "BZA Minutes"],
    ["City Council", "HPC Minutes"],
    ["City Council", "Planning Comm Minutes"],
    ["Library Advisory Board", "Airport Advisory Board Minutes"],
  ])("%s is not shown when the link says %s", (body, title) => {
    expect(publicPageBody(body, title)).toBeNull();
  });

  it.each([
    ["Council", "City Council Agenda – April 1st, 2025"],
    ["Trustees", "09-04-2025-town_board_meeting_agenda"],
    ["County Salary Board", "SALARY BOARD AGENDA - 4/16/2025"],
    ["City Council", "Park City Council Agenda"],
    ["Council", "Orchard Park Council"],
    ["Council", "Safety Harbor City Council"],
    ["City Council", "Regular Meeting - Council Chambers and Board Room"],
    ["City Council", "Work Session - Sewer"],
    ["City Council", "Special Meeting - Board Appointments"],
    ["Board of Aldermen", "City Council Meeting"],
    ["Planning Commission", "Planning & Zoning Commission Agenda"],
    ["Board of Adjustment", "Zoning Board of Adjustment Agenda"],
    ["Library Board", "Board Minutes"],
    ["Tree Commission", "May 3rd, 2017"],
    ["Library Board", "Board of Trustees Minutes"],
    ["City Council", "Joint City Council and Planning Commission Minutes"],
    ["City Council", "City Council/Housing Authority Minutes"],
    ["Town Board", "Joint Town Board/Planning Board Minutes"],
    ["City Council", "City Council Minutes - Council District 2"],
    ["City Council", "Committee of the Whole Minutes"],
    ["Orland Park Board of Trustees", "Village Board Minutes"],
    ["Plan Commission", "Planning Commission Minutes"],
    ["Town Board", null],
  ])("%s stays when the link says %s", (body, title) => {
    expect(publicPageBody(body, title)).toBe(body);
  });
});

it("publicPageTitle keeps the text as published, on one line", () => {
  expect(publicPageTitle(" ↓  Agenda\n(PDF, 18KB) ")).toBe("↓ Agenda (PDF, 18KB)");
  expect(publicPageTitle(" ")).toBeNull();
  expect(publicPageTitle(null)).toBeNull();
});
