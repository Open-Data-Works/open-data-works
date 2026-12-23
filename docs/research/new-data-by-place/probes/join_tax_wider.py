"""Property tax files that widen the first set: New York Comptroller, Minnesota, New Jersey, Wisconsin.

Offline study code. Usage: python3 -I join_tax_wider.py <work folder> <governments.parquet>
"""
import sys,os,io,glob,contextlib
HERE=os.path.dirname(os.path.abspath(__file__))
with contextlib.redirect_stdout(io.StringIO()): exec(open(os.path.join(HERE,'join.py')).read())
random.seed(20261225)
# New York State Comptroller: counties, cities, towns and villages, calendar year 2026
def nyosc(f):
  out=[]
  for sheet,cl in(('County','County'),('City','City'),('Town','Town'),('Village','Village')):
    X=xl(f,sheet); i=next(k for k,r in enumerate(X) if r[0]=='Municipal Code'); H=[str(h or '').strip() for h in X[i]]
    lv=next(k for k,h in enumerate(H) if h in('Total County Tax Levy','City Levy','Total Tax Levy','Village Levy'))
    for r in X[i+1:]:
      if not r[0] or not str(r[0])[:2].isdigit(): continue
      name=str(r[1]).strip(); co=name[10:] if cl=='County' else str(r[2])
      out.append((f'{name} ({co})',nyfind(strip(name),cl,co),num(r[lv]),r))
  return out
O=nyosc('raw/nyosc-tax26.xlsx'); report('NY Comptroller tax table 2026',[(a,b) for a,b,_,_ in O],lambda g:g['st']=='NY')
# Minnesota Department of Revenue: certified levies, payable 2026
mn=Ix('MN'); R=[]; V=[]
for sheet,kinds in(('CountySum',['COUNTY']),('CitySum',['CITY','TOWN']),('TownSum',['TOWNSHIP','TOWN'])):
  X=xl('raw/mn-cert26.xlsx',sheet); i=next(k for k,r in enumerate(X) if 'TOTALS' in [str(c).strip() for c in r]); H=next(k for k,r in enumerate(X) if any('NAME' in str(c) for c in r)); h=[str(c or '').strip() for c in X[H]]
  n=next(k for k,c in enumerate(h) if c.endswith('NAME')); c=next((k for k,x in enumerate(h) if x=='COUNTY'),None)
  for r in X[i+1:]:
    if not r[n] or not str(r[n]).strip(): continue
    name=re.sub(r'(?i)[ ,]+(town|township|city) of$','',str(r[n]).strip()); co=re.sub(r'(?i) county$','',str(r[c]).strip()) if c is not None else name
    R.append((f'{name} ({sheet[:-3]}, {co})',mn.find(name,kinds,co)))
report('MN certified levies 2026',R,lambda g:g['st']=='MN')
# New Jersey Division of Taxation: abstract of ratables, one file per county, 2026 (Essex and Monmouth: 2025)
nj=Ix('NJ'); R=[]; END={'BORO':['BOROUGH'],'BOROUGH':['BOROUGH'],'TWP':['TOWNSHIP'],'TOWNSHIP':['TOWNSHIP'],'CITY':['CITY'],'TOWN':['TOWN'],'VILLAGE':['VILLAGE'],'VILL':['VILLAGE']}; odd=[]
for f in sorted(glob.glob(f'{D}/raw/nj26-*.xlsx')):
  co=re.sub(r'(?<=[a-z])(?=[A-Z])',' ',os.path.basename(f)[5:-9])
  for r in xl('raw/'+os.path.basename(f)):
    c=[x for x in r if x is not None]
    if len(c)<8 or not re.fullmatch(r'\d{3,4}',str(c[0]).strip()): continue
    name=re.sub(r'^PT ','POINT ',re.sub(r'^E ','EAST ',re.sub(r'^SO ','SOUTH ',re.sub(r'\bTWNSHP\b','TWP',re.sub(r'[.*]+','',norm(str(c[1]))).strip())))); m=re.match(r'(.*) (\w+)$',name)
    g=nj.find(m.group(1),END[m.group(2)],co) if m and m.group(2) in END else None
    g=g or nj.find(name,None,co) or (nj.find(m.group(1),None,co) if m else None); R.append((f'{c[1]} ({co})',g))
