# Sweep the Socrata Discovery API for payroll-like datasets (2026-12-03).
# Writes socrata.json (dataset metadata and column names only; no rows). Run: python3 -I socrata_scan.py
import json,urllib.request,urllib.parse,sys
out={}
for q in ["payroll","employee salaries","employee compensation","employee earnings","salary","wage data","employee pay"]:
    off=0
    while True:
        u="https://api.us.socrata.com/api/catalog/v1?"+urllib.parse.urlencode({"q":q,"only":"dataset","limit":100,"offset":off})
        j=json.load(urllib.request.urlopen(u,timeout=60))
        for r in j["results"]:
            res=r["resource"];m=r["metadata"]
            out[res["id"]+"@"+m["domain"]]={"domain":m["domain"],"id":res["id"],"name":res["name"],"cols":res.get("columns_field_name",[]),"updated":res.get("data_updated_at"),"license":m.get("license"),"views":res.get("page_views",{}).get("page_views_total"),"desc":(res.get("description") or "")[:200]}
        off+=100
        if off>=min(j["resultSetSize"],400): break
json.dump(out,open("socrata.json","w"),indent=0)
print(len(out))
