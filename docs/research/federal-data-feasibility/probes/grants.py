# Grants (types 02-05) in FY2025 whose recipient says it is a county (B) or city/township (C) government
import sys; sys.path.insert(0,sys.argv[0].rsplit('/',1)[0])
from names import *; import duckdb
S=sys.argv[1]; G=load(S); d=duckdb.connect()
R=d.execute(f"""select recipient_uei,max(recipient_name),max(recipient_parent_name),max(recipient_city_code),max(prime_award_transaction_recipient_county_fips_code),max(recipient_state_code),max(business_types_code),
 sum(try_cast(federal_action_obligation as double)),count(distinct assistance_award_unique_key),max(recipient_city_name) from read_csv('{S}/grants/Assistance_PrimeTransactions_*.csv',all_varchar=true)
 where assistance_type_code in ('02','03','04','05') and (contains(business_types_code,'B') or contains(business_types_code,'C')) group by 1""").fetchall()
print('recipients',len(R),'obligated',sum(r[7] or 0 for r in R))
I=C.defaultdict(list)
for g in G: I[g['STATE'],g['t'],g['base']].append(g)
OF=re.compile(r'\b(CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP|COUNTY|PARISH)\b')
def read(n):
    n=norm(n); n=re.sub(r' (INC|INCORPORATED)$','',n)
    m=re.match(r'^(?:THE )?(CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP|CHARTER TOWNSHIP|COUNTY|PARISH) OF (.+)$',n)
    if m: return m.group(1),m.group(2)
    m=re.match(r'^(.+?),? (CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP|COUNTY|PARISH) OF$',n)
    if m: return m.group(2),m.group(1)
    m=re.match(r'^(.+) (TOWNSHIP|TOWN|CITY|VILLAGE|BOROUGH|COUNTY|PARISH)$',n)
    if m: return m.group(2),m.group(1)
    return '',n
cnt=C.Counter(); amt=C.Counter(); hit=C.defaultdict(float); ex=C.defaultdict(list); rows=[]
for u,n,pn,cc,cf,st,bt,a,na,cn in R:
    a=a or 0; ty,b=read(n or ''); cf=(cf or '').zfill(5); cc=(cc or '').zfill(5)
    if ty in('COUNTY','PARISH'): c=I[st,'1',b]
    elif ty in('TOWNSHIP','CHARTER TOWNSHIP'): c=I[st,'3',b]
    elif ty in('TOWN',): c=I[st,'3',b]+[g for g in I[st,'2',b]]
    elif ty: c=I[st,'2',b]  # a city, village or borough is never a township
    else: c=[]
    if not ty: k='name_not_a_government'
    elif not c: k='no_such_government'
    else:
        # The city code is the mailing address, so it may not pick a village over the town of that name:
        # if a same-named government in the county is itself a TOWN, only towns are candidates.
        if ty=='TOWN' and any(g['kind']=='TOWN' and g['FIPS_STATE']+g['FIPS_COUNTY']==cf for g in c): c=[g for g in c if g['kind']=='TOWN']
        ic=[g for g in c if g['FIPS_STATE']+g['FIPS_COUNTY']==cf] if st!='CT' else c
        ip=[g for g in c if g['FIPS_PLACE']==cc]
        if len(ip)==1: k='matched_name+place_code'; g=ip[0]
        elif len(ic)==1: k='matched_name+county'; g=ic[0]
        elif len(ic)>1: k='ambiguous'
        else: k='name_only_county_differs'
        if k.startswith('matched'): hit[g['CENSUS_ID_PID6']]+=a; rows.append((u,n,st,cf,g['UNIT_NAME'],g['COUNTY_AREA_NAME'],k,a))
    cnt[k]+=1; amt[k]+=a
    if not k.startswith('matched'): ex[k].append((n,pn,cn,st,round(a)))
for k,v in cnt.most_common(): print(k,v,round(100*v/len(R),1),'%  $',round(amt[k]/1e9,2),'B')
print('govs',len(hit)); T=C.Counter(g['t'] for g in G); 
for t in '123':
    h=[g for g in G if g['t']==t and g['CENSUS_ID_PID6'] in hit]; print(t,len(h),T[t],'pop share',sum(g['pop'] for g in h)/sum(g['pop'] for g in G if g['t']==t))
for k in ex: ex[k].sort(key=lambda x:-x[4]); print(k,ex[k][:12],ex[k][40::max(1,len(ex[k])//10)][:10])
with open(S+'/grants/joined.csv','w',newline='') as f: csv.writer(f).writerows(rows)
