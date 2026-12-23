import sys; sys.path.insert(0,sys.argv[0].rsplit('/',1)[0])
from names import *
import duckdb
S=sys.argv[1]; d=duckdb.connect(); o="all_varchar=true,ignore_errors=true"
d.execute(f"create table p as select * from read_csv('{S}/echo/ICIS_PERMITS.csv',{o})")
d.execute(f"create table f as select * from read_csv('{S}/echo/ICIS_FACILITIES.csv',{o})")
print(d.execute("select FACILITY_TYPE_INDICATOR,PERMIT_STATUS_CODE,count(*) from p group by 1,2 order by 3 desc limit 14").fetchall())
print(d.execute("select FACILITY_TYPE_CODE,count(*) from f group by 1 order by 2 desc limit 14").fetchall())
R=d.execute("""select p.EXTERNAL_PERMIT_NMBR,max(f.FACILITY_NAME),max(p.PERMIT_NAME),max(f.CITY),max(f.COUNTY_CODE),max(f.STATE_CODE),max(f.FACILITY_TYPE_CODE)
 from p join f on f.NPDES_ID=p.EXTERNAL_PERMIT_NMBR where p.FACILITY_TYPE_INDICATOR='POTW' and p.PERMIT_STATUS_CODE in ('EFF','ADC') and p.PERMIT_TYPE_CODE='NPD' group by 1""").fetchall()
print(len(R),C.Counter(r[6] for r in R))
G=load(S); cn={(g['STATE'],g['FIPS_COUNTY']):g for g in G if g['t']=='1'}; I=C.defaultdict(list)
for g in G: I[g['STATE'],g['FIPS_COUNTY'],g['base']].append(g)
BAD=re.compile(r'\b(DISTRICT|DIST|AUTHORITY|AUTH|ASSOC|ASSOCIATION|COMMISSION|COMPANY|LLC|INC|SCHOOL|REGIONAL|JOINT|SD|MSD|MUA|PSD|WSD|SID|PUD|MUD|CORP|PARK|ESTATES|HOMES)\b')
STOP=re.compile(r'\b(WWTP|WWTF|WPCP|WPCF|STP|WTP|WRF|WWT|WASTEWATER|WASTE|WATER|SEWAGE|SEWER|TREATMENT|PLANT|FACILITY|FACILITIES|LAGOON|LAGOONS|POTW|MUNICIPAL|RECLAMATION|POLLUTION|CONTROL|SYSTEM|UTILITIES|UTILITY|DEPT|DEPARTMENT|OF|THE|WRRF|WPC|WWTFS|PUBLIC|WORKS|CENTER|RESOURCE|RECOVERY|NORTH|SOUTH|EAST|WEST|NEW|MAIN|NO|\d+)\b')
J=[]; cnt=C.Counter(); hit=set(); miss=C.defaultdict(list); T=re.compile(r'\b(CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP|TWP|BORO|COUNTY)\b')
for i,n,pn,city,cc,st,ft in R:
    b=norm(pn or n or ''); co=(cc or '')[2:]
    if BAD.search(b): k='district_or_other'
    else:
        best=set()
        for nm in {b,norm(n or '')}:
            types=set(T.findall(nm)); x=re.sub(r'\s+',' ',STOP.sub(' ',nm)).strip(); y=re.sub(r'\s+',' ',T.sub(' ',x)).strip()
            for z in {x,y}:
                for g in I[st,co,z]:
                    if g['t']=='1' and 'COUNTY' not in types: continue
                    if g['t']!='1' and 'COUNTY' in types: continue
                    if g['t']=='3' and types&{'CITY','VILLAGE','BOROUGH','BORO'}: continue
                    if g['t']=='2' and types&{'TOWNSHIP','TWP'}: continue
                    best.add(g['CENSUS_ID_PID6'])
        k='matched' if len(best)==1 else 'ambiguous' if best else 'unmatched'
        if k=='matched': hit|=best; J.append((i,n,pn,city,cc,next(iter(best))))
    cnt[k]+=1; miss[k].append((n,pn,city,cc))
print(cnt,'govs',len(hit),'pop',sum(g['pop'] for g in G if g['CENSUS_ID_PID6'] in hit))
for k in ('unmatched','ambiguous'): print(k,miss[k][::max(1,len(miss[k])//15)])
import random
N={g['CENSUS_ID_PID6']:g for g in G}
print('SAMPLE'); 
for x in random.Random(20261223).sample(sorted(J,key=lambda z:z[0]),40): print(' | '.join(str(v) for v in x[:5]),'=>',N[x[5]]['UNIT_NAME'],N[x[5]]['COUNTY_AREA_NAME'])
