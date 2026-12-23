import { describe, expect, it } from "vitest";
import { pdfPageOneText, pdfPagesText } from "../pdf-text.js";
import { makePdf } from "./make-pdf.js";

describe("pdfPageOneText", () => {
  it("reads page 1 only, in order, and counts the pages", async () => {
    const pdf = makePdf([
      ["GORDON BOROUGH COUNCIL", "MEETING AGENDA", "February 3, 2025 6:30 PM"],
      ["Page two: Adjournment"],
    ]);
    const out = await pdfPageOneText(pdf);
    expect(out.pages).toBe(2);
    expect(out.text.replace(/\s+/g, " ")).toBe(
      "GORDON BOROUGH COUNCIL MEETING AGENDA February 3, 2025 6:30 PM",
    );
    // The caller's bytes are left as they were.
    expect(pdf.byteLength).toBeGreaterThan(0);
  });

  it("a page with no text layer (a scan) gives no text", async () => {
    expect(await pdfPageOneText(makePdf([[]]))).toEqual({ pages: 1, text: "" });
  });

  it("throws on bytes that are no readable PDF", async () => {
    await expect(pdfPageOneText(new TextEncoder().encode("%PDF-1.4 broken"))).rejects.toThrow();
  });
});

describe("pdfPagesText", () => {
  it("reads the pages asked for, leaving out those the document does not have", async () => {
    const pdf = makePdf([["One"], [], ["Three"]]);
    expect(await pdfPagesText(pdf, [0, 2, 3, 4])).toEqual({
      pages: 3,
      texts: [
        { page: 2, text: "" },
        { page: 3, text: "Three" },
      ],
    });
  });
});
