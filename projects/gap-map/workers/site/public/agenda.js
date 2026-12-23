// "On the agenda" on a town page: the latest decisions and what was on the latest meetings, in the
// government's own words (GET /v1/governments/<id>/agenda, core/src/town-agenda.ts). Shown only when
// the government's data says it is open. Everything is written with textContent.
import { api, el } from "./layout.js";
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

// An outcome belongs to the motion: a motion to deny can pass. So these never say "approved".
const OUTCOME = {
  passed: ["Motion passed", "t-read"],
  failed: ["Motion did not pass", "t-warn"],
};

/** `ahead`: the meeting is not held yet, so no outcome is nothing to say. */
function outcomeLine(x, ahead = false) {
  if (ahead && !x.outcome) return null;
  const [word, cls] = OUTCOME[x.outcome] || [
    x.outcome ? `Outcome listed as "${x.outcome}"` : "No decision in the record",
    "t-none",
  ];
  return el(
    "p",
    { class: "ag-out" },
    el("span", { class: `tag ${cls}`, text: word }),
    x.action ? ` Recorded action: "${x.action}"` : null,
  );
}

function titleBlock(title) {
  if (title.length <= TITLE_CHARS) return el("p", { class: "ag-t", text: title });
  const cut = title.slice(0, TITLE_CHARS).replace(/\s+\S*$/, "");
  const p = el("p", { class: "ag-t", text: `${cut}… ` });
  const more = el("button", { type: "button", class: "ag-more", text: "Show the full title" });
  more.addEventListener("click", () => p.replaceChildren(title));
  p.append(more);
  return p;
}

const checkLabel = (x, checks) => (checks.find((c) => c.key === x.check) || {}).label;

function docLinks(x) {
  const links = [
    ["Official agenda", x.agenda_url],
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
    el("p", { class: "sm", text: `${dateText(d.date)} · ${d.body}` }),
    titleBlock(d.title),
    outcomeLine(d),
    factLine(d, checks),
    el("p", { class: "sm" }, docLinks(d)),
    same.length
      ? el(
          "details",
          {},
          el(
            "summary",
            {},
            `Same matter, ${same.length} more ${same.length === 1 ? "entry" : "entries"}`,
          ),
          el(
            "ul",
            { class: "ag" },
            same.map((x) =>
              el(
                "li",
                {},
                el("p", { class: "sm", text: `${dateText(x.date)} · ${x.body}` }),
                outcomeLine(x),
                el("p", { class: "sm" }, docLinks(x)),
              ),
            ),
          ),
        )
      : null,
  );
}

function meetingCounts(m) {
  const decided = m.items_with_outcome
    ? `${m.items_with_outcome.toLocaleString("en-US")} with an outcome listed`
    : m.upcoming
      ? "not held yet"
      : "no decisions in the record yet";
  return `${plural(m.items_total, "item")}, ${decided}`;
}

function meeting(m, open, checks) {
  const item = (x) =>
    el("li", {}, titleBlock(x.title), outcomeLine(x, m.upcoming), factLine(x, checks));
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
    el(
      "summary",
      {},
      el("b", { text: `${dateText(m.date)} · ${m.body}` }),
      el("small", { text: meetingCounts(m) }),
    ),
    el(
      "p",
      { class: "sm" },
      docLinks(m),
      isWebUrl(m.minutes_url) || m.upcoming ? null : " · No minutes linked yet",
      m.read_on ? ` · Last read ${dateText(m.read_on)}` : null,
    ),
    list,
    more,
    unlisted > 0
      ? el("p", {
          class: "sm",
          text: `${plural(unlisted, "more item")} on the official agenda.`,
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
            text: "At most two from each body. A committee's vote is often a recommendation; the council's own vote is a separate entry.",
          }),
          el(
            "ul",
            { class: "ag" },
            a.decisions.map((d) => decision(d, a.checks)),
          ),
        )
      : el("p", {
          class: "none",
          text: "The records we read list no decisions for its latest meetings.",
        }),
    el("h3", { text: "Latest meetings" }),
    a.meetings.map((m, i) => meeting(m, i === 0, a.checks)),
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
