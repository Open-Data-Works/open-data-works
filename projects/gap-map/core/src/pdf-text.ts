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

/** A page's text items in reading order: one space between items, a newline at line ends. */
async function pageText(pdf: Awaited<ReturnType<typeof getDocumentProxy>>, n: number) {
  const content = await (await pdf.getPage(n)).getTextContent();
  let text = "";
  for (const item of content.items) {
    if (!("str" in item)) continue;
    text += item.str + (item.hasEOL ? "\n" : " ");
  }
  return text.replace(/[ \t]+/g, " ").trim();
}

/**
 * Reads page 1's text. A scan has no text layer: `text` is then empty, never guessed (no OCR).
 * Throws when the bytes are not a readable PDF (damaged, or locked with a password).
 */
export async function pdfPageOneText(bytes: Uint8Array): Promise<PdfPageOne> {
  const { pages, texts } = await pdfPagesText(bytes, [1]);
  if (texts[0]!.error) throw texts[0]!.error;
  return { pages, text: texts[0]!.text };
}

/**
 * The text of the pages asked for that the document has. Throws when the document cannot be opened;
 * a page that alone cannot be read has no text and its error, so it does not cost the others.
 */
export async function pdfPagesText(
  bytes: Uint8Array,
  wanted: readonly number[],
): Promise<{ pages: number; texts: { page: number; text: string; error?: Error }[] }> {
  // pdf.js takes ownership of the buffer it is given: hand it a copy.
  // verbosity 0: pdf.js prints errors only, not its warnings about damaged cross-reference tables.
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  try {
    const texts: { page: number; text: string; error?: Error }[] = [];
    for (const page of wanted) {
      if (page < 1 || page > pdf.numPages) continue;
      try {
        texts.push({ page, text: await pageText(pdf, page) });
      } catch (err) {
        texts.push({ page, text: "", error: err instanceof Error ? err : new Error(String(err)) });
      }
    }
    return { pages: pdf.numPages, texts };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
