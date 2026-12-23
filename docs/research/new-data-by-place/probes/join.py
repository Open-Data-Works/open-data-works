"""Join each downloaded file to our governments and print how much of it matched.

Study code, not a loader. Offline. Needs duckdb and openpyxl.
Usage: python3 -I join.py <work folder> <governments.parquet>
sources.tsv lists where each file under <work folder> came from.
"""
import csv,sys,re,collections,random,duckdb,openpyxl,json
csv.field_size_limit(10**9)
D,GOV=sys.argv[1],sys.argv[2]
G=[dict(zip(('id','gid','name','type','st','county','fs','fc','fp','pop'),r)) for r in duckdb.connect().execute("select government_id,census_gid,name,gov_type,state,county_name,fips_state,fips_county,fips_place,population from read_parquet(?) where is_active",[GOV]).fetchall()]
def norm(s):
  s=re.sub(r"[.'’`]",'',s.upper()); s=re.sub(r'\(.*?\)',' ',s); s=re.sub(r'[^A-Z0-9]+',' ',s)
  s=re.sub(r'\bSAINTE?\b','ST',s); s=re.sub(r'\bMOUNT\b','MT',s); s=re.sub(r'\bFORT\b','FT',s)
  return s.strip()
KIND=r'(CITY AND COUNTY|CITY|TOWN|TOWNSHIP|VILLAGE|BOROUGH|COUNTY|PARISH|MUNICIPALITY|PLANTATION|CHARTER TOWNSHIP)'
for g in G:
  m=re.match(KIND+r' OF (.*)',norm(g['name'])); g['kind'],g['base']=(m.group(1),m.group(2)) if m else ('',norm(g['name']))
  g['co']=norm(re.sub(r'(?i) (county|parish)$','',g['county'] or ''))
# a file's short name for a place we hold under a longer one, where another county has the short name
ALIAS={('TX','CLARKSVILLE','GREGG'):'CLARKSVILLECITY',('TX','CLARKSVILLE','UPSHUR'):'CLARKSVILLECITY',('MN','STANTHONY','HENNEPIN'):'STANTHONYVILLAGE'}
CROSS={} # joins that cross a county line: a person must read these
class Ix:
  def __init__(s,st,types=('municipal','township','county')):
    s.g=[g for g in G if g['st']==st and g['type'] in types]; s.d=collections.defaultdict(list)
    for g in s.g: s.d[g['base'].replace(' ','')].append(g)
  def find(s,name,kinds=None,county=None):
    n=norm(name).replace(' ',''); co=norm(county or '').replace(' ',''); st=s.g[0]['st']; c=s.d.get(ALIAS.get((st,n,co),n),[])
    if kinds: c=[g for g in c if g['kind'] in kinds]
    if len(c)>1 and county: c=[g for g in c if g['co'].replace(' ','')==co]
    if len(c)!=1: return None
    if co and c[0]['co'].replace(' ','')!=co:
      if c[0]['type']=='township': return None # a township is in one county, so this is another place
      CROSS[(st,n,co)]=c[0]
    return c[0]
OUT=[]; ALL={}; ROWS={}; random.seed(20261223)
def report(label,rows,uni,years=''):
  """rows: list of (label text, gov or None); uni: governments the source is about"""
  ok=[g for _,g in rows if g]; ids={g['id']:g for g in ok}; u=[g for g in G if uni(g)]
  small=sum(1 for g in ids.values() if (g['pop'] or 0)<10000); us=sum(1 for g in u if (g['pop'] or 0)<10000)
  miss=[t for t,g in rows if not g]
  dup=len(ok)-len(ids)
  print(f"\n## {label}\n rows {len(rows)} joined {len(ok)} = {len(ok)/len(rows):.1%} | governments {len(ids)} (under 10k {small}) | universe {len(u)} covered {len(set(ids)&{g['id'] for g in u})/max(1,len(u)):.1%} | small universe {us} | same-gov rows {dup}")
  print('  missed:',random.sample(miss,min(8,len(miss)))); s=random.sample([r for r in rows if r[1]],min(8,len(ok)))
  print('  sample:',[(t,g['name'],g['county']) for t,g in s])
  ALL[label]=ids; ROWS[label]=rows; OUT.append(dict(source=label,rows=len(rows),joined=len(ok),governments=len(ids),under10k=small,universe=len(u),dup=dup)); return ids
