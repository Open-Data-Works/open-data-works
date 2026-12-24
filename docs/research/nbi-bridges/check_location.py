# DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites under an
# old name of ours, and without today's rules (robots.txt first, no site that refused us).
raise SystemExit("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs")

# Location check (argument 2: 'partial' draws from the "at least" governments, else from totals): is a published bridge's own coordinate inside the government it was joined to?
import csv,sys,json,random,time,urllib.request
from concurrent.futures import ThreadPoolExecutor
S=sys.argv[1]; UA="CivicDirectory/1.0 (+https://github.com/open-data-works/open-data-works)"
G={g['CENSUS_ID_PID6'].zfill(6):g for g in csv.DictReader(open(S+'/gus/General_Purpose.csv'))}
B=json.load(open('projects/gap-map/workers/api/src/data/bridges.json')); H=set(B['held']); PART=sys.argv[2:]==['partial']
pub={i for i in B['governments'] if (i in H)==PART}
J=[r for r in csv.DictReader(open(S+'/nbiraw/joins.csv')) if r['government_id'] in pub]
def dms(v,w): v=v.zfill(w); return int(v[:-6])+int(v[-6:-4])/60+int(v[-4:])/100/3600
LL={}
for r in csv.DictReader(open(S+'/nbiraw/nbi_2025_local_owners.csv')):
    LL.setdefault((r['state_code_001'].zfill(2),r['county_code_003'].zfill(3),(r['place_code_004'] or '0').zfill(5),r['structure_number_008'].strip(),r['owner_022']),(r['lat_016'],r['long_017']))
rng=random.Random(20261225); S1=[]
for t,n in ((('2',30),('3',30)) if PART else (('2',34),('3',34),('1',7))):
    p=sorted([r for r in J if G[r['government_id']]['UNIT_TYPE'][0]==t],key=lambda r:(r['state'],r['county'],r['place'],r['structure'])); S1+=[(t,r) for r in rng.sample(p,n)]
def one(x):
    t,r=x; g=G[r['government_id']]
    try: la,lo=(dms(a,b) for a,b in zip(LL[r['state'],r['county'],r['place'],r['structure'],r['owner']],(8,9)))
    except Exception as e: return (t,r['state'],g['UNIT_NAME'],None,'no coordinate')
    u=f"https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x={-lo:.6f}&y={la:.6f}&benchmark=Public_AR_Current&vintage=Current_Current&layers=all&format=json"
    d=None
    for _ in range(3):
        try: d=json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':UA}),timeout=25))['result']['geographies']; break
        except Exception: time.sleep(3)
    if d is None: return (t,r['state'],g['UNIT_NAME'],None,'geocoder error')
    pl=[z['GEOID'] for z in d.get('Incorporated Places',[])]; cs=[z['GEOID'] for z in d.get('County Subdivisions',[])]; ct=[z['GEOID'] for z in d.get('Counties',[])]
    s,p=g['FIPS_STATE'],g['FIPS_PLACE']
    ok= (s+r['county'] in ct) if (t=='1' or r['owner']=='2') else (s+p in pl or any(z[:2]==s and z[5:]==p for z in cs))
    return (t,r['state'],g['UNIT_NAME']+' / '+g['COUNTY_AREA_NAME'],ok,' | '.join(z['NAME'] for k in ('Incorporated Places','County Subdivisions','Counties') for z in d.get(k,[]))+f' @ {la:.4f},{-lo:.4f}')
with ThreadPoolExecutor(2) as ex: R=list(ex.map(one,S1))
json.dump(R,open(S+'/check/loc%s.json'%('-partial' if PART else ''),'w'))
for t in '231': h=[r for r in R if r[0]==t]; print(t,sum(r[3] is True for r in h),'of',len(h))
for r in R:
    if not r[3]: print(r)
