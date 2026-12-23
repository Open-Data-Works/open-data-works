/**
 * The first page's text of a Word file (.docx and the older .doc), for the meetings document-text
 * check (meetings-doc-text.ts). A separate entry point (`@gap-map/core/word-text`), like pdf-text:
 * only the container script (scripts/meetings-doc-text.mjs) opens documents, so the api worker,
 * which imports index.ts, carries neither.
 *
 * Word files store no pages. The text ends at the first page break Word recorded in a .docx, else
 * at WORD_PAGE_CHARS, about a page. No file is ever run or rendered: only its text is read.
 * @module
 */
import { strFromU8, unzipSync } from "fflate";
import { wordFileKind } from "./word-file.js";

/** Characters read where the file records no page break. */
export const WORD_PAGE_CHARS = 3_000;
/** A page break before this many characters is a cover or an empty page: read on. */
const MIN_PAGE_CHARS = 200;
/** Largest unpacked part read (bytes): a small file must not unpack into gigabytes. */
const MAX_PART_BYTES = 30 * 1024 * 1024;

/**
 * Reads the first page's text. "" when the file has none (a scan pasted into Word). Throws when the
 * bytes are not a readable Word file (damaged, locked with a password, Word 95 or older).
 */
export function wordPageOneText(bytes: Uint8Array): string {
  const kind = wordFileKind(bytes);
  if (kind === null) throw new Error("not a Word file");
  const text = kind === "docx" ? docxText(bytes) : docText(bytes);
  return text
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .trim();
}

// ── .docx: a zip of XML parts ───────────────────────────────────────────────────────────────

const DOCUMENT_PART = "word/document.xml";
const RELS_PART = "word/_rels/document.xml.rels";
const HEADER_PART_RE = /^word\/header\d*\.xml$/;

function docxText(bytes: Uint8Array): string {
  const parts = unzipSync(bytes, {
    filter: (f) =>
      f.originalSize <= MAX_PART_BYTES &&
      (f.name === DOCUMENT_PART || f.name === RELS_PART || HEADER_PART_RE.test(f.name)),
  });
  const main = parts[DOCUMENT_PART];
  if (!main) throw new Error(`no readable ${DOCUMENT_PART}`);
  const xml = strFromU8(main);
  const header = pageOneHeader(xml, parts[RELS_PART]);
  const headerPart = header ? parts[header] : undefined;
  return `${headerPart ? xmlText(strFromU8(headerPart)) : ""}\n${xmlText(xml)}`;
}

/** The header printed on page 1 (a letterhead often names the government): its part name. */
function pageOneHeader(xml: string, rels: Uint8Array | undefined): string | null {
  const at = xml.indexOf("<w:sectPr");
  if (at < 0 || !rels) return null;
  const end = xml.indexOf("</w:sectPr>", at);
  const section = xml.slice(at, end < 0 ? at + 5_000 : end);
  const type = section.includes("<w:titlePg") ? "first" : "default";
  const attr = (tag: string, name: string) => tag.split(`${name}="`)[1]?.split('"')[0];
  const ref = section
    .split("<w:headerReference")
    .slice(1)
    .map((t) => t.split(">")[0]!)
    .find((t) => attr(t, "w:type") === type);
  const id = ref && attr(ref, "r:id");
  if (!id) return null;
  const rel = strFromU8(rels)
    .split("<Relationship ")
    .slice(1)
    .map((t) => t.split(">")[0]!)
    .find((t) => attr(t, " Id") === id || t.startsWith(`Id="${id}"`));
  const target = rel && attr(rel, "Target");
  return target ? `word/${target.replace(/^(?:\/word\/|\.\/)/, "")}` : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeXml = (s: string) =>
  s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[(name as string).toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex as string, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
  });