def rd(f,enc='utf-8-sig'): return csv.DictReader(open(f'{D}/{f}',encoding=enc,errors='replace'))
# --- property tax
ny=Ix('NY'); rows={}
for r in rd('raw/ny-tax.csv'):
  if r['roll_year']=='2024': rows.setdefault(r['swis_code'],r)
NYK={}
def nyfind(name,cls,county):
  k={'City':['CITY'],'Town':['TOWN'],'Village':['VILLAGE'],'County':['COUNTY']}[cls]; return ny.find(name,k,county)
def nyc(r):
  # the file names no class; in the SWIS code, cities have digits 3-4 below 20 and towns 20 or more
  c=r['swis_code']; return 'City' if int(c[2:4])<20 else 'Town'
T=[(f"{r['municipality']} ({nyc(r)}, {r['county']})",nyfind(r['municipality'],nyc(r),r['county'])) for r in rows.values()]
report('NY tax rates (roll 2024)',T,lambda g:g['st']=='NY' and g['kind'] in('CITY','TOWN'))
ct=Ix('CT'); s={r['municipality'] for r in rd('raw/ct-mill.csv') if r['fiscal_year']=='2027' and ' - ' not in r['municipality']}
allct={r['municipality'] for r in rd('raw/ct-mill.csv') if r['fiscal_year']=='2027'}; print('CT names',len(s),len(allct))
report('CT mill rates (FY2027)',[(n,ct.find(n,['TOWN']) or ct.find(n)) for n in sorted(s)],lambda g:g['st']=='CT' and g['type']=='township')
def xl(f,sheet=0):
  wb=openpyxl.load_workbook(f'{D}/{f}',read_only=True); return list((wb[sheet] if isinstance(sheet,str) else wb.worksheets[sheet]).iter_rows(values_only=True))
tx=Ix('TX')
X=xl('raw/tx-cityrates.xlsx','Detail'); i=next(k for k,r in enumerate(X) if r[0]=='CAD ID'); seen={}
for r in X[i+1:]:
  if r[5]: seen.setdefault('-'.join(str(r[4]).split('-')[:3]),r)
TC=report('TX city rates 2025',[(f"{r[5]} ({r[3]})",tx.find(r[5],['CITY','TOWN','VILLAGE'],r[3])) for r in seen.values()],lambda g:g['st']=='TX' and g['type']=='municipal')
X=xl('raw/tx-countyrates.xlsx','Detail'); i=next(k for k,r in enumerate(X) if r[0]=='CAD ID')
report('TX county rates 2025',[(n,tx.find(n,['COUNTY'])) for n in sorted({r[3] for r in X[i+1:] if r[3]})],lambda g:g['st']=='TX' and g['type']=='county')
ia=Ix('IA'); s={(r['city_code'],r['city_name']) for r in rd('x/city_property_tax_levy_rates_by_fiscal_year_1094_rows.csv') if r['fiscal_year']=='2026'}
report('IA city levy rates FY2026',[(n,ia.find(n,['CITY','TOWN'])) for _,n in sorted(s)],lambda g:g['st']=='IA' and g['type']=='municipal')
# --- state finance
wi=Ix('WI'); rows=[]
for sh,k in (('Cities','CITY'),('Villages','VILLAGE'),('Towns','TOWN'),('Counties','COUNTY')):
  for r in xl('raw/wi-rev24.xlsx',sh)[1:]:
    if r[4] and re.match(r'\d',str(r[1] or '')): rows.append((f"{r[4]} ({k}, {r[3]})",wi.find(str(r[4]),[k],str(r[3]))))
