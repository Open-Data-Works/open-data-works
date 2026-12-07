#!/usr/bin/env python3
"""Police and sheriff settlements found by reading Legistar staff reports (legistar_sample.csv,
rounds b and c). Writes staff_report_findings.csv: one row per settlement whose staff report (or
title) names a police department, a sheriff's office or a police officer as the party whose
conduct, vehicle or budget the claim concerns. Kept apart from evidence.csv, whose quotes come
from the stored agenda answers; here the quote comes from the staff report, which is stored in R2
under police_settlements_research (archive.csv gives the source_snapshots row).

Not kept: 470497 (Dallas; donations delivered to police headquarters and a whistleblower claim,
not a claim about police conduct). Civil-rights and excessive-force settlements whose report does
not name the department (Yonkers 155095, Contra Costa's monthly reports, Newark 157949, Kansas
City's public-official liability fund) stay `unclear` in legistar_sample.csv.

  python3 -I staff_report_findings.py
"""
import csv
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))

# staff_report_findings.sql, copied: id -> (state, government, population, gov_id, date, body,
# outcome, action, matter_file, official meeting page)
META = {
    41468: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-10-28", "City Council", "", "", "26-3251A",
            "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4350&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    41470: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-10-28", "City Council", "", "", "26-3253A",
            "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4350&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    42418: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-11-10", "City Council", "", "", "26-3318A",
            "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4352&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    42419: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-11-10", "City Council", "", "", "26-3320A",
            "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4352&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    63444: ("CA", "COUNTY OF CONTRA COSTA", 1161413, 161097, "2026-11-17", "BOARD OF SUPERVISORS", "passed", "approved",
            "26-4916",
            "https://contra-costa.legistar.com/MeetingDetail.aspx?LEGID=3446&GID=859&G=0456954C-35CF-4F55-8B88-B9A39A8038CC"),
    75473: ("MN", "CITY OF ST PAUL", 307193, 167605, "2026-11-18", "City Council", "passed", "Adopted", "RES 26-1853",
            "https://stpaul.legistar.com/MeetingDetail.aspx?LEGID=7828&GID=125&G=EDAB5C5F-1041-4DF4-A894-59E957785E36"),
    81900: ("MI", "CITY OF ANN ARBOR", 121536, 190480, "2026-11-05", "City Council", "passed", "Approved", "26-1768",
            "https://a2gov.legistar.com/MeetingDetail.aspx?LEGID=14162&GID=55&G=505481FE-B2ED-4B34-9A92-FDB26536D1E1"),
    468622: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-01-14", "City Council", "", "", "26-40A",
             "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4046&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    468623: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-01-14", "City Council", "", "", "26-39A",
             "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4046&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    468790: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-01-28", "City Council", "", "", "26-133A",
             "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4048&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    468967: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-02-11", "City Council", "", "", "26-329A",
             "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4323&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    469409: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-03-25", "City Council", "", "", "26-709A",
             "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4326&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    469561: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-04-08", "City Council", "", "", "26-1036A",
             "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4329&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    469966: ("TX", "CITY OF DALLAS", 1288457, 187649, "2026-05-13", "City Council", "", "", "26-1458A",
             "https://cityofdallas.legistar.com/MeetingDetail.aspx?LEGID=4334&GID=713&G=FA9AD36F-9FB5-4633-8A99-4487E4A1114C"),
    480095: ("NJ", "COUNTY OF BERGEN", 953819, 170097, "2026-09-02", "BOARD OF COUNTY COMMISSIONERS", "passed", "passed",
             "1099-26",
             "https://cobergennj.legistar.com/MeetingDetail.aspx?LEGID=1514&GID=679&G=3C946746-D721-4BA1-86D9-2B8E72197069"),
    518662: ("MN", "CITY OF ST PAUL", 307193, 167605, "2026-08-19", "City Council", "passed", "Adopted", "RES 26-1261",
             "https://stpaul.legistar.com/MeetingDetail.aspx?LEGID=7731&GID=125&G=EDAB5C5F-1041-4DF4-A894-59E957785E36"),
    542914: ("MI", "CITY OF ANN ARBOR", 121536, 190480, "2026-06-01", "City Council", "passed", "Approved", "26-0873",
             "https://a2gov.legistar.com/MeetingDetail.aspx?LEGID=14152&GID=55&G=505481FE-B2ED-4B34-9A92-FDB26536D1E1"),
    543704: ("MI", "CITY OF ANN ARBOR", 121536, 190480, "2026-09-08", "City Council", "passed", "Approved", "26-1303",
             "https://a2gov.legistar.com/MeetingDetail.aspx?LEGID=14158&GID=55&G=505481FE-B2ED-4B34-9A92-FDB26536D1E1"),
    543713: ("MI", "CITY OF ANN ARBOR", 121536, 190480, "2026-09-08", "City Council", "passed", "Approved", "26-1467",
             "https://a2gov.legistar.com/MeetingDetail.aspx?LEGID=14158&GID=55&G=505481FE-B2ED-4B34-9A92-FDB26536D1E1"),
    790560: ("TX", "COUNTY OF GALVESTON", 355062, 175884, "2026-06-08", "Commissioners Court", "passed", "approved",
             "26-660",
             "https://galvestoncountytx.legistar.com/MeetingDetail.aspx?LEGID=2780&GID=942&G=5E993999-2A28-4D84-802D-D0C5429593F8"),
    852583: ("NY", "CITY OF YONKERS", 209530, 109593, "2026-04-07", "Rules Committee", "", "referred", "RES.78-2026",
             "https://yonkersny.legistar.com/MeetingDetail.aspx?LEGID=1118&GID=846&G=53E436AD-5BC9-4726-998D-F6C2CF8B2FAB"),
    852673: ("NY", "CITY OF YONKERS", 209530, 109593, "2026-05-19", "Rules Committee", "", "referred", "RES.104-2026",
             "https://yonkersny.legistar.com/MeetingDetail.aspx?LEGID=1122&GID=846&G=53E436AD-5BC9-4726-998D-F6C2CF8B2FAB"),
}