/** One pass over the tags (no regex over the whole part: it is someone else's file). */
function xmlText(xml: string): string {
  let out = "";
  let inText = false;
  let fallback = 0; // mc:Fallback repeats a text box's text for older Word
  for (let at = xml.indexOf("<"); at >= 0 && out.length < WORD_PAGE_CHARS; ) {
    const close = xml.indexOf(">", at);
    if (close < 0) break;
    const tag = xml.slice(at + 1, close);
    const name = tag.split(/[\s/]/, 1)[0] || `/${tag.slice(1).trim()}`;
    const next = xml.indexOf("<", close);
    if (name === "mc:Fallback" && !tag.endsWith("/")) fallback++;
    else if (name === "/mc:Fallback") fallback--;
    else if (fallback > 0) {
      // skipped
    } else if (name === "w:t") inText = !tag.endsWith("/");
    else if (name === "/w:t") inText = false;
    else if (name === "w:tab" || name === "/w:tc") out += " ";
    else if (name === "/w:p" || name === "w:cr") out += "\n";
    else if (name === "w:noBreakHyphen") out += "-";
    else if (name === "w:br" || name === "w:lastRenderedPageBreak") {
      const page = name !== "w:br" || tag.includes('w:type="page"');
      if (page && out.trim().length >= MIN_PAGE_CHARS) break;
      out += "\n";
    }
    if (inText && fallback === 0)
      out += decodeXml(xml.slice(close + 1, next < 0 ? undefined : next));
    at = next;
  }
  return out;
}

// ── .doc: Word 97-2003, a compound file ([MS-CFB]) holding a piece table ([MS-DOC]) ─────────

const FREE_FROM = 0xfffffffa; // sector numbers from here on are markers, not sectors
/** FIB: Word 97 and later. Older files keep their text elsewhere. */
const MIN_NFIB = 0xc1;

function docText(bytes: Uint8Array): string {
  const streams = compoundStreams(bytes);
  const word = streams("WordDocument");
  if (!word) throw new Error("no WordDocument stream");
  const fib = new DataView(word.buffer, word.byteOffset, word.byteLength);
  if (fib.getUint16(2, true) < MIN_NFIB) throw new Error("Word 95 or older");
  const flags = fib.getUint16(0x0a, true);
  if (flags & 0x0100) throw new Error("locked with a password");
  const table = streams(flags & 0x0200 ? "1Table" : "0Table");
  if (!table) throw new Error("no table stream");
  const mainChars = fib.getUint32(0x4c, true);
  const clx = fib.getUint32(0x1a2, true);
  const t = new DataView(table.buffer, table.byteOffset, table.byteLength);
  let at = clx;
  while (t.getUint8(at) === 1) at += 3 + t.getUint16(at + 1, true); // formatting runs, skipped
  if (t.getUint8(at) !== 2) throw new Error("no piece table");
  const pieces = Math.floor((t.getUint32(at + 1, true) - 4) / 12);
  const cps = at + 5;
  const cp1252 = new TextDecoder("windows-1252");
  const utf16 = new TextDecoder("utf-16le");
  const wanted = Math.min(mainChars, WORD_PAGE_CHARS * 4); // field codes are dropped below
  let raw = "";
  for (let i = 0; i < pieces && raw.length < wanted; i++) {
    const from = t.getUint32(cps + i * 4, true);
    const chars = Math.min(t.getUint32(cps + i * 4 + 4, true) - from, wanted - raw.length);
    const fc = t.getUint32(cps + (pieces + 1) * 4 + i * 8 + 2, true);
    const small = (fc & 0x40000000) !== 0;
    const start = small ? (fc & 0x3fffffff) / 2 : fc & 0x3fffffff;
    const part = word.subarray(start, start + chars * (small ? 1 : 2));
    if (chars <= 0 || part.byteLength === 0) throw new Error("damaged piece table");
    raw += (small ? cp1252 : utf16).decode(part);
  }
  return controlText(raw);
}