WI=report('WI revenues and expenditures 2024',rows,lambda g:g['st']=='WI')
import glob,os
nyo={}
for f in glob.glob(f'{D}/x/ny/*.csv'):
  for r in csv.DictReader(open(f,encoding='utf-8-sig',errors='replace')):
    cl=r.get('CLASS_DESCRIPTION') or ''
    if cl in('City','Town','Village','County'): nyo.setdefault((r.get('MUNICIPAL_CODE'),r.get('ENTITY_NAME'),cl,r.get('COUNTY')),1)
def strip(n): return re.sub(r'(?i)^(city|town|village|county) of ','',n)
if nyo: NY=report('NY OSC account data 2024',[(f'{n} ({cl}, {co})',nyfind(strip(n),cl,co)) for _,n,cl,co in nyo],lambda g:g['st']=='NY')
ca=Ix('CA'); s={r['entity_name'] for r in rd('raw/ca-rev24.csv') if r['fiscal_year']=='2024'}
CA=report('CA city finance FY2024',[(n,ca.find(n,['CITY','TOWN','CITY AND COUNTY'])) for n in sorted(s)],lambda g:g['st']=='CA' and g['type']=='municipal')
s={}
for r in rd('raw/ct-indic.csv2'): s[r['town']]=max(s.get(r['town'],''),r['fiscal_year_end'])
print('CT indicators latest',collections.Counter(s.values()))
report('CT fiscal indicators',[(n,ct.find(n,['TOWN']) or ct.find(n)) for n in s],lambda g:g['st']=='CT' and g['type']=='township')
# --- stress
X=xl('raw/fsms25.xlsx'); i=next(k for k,r in enumerate(X) if str(r[0]).strip()=='Name')
F=[r for r in X[i+1:] if r[1]]; print('stress designations',collections.Counter(r[5] for r in F),collections.Counter(r[1] for r in F))
report('NY fiscal stress 2025',[(f'{r[0]} ({r[1]}, {r[2]})',nyfind(strip(re.sub(r"(?i) county$",'',str(r[0]))) if r[1]=='County' else strip(str(r[0])),r[1],str(r[2]))) for r in F if r[1] in('City','Town','Village','County')],lambda g:g['st']=='NY')
# --- pensions
pa=Ix('PA')
PC=dict(zip('ADA ALL ARM BEA BED BER BLA BRA BUC BUT CMB CAM CAR CEN CHE CLA CLE CLI COL CRA CUM DAU DEL ELK ERI FAY FOR FRA FUL GRE HUN IND JEF JUN LAC LAN LAW LEB LEH LUZ LYC MCK MER MIF MOE MTG MTR NMB NMP PER PHI PIK POT SCH SNY SOM SUL SUS TIO UNI VEN WAR WAS WAY WMD WYO YOR'.split(),'ADAMS ALLEGHENY ARMSTRONG BEAVER BEDFORD BERKS BLAIR BRADFORD BUCKS BUTLER CAMBRIA CAMERON CARBON CENTRE CHESTER CLARION CLEARFIELD CLINTON COLUMBIA CRAWFORD CUMBERLAND DAUPHIN DELAWARE ELK ERIE FAYETTE FOREST FRANKLIN FULTON GREENE HUNTINGDON INDIANA JEFFERSON JUNIATA LACKAWANNA LANCASTER LAWRENCE LEBANON LEHIGH LUZERNE LYCOMING MCKEAN MERCER MIFFLIN MONROE MONTGOMERY MONTOUR NORTHUMBERLAND NORTHAMPTON PERRY PHILADELPHIA PIKE POTTER SCHUYLKILL SNYDER SOMERSET SULLIVAN SUSQUEHANNA TIOGA UNION VENANGO WARREN WASHINGTON WAYNE WESTMORELAND WYOMING YORK'.split()))
E={'BORO':'BOROUGH','TWP':'TOWNSHIP','CITY':'CITY','COUNTY':'COUNTY','TOWN':'TOWN','BOROUGH':'BOROUGH','TOWNSHIP':'TOWNSHIP'}
u={(r[0],r[1]) for r in xl('raw/pa-table23.xlsx')[1:] if r[1] and str(r[1]).strip()}
PC.update(CMN='CAMERON',WES='WESTMORELAND',NHP='NORTHAMPTON',MNR='MONROE'); print('PA county codes unknown',{c for c,_ in u}-set(PC)); rows=[];other=collections.Counter()
for c,n in sorted(u):
  m=re.match(r'(.*) (\w+)$',str(n).strip().upper())
  if not m or m.group(2) not in E: other[(m.group(2) if m else n)]+=1; continue
  rows.append((f'{n} ({c})',pa.find(m.group(1),[E[m.group(2)]],PC.get(c))))
