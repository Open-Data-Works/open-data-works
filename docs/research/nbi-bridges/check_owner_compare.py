import csv,json,sys,re,collections as C
S=sys.argv[1]; key={int(r[0]):r for r in csv.reader(open(S+'/check/own_key.csv'))}
def n(s): 
    s=re.sub(r'[^A-Z ]',' ',s.upper()); s=re.sub(r'\b(TWP|TOWNSHIP|TOWN|BORO|BOROUGH|CITY|COUNTY|VILLAGE|OF|ST)\b',' ',s); return ' '.join(s.split()).replace('PHILA ','PHILADELPHIA ').strip()
T={'02':'C','03':'T','04':'M','County':'C','Town':'T','City':'M','Village':'M','County Highway Agency':'C','City or Municipal Highway Agency':'M'}
kind=lambda u: 'C' if u.startswith('COUNTY') else 'T' if u.startswith(('TOWN ','TOWNSHIP')) else 'M'  # a Washington TOWN is a municipality: read by hand
out=C.Counter(); bad=[]
for i,st,d in json.load(open(S+'/check/own_sheet.json')):
    _,_,o,gid,unit,co=key[i]; want=(kind(unit),n(unit))
    if d is None: out[st,'missing']+=1; continue
    t=T[d.get('OWNER') or d.get('Owner') or d.get('owner')]
    nm = d.get('MAINT_RESP_DESC') if st=='PA' else (d['CountyName'] if t=='C' else d['CityName']) if st=='WA' else (d['county'] if t=='C' else d.get('municipality'))
    if nm and n(nm)=='PHILA': nm='PHILADELPHIA'
    r='name not stated' if not nm and t==want[0] else 'agree' if nm and (t,n(nm))==want else 'DIFFER'
    out[st,r]+=1
    if r!='agree': bad.append((i,st,r,unit,co,t,nm,d.get('LOCATION') or d.get('location'),d.get('COUNTY_MUNICIPALITY_CODES') or d.get('county')))
print(dict(out)); [print(b) for b in bad]
