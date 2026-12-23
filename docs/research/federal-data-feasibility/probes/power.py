import sys,glob; sys.path.insert(0,sys.argv[0].rsplit('/',1)[0])
from names import *; import openpyxl
S=sys.argv[1]; G=load(S); I=C.defaultdict(list)
for g in G: I[g['STATE'],g['base']].append(g)
f=glob.glob(S+'/eia/**/Utility_Data*.xlsx',recursive=True)[0]
R=[r for r in openpyxl.load_workbook(f,read_only=True).worksheets[0].iter_rows(values_only=True)]
h=next(i for i,r in enumerate(R) if 'Utility Name' in [str(x).strip() for x in r]); H=[str(x).strip() for x in R[h]]; print(H[:8])
ni,si,oi=H.index('Utility Name'),H.index('State'),H.index('Ownership Type')
rows=[r for r in R[h+1:] if r[ni]]; print(C.Counter(r[oi] for r in rows))
cnt=C.Counter(); hit=set(); miss=[]
for r in rows:
    if r[oi]!='Municipal': continue
    b=norm(re.sub(r'\(.*?\)|- *$','',str(r[ni]))); m=re.search(r'\b(CITY|TOWN|VILLAGE|BOROUGH|COUNTY) OF\b',b)
    x=re.sub(r'\b(CITY|TOWN|VILLAGE|BOROUGH) OF\b','',b); x=re.sub(r'\b(MUNICIPAL|ELECTRIC|LIGHT|POWER|DEPARTMENT|DEPT|UTILITIES|UTILITY|UTIL|PLANT|SYSTEM|WATER|AND|COMM|COMMISSION|BOARD|PUBLIC|WORKS|SYS|EL|CITY|TOWN|VILLAGE|BOROUGH|LT|PWR|ELEC|DIVISION)\b',' ',x); x=re.sub(r'\s+',' ',x).strip()
    c=[g for g in I[r[si],x] if g['t']=='2'] or [g for g in I[r[si],x] if g['t']=='3']
    k='matched' if len(c)==1 else 'ambiguous' if c else 'unmatched'; cnt[k]+=1
    if k=='matched': hit.add(c[0]['CENSUS_ID_PID6'])
    else: miss.append((r[ni],r[si]))
print(cnt,len(hit),'pop',sum(g['pop'] for g in G if g['CENSUS_ID_PID6'] in hit)); print(miss[::max(1,len(miss)//15)])