print('PA other endings',other.most_common(12)); report('PA municipal pensions 2023',rows,lambda g:g['st']=='PA')
u={(r[0],r[1]) for r in xl('raw/pa-distress26.xlsx')[3:] if r[0] and r[1]}; rows=[];o2=collections.Counter()
for n,c in sorted(u):
  m=re.match(r'(.*) (\w+)$',str(n).strip().upper())
  if not m or m.group(2) not in E: o2[n]+=1; continue
  rows.append((f'{n} ({c})',pa.find(m.group(1),[E[m.group(2)]],PC.get(c))))
print('other',list(o2)[:10],sum(o2.values())); report('PA distress scores 2026',rows,lambda g:g['st']=='PA')
s={r['entity_name'] for r in rd('raw/ca-citynpl.csv') if r['fiscal_year']=='2024'}
report('CA city net pension FY2024',[(n,ca.find(n,['CITY','TOWN','CITY AND COUNTY'])) for n in sorted(s)],lambda g:g['st']=='CA' and g['type']=='municipal')
s={(r['entity_name'],r['municipality_fips_geoid']) for r in rd('raw/ct-pension.csv')}
report('CT pension plans 2023',[(n,ct.find(n,['TOWN']) or ct.find(n)) for n,_ in sorted(s)],lambda g:g['st']=='CT' and g['type']=='township')
P=list(csv.DictReader(open(f'{D}/raw/ppd.csv',encoding='cp1252'))); print('PPD plans',len({r['PlanName'] for r in P}),'GovtName not a state e.g.',sorted({r['GovtName'] for r in P})[:8],len({r['GovtName'] for r in P}))
# --- debt
s={}
for r in rd('raw/tx-debtiss.csv'):
  if r['fiscalyear']=='2025' and r['governmenttype'] in('CITY','COUNTY'): s[(r['governmentid'])]=r
def txd(r):
  n=re.sub(r'(?i)^(city|town|village) of | county$','',r['governmentname']); return tx.find(n,['COUNTY'] if r['governmenttype']=='COUNTY' else ['CITY','TOWN','VILLAGE'],r['county'])
report('TX debt outstanding FY2025',[(f"{r['governmentname']} ({r['county']})",txd(r)) for r in s.values()],lambda g:g['st']=='TX')
# --- libraries
ix={st:Ix(st) for st in {g['st'] for g in G}}; L=list(rd('x/CSV/PLS_FY24_AE_pud24i.csv','cp1252')); c1=[];c2=[];why=collections.Counter()
for r in L:
  if r['STABR'] not in ix: continue
  I=ix[r['STABR']]; t=f"{r['LIBNAME']} | {r['CITY']}, {r['CNTY']} {r['STABR']}"
  if r['C_LEGBAS']=='CI':
    c=[g for g in I.d.get(norm(r['CITY']).replace(' ',''),[]) if g['type']!='county' and g['co'].replace(' ','')==norm(r['CNTY']).replace(' ','')]
    why[len(c)]+=1
    c1.append((t,c[0] if len(c)==1 else None))
  elif r['C_LEGBAS']=='CO': c2.append((t,I.find(r['CNTY'],['COUNTY','PARISH','CITY AND COUNTY'])))
