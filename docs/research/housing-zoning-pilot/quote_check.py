"""Confirm each item's title (the quote) inside a raw answer.
Usage: python3 -I quote_check.py items.json BODY_DIR OUT.json
BODY_DIR holds <snapshot_id>.body files (stored answers) or any raw bytes keyed the same way."""
import html, json, re, sys

def strings(o):
    if isinstance(o, str):
        yield o
    elif isinstance(o, dict):
        for v in o.values():
            yield from strings(v)
    elif isinstance(o, list):
        for v in o:
            yield from strings(v)

def norm(s):
    s = html.unescape(s)
    # zero-width characters some CivicClerk answers put inside words (re-run, 2026-12-03)
    s = re.sub("[\u200b\u200c\u200d\u2060\ufeff]", "", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = s.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()

def text_of(raw):
    t = raw.decode("utf-8", "replace")
    try:
        return norm(" \n ".join(strings(json.loads(t))))
    except ValueError:
        return norm(t)

def check(title, text):
    q = norm(title)
    if q and q in text:
        return "exact"
    words = q.split()
    # long titles: every 8-word window present (wrapping, truncation by the platform)
    win = [" ".join(words[i:i + 8]) for i in range(0, max(1, len(words) - 7), 4)]
    if win and all(w in text for w in win):
        return "exact_windows"
    return "missing"

if __name__ == "__main__":
    items = json.load(open(sys.argv[1]))[0]["results"]
    body_dir, out = sys.argv[2], sys.argv[3]
    cache, res = {}, []
    for r in items:
        sid = str(r["snapshot_id"])
        if sid not in cache:
            try:
                cache[sid] = text_of(open(f"{body_dir}/{sid}.body", "rb").read())
            except FileNotFoundError:
                cache[sid] = None
        t = cache[sid]
        res.append({"id": r["id"], "check": "no_body" if t is None else check(r["title"], t)})
    json.dump(res, open(out, "w"), indent=1)
    from collections import Counter
    print(Counter(x["check"] for x in res))
