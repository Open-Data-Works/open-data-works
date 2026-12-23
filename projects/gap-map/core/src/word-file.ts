/** Which Word format a file's own bytes say it is (never its name or content type). @module */

export type WordFileKind = "docx" | "doc";

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const ZIP = ascii("PK\u0003\u0004");
const COMPOUND = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
const DOCX_PART = ascii("word/document.xml");
/** The stream every Word 97-2003 file has, as the directory spells it (UTF-16). */
const DOC_STREAM = ascii([..."WordDocument"].join("\0"));

const startsWith = (b: Uint8Array, s: Uint8Array) => s.every((x, i) => b[i] === x);
function contains(b: Uint8Array, s: Uint8Array): boolean {
  for (let at = b.indexOf(s[0]!); at >= 0; at = b.indexOf(s[0]!, at + 1)) {
    if (s.every((x, i) => b[at + i] === x)) return true;
  }
  return false;
}

/** Null for anything else, a spreadsheet or slides in the same containers included. */
export function wordFileKind(bytes: Uint8Array): WordFileKind | null {
  if (startsWith(bytes, ZIP)) return contains(bytes, DOCX_PART) ? "docx" : null;
  if (startsWith(bytes, COMPOUND)) return contains(bytes, DOC_STREAM) ? "doc" : null;
  return null;
}
