import re,sys,json
# add.py ROW FIELD VALUE FILEKEY QUOTE   (FILEKEY like att-1 / min-0 / lt-<n>)
row,field,value,fk,quote=sys.argv[1:6]
def norm(s): return re.sub(r'\s+',' ',re.sub(r'[​⁠­]','',s)).strip()
import glob
p=glob.glob(f'txt/{fk}.txt')+glob.glob(f'txt/{fk}.html')
t=norm(open(p[0],errors='replace').read())
q=norm(quote)
if q not in t:
  print('QUOTE NOT FOUND',row,field); sys.exit(1)
open('findings.jsonl','a').write(json.dumps(dict(row=row,field=field,value=value,file=fk,quote=q))+'\n'); print('ok',row,field)
