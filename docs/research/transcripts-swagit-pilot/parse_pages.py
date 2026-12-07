"""Measure the Swagit video pages fetched by check-fetch.mjs (one page per sampled meeting).

    python3 -I parse_pages.py FETCH_DIR sample.csv > pages.csv

Reads FETCH_DIR/fetch.json (check-fetch.mjs output) and each saved page. For every sampled meeting
it records what the page carries (speaker_marks counts the ">>" speaker-change marks of
broadcast captioning; gaps are the silences between consecutive timed fragments), never the transcript text itself (spoken text names residents;
rulings/odw-no-private-names): whether a transcript is published, its size in words and timed
fragments, the span its timestamps cover, the agenda index (items with start times) and where the
agenda link points. Writes one CSV row per sample row to stdout.
"""

import csv
import hashlib
import html
import json
import re
import sys
import urllib.parse
from pathlib import Path

# One timed fragment: its start (s) and its text. The aria-label repeats the text and can itself
# hold ">" (">>" marks a new speaker), so the match skips to the label's fixed ending.
FRAG = re.compile(
    r'<a href="#" data-ts="([0-9.]+)" onclick="seek\([0-9.]+\);'
    r'(?:(?!<a href=).)*?Select to skip to this part of the video">(.*?)</a>',
    re.S,
)
INDEX = re.compile(r'class="playerControl" data-id="(\d+)" data-ts="(\d+)" data-end-ts="(\d+)"')
AGENDA = re.compile(r"<iframe id=\"document\"[^>]*src=\"([^\"]+)\"")
TITLE = re.compile(r"<title>(.*?)</title>", re.S)
VIDEO_ID = re.compile(r"/videos/(\d+)")
SPEAKER = re.compile(r"(&gt;&gt;|>>|\bSPEAKER\s*\d|\[[A-Z][A-Za-z .]+\]:)")


def agenda_host(url: str) -> str:
    if not url:
        return ""
    # The iOS branch wraps the agenda in a Google viewer: read the wrapped url= parameter.
    wrapped = re.search(r"[?&]url=([^&]+)", url)
    if "google.com" in url and wrapped:
        url = urllib.parse.unquote(wrapped.group(1))
    if "legistar" in url:
        return "legistar"
    if "civicclerk" in url:
        return "civicclerk"
    if "AgendaCenter" in url or "agendacenter" in url.lower():
        return "agendacenter"
    if "swagit.com/system/agendas" in url or url.startswith("/system/"):
        return "swagit_upload"
    m = re.match(r"https?://([^/]+)/", url)
    return m.group(1) if m else "other"


def main() -> None:
    fetch_dir = Path(sys.argv[1])
    sample = list(csv.DictReader(open(sys.argv[2], encoding="utf8")))
    fetched = {r["url"]: r for r in json.load(open(fetch_dir / "fetch.json", encoding="utf8"))}
    out = csv.writer(sys.stdout, lineterminator="\n")
    out.writerow(
        [
            "meeting_id",
            "government_id",
            "outcome",
            "final_video_id",
            "page_sha256",
            "page_bytes",
            "page_title",
            "transcript",
            "words",
            "fragments",
            "first_ts_s",
            "last_ts_s",
            "speaker_marks",
            "max_gap_s",
            "gaps_over_120s",
            "index_items",
            "index_end_s",
            "agenda_link_host",
            "upper_case_share",
        ]
    )
    for s in sample:
        f = fetched.get(s["video_url"], {})
        row = [s["meeting_id"], s["government_id"], f.get("outcome", "not_fetched")]
        if f.get("outcome") != "fetched":
            out.writerow(row + [""] * 16)
            continue
        raw = (fetch_dir / f["file"]).read_bytes()
        h = raw.decode("utf8", "replace")
        vid = VIDEO_ID.search(f.get("finalUrl", "") or "") or VIDEO_ID.search(h)
        frags = [(float(ts), html.unescape(re.sub(r"<[^>]+>", "", t))) for ts, t in FRAG.findall(h)]
        text = " ".join(t for _, t in frags)
        letters = [c for c in text if c.isalpha()]
        upper = sum(c.isupper() for c in letters) / len(letters) if letters else 0
        steps = [b[0] - a[0] for a, b in zip(frags, frags[1:])]
        idx = INDEX.findall(h)
        items = {i[0]: (int(i[1]), int(i[2])) for i in idx}
        ag = AGENDA.search(h)
        title = TITLE.search(h)
        row += [
            vid.group(1) if vid else "",
            hashlib.sha256(raw).hexdigest(),
            len(raw),
            html.unescape(title.group(1).strip()) if title else "",
            1 if frags else 0,
            len(text.split()),
            len(frags),
            round(frags[0][0]) if frags else "",
            round(frags[-1][0]) if frags else "",
            len(SPEAKER.findall(text)),
            round(max(steps)) if steps else "",
            sum(1 for d in steps if d > 120),
            len(items),
            max((e for _, e in items.values()), default=""),
            agenda_host(html.unescape(ag.group(1))) if ag else "",
            round(upper, 3),
        ]
        out.writerow(row)


if __name__ == "__main__":
    main()
