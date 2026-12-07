import json, re, collections, sys

hits = [json.loads(l) for l in open("hits.jsonl")]
DCRE = re.compile(r"data[\s-]?cent(er|re)s?|hyper-?scale", re.I)
CODE = re.compile(r"\bProject\s+([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)\b")
per = collections.defaultdict(list)
for h in hits:
    key = (h["platform"], h["src"]["tenant"])
    if h["platform"] == "legistar":
        m = h["m"]
        title = m["MatterTitle"] or ""
        per[key].append(
            dict(
                kind=h["kind"],
                date=(m.get("MatterAgendaDate") or m.get("MatterIntroDate") or "")[:10],
                status=m.get("MatterStatusName"),
                type=m.get("MatterTypeName"),
                file=m.get("MatterFile"),
                id=m["MatterId"],
                text=title[:300],
                code=CODE.findall(title),
            )
        )
    else:
        e = h["event"]
        for mt in h["matched"]:
            txt = (mt["text"][0] if mt["text"] else "")
            per[key].append(
                dict(
                    kind=h["kind"],
                    date=e["date"][:10],
                    event=e["name"],
                    eid=e["id"],
                    rid=e["resourceId"],
                    where=f'{mt["t"]}:{mt["name"]}',
                    text=re.sub(r"\s+", " ", txt)[:300],
                    code=CODE.findall(txt),
                )
            )

srcs = {}
for h in hits:
    srcs[(h["platform"], h["src"]["tenant"])] = h["src"]
rows = []
for k, items in per.items():
    s = srcs[k]
    kinds = collections.Counter(i["kind"] for i in items)
    rows.append((s.get("state"), s.get("name"), k, dict(kinds), len(items)))
rows.sort()
for r in rows:
    print(r)
json.dump({f"{k[0]}:{k[1]}": {"src": srcs[k], "items": v} for k, v in per.items()}, open("digest.json", "w"), indent=1)
