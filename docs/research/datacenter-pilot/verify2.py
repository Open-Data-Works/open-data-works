"""Re-fetch each candidate's official record via check-fetch.mjs (robots obeyed) and confirm the quote.
usage: verify2.py cands.json hits.jsonl[,hits2] outdir   cands: [{k, conf, cls, item}]"""
import json,re,sys,subprocess,os,glob
cands=json.load(open(sys.argv[1])); hitfiles=sys.argv[2].split(","); od=sys.argv[3]
CF="/tmp/claude-0/-home-user-open-data-works/371d5f4c-0869-539c-b72c-0a0a233f2b78/scratchpad/main/projects/gap-map/scripts/check-fetch.mjs"
hits={}
for f in hitfiles:
  for l in open(f):
    h=json.loads(l)
    k=("L|%s|%s"%(h["src"]["tenant"],h["m"]["MatterId"])) if h["platform"]=="legistar" else ("C|%s|%s"%(h["src"]["tenant"],h["event"]["id"]))
    hits.setdefault(k,h)
urls=[];plan=[]
for c in cands:
  h=hits[c["k"]]; t=h["src"]["tenant"]
  if h["platform"]=="legistar":
    u=[f'https://webapi.legistar.com/v1/{t}/matters/{h["m"]["MatterId"]}']
    link=f'https://{t}.legistar.com/gateway.aspx?M=L&ID={h["m"]["MatterId"]}'
  else:
    fs=sorted(h["event"]["files"],key=lambda f:{"Agenda":0,"Minutes":1}.get(f["type"],2))
    u=[f'https://{t}.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId={f["fileId"]},plainText=true)' for f in fs]
    link=f'https://{t}.portal.civicclerk.com/event/{h["event"]["resourceId"]}/files'
  plan.append((c,h,u,link)); urls+=u
os.makedirs(od,exist_ok=True)
open(od+"/urls.txt","w").write("\n".join(dict.fromkeys(urls)))
if not os.path.exists(od+"/fetch.json"):
  subprocess.run(["node",CF,"--out",od,"--urls",od+"/urls.txt"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
fetched={r["url"]:r for r in json.load(open(od+"/fetch.json"))}
import shutil
empty=[u for u,r in fetched.items() if r.get("outcome")=="fetched" and "plainText=true" in u and os.path.getsize(os.path.join(od,r["file"]))<50]
if empty:
  od2=od+"/pdf"
  if not os.path.exists(od2+"/fetch.json"):
    os.makedirs(od2,exist_ok=True); open(od2+"/urls.txt","w").write("\n".join(u.replace("plainText=true","plainText=false") for u in empty))
    subprocess.run(["node",CF,"--out",od2,"--urls",od2+"/urls.txt"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  for r in json.load(open(od2+"/fetch.json")):
    if r.get("outcome")!="fetched": continue
    src=os.path.join(od2,r["file"]); txt=src+".txt"
    if not os.path.exists(txt): subprocess.run(["pdftotext","-q",src,txt])
    if os.path.exists(txt): fetched[r["url"].replace("plainText=false","plainText=true")]={"outcome":"fetched","file":os.path.relpath(txt,od)}
out=[]
for c,h,u,link in plan:
  res=dict(c,ok=False,link=link)
  for x in u:
    r=fetched.get(x,{})
    if r.get("outcome")!="fetched": res["why"]=r.get("outcome"); continue
    txt=open(os.path.join(od,r["file"]),encoding="utf-8",errors="replace").read()
    if h["platform"]=="legistar":
      m=json.loads(txt); txt=(m.get("MatterTitle") or "")+" "+(m.get("MatterName") or "")
      res.update(status=m.get("MatterStatusName"),passed=(m.get("MatterPassedDate") or "")[:10],file=m.get("MatterFile"))
    txt=re.sub(r"<[^>]+>"," ",txt); txt=re.sub(r"\s+"," ",txt)
    mm=re.search(c["conf"],txt,re.I)
    if mm:
      res.update(ok=True,source_file=x.replace("plainText=true","plainText=false"),ctx=txt[max(0,mm.start()-150):mm.end()+150],quote=mm.group(0)); break
    else: res["why"]="quote not found"
  out.append(res)
  print(("OK " if res["ok"] else "XX ")+c["k"],res.get("status",""),"|",(res.get("ctx") or res.get("why") or "")[:260])
json.dump(out,open(od+"/verified.json","w"),indent=1)