# id -> (agency_kind, department as stated, claim type as stated, amount as stated, decision as stated)
READ = {
    543704: ("police", "the City's police officers; General Fund Police Department budget",
             "motor vehicle accident with a police vehicle", "$400,000.00", "settlement"),
    542914: ("police", "Police Department General Fund Budget (payment line)",
             "Fourth Amendment class action over tire chalking for parking enforcement; attorney fees",
             "$122,500.00", "settlement of attorney fees"),
    543713: ("police", "one of the City's police officers", "constitutional violation during a traffic stop",
             "$2,000.00", "settlement"),
    81900: ("police", "one of the City's police officers", "motor vehicle accident with a police vehicle",
            "$45,000.00", "settlement"),
    480095: ("sheriff", "Bergen County Sheriff's Office and its employees",
             "civil rights violations related to a 2008 criminal investigation and prosecution", "$1,300,000.00",
             "settlement"),
    63444: ("sheriff", "Sheriff's Office", "concealed carry firearm licensing policies (Second Amendment case)", "",
            "settlement with no monetary payment (monthly settlement report)"),
    790560: ("sheriff", "Galveston County Sheriff's Office (defendant)", "not stated", "", "release and settlement"),
    852673: ("police", "City of Yonkers Police Department vehicle", "pedestrian struck by a police vehicle",
             "$27,000.00", "settlement (resolution referred by the Rules Committee)"),
    852583: ("police", "Yonkers Police Department unit", "motor vehicle accident", "$25,000.00",
             "settlement (resolution referred by the Rules Committee)"),
    468622: ("police", "Dallas Police Department officer", "automobile collision", "$52,000.00", "settlement"),
    468623: ("police", "Dallas Police Department officer", "motor vehicle accident", "$40,000.00", "settlement"),
    468790: ("police", "Dallas Police Department officer", "automobile collision", "$205,000.00", "settlement"),
    468967: ("police", "Dallas Police Department officer", "motor vehicle accident", "$30,000.00", "settlement"),
    469409: ("police", "Dallas Police Department officer", "motor vehicle accident", "$60,000.00", "settlement"),
    469561: ("police", "Dallas Police Department officer", "motor vehicle accident", "$65,000.00", "settlement"),
    469966: ("police", "Dallas Police Department employee", "motor vehicle accident", "$170,000.00", "settlement"),
    41468: ("police", "Dallas Police Department officer", "motor vehicle accident", "$60,000.00",
            "partial settlement"),
    41470: ("police", "Dallas Police Department employee", "property damage from an automobile collision",
            "$46,791.48", "settlement of a claim"),
    42418: ("police", "Dallas Police Department employee", "motor vehicle accident (jury verdict)", "$54,000.00",
            "payment of a final judgment"),
    42419: ("police", "Dallas Police Department employee", "motor vehicle accident", "$58,000.00", "settlement"),
    518662: ("police", "Police Department Tort Liability Fund (payment line)", "auto accident", "$26,625.00",
             "payment in full and final settlement of a claim"),
    75473: ("police", "Police Liability Fund (payment line)", "auto incident", "$42,000.00",
            "payment in full and final settlement of a claim"),
}
assert set(READ) == set(META)

sample = {int(r["agenda_item_id"]): r for r in csv.DictReader(open(os.path.join(HERE, "legistar_sample.csv")))}
archive = {r["snapshot_id"]: r for r in csv.DictReader(open(os.path.join(HERE, "archive.csv")))}
excluded = {r["agenda_item_id"]: r["category"] for r in csv.DictReader(open(os.path.join(HERE, "excluded.csv")))}

rows = []
for aid in sorted(READ, key=lambda a: (META[a][0], META[a][1], META[a][4], a)):
    st, gov, pop, gid, date, body, outcome, action, matter_file, link = META[aid]
    kind, dept, claim, amount, decision = READ[aid]
    s = sample[aid]
    assert s["police_sheriff_jail"] == kind and s["quote_check"] == "exact", aid
    a = archive[s["sha256"][:16]]
    rows.append({
        "row_id": "", "state": st, "government": gov, "population": pop, "gov_id": gid, "platform": "legistar",
        "date": date, "body": body, "outcome": outcome, "action": action, "matter_file": matter_file,
        "amount_stated": amount, "agency_kind": kind, "department_stated": dept, "claim_type_stated": claim,
        "decision_stated": decision,
        "pilot_status": ("excluded: " + excluded[str(aid)]) if str(aid) in excluded else "not in the pilot's candidates",
        "evidence": link, "staff_report": s["source_file"], "staff_report_sha256": s["sha256"],
        "snapshot_row": a["snapshot_row"], "quote": s["quote"], "quote_check": s["quote_check"],
        "sample_round": s["round"], "agenda_item_id": aid,
    })
for n, r in enumerate(rows, 1):
    r["row_id"] = f"sr-{n:04d}"
with open(os.path.join(HERE, "staff_report_findings.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, list(rows[0]))
    w.writeheader()
    w.writerows(rows)

total = sum(float(re.sub(r"[$,]", "", r["amount_stated"])) for r in rows if r["amount_stated"])
print(len(rows), "settlements;", {k: sum(1 for r in rows if r["agency_kind"] == k) for k in ("police", "sheriff")},
      f"stated amounts ${total:,.2f};", len({r["government"] for r in rows}), "governments;",
      sum(1 for r in rows if r["pilot_status"].startswith("excluded")), "set aside by the pilot")
