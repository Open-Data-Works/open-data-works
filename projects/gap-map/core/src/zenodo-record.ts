// Reads the agenda items a Zenodo deposit's record check compares (zenodoRecordGate in zenodo.ts)
// out of a build's meetings zip. Streamed: the file holds hundreds of thousands of rows. Not in the
// index: only scripts/zenodo-deposit.mjs needs it.
import { Unzip, UnzipInflate } from "fflate";
import { V1_AGENDA_ITEMS } from "./release-v1.js";
import type { RecordRow } from "./zenodo.js";

/** Splits RFC 4180 text into records as it arrives; quoted cells may hold commas and line ends. */
export function csvReader(onRow: (cells: string[]) => void): {
  push: (text: string) => void;
  end: () => void;
} {
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  /** Inside a quoted cell the last character was a quote: an escaped one, or the cell's end. */
  let quote = false;
  const endRow = () => {
    row.push(cell);
    cell = "";
    onRow(row);
    row = [];
  };
  return {
    push(text) {
      for (const ch of text) {
        if (quoted) {
          if (quote) {
            quote = false;
            if (ch === '"') {
              cell += ch;
              continue;
            }
            quoted = false;
          } else {
            if (ch === '"') quote = true;
            else cell += ch;
            continue;
          }
        }
        if (ch === '"' && cell === "") quoted = true;
        else if (ch === ",") {
          row.push(cell);
          cell = "";
        } else if (ch === "\n") endRow();
        else if (ch !== "\r") cell += ch;
      }
    },
    end() {
      if (quoted && !quote) throw new Error("the CSV ends inside a quoted cell");
      if (cell !== "" || row.length > 0) endRow();
    },
  };
}

/** FNV-1a: a seeded, even order over the ids, so a sample can be drawn again from its seed. */
function rank(seed: string, id: number): number {
  let h = 0x811c9dc5;
  for (const ch of `${seed}:${id}`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  return (h ^ (h >>> 13)) >>> 0;
}

/** `n` agenda items of the build drawn by `seed`, and every item of the meetings in `always`. */
export function sampleBuiltItems(
  zip: Uint8Array,
  seed: string,
  n: number,
  always: ReadonlySet<number>,
): RecordRow[] {
  const file = `${V1_AGENDA_ITEMS.file}.csv`;
  const listed: RecordRow[] = [];
  let drawn: { rank: number; row: RecordRow }[] = [];
  let cut = Infinity;
  const trim = () => {
    drawn = drawn.sort((a, b) => a.rank - b.rank).slice(0, n);
    if (drawn.length === n) cut = drawn[n - 1]!.rank;
  };
  let columns: Record<keyof RecordRow, number> | null = null;
  const reader = csvReader((cells) => {
    if (!columns) {
      const at = (name: string) => {
        const i = cells.indexOf(name);
        if (i < 0) throw new Error(`${file} has no ${name} column`);
        return i;
      };
      columns = {
        item_id: at("item_id"),
        meeting_id: at("meeting_id"),
        title: at("title"),
        section: at("section"),
        matter_file: at("matter_file"),
        action: at("action"),
        updated_at: at("updated_at"),
      };
      return;
    }
    const id = Number(cells[columns.item_id]);
    const r = rank(seed, id);
    const wanted = always.has(Number(cells[columns.meeting_id]));
    if (!wanted && r >= cut) return;
    const c = columns;
    const text = (i: number) => cells[i] || null;
    const row: RecordRow = {
      item_id: id,
      meeting_id: Number(cells[c.meeting_id]),
      title: text(c.title),
      section: text(c.section),
      matter_file: text(c.matter_file),
      action: text(c.action),
      updated_at: text(c.updated_at),
    };
    if (wanted) listed.push(row);
    else {
      drawn.push({ rank: r, row });
      if (drawn.length >= n * 2) trim();
    }
  });

  let found = false;
  let done = false;
  const decoder = new TextDecoder();
  const unzip = new Unzip((entry) => {
    if (entry.name.split("/").pop() !== file) return;
    found = true;
    entry.ondata = (err, chunk, final) => {
      if (err) throw err;
      reader.push(decoder.decode(chunk, { stream: !final }));
      if (final) {
        reader.end();
        done = true;
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  const step = 1 << 16;
  for (let i = 0; i < zip.length; i += step)
    unzip.push(zip.subarray(i, i + step), i + step >= zip.length);
  if (!found) throw new Error(`the meetings zip has no ${file}`);
  if (!done) throw new Error(`${file} is cut short in the meetings zip`);
  trim();
  return [...listed, ...drawn.map((d) => d.row)];
}