report('NJ abstract of ratables 2026',R,lambda g:g['st']=='NJ' and g['type']!='county')
# Wisconsin Department of Revenue: Town, Village and City Taxes 2025
R={}
for r in xl('raw/wi-tvc25.xlsx','Municipal Data'):
  c=[str(x or '').strip() for x in r]
  m=re.match(r'([TVC]) +(.*)$',c[3]) if len(c)>3 else None
  if not m or not re.search(r'\d',c[2]): continue
  R.setdefault((m.group(1),m.group(2),c[2]),(re.sub(r'(?i) county$','',c[0]),c[2]))
rows=[(f"{n} ({dict(T='TOWN',V='VILLAGE',C='CITY')[k]}, {co})",wi.find(n,[dict(T='TOWN',V='VILLAGE',C='CITY')[k]],co)) for (k,n,_),(co,_) in R.items()]
report('WI town, village and city taxes 2025',rows,lambda g:g['st']=='WI' and g['type']!='county')
print('\n=== all property tax files together')
OLD=['CT mill rates (FY2027)','TX city rates 2025','TX county rates 2025','IA city levy rates FY2026']
NEW=['NY Comptroller tax table 2026','MN certified levies 2026','NJ abstract of ratables 2026','WI town, village and city taxes 2025']
for n,l in(('TX, IA, CT',OLD),('with NY, MN, NJ',OLD+NEW[:3]),('with NY, MN, NJ, WI',OLD+NEW)):
  a={}
  for x in l:a.update(ALL[x])
  print(n,len(a),'under 10k',sum(1 for g in a.values() if (g['pop'] or 0)<10000))
# the Comptroller's levy table against the Comptroller's booked property tax, both 2024
P=[(l,osc_) for l,osc_ in ((v,g) for _,g,v,_ in nyosc('raw/nyosc-tax24.xlsx') if g and g['kind'] in('TOWN','CITY') for v in [v])]
Q=[(v,osc[g['id']]) for v,g in P if osc.get(g['id'],0)>0 and v>0]; ok=sum(1 for a,b in Q if .8<=a/b<=1.25); print('NY 2024 levy table against booked property tax: within 25%',ok,'of',len(Q))
# year on year, for one-year jumps we can see between the two editions
o24={g['id']:v for _,g,v,_ in nyosc('raw/nyosc-tax24.xlsx') if g}; Z=[(v/o24[g['id']],t) for t,g,v,_ in O if g and o24.get(g['id'],0)>0 and v>0]
print('NY 2026 against 2024 levy: more than 50% apart',sum(1 for z,_ in Z if not .667<=z<=1.5),'of',len(Z),sorted(Z)[:3],sorted(Z)[-4:])
# same-government rows, and Wisconsin's local tax against the property tax that municipalities booked for 2024
for lab in NEW:
  seen={}
  for t,g in ROWS[lab]:
    if g: seen.setdefault(g['id'],[]).append(t)
  two=[v for v in seen.values() if len(v)>1]; print(lab,'governments with more than one row',len(two),two[:3])
by={}
for t,g in ROWS[NEW[3]]: by[t]=g
loc={}; popw={}
for r in xl('raw/wi-tvc25.xlsx','Municipal Data'):
  c=[str(x or '').strip() for x in r]; m=re.match(r'([TVC]) +(.*)$',c[3]) if len(c)>3 else None
  if not m or not re.search(r'\d',c[2]): continue
  g=by.get(f"{m.group(2)} ({dict(T='TOWN',V='VILLAGE',C='CITY')[m.group(1)]}, {re.sub(r'(?i) county$','',c[0])})")
  if g: loc[g['id']]=loc.get(g['id'],0)+(num(c[17]) or 0); popw[g['id']]=popw.get(g['id'],0)+(num(c[4]) or 0)
ids={g['id']:g for g in G}
K=[(popw[i],ids[i]['pop']) for i in popw if popw[i] and ids[i]['pop']]; print('WI population within 25%',sum(1 for a,b in K if .8<=a/b<=1.25),'of',len(K))
print('WI local tax total',round(sum(loc.values())),'governments',len(loc))
print('joins across a county line, to read by hand',len(CROSS),dict(collections.Counter(k[0] for k in CROSS)))