report('IMLS libraries run by a city or town',c1,lambda g:g['type']!='county'); print('candidates per library',why); report('IMLS libraries run by a county',c2,lambda g:g['type']=='county')
# --- elections
cty={g['fs']+g['fc']:g for g in G if g['type']=='county'}; cous={(g['fs']+g['fc'],g['fp']):g for g in G if g['type']!='county'}; rows=[];sub=collections.Counter();plc={(g['fs'],g['fp']):g for g in G if g['type']!='county'}
nt=0;okt=0
for r in rd('x/2024_EAVS_for_Public_Release_nolabel_V2.csv'):
  f=r['FIPSCode'].zfill(10); g=cty.get(f[:5]) if f[5:]=='00000' else cous.get((f[:5],f[5:])) or plc.get((f[:2],f[5:]))
  if r['State_Abbr']=='WI':
    m=re.match(r'(CITY|TOWN|VILLAGE) OF (.*) - (.*?)( COUNTY| COUNTIES)?$',r['Jurisdiction_Name'].strip()); g=wi.find(m.group(2),[m.group(1)],m.group(3)) if m else None
  rows.append((r['Jurisdiction_Name']+' '+r['State_Abbr'],g)); sub[(r['State_Abbr'],bool(g))]+=1
  try: a,b=float(r['F1a']),float(r['A1a'])
  except: a=b=-1
  nt+=1; okt+=a>0 and b>0
report('EAVS 2024 turnout',rows,lambda g:True); print('both numbers present',okt,nt,'| missed by state',[(k[0],v) for k,v in sub.items() if not k[1]])
# --- special districts
X=xl('x/Govt_Units_2022_Final.xlsx','Special District'); h=X[0]; S=[dict(zip(h,r)) for r in X[1:]]; S=[r for r in S if r['IS_ACTIVE']=='Y']
r2=[(r['UNIT_NAME'],cty.get(str(r['FIPS_STATE']).zfill(2)+str(r['FIPS_COUNTY']).zfill(3))) for r in S]; report('Special districts to county',r2,lambda g:g['type']=='county')
r3=[]
for r in S:
  if r['STATE'] in ix:
    c=[g for g in ix[r['STATE']].d.get(norm(str(r['CITY'])).replace(' ',''),[]) if g['type']!='county' and g['co']==norm(str(r['COUNTY_AREA_NAME']))]; r3.append((f"{r['UNIT_NAME']} | {r['CITY']} {r['STATE']}",c[0] if len(c)==1 else None))
report('Special districts by mailing city',r3,lambda g:g['type']!='county')
# --- power
X=xl('x/eia/Sales_Ult_Cust_2025.xlsx')[3:]; M={}
for r in X:
  if r[7]=='Municipal': M[(r[1],r[6])]=r
rows=[]
for r in M.values():
  n=re.sub(r'\s*-\s*\(.*$','',str(r[2])); m=re.match(r'(?i)(city|town|village|borough) of (.*)',n)
  n=m.group(2) if m else re.sub(r'(?i) (municipal|public|electric|light|utilit|power|city|water|board|dept|department|elec|mun|town|village|borough|system|util|utils|plant|comm|commission|works|&|and|of|service|services|utility|utilities)\b.*$','',n); I=ix.get(r[6])
  if I: rows.append((f'{r[2]} {r[6]}',I.find(n,['CITY','TOWN','VILLAGE','BOROUGH','MUNICIPALITY'])))
report('EIA-861 municipal electric 2025',rows,lambda g:g['type']=='municipal')
# --- SBA disaster loans
rows=collections.Counter()
for r in xl('raw/sba22.xlsx','FY22 Home')[5:]:
  if r[6] and r[7]: rows[(str(r[6]),str(r[7]))]+=1
report('SBA disaster loans FY22 to county',[(f'{c} {s}',ix[s].find(re.sub(r'(?i) (county|parish)$','',c),['COUNTY','PARISH','CITY AND COUNTY','BOROUGH','MUNICIPALITY']) if s in ix else None) for c,s in rows],lambda g:g['type']=='county')
json.dump(OUT,open(f'{D}/results.json','w'),indent=1)

# --- checks of the joins that do not use the name: population in the file against ours
print('\n=== population check')
def popcheck(label,pairs):
  p=[(t,a,g['pop'],g) for t,a,g in pairs if g and a and g['pop']]; bad=[x for x in p if not (0.5<=x[1]/x[2]<=2)]; w=[x for x in p if 0.8<=x[1]/x[2]<=1.25]
  print(label,'compared',len(p),'within 25%',len(w),f'{len(w)/len(p):.1%}','| more than double or under half',len(bad),[(t,a,b) for t,a,b,_ in bad[:12]])
