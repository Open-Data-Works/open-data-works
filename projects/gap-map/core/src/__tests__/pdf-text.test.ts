import { describe, expect, it } from "vitest";
import { pdfPageOneText } from "../pdf-text.js";

/** A minimal PDF with one page per entry, each showing its lines of text (none: a "scan"). */
function makePdf(pages: string[][]): Uint8Array {
  const objects: string[] = [];
  const pageIds: number[] = [];
  // 1: catalog, 2: pages, 3: font; pages and their contents follow.
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  let next = 4;
  for (const lines of pages) {
    const pageId = next++;
    const contentId = next++;
    pageIds.push(pageId);
    const ops = lines
      .map((l, i) => `BT /F1 12 Tf 72 ${720 - i * 16} Td (${l.replace(/[()\\]/g, "\\$&")}) Tj ET`)
      .join("\n");
    objects[contentId] = `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R ` +
      `/Resources << /Font << /F1 3 0 R >> >> >>`;
  }
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) {
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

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
