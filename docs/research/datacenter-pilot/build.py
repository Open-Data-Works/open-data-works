import json,csv,re,sys
src={}
for s in json.load(open('sources.json')): src[(s['platform'][0].upper(),s['tenant'])]=s
t={}
for f in ['t1.jsonl','t2.jsonl']:
    for l in open(f): d=json.loads(l); t[d['k']]=d
EM=re.compile(r'\S+@\S+'); PH=re.compile(r'\(?\d{3}\)?[ .-]\d{3}-\d{4}')
def clean(q):
    q=EM.sub('',q); q=PH.sub('',q)
    q=re.sub(r'Staff Contact:.*','',q); q=re.sub(r'Representative:[^,]*?(?=District|$)','',q)
    return re.sub(r'\s+',' ',q).strip()[:240]
rows=[]
for vf,cf in [('v1/verified.json','cands1.json'),('v2/verified.json','cands2.json')]:
    for v in json.load(open(vf)):
        if not v.get('ok'): continue
        p,ten,_=v['k'].split('|'); s=src[(p,ten)]; tt=t.get(v['k'],{})
        q=v['quote']
        if v['k']=='C|redoaktx|2967': q='Replat, Project Cardinal addition; plat lists owner COMPASS DATA CENTERS DFW IIIE, LLC'
        rows.append(dict(state=s['state'],government=s['name'],population=s['population'],gov_id=s['gid'],
          platform=s['platform'],cls=v['cls'],item=v['item'],date=tt.get('date',''),record_status=v.get('status') or '',
          evidence=v['link'],source_file=v['source_file'],quote=clean(q)))
rows.sort(key=lambda r:(r['state'],r['government'],r['date']))
w=csv.DictWriter(open(sys.argv[1],'w',newline=''),fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)
print(len(rows))
