/**
 * Page 1's text layer of a PDF, for the meetings document-text check (meetings-doc-text.ts). A
 * separate entry point (`@gap-map/core/pdf-text`), never re-exported from index.ts: pdf.js is
 * large, and the api worker, which imports index.ts, must not carry it. Only the container script
 * (scripts/meetings-doc-text.mjs) reads PDFs.
 * @module
 */
import { getDocumentProxy } from "unpdf";

export interface PdfPageOne {
  /** Pages in the document. */
  pages: number;
  /** Page 1's text items in reading order, one space between items, a newline at line ends. */
  text: string;
}

/**
 * Reads page 1's text. A scan has no text layer: `text` is then empty, never guessed (no OCR).
 * Throws when the bytes are not a readable PDF (damaged, or locked with a password).
 */
export async function pdfPageOneText(bytes: Uint8Array): Promise<PdfPageOne> {
  // pdf.js takes ownership of the buffer it is given: hand it a copy.
  // verbosity 0: pdf.js prints errors only, not its warnings about damaged cross-reference tables.
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  try {
    const page = await pdf.getPage(1);
    const content = await page.getTextContent();
    let text = "";
    for (const item of content.items) {
      if (!("str" in item)) continue;
      text += item.str + (item.hasEOL ? "\n" : " ");
    }
    return { pages: pdf.numPages, text: text.replace(/[ \t]+/g, " ").trim() };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