/** Word's control characters as text: field instructions dropped, cells and breaks as space. */
function controlText(raw: string): string {
  let out = "";
  const fields: boolean[] = []; // per open field: still in its instruction?
  for (const ch of raw) {
    if (out.length >= WORD_PAGE_CHARS) break;
    const code = ch.charCodeAt(0);
    if (code === 0x13) fields.push(true);
    else if (code === 0x14 && fields.length > 0) fields[fields.length - 1] = false;
    else if (code === 0x15) fields.pop();
    else if (fields.includes(true)) continue;
    else if (code === 0x0c) {
      if (out.trim().length >= MIN_PAGE_CHARS) break;
      out += "\n";
    } else if (code === 0x0d || code === 0x0b) out += "\n";
    else if (code === 0x07 || code === 0x09) out += " ";
    else if (code === 0x1e) out += "-";
    else if (code >= 0x20) out += ch;
  }
  return out;
}

/** Reads a stream of a compound file by name. */
function compoundStreams(bytes: Uint8Array): (name: string) => Uint8Array | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (at: number) => v.getUint32(at, true);
  const size = 1 << v.getUint16(0x1e, true);
  const miniSize = 1 << v.getUint16(0x20, true);
  if ((size !== 512 && size !== 4096) || miniSize !== 64) throw new Error("damaged compound file");
  const maxSectors = Math.ceil(bytes.byteLength / size);
  const offset = (sector: number) => (sector + 1) * size;

  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) fatSectors.push(u32(0x4c + i * 4));
  for (let s = u32(0x44), n = 0; s < FREE_FROM && n < maxSectors; n++) {
    for (let i = 0; i < size / 4 - 1; i++) fatSectors.push(u32(offset(s) + i * 4));
    s = u32(offset(s) + size - 4);
  }
  const perSector = size / 4;
  const next = (sector: number): number => {
    const fat = fatSectors[Math.floor(sector / perSector)];
    if (fat === undefined || fat >= FREE_FROM) throw new Error("damaged compound file");
    return u32(offset(fat) + (sector % perSector) * 4);
  };
  const chain = (first: number, length = Infinity): Uint8Array => {
    const parts: Uint8Array[] = [];
    let got = 0;
    for (let s = first, n = 0; s < FREE_FROM && got < length && n < maxSectors; n++, s = next(s)) {
      parts.push(bytes.subarray(offset(s), offset(s) + size));
      got += size;
    }
    return joined(parts).subarray(0, Math.min(length, got));
  };

  const dir = chain(u32(0x30));
  const d = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const entries = new Map<string, { first: number; length: number }>();
  let root = { first: FREE_FROM, length: 0 };
  for (let at = 0; at + 128 <= dir.byteLength; at += 128) {
    const nameBytes = Math.min(d.getUint16(at + 0x40, true), 64);
    if (nameBytes < 2) continue;
    const name = new TextDecoder("utf-16le").decode(dir.subarray(at, at + nameBytes - 2));
    const entry = { first: d.getUint32(at + 0x74, true), length: d.getUint32(at + 0x78, true) };
    if (d.getUint8(at + 0x42) === 5) root = entry;
    else if (!entries.has(name)) entries.set(name, entry); // the first: an embedded file has its own
  }
  return (name) => {
    const e = entries.get(name);
    if (!e) return null;
    if (e.length >= u32(0x38)) return chain(e.first, e.length);
    const mini = chain(root.first, root.length);
    const miniFat = chain(u32(0x3c));
    const mf = new DataView(miniFat.buffer, miniFat.byteOffset, miniFat.byteLength);
    const parts: Uint8Array[] = [];
    for (let s = e.first, n = 0; s < FREE_FROM && n * 64 < e.length; n++) {
      parts.push(mini.subarray(s * 64, s * 64 + 64));
      s = mf.getUint32(s * 4, true);
    }
    return joined(parts).subarray(0, e.length);
  };
}

function joined(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}
