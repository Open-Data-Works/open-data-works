// Reads the CSV of our public files (RFC 4180, CRLF, UTF-8), a row at a time, from bytes that can be
// larger than one JavaScript string.

const CHUNK_BYTES = 4_000_000;
const CELL = /(?:"([^"]*(?:""[^"]*)*)"|([^",\r\n]*))(,|\r\n)/y;

/** Yields each row as an array of cells, the header first. Throws where the text is not such CSV. */
export function* csvRows(bytes) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let rows = 0;
  for (let at = 0; at < bytes.length; at += CHUNK_BYTES) {
    const last = at + CHUNK_BYTES >= bytes.length;
    text += decoder.decode(bytes.subarray(at, at + CHUNK_BYTES), { stream: !last });
    let start = 0;
    let row = [];
    CELL.lastIndex = 0;
    for (let m; (m = CELL.exec(text)); ) {
      row.push(m[1] === undefined ? m[2] : m[1].replaceAll('""', '"'));
      if (m[3] === ",") continue;
      rows++;
      yield row;
      row = [];
      start = CELL.lastIndex;
    }
    // A row cut by the end of the chunk is read again with the next one.
    text = text.slice(start);
  }
  if (text !== "") throw new Error(`not readable as CSV after line ${rows}`);
}
