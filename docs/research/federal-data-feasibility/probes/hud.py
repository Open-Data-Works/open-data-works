import sys; sys.path.insert(0,sys.argv[0].rsplit('/',1)[0])
from names import *; import openpyxl
S=sys.argv[1]; G=load(S); I=C.defaultdict(list)
for g in G: I[g['STATE'],g['t'],g['base']].append(g)
ws=openpyxl.load_workbook(S+'/hud/fy26.xlsx',read_only=True).worksheets[0]
rows=[r for r in ws.iter_rows(min_row=3,values_only=True) if r[0]]
print(C.Counter(r[2] for r in rows)); print(rows[-4:])
cnt=C.Counter(); amt=C.Counter(); miss=[]; hit=set()
for r in rows:
    n,st,ty=r[0],r[1],str(r[2]); a=sum(x for x in r[3:9] if isinstance(x,(int,float)))
    if 'entitlement' in ty.lower() or not st: k='state_or_other'
    else:
        b=norm(n); c=[]
        if 'County' in ty or b.endswith(' COUNTY'): c=I[st,'1',re.sub(r' (COUNTY|PARISH)$','',b)]
        else:
            b2=re.sub(r' (CITY|TOWN|TOWNSHIP|VILLAGE|BOROUGH)$','',b)
            tw=re.search(r' (TOWN|TOWNSHIP|TWP)$',b); b2=re.sub(r' TWP$','',b2); c=(I[st,'3',b2] or I[st,'2',b2]) if tw else I[st,'2',b] or I[st,'2',b2] or I[st,'3',b]+I[st,'3',b2]
        k='matched' if len(c)==1 else 'ambiguous' if c else 'unmatched'
        if k=='matched': hit.add(c[0]['CENSUS_ID_PID6'])
        else: miss.append((k,n,st,ty,r[9]))
    cnt[k]+=1; amt[k]+=a
print(cnt,amt,len(hit),'pop',sum(g['pop'] for g in G if g['CENSUS_ID_PID6'] in hit)); print(miss[::max(1,len(miss)//40)])
