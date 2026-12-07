import json,re,sys
# triage2.py evidence.csv hits.jsonl... -> JSON lines of candidates (name within 200 chars of a deal term)
ev=open(sys.argv[1]).read()
DROP={"Poolside","IREN","Tallgrass","Nscale","DataBank","Stream Data","Hillwood","Aligned Energy","Iris Energy","Lambda Labs","Stargate"}
CASE={"QTS","IREN","xAI","MARA Holdings","Applied Digital","Switch Ltd","Global AI","Edged"}
STRONG=re.compile(r"rezon|annex|abatement|\bPILOT\b|payment in lieu|incentive|development agreement|economic development|special (use|exception)|conditional use|site plan|\bplat\b|water supply|substation|megawatt|\d\s?MW\b|tax (exemption|increment|agreement|abatement)|chapter (380|381|312)|purchase (and sale|agreement)|sale of (land|property)|land sale|zoning|reinvestment zone|enterprise zone|industrial revenue|memorandum of understanding|non-?disclosure|data[\s-]?cent|hyperscal|campus|closed session|executive session",re.I)
NOISE=re.compile(r"©|@ ?20\d\d|trademark|licens|subscription|365|azure|hosting|hosted|AWS (Gov|infra)|govcloud|Dell Marketing|\bSHI\b|CDW|Carahsoft|ChatGPT|social media|facebook|android|google (maps|earth|workspace|analytics)|retirement|investment|portfolio|bonds?\b.*\d\.\d|stocks?|credit card|bank draft|cloud (computing|services|storage)",re.I)
seen=set()
for f in sys.argv[2:]:
  for l in open(f):
    h=json.loads(l)
    names=[n for n in h["names"] if n not in DROP]
    if not names: continue
    if h["platform"]=="legistar":
        m=h["m"]; key=("L",h["src"]["tenant"],m["MatterId"]); date=(m.get("MatterAgendaDate") or m["MatterIntroDate"] or "")[:10]
        link=f'https://{h["src"]["tenant"]}.legistar.com/gateway.aspx?M=L&ID={m["MatterId"]}'
        texts=[(m["MatterTitle"] or "")+" "+(m.get("MatterName") or "")]
    else:
        e=h["event"]; key=("C",h["src"]["tenant"],e["id"]); date=e["date"][:10]
        link=f'https://{h["src"]["tenant"]}.portal.civicclerk.com/event/{e["resourceId"]}/files'
        texts=[x["name"]+": "+" ".join(x["text"]) for x in h["matched"]]
    if key in seen: continue
    seen.add(key)
    good=[];hit=set()
    for t in texts:
        t=re.sub(r"\s+"," ",t)
        for n in names:
            rx=re.compile(r"\b"+re.escape(n).replace(r"\ ",r"[\s-]+")+r"\b", 0 if n in CASE else re.I)
            for mm in rx.finditer(t):
                w=t[max(0,mm.start()-200):mm.end()+200]
                if STRONG.search(w) and not NOISE.search(w): good.append(w); hit.add(n); break
    if not good: continue
    g=h["src"]
    print(json.dumps({"k":"|".join(map(str,key)),"gov":f'{g["state"]} {g["name"]}',"gid":g["gid"],"pop":g["population"],"platform":h["platform"],"date":date,"names":sorted(hit),"inev":link in ev,"link":link,"txt":" // ".join(dict.fromkeys(good))[:700]}))
