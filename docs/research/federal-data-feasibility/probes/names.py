# strict name matcher for the study: exact base name + type + state, unique or nothing
import csv,re,collections as C
PRE=re.compile(r'^(CITY AND COUNTY|CITY AND BOROUGH|CHARTER TOWNSHIP|CIVIL TOWNSHIP|METRO TOWNSHIP|UNIFIED GOVERNMENT|CONSOLIDATED GOVERNMENT|METROPOLITAN GOVERNMENT|MUNICIPALITY|CORPORATION|COUNTY|PARISH|CITY|TOWNSHIP|TOWN|VILLAGE|BOROUGH|PLANTATION) OF ')
def norm(s):
    s=s.upper().replace('&',' AND ').replace("'",'').replace('.',' ')
    s=re.sub(r'[^A-Z0-9 ]',' ',s); s=re.sub(r'\bST\b','SAINT',s); s=re.sub(r'\bMT\b','MOUNT',s); s=re.sub(r'\bFT\b','FORT',s)
    return re.sub(r'\s+',' ',s).strip()
def load(S):
    G=[g for g in csv.DictReader(open(S+'/gus/General_Purpose.csv')) if g['IS_ACTIVE']=='Y']
    for g in G:
        n=norm(g['UNIT_NAME']); m=PRE.match(n); g['kind']=m.group(1) if m else ''; g['base']=n[m.end():] if m else n; g['t']=g['UNIT_TYPE'][0]; g['pop']=int(g['POPULATION'] or 0)
    return G
