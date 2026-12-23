// Which meetings the packet reader (packet-minutes.mjs) looks for: regular main-board meetings
// with an agenda and no minutes link, and the next packet of the same board.

/** The usual time for minutes to appear has passed, and the meeting is recent enough to matter. */
export const DUE_DAYS = { from: 90, to: 365 };
const PLATFORMS = ["agendacenter", "civicclerk"];
/** Kinds of meeting that often keep no minutes of their own (as in the measured sample). */
const ODD =
  /no quorum|postpon|resched|cancel|no meeting|notice|closed|executive|work ?-?session|workshop|study|retreat|training|tour\b|social|reception|joint|supplement|addend|canvass|open house|town hall|visit|trip|committee|interview|special|emergency|goal|leadership|audit|round ?table|talk|test\b|swearing|inaugur|sister cit/i;

const days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * `rows`: the public meetings file. `isMainBoard`: core's isGoverningBodyName, passed in so a test can
 * import this file without a built core. `read`: ids of meetings already read. Oldest first, so a
 * meeting is read before it leaves the window.
 */
export function packetMinutesDue(rows, { today, isMainBoard, read = new Set() }) {
  const governing = new Map();
  const isMain = (body) => {
    if (!governing.has(body)) governing.set(body, isMainBoard(body));
    return governing.get(body);
  };
  const withMinutes = new Set();
  /** board -> date -> the day's first meeting; a day is odd when all its rows are. */
  const boards = new Map();
  for (const m of rows) {
    if (m.minutes_url) withMinutes.add(`${m.government_id}|${m.meeting_date}`);
    if (!PLATFORMS.includes(m.platform) || m.cancelled || !m.agenda_url || !m.body) continue;
    if (!isMain(m.body)) continue;
    const key = `${m.government_id}|${m.platform}|${m.body}`;
    if (!boards.has(key)) boards.set(key, new Map());
    const byDate = boards.get(key);
    const odd = ODD.test(`${m.title ?? ""} ${m.body}`);
    const seen = byDate.get(m.meeting_date);
    if (!seen) byDate.set(m.meeting_date, { ...m, odd });
    else if (Number(m.meeting_id) < Number(seen.meeting_id))
      byDate.set(m.meeting_date, { ...m, odd: odd && seen.odd });
    else seen.odd &&= odd;
  }
  const due = [];
  for (const byDate of boards.values()) {
    const all = [...byDate.values()].sort((a, b) => (a.meeting_date < b.meeting_date ? -1 : 1));
    all.forEach((m, i) => {
      const age = days(m.meeting_date, today);
      const next = all[i + 1];
      if (m.odd || !next || next.meeting_date > today) return;
      if (age < DUE_DAYS.from || age > DUE_DAYS.to || read.has(Number(m.meeting_id))) return;
      if (withMinutes.has(`${m.government_id}|${m.meeting_date}`)) return;
      due.push({ meeting: m, next });
    });
  }
  return due.sort(
    (a, b) =>
      (a.meeting.meeting_date < b.meeting.meeting_date ? -1 : 0) ||
      (a.meeting.meeting_date > b.meeting.meeting_date ? 1 : 0) ||
      Number(a.meeting.meeting_id) - Number(b.meeting.meeting_id),
  );
}
