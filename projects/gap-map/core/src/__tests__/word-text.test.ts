import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  meetingDocumentFilename,
  meetingDocumentKind,
  storeMeetingDocument,
} from "../meetings-doc-text.js";
import { WORD_PAGE_CHARS, wordPageOneText } from "../word-text.js";
import { migratedD1 } from "./sqlite-d1.js";

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const docx = (body: string, more: Record<string, string> = {}) =>
  zipSync({
    "word/document.xml": strToU8(`<w:document><w:body>${body}</w:body></w:document>`),
    ...Object.fromEntries(Object.entries(more).map(([k, v]) => [k, strToU8(v)])),
  });

/** A minimal Word 97 file: header, FAT, directory, then WordDocument and 0Table (4,096 bytes each). */
function doc(
  pieces: { text: string; wide?: boolean }[],
  opts: { nFib?: number; flags?: number } = {},
): Uint8Array {
  const S = 512;
  const file = new Uint8Array(S * 19);
  const v = new DataView(file.buffer);
  file.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  v.setUint16(0x1e, 9, true);
  v.setUint16(0x20, 6, true);
  v.setUint32(0x30, 1, true); // directory: sector 1
  v.setUint32(0x38, 4096, true);
  v.setUint32(0x3c, 0xfffffffe, true);
  v.setUint32(0x44, 0xfffffffe, true);
  for (let i = 0; i < 109; i++) v.setUint32(0x4c + i * 4, i === 0 ? 0 : 0xffffffff, true);
  const fat = (sector: number, next: number) => v.setUint32(S + sector * 4, next, true);
  fat(0, 0xfffffffd);
  fat(1, 0xfffffffe);
  for (const first of [2, 10])
    for (let i = 0; i < 8; i++) fat(first + i, i === 7 ? 0xfffffffe : first + i + 1);
  const entry = (n: number, name: string, type: number, first: number, size: number) => {
    const at = S * 2 + n * 128;
    [...name].forEach((c, i) => v.setUint16(at + i * 2, c.charCodeAt(0), true));
    v.setUint16(at + 0x40, name.length * 2 + 2, true);
    v.setUint8(at + 0x42, type);
    v.setUint32(at + 0x74, first, true);
    v.setUint32(at + 0x78, size, true);
  };
  entry(0, "Root Entry", 5, 0xfffffffe, 0);
  entry(1, "WordDocument", 2, 2, 4096);
  entry(2, "0Table", 2, 10, 4096);
  const word = S * 3;
  const table = S * 11;
  v.setUint16(word + 2, opts.nFib ?? 0xc1, true);
  v.setUint16(word + 0x0a, opts.flags ?? 0, true);
  v.setUint32(
    word + 0x4c,
    pieces.reduce((n, x) => n + x.text.length, 0),
    true,
  );
  v.setUint8(table, 2);
  v.setUint32(table + 1, 4 + pieces.length * 12, true);
  let cp = 0;
  let at = 1024;
  pieces.forEach((x, i) => {
    const pcd = table + 5 + (pieces.length + 1) * 4 + i * 8;
    v.setUint32(pcd + 2, x.wide ? at : (at * 2) | 0x40000000, true);
    for (const ch of x.text) {
      if (x.wide) v.setUint16(word + at, ch.charCodeAt(0), true);
      else v.setUint8(word + at, ch.charCodeAt(0));
      at += x.wide ? 2 : 1;
    }
    at += at % 2;
    cp += x.text.length;
    v.setUint32(table + 5 + (i + 1) * 4, cp, true);
  });
  return file;
}

