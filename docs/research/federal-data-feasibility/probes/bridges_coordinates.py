# DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites under an
# old name of ours, and without today's rules (robots.txt first, no site that refused us).
raise SystemExit("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs")

# Seeded check: do a joined bridge's own coordinates fall inside the government its FIPS codes name?
import csv,sys,random,json,time,urllib.request,subprocess
S=sys.argv[1]; UA="CivicDirectory/1.0 (+https://github.com/open-data-works/open-data-works)"
G=[g for g in csv.DictReader(open(S+'/gus/General_Purpose.csv')) if g['IS_ACTIVE']=='Y']
bp={(g['FIPS_STATE'],g['FIPS_PLACE']):g for g in G}; co={(g['FIPS_STATE'],g['FIPS_COUNTY']):g for g in G if g['UNIT_TYPE'][0]=='1'}
def dms(v,w):
    v=v.zfill(w); return int(v[:-6])+int(v[-6:-4])/60+int(v[-4:])/100/3600
pool={'1':[],'2':[],'3':[]}
for o in '234':
    for r in csv.DictReader(open(f'{S}/nbi/ll{o}.csv')):
        s=r['state_code_001'].zfill(2); c=r['county_code_003'].zfill(3); p=r['place_code_004'].zfill(5)
        g=co.get((s,c)) if o=='2' else bp.get((s,p))
        if not g or s in('17','19','40'): continue
        t=g['UNIT_TYPE'][0]
        if o!='2' and t=='1': continue
        if t=='3' and s!='09' and g['FIPS_COUNTY']!=c: continue
        try: la,lo=dms(r['lat_016'],8),-dms(r['long_017'],9)
        except ValueError: continue
        if la<15 or lo>-60: continue
        pool[t].append((o,s,c,p,r['structure_number_008'],la,lo,g))
rng=random.Random(20261223); out=csv.writer(open(S+'/nbi/geo_check.csv','w')); out.writerow('kind owner state county place structure lat lon government in_unit found'.split())
for t,n in (('2',40),('3',40),('1',10)):
    ok=near=0
    for (o,s,c,p,sn,la,lo,g) in rng.sample(sorted(pool[t],key=lambda x:x[:5]),n):
        u=f"https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x={lo:.6f}&y={la:.6f}&benchmark=Public_AR_Current&vintage=Current_Current&layers=all&format=json"
        d=None
        for _ in range(2):
            try: d=json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':UA}),timeout=30))['result']['geographies']; break
            except Exception as e: err=repr(e); time.sleep(4)
        if d is None: out.writerow([t,o,s,c,p,sn,la,lo,g['UNIT_NAME'],'error',err]); continue
        pl=[x['GEOID'] for x in d.get('Incorporated Places',[])]; cs=[x['GEOID'] for x in d.get('County Subdivisions',[])]; ct=[x['GEOID'] for x in d.get('Counties',[])]
        want=s+p
        good = (s+c in ct) if t=='1' else (want in pl or any(x[:2]==s and x[5:]==p for x in cs))
        ok+=good
        nm=[x['NAME'] for k in ('Incorporated Places','County Subdivisions','Counties') for x in d.get(k,[]) if not x['NAME'].endswith(' CCD')]  # CCDs are statistical areas
        out.writerow([t,o,s,c,p,sn,round(la,5),round(lo,5),g['UNIT_NAME'],int(good),' | '.join(nm)]); time.sleep(2)
    print(t,ok,'/',n,'pool',len(pool[t]),flush=True)
