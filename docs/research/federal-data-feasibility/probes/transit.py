import sys; sys.path.insert(0,sys.argv[0].rsplit('/',1)[0])
from names import *
S=sys.argv[1]; G=load(S); I=C.defaultdict(list)
for g in G: I[g['STATE'],g['t'],g['base']].append(g)
R=list(csv.DictReader(open(S+'/ntd/ntd25.csv'))); print(len(R),C.Counter(r['organization_type'] for r in R).most_common(20)); print(C.Counter(r['reporter_type'] for r in R))
cnt=C.Counter(); hit=set(); miss=[]; uei=0
for r in R:
    if not r['organization_type'].startswith('City, County'): continue
    uei+=bool(r['ueid'])
    b=norm(r['agency_name']); st=r['state']; c=[]
    m=PRE.match(b+' ')
    if m and b.startswith(m.group(1)+' OF '): 
        base=b[m.end():]; t='1' if m.group(1) in('COUNTY','PARISH') else None
        c=I[st,t,base] if t else I[st,'2',base] or I[st,'3',base]
    elif re.search(r' (COUNTY|PARISH)$',b): c=I[st,'1',re.sub(r' (COUNTY|PARISH)$','',b)]
    else: 
        b2=re.sub(r' (TOWNSHIP|TOWN|CITY|VILLAGE|BOROUGH)$','',b); c=I[st,'2',b] or I[st,'2',b2] or I[st,'3',b2]
    k='matched' if len(c)==1 else 'ambiguous' if c else 'unmatched'; cnt[k]+=1
    if k=='matched': hit.add(c[0]['CENSUS_ID_PID6'])
    else: miss.append((r['agency_name'],st))
print(cnt,'uei',uei,'govs',len(hit),'pop',sum(g['pop'] for g in G if g['CENSUS_ID_PID6'] in hit)); print(miss[::max(1,len(miss)//30)])
