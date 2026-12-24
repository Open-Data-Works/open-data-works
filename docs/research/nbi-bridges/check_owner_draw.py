# DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites under an
# old name of ours, and without today's rules (robots.txt first, no site that refused us).
raise SystemExit("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs")

# Ownership check: seeded sample of published joins, looked up in the state's own bridge list.
import csv,sys,json,random,urllib.request,urllib.parse
S=sys.argv[1]; UA="CivicDirectory/1.0 (+https://github.com/open-data-works/open-data-works)"
G={g['CENSUS_ID_PID6'].zfill(6):g for g in csv.DictReader(open(S+'/gus/General_Purpose.csv'))}
pub=json.load(open('projects/gap-map/workers/api/src/data/bridges.json'))['governments']
J=[r for r in csv.DictReader(open(S+'/nbiraw/joins.csv')) if r['government_id'] in pub]
rng=random.Random(20261225); get=lambda u:json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':UA}),timeout=60))
q=urllib.parse.urlencode; sheet=[]; key=[]
def draw(st,plan):
    out=[]
    for o,n in plan:
        p=sorted([r for r in J if r['state']==st and r['owner']==o],key=lambda r:r['structure']); out+=rng.sample(p,n)
    rng.shuffle(out); return out
pa=draw('42',[('3',18),('4',9),('2',3)]); wa=draw('53',[('4',14),('2',3)]); ny=draw('36',[('3',14),('4',8),('2',3)])
a=get('https://gis.penndot.pa.gov/gis/rest/services/opendata/pennsylvanialocalbridges/MapServer/0/query?'+q({'where':'BRKEY in (%s)'%','.join(str(int(r['structure'])) for r in pa),'outFields':'BRKEY,OWNER,MAINT_RESP_DESC,CTY_CODE,COUNTY_MUNICIPALITY_CODES,PLACECODE,FACILITY,LOCATION','returnGeometry':'false','f':'json'}))
P={str(int(f['attributes']['BRKEY'])):f['attributes'] for f in a['features']}
b=get('https://data.wsdot.wa.gov/arcgis/rest/services/Shared/BridgeData/MapServer/2/query?'+q({'where':"MainListingCode='M' AND StructureId in (%s)"%','.join("'%s'"%r['structure'][:8] for r in wa),'outFields':'StructureId,Owner,CountyName,CityName,StructureLocation,FeatureName','returnGeometry':'false','f':'json'}))
W={f['attributes']['StructureId']:f['attributes'] for f in b['features']}
c=get('https://data.ny.gov/resource/wpyb-cjy8.json?'+q({'$where':'bin in(%s)'%','.join("'%s'"%r['structure'][-7:] for r in ny),'$limit':'100'}))
N={x['bin']:x for x in c}
i=0
for st,rows,D,k in (('PA',pa,P,lambda r:str(int(r['structure']))),('WA',wa,W,lambda r:r['structure'][:8]),('NY',ny,N,lambda r:r['structure'][-7:])):
    for r in rows:
        i+=1; sheet.append((i,st,D.get(k(r)))); g=G[r['government_id']]; key.append((i,st,r['owner'],r['government_id'],g['UNIT_NAME'],g['COUNTY_AREA_NAME']))
json.dump(sheet,open(S+'/check/own_sheet.json','w')); csv.writer(open(S+'/check/own_key.csv','w')).writerows(key)
for i,st,d in sheet: print(i,st,{k:v for k,v in (d or {'MISSING':1}).items() if k not in('BRKEY','StructureId','bin','region','year_built_or_replaced','date_of_last_inspection','poor_status','feature_crossed')})
