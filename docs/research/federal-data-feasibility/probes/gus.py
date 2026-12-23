import openpyxl,csv,sys
S=sys.argv[1]
wb=openpyxl.load_workbook(S+'/gus/Govt_Units_2022_Final.xlsx',read_only=True)
for ws in wb:
    it=ws.iter_rows(values_only=True); h=next(it)
    n=0
    with open(f"{S}/gus/{ws.title.replace(' ','_')}.csv",'w',newline='') as f:
        w=csv.writer(f); w.writerow(h)
        for r in it: w.writerow(['' if v is None else str(v).strip() for v in r]); n+=1
    print(ws.title,n,h)
