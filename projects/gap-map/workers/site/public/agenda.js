// "On the agenda" on a town page: the latest decisions and what was on the latest meetings, in the
// government's own words (GET /v1/governments/<id>/agenda, core/src/town-agenda.ts). Shown only when
// the government's data says it is open. Everything is written with textContent.
import { api, clockText, el } from "./layout.js";
import { reportButton } from "./report.js";

export const AGENDA_TITLE = "On the agenda";

/** A title longer than this is cut, with the whole of it one tap away. */
const TITLE_CHARS = 280;
/** Items of one meeting shown before "Show all". */
const ITEMS_SHOWN = 8;

const isWebUrl = (u) => typeof u === "string" && /^https?:\/\//i.test(u);
const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const dateText = (d) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

/** "Dec 1, 2026, 7:00 PM · City Council": the time tells two meetings of one day apart. */
const heading = (m) =>
  `${[dateText(m.date), clockText(m.time)].filter(Boolean).join(", ")} · ${m.body}`;

// A result belongs to the motion: a motion to deny can pass. So these never say "approved".
const MOTION = {
  passed: ["Motion passed", "t-read"],
  failed: ["Motion did not pass", "t-warn"],
  other: ["Result unclear in the record", "t-none"],
};

/**
 * What one recorded result says: `tag` only for a result the record gives the motion. Where we only
 * read one from the action's words ("Denied"), the words stand alone: "did not pass" beside
 * "Denied" would read as the opposite.
 */
export function resultWords(r) {
  const motion = r.basis === "motion" ? MOTION[r.outcome] : undefined;
  return {
    tag: motion ?? null,
    text: r.action ? `Recorded action: "${r.action}"` : "No action text in the record",
  };
}

/** `silent`: say nothing when no result is listed (not held yet, or no item of the meeting has one). */
function resultLines(x, silent) {
  if (!x.results.length)
    return silent ? [] : [el("p", { class: "ag-out", text: "No result in the records we read" })];
  return x.results.map((r) => {
    const w = resultWords(r);
    return el(
      "p",
      { class: "ag-out" },
      w.tag ? el("span", { class: `tag ${w.tag[1]}`, text: w.tag[0] }) : null,
      w.tag ? " " : null,
      w.text,
    );
  });
}

function titleBlock(title) {
  if (title.length <= TITLE_CHARS) return el("p", { class: "ag-t", text: title });
  const cut = title.slice(0, TITLE_CHARS).replace(/\s+\S*$/, "");
  const p = el("p", { class: "ag-t", text: `${cut}… ` });
  const more = el("button", { type: "button", class: "ag-more", text: "Show the full title" });
  more.addEventListener("click", () => {
    p.replaceChildren(title);
    p.tabIndex = -1;
    p.focus();
  });
  p.append(more);
  return p;
}

const checkLabel = (x, checks) => (checks.find((c) => c.key === x.check) || {}).label;

function docLinks(x) {
  const links = [
    ["Official agenda", x.agenda_url],
    ["Meeting page", x.agenda_url ? null : x.page_url],
    ["Minutes", x.minutes_url],
  ].filter(([, u]) => isWebUrl(u));
  return links.flatMap(([text, href], i) => [
    i ? " · " : null,
    el("a", { href, rel: "noopener noreferrer" }, text),
  ]);
}

function factLine(x, checks) {
  const parts = [
    x.number ? `Item ${x.number}` : null,
    x.matter_file && x.matter_file !== x.number ? `File ${x.matter_file}` : null,
    checkLabel(x, checks),
  ].filter(Boolean);
  return el("p", { class: "sm", text: parts.join(" · ") });
}

function decision(d, checks) {
  const same = d.same_matter;
  return el(
    "li",
    {},
    el("p", { class: "sm", text: heading(d) }),
    titleBlock(d.title),
    resultLines(d, false),
    factLine(d, checks),
    el("p", { class: "sm" }, docLinks(d)),
    same.length
      ? el(
          "details",
          {},
          el(
            "summary",
            {},
            `Same matter at ${plural(d.same_matter_total, "other meeting")}${
              d.same_matter_total > same.length ? `, the newest ${same.length} listed` : ""
            }`,
          ),
          el(
            "ul",
            { class: "ag" },
            same.map((x) =>
              el(
                "li",
                {},
                el("p", { class: "sm", text: heading(x) }),
                resultLines(x, x.upcoming),
                el("p", { class: "sm" }, docLinks(x)),
              ),
            ),
          ),
        )
      : null,
  );
}

export function meetingCounts(m) {
  const results = m.items_with_result
    ? `${m.items_with_result.toLocaleString("en-US")} with an action or result listed`
    : m.upcoming
      ? "not held yet"
      : "no actions or results in the records we read";
  return `${plural(m.items_total, "item")}, ${results}`;
}