def num(x):
  try: return float(x)
  except: return 0
popcheck('WI',[(f"{r[4]} {k} {r[3]}",num(r[5]),wi.find(str(r[4]),[k],str(r[3]))) for sh,k in (('Cities','CITY'),('Villages','VILLAGE'),('Towns','TOWN'),('Counties','COUNTY')) for r in xl('raw/wi-rev24.xlsx',sh)[1:] if r[4]])
popcheck('CA',[(r['entity_name'],num(r['estimated_population']),ca.find(r['entity_name'],['CITY','TOWN','CITY AND COUNTY'])) for r in rd('raw/ca-rev24.csv') if r['fiscal_year']=='2024'])
s={}
for r in rd('raw/tx-debtiss.csv'):
  if r['fiscalyear']=='2025' and r['governmenttype'] in('CITY','COUNTY'): s[r['governmentid']]=r
popcheck('TX debt',[(r['governmentname'],num(r['population']),txd(r)) for r in s.values()])
popcheck('CT',[(r['town'],num(r['population_state_dept_of_public_health']),ct.find(r['town'],['TOWN']) or ct.find(r['town'])) for r in rd('raw/ct-indic.csv2') if r['fiscal_year_end']=='2023'])
# NY: two state offices, one figure. Town levy (Tax Dept, roll 2024... fiscal 2025) against property tax revenue booked (Comptroller, 2024)
osc=collections.Counter(); 
for cl in('Town','City'):
  for r in csv.DictReader(open(f'{D}/x/ny/2024_{cl}.csv',encoding='utf-8-sig',errors='replace')):
    if r['LEVEL_2_CATEGORY']=='Real Property Taxes' and r['ACCOUNT_CODE_SECTION']=='REVENUE':
      g=nyfind(strip(r['ENTITY_NAME']),cl,r['COUNTY']); 
      if g: osc[g['id']]+=float(r['AMOUNT'] or 0)
for roll in('2023','2024'):
  lev={}
  for r in rd('raw/ny-tax.csv'):
    if r['roll_year']==roll:
      g=nyfind(r['municipality'],nyc(r),r['county'])
      if g: lev[g['id']]=num(r['municipality_tax_levy'])
  P=[(lev[i],osc[i]) for i in lev if i in osc and osc[i]>0 and lev[i]>0]; ok=sum(1 for a,b in P if .8<=a/b<=1.25); print('NY levy roll',roll,'against booked property tax 2024: compared',len(P),'within 25%',ok,f'{ok/len(P):.1%}','levy zero',sum(1 for v in lev.values() if v==0))
c=collections.Counter(r['type_of_value_on_whichtax_rates_are_applied'] for r in rd('raw/ny-tax.csv') if r['roll_year']=='2024'); print(c)
# --- totals for each proposal, each government counted once
print('\n=== totals')
def total(name, labels):
  a={}
  for l in labels: a.update(ALL[l])
  print(name,'governments',len(a),'under 10k',sum(1 for g in a.values() if (g['pop'] or 0)<10000))
total('property tax',['NY tax rates (roll 2024)','CT mill rates (FY2027)','TX city rates 2025','TX county rates 2025','IA city levy rates FY2026'])
total('pensions',['PA municipal pensions 2023','CA city net pension FY2024','CT pension plans 2023'])
total('state finance',['WI revenues and expenditures 2024','NY OSC account data 2024','CA city finance FY2024','CT fiscal indicators'])
one=[r for r in xl('raw/pa-table23.xlsx')[1:] if r[0] and str(r[4]).isdigit() and str(r[5]).isdigit() and int(r[4])+int(r[5])==1]
print('PA plans with one member, active and retired together',len(one))
for r in rd('raw/ca-rev24.csv'):
  if r['entity_name'] in('Mountain View','Mt. Shasta') and r['fiscal_year'] in('2023','2024','2025'): print('CA',r['entity_name'],r['fiscal_year'],'population',r['estimated_population'],'per person',r['revenues_per_capita'])
