"""Cross-reference ICE's 287(g) participating-agencies file with the governments ODW indexes.
Usage: python3 -I crossref.py ICE.xlsx govs_indexed.json
  ICE.xlsx: the bulk file stored raw (ice_287g_snapshot.csv gives its URL, sha256, fetch time).
  govs_indexed.json: the D1 answer of crossref.sql (the governments with live agenda items).
Writes ice_crossref.csv: one row per 287(g) agreement whose agency belongs to an indexed government
(a county's own sheriff/constable/attorney office, a city's own police department or marshal), and
whether evidence.csv holds an agenda item for it. Matching is by state and name prefix only."""
import csv, json, re, sys
from pathlib import Path
import openpyxl

HERE = Path(__file__).parent
ST = {'AL':'ALABAMA','AK':'ALASKA','AZ':'ARIZONA','AR':'ARKANSAS','CA':'CALIFORNIA','CO':'COLORADO',
 'CT':'CONNECTICUT','DE':'DELAWARE','DC':'DISTRICT OF COLUMBIA','FL':'FLORIDA','GA':'GEORGIA','HI':'HAWAII',
 'ID':'IDAHO','IL':'ILLINOIS','IN':'INDIANA','IA':'IOWA','KS':'KANSAS','KY':'KENTUCKY','LA':'LOUISIANA',
 'ME':'MAINE','MD':'MARYLAND','MA':'MASSACHUSETTS','MI':'MICHIGAN','MN':'MINNESOTA','MS':'MISSISSIPPI',
 'MO':'MISSOURI','MT':'MONTANA','NE':'NEBRASKA','NV':'NEVADA','NH':'NEW HAMPSHIRE','NJ':'NEW JERSEY',
 'NM':'NEW MEXICO','NY':'NEW YORK','NC':'NORTH CAROLINA','ND':'NORTH DAKOTA','OH':'OHIO','OK':'OKLAHOMA',
 'OR':'OREGON','PA':'PENNSYLVANIA','RI':'RHODE ISLAND','SC':'SOUTH CAROLINA','SD':'SOUTH DAKOTA',
 'TN':'TENNESSEE','TX':'TEXAS','UT':'UTAH','VT':'VERMONT','VA':'VIRGINIA','WA':'WASHINGTON',
 'WV':'WEST VIRGINIA','WI':'WISCONSIN','WY':'WYOMING'}

def norm(s):
    s = (s or '').lower().replace('’', "'").replace("'", '')
    return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9 ]', ' ', s)).strip()

def kinds(name):
    """(kind, base) pairs an indexed government's own agencies can be named from."""
    n = name.upper()
    for p, ks in (('CITY AND COUNTY OF ', ('county', 'city')), ('COUNTY OF ', ('county',)),
                  ('CITY OF ', ('city',)), ('TOWN OF ', ('city',)), ('VILLAGE OF ', ('city',)),
                  ('BOROUGH OF ', ('city',)), ('TOWNSHIP OF ', ('city',))):
        if n.startswith(p):
            base = norm(n[len(p):])
            return [(k, base) for k in ks]
    return []

def owns(kind, base, agency, typ):
    a = norm(agency)
    if kind == 'county':
        return typ == 'county' and (a.startswith(base + ' county ') or a.startswith(base + ' parish '))
    return typ.startswith('mun') and (a.startswith(base + ' police') or a.startswith(base + ' marshal')
                                      or a.startswith(base + ' city police') or a.startswith(base + ' department of police'))

ice = list(openpyxl.load_workbook(sys.argv[1], read_only=True).worksheets[0].iter_rows(values_only=True))[1:]
govs = json.load(open(sys.argv[2]))[0]['results']
ev = list(csv.DictReader(open(HERE / 'evidence.csv')))
ev_287 = {}
for r in ev:
    if r['cls'] == 'agreement_287g' or '287' in r['quote']:
        ev_287.setdefault(r['gov_id'], []).append(r['row_id'])
out = []
for g in govs:
    for kind, base in kinds(g['name']):
        for st, agency, typ, county, support, signed, *_ in ice:
            if (st or '').strip() != ST.get(g['st']) or not owns(kind, base, agency, norm(typ)):
                continue
            d = signed.date().isoformat() if hasattr(signed, 'date') else str(signed or '')
            rows = ev_287.get(str(g['id']), [])
            out.append({'state': g['st'], 'government': g['name'], 'gov_id': g['id'], 'population': g['pop'],
                        'agency': (agency or '').strip(), 'support_type': (support or '').strip(), 'signed': d,
                        'agenda_window': f"{g['first_d']}..{g['last_d']}",
                        'signed_in_window': 'yes' if g['first_d'] <= d <= g['last_d'] else 'no',
                        'evidence_rows': ';'.join(rows)})
out.sort(key=lambda r: (r['state'], r['government'], r['agency'], r['support_type']))
with open(HERE / 'ice_crossref.csv', 'w', newline='') as f:
    w = csv.DictWriter(f, fieldnames=list(out[0]))
    w.writeheader(); w.writerows(out)
print(len(out), 'agreements;', len({r['gov_id'] for r in out}), 'governments;',
      sum(r['signed_in_window'] == 'yes' for r in out), 'signed inside the agenda window;',
      sum(bool(r['evidence_rows']) for r in out), 'with an evidence row')