describe("wordPageOneText, .docx", () => {
  it("reads runs, tabs, breaks and entities, and leaves deleted text and repeats out", () => {
    const text = wordPageOneText(
      docx(
        `<w:p><w:r><w:t>Town of A &amp; B</w:t><w:tab/><w:t>Agen</w:t></w:r><w:r><w:t>da</w:t></w:r></w:p>` +
          `<w:p><w:del><w:r><w:delText>March 1</w:delText></w:r></w:del><w:r><w:t>March 3&#x2C; 2026</w:t></w:r></w:p>` +
          `<mc:AlternateContent><mc:Choice>${p("Box")}</mc:Choice><mc:Fallback>${p("Box")}</mc:Fallback></mc:AlternateContent>`,
      ),
    );
    expect(text).toBe("Town of A & B Agenda\nMarch 3, 2026\nBox");
  });

  it("stops at the first recorded page break, not at one after a short cover", () => {
    const br = `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`;
    const text = wordPageOneText(docx(p("Cover") + br + p("x".repeat(250)) + br + p("Page two")));
    expect(text).toContain("Cover\nxxx");
    expect(text).not.toContain("Page two");
    expect(wordPageOneText(docx(p("word ".repeat(5_000)))).length).toBeLessThan(
      WORD_PAGE_CHARS * 10,
    );
  });

  it("puts the header page 1 prints first", () => {
    const refs =
      `<w:headerReference w:type="default" r:id="rId1"/>` +
      `<w:headerReference w:type="first" r:id="rId2"/>`;
    const parts = {
      "word/_rels/document.xml.rels":
        `<Relationships><Relationship Id="rId1" Target="header1.xml"/>` +
        `<Relationship Type="t" Target="header2.xml" Id="rId2"/></Relationships>`,
      "word/header1.xml": `<w:hdr>${p("Later pages")}</w:hdr>`,
      "word/header2.xml": `<w:hdr>${p("TOWN OF ELM")}</w:hdr>`,
    };
    const read = (sect: string) =>
      wordPageOneText(docx(`${p("Agenda")}<w:sectPr>${refs}${sect}</w:sectPr>`, parts));
    expect(read("<w:titlePg/>")).toBe("TOWN OF ELM\nAgenda");
    expect(read("")).toBe("Later pages\nAgenda");
  });

  it("gives no text for a scan, and refuses what is not Word", () => {
    expect(wordPageOneText(docx("<w:p><w:drawing/></w:p>"))).toBe("");
    expect(() => wordPageOneText(zipSync({ "xl/workbook.xml": strToU8("<x/>") }))).toThrow();
    expect(() => wordPageOneText(strToU8("%PDF-1.7"))).toThrow();
  });
});

describe("wordPageOneText, .doc", () => {
  it("joins one-byte and two-byte pieces and drops field instructions", () => {
    const file = doc([
      { text: "Village of Elm\rAgenda\t" },
      { text: "May 4, 2026 \u2013 7 PM\r\u0013 HYPERLINK x \u0014the link\u0015", wide: true },
    ]);
    expect(meetingDocumentKind(file)).toBe("doc");
    expect(wordPageOneText(file)).toBe("Village of Elm\nAgenda May 4, 2026 – 7 PM\nthe link");
  });

  it("refuses a locked, too old or damaged file", () => {
    const text = [{ text: "Agenda" }];
    expect(() => wordPageOneText(doc(text, { flags: 0x0100 }))).toThrow(/password/);
    expect(() => wordPageOneText(doc(text, { nFib: 0x65 }))).toThrow(/Word 95/);
    expect(() => wordPageOneText(doc(text).subarray(0, 2_000))).toThrow();
  });
});

describe("storing a Word file", () => {
  it("keeps its own extension and content type", async () => {
    expect(meetingDocumentFilename("https://a.gov/Agenda%20May.docx", "docx")).toBe(
      "Agenda-May.docx",
    );
    const { db } = await migratedD1();
    const puts: unknown[] = [];
    const bucket = {
      put: (key: string, _d: unknown, o: { httpMetadata?: { contentType?: string } }) => {
        puts.push([key.split("-").pop(), o.httpMetadata?.contentType]);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const body = docx(p("Agenda"));
    const data = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    await storeMeetingDocument(db, bucket, "https://a.gov/May.docx", data as ArrayBuffer);
    expect(puts).toEqual([
      ["May.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ]);
  });
});
