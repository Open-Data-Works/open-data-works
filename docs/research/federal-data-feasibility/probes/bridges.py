import csv,sys,os,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from names import norm,PRE
S=sys.argv[1]; G=[g for g in csv.DictReader(open(S+'/gus/General_Purpose.csv')) if g['IS_ACTIVE']=='Y']
bp={(g['FIPS_STATE'],g['FIPS_PLACE']):g for g in G}; co={(g['FIPS_STATE'],g['FIPS_COUNTY']):g for g in G if g['UNIT_TYPE'][0]=='1'}
nocounty=C.defaultdict(list)
for g in G:
    if g['UNIT_TYPE'][0]=='2' and (g['FIPS_STATE'],g['FIPS_COUNTY']) not in co: nocounty[g['FIPS_STATE'],g['FIPS_COUNTY']].append(g)
base=lambda g: PRE.sub('',norm(g['UNIT_NAME']))
twins={(g['FIPS_STATE'],g['FIPS_COUNTY'],base(g)) for g in G if g['UNIT_TYPE'][0]=='3'}
NONFIPS={'17','19','40'}; why=C.defaultdict(C.Counter); by=C.defaultdict(C.Counter); poor=C.Counter(); bs=C.defaultdict(C.Counter)
rt=C.Counter(); keys=C.Counter()
for o in '234':
  for r in csv.DictReader(open(f'{S}/nbi/own{o}.csv')):
    rt[r['record_type_005a']]+=1; s=r['state_code_001'].zfill(2); c=r['county_code_003'].zfill(3); p=r['place_code_004'].zfill(5); g=None
    keys[s,r['structure_number_008']]+=1
    if s=='72': k='puerto_rico'
    elif o=='2':
        g=co.get((s,c)); k='county' if g else 'no_county_government'
        if not g and len(nocounty.get((s,c),[]))==1: g=nocounty[s,c][0]; k='city_that_is_its_own_county'
    elif s in NONFIPS: k='state_place_codes_not_fips'
    elif p=='00000': k='no_place_code'
    else:
        g=bp.get((s,p)); k='place_code'
        if g and g['UNIT_TYPE'][0]=='1': g=None; k='county_code_in_place_field'
        elif not g:
            k='code_not_a_government'
            if s=='51' and len(nocounty.get((s,c),[]))==1: g=nocounty[s,c][0]; k='virginia_city_by_county_code'
        elif g['UNIT_TYPE'][0]=='3' and s!='09' and g['FIPS_COUNTY']!=c: g=None; k='township_county_differs'
    # A township-owned bridge coded to a village that shares its name with a township of the county
    if o=='3' and g and g['UNIT_TYPE'][0]=='2' and (s,g['FIPS_COUNTY'],base(g)) in twins: g=None; k='town_or_village_unclear'
    why[o][k,bool(g)]+=1; bs[o,s][bool(g)]+=1
    if g: by[g['CENSUS_ID_PID6']][r['bridge_condition']]+=1
for o in '234': n=sum(why[o].values()); j=sum(v for (k,m),v in why[o].items() if m); print(o,n,j,round(100*j/n,1),dict(why[o]))
N=sum(sum(w.values()) for w in why.values()); J=sum(v for w in why.values() for (k,m),v in w.items() if m); print('all',N,J,J/N,'dup keys',sum(v>1 for v in keys.values()),rt)
for t in '123':
    h=[g for g in G if g['UNIT_TYPE'][0]==t]; a=[g for g in h if g['CENSUS_ID_PID6'] in by]; print(t,len(a),len(h),round(100*len(a)/len(h),1),'pop',round(100*sum(int(g['POPULATION'] or 0) for g in a)/sum(int(g['POPULATION'] or 0) for g in h),1))
print('govs',len(by),len(by)/len(G)); cond=C.Counter(); [cond.update(v) for v in by.values()]; print(cond,'govs with a poor bridge',sum(v['P']>0 for v in by.values()))
print('worst owner-3/4 states',[(k,v[True],v[False]) for k,v in sorted(bs.items()) if v[False]>100])
