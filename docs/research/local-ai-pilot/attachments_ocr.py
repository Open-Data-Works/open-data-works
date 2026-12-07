import sys,glob
from rapidocr_onnxruntime import RapidOCR
eng=RapidOCR()
for png in sorted(sys.argv[2:], key=lambda p:int(p.rsplit('-',1)[1].split('.')[0])):
    r,_=eng(png)
    lines=[]
    if r:
        # sort by y then x
        r.sort(key=lambda t:(round(t[0][0][1]/12),t[0][0][0]))
        cur=None;buf=[]
        for box,txt,conf in r:
            y=round(box[0][1]/12)
            if cur is not None and y!=cur: lines.append(' '.join(buf)); buf=[]
            cur=y; buf.append(txt)
        if buf: lines.append(' '.join(buf))
    open(sys.argv[1],'a').write('\n'.join(lines)+'\n\f\n')
