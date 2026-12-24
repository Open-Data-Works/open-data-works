// What a reader needs to judge a tracker row: the row as the page shows it, and everything the
// stored record says of its items. A thin packet costs rows, so nothing is left out silently.
import { consentItemsOf, consentOf, oneLine, votesOf, wordsOf } from "./trackers.mjs";

const plain = (x) => oneLine(String(x ?? "").replace(/<[^>]+>/g, " "));
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)} [cut]` : s);
const parse = (body) => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};
const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== null && v !== undefined && !(Array.isArray(v) && !v.length))); // prettier-ignore

/** Legistar: every line of the meeting with this title, its motions, and the heading above it. */
function fromLegistar(j, title) {
  const me = wordsOf(title);
  const at = j.map((x, n) => (wordsOf(plain(x.EventItemTitle)) === me ? n : -1)).filter((n) => n >= 0); // prettier-ignore
  const heading = (n) => {
    for (let k = n - 1; k >= 0; k--)
      if (!j[k].EventItemMatterId && plain(j[k].EventItemTitle))
        return drop({ heading: cut(plain(j[k].EventItemTitle), 200), heading_action: j[k].EventItemActionName, heading_vote: j[k].EventItemPassedFlagName }); // prettier-ignore
    return {};
  };
  return at.slice(0, 6).map((n) => drop({ ...heading(n), action: j[n].EventItemActionName, vote: j[n].EventItemPassedFlagName, motion_text: cut(plain(j[n].EventItemActionText), 900), minutes_note: cut(plain(j[n].EventItemMinutesNote), 600), consent: j[n].EventItemConsent ? "listed on the consent agenda" : "" })); // prettier-ignore
}

/** CivicClerk: the headings above the item, outermost first, and the item's own votes. */
function fromCivicClerk(j, title, body) {
  const me = wordsOf(title);
  const out = [];
  const walk = (x, above) => {
    if (Array.isArray(x)) return x.forEach((y) => walk(y, above));
    if (!x || typeof x !== "object") return;
    const name = plain(x.agendaObjectItemName);
    if (name && wordsOf(name) === me) out.push({ headings: above.slice(-3) });
    Object.values(x).forEach((y) => walk(y, name ? [...above, cut(name, 150)] : above));
  };
  walk(j, []);
  const votes = votesOf(body).filter((v) => v.name === me).flatMap((v) => v.motions).map((m) => `${m.name}: ${m.result ?? "no result marked"}, ${m.yes} yes ${m.no} no`); // prettier-ignore
  return out.slice(0, 3).map((o) => drop({ ...o, votes }));
}

/** One item's record: what the public file says, then what the stored answer says around it. */
export function recordOf(item, title, body) {
  const j = parse(body);
  const consent = consentOf(consentItemsOf(body), title);
  const lines = Array.isArray(j) ? fromLegistar(j, title) : j ? fromCivicClerk(j, title, body) : [];
  const votes = Array.isArray(j) ? j.filter((x) => /\bconsent\b/i.test(plain(x.EventItemTitle)) && x.EventItemActionName).slice(0, 3).map((x) => cut(`${plain(x.EventItemTitle)}: ${x.EventItemActionName} ${x.EventItemPassedFlagName ?? ""} ${plain(x.EventItemActionText)}`, 500)) : []; // prettier-ignore
  return drop({
    date: item.meeting.meeting_date,
    body: item.meeting.body,
    title: cut(title, 1500),
    section: item.section,
    file: item.matter_file,
    type: item.matter_type,
    file_status: item.matter_status,
    action: item.action,
    result: item.outcome,
    result_from: item.outcome_from,
    agenda_check: ["not_matched", "not_checked"].includes(item.agenda_check) ? item.agenda_check : "", // prettier-ignore
    stored_record: lines,
    consent_vote: consent ? (consent.approved ? "on the consent agenda, which passed" : "on the consent agenda; the record does not say this item passed with it") : "", // prettier-ignore
    consent_motions: consent || lines.some((l) => l.consent) ? votes : [],
  });
}

const SHOWN = ["id", "government", "state", "date", "body", "title", "detail", "outcome", "outcome_text", "amount_usd", "amounts", "quote", "dates"]; // prettier-ignore
/** The packet of one row. `items` are its published items; `bodyOf(item)` gives the stored answer. */
export function packetOf(row, items, bodyOf, titleOf) {
  const kind = row.title;
  const newest = [...items].sort((a, b) => b.meeting.meeting_date.localeCompare(a.meeting.meeting_date)); // prettier-ignore
  const records = newest.slice(0, 5).map((i) => recordOf(i, titleOf(i), bodyOf(i)));
  const { title, ...shown } = Object.fromEntries(SHOWN.map((k) => [k, row[k]]));
  return { row: drop({ ...shown, kind: kind ?? title, label: row.label }), record: records, ...(items.length > 5 ? { more_listings: items.length - 5 } : {}) }; // prettier-ignore
}