function meeting(m, open, checks) {
  const silent = m.upcoming || !m.items_with_result;
  const item = (x) =>
    el("li", {}, titleBlock(x.title), resultLines(x, silent), factLine(x, checks));
  const list = el("ul", { class: "ag" }, m.items.slice(0, ITEMS_SHOWN).map(item));
  const rest = m.items.slice(ITEMS_SHOWN);
  const more = rest.length
    ? el("button", {
        type: "button",
        class: "ag-more",
        text: `Show ${plural(rest.length, "more item")}`,
      })
    : null;
  more?.addEventListener("click", () => {
    const first = rest.map(item);
    list.append(...first);
    more.remove();
    first[0].tabIndex = -1;
    first[0].focus();
  });
  const unlisted = m.items_total - m.items.length;
  return el(
    "details",
    { class: "ag-m", open },
    el("summary", {}, el("b", { text: heading(m) }), el("small", { text: meetingCounts(m) })),
    el(
      "p",
      { class: "sm" },
      [
        docLinks(m),
        isWebUrl(m.minutes_url) || m.upcoming ? null : "No minutes linked yet",
        m.items_as_of ? `Items as read ${dateText(m.items_as_of)}` : null,
      ]
        .filter((part) => part && part.length)
        .flatMap((part, i) => [i ? " · " : null, part].flat()),
    ),
    list,
    more,
    unlisted > 0
      ? el("p", {
          class: "sm",
          text: `${plural(unlisted, "more item")} not listed here; see the official agenda.`,
        })
      : null,
  );
}

function agendaBody(a) {
  if (!a.meetings.length) {
    return [
      el("p", {
        class: "none",
        text: "We hold no agenda items for this place yet. We read them from some meeting platforms only, so this says nothing about whether it publishes agendas.",
      }),
    ];
  }
  // The newest meeting already held opens first; one still ahead only when there is no other.
  const open = a.meetings.find((m) => !m.upcoming) ?? a.meetings[0];
  const used = new Set([...a.decisions, ...a.meetings.flatMap((m) => m.items)].map((x) => x.check));
  return [
    el("p", {
      class: "how",
      text: "Titles and actions are the government's own words, as published.",
    }),
    el("h3", { text: "Latest decisions" }),
    a.decisions.length
      ? el(
          "div",
          {},
          el("p", {
            class: "sm",
            text: a.decisions_governing
              ? `The council or governing board, told by its name, always has a place for its newest decisions, up to ${a.decisions_governing}. At most ${a.decisions_per_body} come from any other body, and a committee's vote is often a recommendation. Routine business and bare headings are left out.`
              : a.decisions_per_body
                ? `At most ${a.decisions_per_body} from each body, routine business and bare headings left out. A committee's vote is often a recommendation; the council's own vote is a separate entry.`
                : "Routine business, such as approving past minutes, and bare headings are left out.",
          }),
          el(
            "ul",
            { class: "ag" },
            a.decisions.map((d) => decision(d, a.checks)),
          ),
        )
      : el("p", {
          class: "none",
          text: "The records we read list no clear results for its latest meetings, routine business aside.",
        }),
    el("h3", { text: "Latest meetings" }),
    a.meetings.map((m) => meeting(m, m === open, a.checks)),
    el(
      "details",
      { class: "ag-key" },
      el("summary", {}, "What the labels mean"),
      el(
        "ul",
        { class: "sm" },
        a.checks
          .filter((c) => used.has(c.key))
          .map((c) => el("li", {}, el("b", { text: c.label }), `: ${c.means}`)),
      ),
    ),
    el(
      "p",
      { class: "sm" },
      "Named here and want it removed? ",
      el("a", { href: "/privacy#names" }, "Ask us to take your name down"),
      ".",
    ),
  ];
}

export function agendaBlock(g) {
  const box = el("div", {}, el("p", { class: "sm", text: "Loading agendas…" }));
  void (async () => {
    try {
      const a = await api(`/v1/governments/${encodeURIComponent(g.id)}/agenda`);
      box.replaceChildren(...agendaBody(a).flat());
    } catch {
      box.replaceChildren(el("p", { class: "sm", text: "Agendas are briefly unavailable." }));
    }
  })();
  return el(
    "section",
    { class: "gsec", id: "s-agenda", "aria-labelledby": "s-agenda-h" },
    el("div", { class: "sec-h" }, el("h2", { id: "s-agenda-h", text: AGENDA_TITLE })),
    box,
    reportButton("Report a wrong agenda item", {
      governmentId: g.id,
      governmentName: g.name,
      section: "meetings",
    }),
  );
}
