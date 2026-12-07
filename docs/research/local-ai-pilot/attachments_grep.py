import re,sys
# g.py FILE PATTERN [before] [after] [max]
t=re.sub(r'\s+',' ',open(sys.argv[1],errors='replace').read())
b=int(sys.argv[3]) if len(sys.argv)>3 else 100; a=int(sys.argv[4]) if len(sys.argv)>4 else 500; mx=int(sys.argv[5]) if len(sys.argv)>5 else 4
n=0;last=-1
for m in re.finditer(sys.argv[2],t,re.I):
  if m.start()<last: continue
  print('>>',t[max(0,m.start()-b):m.start()+a]); last=m.start()+a; n+=1
  if n>=mx: break
print('#',len(re.findall(sys.argv[2],t,re.I)),'matches')
