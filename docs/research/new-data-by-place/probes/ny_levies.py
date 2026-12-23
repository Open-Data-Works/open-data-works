"""Why New York town and city levies differ between two state offices. Offline study code.

Compares the Tax Department's 2023-roll levy with the property tax the Comptroller booked for 2024,
sorts every gap over 25% by the first rule that fits, and counts one-year jumps in the whole file.
Usage: python3 -I ny_levies.py <work folder> <governments.parquet>
"""
import sys,io,os,contextlib
HERE=os.path.dirname(os.path.abspath(__file__))
with contextlib.redirect_stdout(io.StringIO()): exec(open(os.path.join(HERE,'join.py')).read())
acc=collections.defaultdict(lambda:collections.Counter())
for cl in('Town','City'):
  for r in csv.DictReader(open(f'{D}/x/ny/2024_{cl}.csv',encoding='utf-8-sig',errors='replace')):
    if r['ACCOUNT_CODE_SECTION']=='REVENUE' and r['LEVEL_1_CATEGORY']=='Real Property Taxes and Assessments':
      g=nyfind(strip(r['ENTITY_NAME']),cl,r['COUNTY'])
      if g: acc[g['id']][(r['ACCOUNT_CODE'],r['ACCOUNT_CODE_NARRATIVE'][:22],r['LEVEL_2_CATEGORY'][:22])]+=float(r['AMOUNT'] or 0)
lev=collections.defaultdict(dict);rowsn=collections.defaultdict(list)
for r in rd('raw/ny-tax.csv'):
  if r['roll_year'] in('2021','2022','2023','2024'):
    g=nyfind(r['municipality'],nyc(r),r['county'])
    if g: lev[g['id']].setdefault(r['roll_year'],set()).add(num(r['municipality_tax_levy'])); rowsn[g['id']].append(r)
byid={g['id']:g for g in G}

from statistics import median
near=lambda a,b:b>0 and .8<=a/b<=1.25
old={};sch={}
for r in rd('raw/ny-tax.csv'):
  g=None
  if r['roll_year'] in('2021','2022','2023','2024'):
    g=nyfind(r['municipality'],nyc(r),r['county'])
    if g and r['roll_year']=='2023': old[g['id']]=num(r['municipality_tax_levy'])
    if g and nyc(r)=='City': sch.setdefault(g['id'],{})[r['roll_year']]=(num(r['municipality_tax_levy']),num(r['school_district_tax_levy']))
byid={g['id']:g for g in G}
cat=collections.defaultdict(list); SPEC=('A','B','DA','DB')
for i in old:
  if not(osc.get(i,0)>0 and old[i]>0) or near(old[i],osc[i]): continue
  L=old[i]; oth=[median(v) for y,v in lev[i].items() if y!='2023']; m=median(oth) if oth else 0
  ch=sum(v for k,v in acc[i].items() if k[0].endswith(('1030','1028'))); tot=osc[i]+ch
  gen=sum(v for k,v in acc[i].items() if k[0][:-4] in SPEC)
  nofire=osc[i]-sum(v for k,v in acc[i].items() if k[0]=='SF1001')
  c='one-year jump, other years fit' if m and not near(L,m) and (near(m,osc[i]) or near(m,tot)) else 'levy includes special assessments' if near(L,tot) and L>osc[i] else 'levy leaves out fire or other district tax' if L<osc[i] and (near(L,nofire) or near(L,gen)) else 'one-year jump, others do not fit either' if m and not near(L,m) else 'unexplained'
  cat[c].append((byid[i]['name'],round(L/osc[i],2),int(L),int(osc[i]),int(ch)))
for c,v in cat.items(): print(len(v),c); print('   ',v if c.startswith(('unexp','one-year jump, others')) else [x[0] for x in v])
for i,v in sch.items():
  if byid[i]['name'] in('CITY OF ROCHESTER','CITY OF SYRACUSE','CITY OF YONKERS','CITY OF BUFFALO'): print(byid[i]['name'],v)
# every one-year jump in the whole file: a levy over 25% away from BOTH the year before and the year after, which agree with each other
Y=collections.defaultdict(dict)
for r in rd('raw/ny-tax.csv'):
  Y[(r['swis_code'],r['municipality'])].setdefault(r['roll_year'],num(r['municipality_tax_levy']))
J=collections.Counter();N=collections.Counter()
for k,d in Y.items():
  for y in range(2004,2024):
    a,b,c=(d.get(str(x),0) for x in(y-1,y,y+1))
    if a>0 and b>0 and c>0:
      N[y]+=1; J[y]+= near(a,c) and not near(b,a) and not near(b,c)
print('one-year jumps by roll',{y:f'{J[y]}/{N[y]}' for y in sorted(N)},sum(J.values()),sum(N.values()))
