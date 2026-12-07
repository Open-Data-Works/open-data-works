#!/usr/bin/env python3
"""Join the 221 deal rows (deal_terms.csv) to public state incentive records.

    WORK=dir python3 state_join.py      -> writes state_matches.csv

WORK holds the state files as fetched with projects/gap-map/scripts/check-fetch.mjs (each one is
listed in snapshots.csv with its sha256 and stored in R2 under source tax_incentives_research):

    ch380.csv                       Texas Comptroller, Local Gov't Code Ch. 380/381 agreements
    ch312-abatement-detail.csv      Texas Comptroller, Tax Code Ch. 312 abatements (detail)
    jeti.json                       Texas Comptroller, JETI (Gov't Code Ch. 403) applications
    J0030-liteon-mckinney-rec.pdf   Texas Comptroller, JETI J0030 recommendation packet
    ieda-board-2026-09.pdf          Iowa Legislative Services Agency, IEDA Board, Sept 2026
    nc-ria-2026-04-16.html          NC Governor, Rural Infrastructure Authority grants, Apr 2026
    nc-ria-2026-06-18.html          NC Commerce, Rural Infrastructure Authority grants, Jun 2026

Every match below was decided by one reader against the state record; the script re-checks each
one (the record exists, it belongs to the same government, its name or quote is as stated) and
fails if any check does not hold. Nothing is inferred from a code name: a code-named deal is
matched only when a state record names the same project.

Committed output carries only the state record's id, link, entity name (a company, agency or
nonprofit), date and amount. The state files also hold officials' and filers' names, phone
numbers and emails, and some agreements made with private individuals; none of that is copied
here (rulings/odw-no-private-names). Agenda rows whose recipient the pilot left blank on purpose
are not searched by name.
"""
import csv
import hashlib
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.environ.get("WORK")
if not WORK:
    sys.exit("set WORK to the folder with the state files")

# The state files' recorded sha256 (snapshots.csv) must equal what is in WORK.
SNAP = {r["source_file"]: r for r in csv.DictReader(open(os.path.join(HERE, "snapshots.csv")))}
FILES = {
    "ch380.csv": "https://assets.comptroller.texas.gov/open-data-files/ch380.csv",
    "ch312-abatement-detail.csv": "https://assets.comptroller.texas.gov/open-data-files/ch312-abatement-detail.csv",
    "jeti.json": "https://api.comptroller.texas.gov/open-data/v1/tables/jeti",
    "J0030-liteon-mckinney-rec.pdf": "https://assets.comptroller.texas.gov/open-data/jeti/J0030/J0030-liteon-mckinney-rec.pdf",
    "ieda-board-2026-09.pdf": "https://www.legis.iowa.gov/docs/publications/BL/1615651.pdf",
    "nc-ria-2026-04-16.html": "https://governor.nc.gov/news/press-releases/2026/04/16/governor-stein-announces-41-million-investment-and-189-new-jobs-rural-north-carolina",
    "nc-ria-2026-06-18.html": "https://www.commerce.nc.gov/news/press-releases/2026/06/18/governor-stein-announces-126-million-investment-and-96-new-jobs-rural-north-carolina",
}
for name, url in FILES.items():
    got = hashlib.sha256(open(os.path.join(WORK, name), "rb").read()).hexdigest()
    if SNAP[url]["sha256"] != got:
        sys.exit(f"{name}: sha256 {got} is not the recorded {SNAP[url]['sha256']}")


def snap(name):
    return SNAP[FILES[name]]["snapshot_id"]


def rows(name):
    return list(csv.DictReader(open(os.path.join(WORK, name), encoding="utf-8-sig", errors="replace")))


C380 = {r["Agreement Number"]: r for r in rows("ch380.csv")}
C312 = {}
for r in rows("ch312-abatement-detail.csv"):  # one line per taxing unit; keep the first
    C312.setdefault(r["Record ID"], r)
JETI = {r["id"]: r for r in json.load(open(os.path.join(WORK, "jeti.json")))["data"]}


def pdf_page_text(name, page):
    out = subprocess.run(["pdftotext", "-f", str(page), "-l", str(page), os.path.join(WORK, name), "-"],
                         capture_output=True, text=True, check=True).stdout
    return re.sub(r"\s+", " ", out)


def html_text(name):
    t = open(os.path.join(WORK, name), encoding="utf-8", errors="replace").read()
    t = re.sub(r"<script.*?</script>|<style.*?</style>", "", t, flags=re.S)
    import html as h
    return re.sub(r"\s+", " ", h.unescape(re.sub(r"<[^>]+>", " ", t)))


U380 = "https://comptroller.texas.gov/economy/development/search-tools/ch380-381/economic-development-agreements-details.php?agreement="
U312 = "https://comptroller.texas.gov/economy/development/search-tools/ch312/abatements-details.php?id="
TX_AS_OF = "2026-12-02"  # the Comptroller's lastUpdated for both tables

# ---- Hand decisions: matched rows -----------------------------------------------------------------
# outcome: matched (the state record is this item's agreement or amendment),
#          matched_earlier_agreement (the record is the agreement the item amends, assigns,
#              terminates or discusses; the item's own action is not on file),
#          matched_same_project (a state record of a different incentive for the same project).
# Each: (outcome, registry, record ids, government the record must belong to, text the entity
#        name must contain, basis).
M = {
    "ti-0182": ("matched", "380", ["0013432"], "El Paso", "h&n property", "Same city, recipient and date (approved and effective 2026-02-17)."),
    "ti-0184": ("matched", "380", ["0013575"], "El Paso", "east fm sierra vista", "Same city, recipient and date (2026-03-17)."),
    "ti-0186": ("matched_earlier_agreement", "380", ["0008173"], "El Paso", "wurldwide", "Closed-session consultation on the city's 2023 Wurldwide agreement ($800M minimum investment, 80% real property tax rebate)."),
    "ti-0195": ("matched_earlier_agreement", "380", ["0008173"], "El Paso", "wurldwide", "Closed-session consultation on the city's 2023 Wurldwide agreement."),
    "ti-0191": ("matched_earlier_agreement", "380", ["0008173"], "El Paso", "wurldwide", "Motion to begin terminating the city's 2023 Wurldwide agreement (the motion failed)."),
    "ti-0187": ("matched", "380", ["0013811"], "El Paso", "eaton", "Item amends the agreement executed 2024-03-26 (0008802); amendment record 0013811 (previous 0008802) was filed 2026-05-26, after the 2026-04-28 approval."),
    "ti-0196": ("matched_earlier_agreement", "380", ["0006774", "0008712"], "El Paso", "legate co", "Item amends the 2022 Legate agreement (amended 2024); no 2026 amendment on file."),
    "ti-0197": ("matched_earlier_agreement", "380", ["0006774", "0008712"], "El Paso", "legate co", "Third amendment of the 2022 Legate agreement; no 2026 amendment on file."),
    "ti-0198": ("matched_earlier_agreement", "380", ["0010475"], "El Paso", "hispanic chamber", "Item amends the 2024 agreement; no 2026 amendment on file."),
    "ti-0176": ("matched_earlier_agreement", "380", ["0005400", "0005441"], "Dallas", "wcwrd", "Fifth amendment of the RedBird Mall agreements; the fifth amendment is not on file."),
    "ti-0177": ("matched_earlier_agreement", "380", ["0012787"], "Dallas", "southfair", "Item amends the 2025 Malcolm's Point agreement; no 2026 amendment on file."),
    "ti-0217": ("matched_earlier_agreement", "380", ["0014807"], "Keller", "hops keller", "Amendment raising the total from $159,049 to $259,049; the state record is the original $159,048.68 agreement."),
    "ti-0219": ("matched_earlier_agreement", "380", ["0014807"], "Keller", "hops keller", "Amendment raising the total from $159,049 to $259,049; the state record is the original $159,048.68 agreement."),
    "ti-0221": ("matched", "380", ["0015120"], "Lewisville", "legacy parks vr", "Same city and recipient; approved 2026-11-02, effective 2026-11-03."),
    "ti-0222": ("matched_earlier_agreement", "380", ["0011069", "0013821", "0013825"], "McKinney", "notes live", "Item concerns VENU Holding Corp. as successor to Notes Live; the state records are Notes Live's 2024 agreement and amendments (filed May 2026)."),
    "ti-0237": ("matched", "381", ["0013430"], "Harris", "street art", "Amendment No. 1 'to add funds for ancillary expenses' to 0012879, filed 2026-02-20 after the 2026-01-29 approval."),
    "ti-0240": ("matched", "381", ["0013784"], "Harris", "central houston civic", "Same county, recipient and amount ($38,000); effective 2026-04-30."),
    "ti-0248": ("matched", "381", ["0015117"], "Harris", "street art", "Same county, recipient and site (El Franco Lee plaza, 1201 Congress); state amount $167,700, agenda $167,200."),
    "ti-0236": ("matched_earlier_agreement", "312", ["000004353"], "Brazoria", "freeport lng", "Third modification of the 2016 Freeport LNG abatement; the 2016 record is on file, the 2026 modification is not."),
}
QUOTES = {  # matched_same_project rows: (registry, record id, link, file, page, quote, entity, basis)
    "ti-0227": ("JETI", "J0030", FILES["J0030-liteon-mckinney-rec.pdf"], "J0030-liteon-mckinney-rec.pdf", 7,
                "McKinney has also nominated Lite-On for a $3.5 million Texas Enterprise Zone grant",
                "LITE-ON, INC.", "JETI application J0030 (McKinney ISD) for the same McKinney project; the Comptroller's recommendation packet cites the city's Enterprise Zone nomination."),
    "ti-0027": ("IEDA Board", "2026-09-18", FILES["ieda-board-2026-09.pdf"], "ieda-board-2026-09.pdf", 2,
                "A $1.8 million Investment Tax Credit for Pratt, LLC, located in Bondurant",
                "Pratt, LLC", "State award to the end user named in the city's record (Pratt (Bondurant Corrugating)); same 105 jobs, 20 at $35.11/hour, $97.6M investment."),
    "ti-0028": ("IEDA Board", "2026-09-18", FILES["ieda-board-2026-09.pdf"], "ieda-board-2026-09.pdf", 2,
                "A $1.8 million Investment Tax Credit for Pratt, LLC, located in Bondurant",
                "Pratt, LLC", "State award to the end user named in the city's record (Pratt (Bondurant Corrugating)); same 105 jobs, 20 at $35.11/hour, $97.6M investment."),
}

# ---- Hand decisions: Texas rows without a match ---------------------------------------------------
# not_found: a Ch. 380/381 agreement by a city or county (to be reported within 14 days,
#   Gov't Code 403.0246) searched by recipient in the whole table, none found.
# too_recent: approved less than 14 days before the table's 2026-12-02 update.
# not_due: a Ch. 312 abatement executed in 2026, reportable by 2027-07-01.
# not_in_registry: an instrument the Comptroller's tables do not cover.
TX_NOT = {
    "not_found": {
        "ti-0160": "Ch. 380 grant with a TIF agreement (2026-01-28).",
        "ti-0162": "Economic development grant agreement (2026-03-25).",
        "ti-0163": "Ch. 380 grant agreement (2026-04-22).",
        "ti-0166": "Ch. 380 agreement (2026-05-27).",
        "ti-0171": "Ch. 380 grant agreement (2026-06-24).",
        "ti-0185": "Ch. 380 agreement (2026-04-01).",
        "ti-0188": "Consent to assignment of a Ch. 380 agreement; neither party's agreement found.",
        "ti-0189": "Consent to assignment of a Ch. 312 abatement; not found in the Ch. 312 table.",
        "ti-0192": "Ch. 380 agreement (2026-06-09).",
        "ti-0202": "Facade grant incentive agreement (2026-10-20).",
        "ti-0223": "Ch. 380 agreement funded by TIRZ 1 (2026-10-20).",
        "ti-0224": "Ch. 380 agreement funded by TIRZ 1 (2026-10-20).",
        "ti-0225": "Ch. 380 agreement funded by TIRZ 1 (2026-10-20).",
        "ti-0238": "Ch. 381 agreement, $844,327 (2026-01-29); no Harris record with this amount or site.",
        "ti-0249": "Ch. 381 performance agreement (2026-10-29).",
    },
    "too_recent": {
        "ti-0178": "Ch. 380 agreement on the 2026-12-01 agenda.",
        "ti-0200": "Ch. 380 agreement approved 2026-11-24.",
        "ti-0201": "Ch. 380 agreement approved 2026-11-24.",
        "ti-0218": "Ch. 380 request (2026-11-16); agreement on the 2026-12-01 agenda (ti-0220).",
        "ti-0220": "Ch. 380 agreement on the 2026-12-01 agenda.",
    },
    "not_due": {
        "ti-0167": "Ch. 312 business personal property abatement (2026-06-10).",
        "ti-0253": "Ch. 312 abatements (2026-10-26).",
        "ti-0254": "Ch. 312 abatements (2026-10-26).",
    },
    "not_in_registry": {
        **{k: "TIF/TIRZ (Ch. 311) development agreement; the Comptroller collects zone reports, not agreements."
           for k in ("ti-0156", "ti-0157", "ti-0159", "ti-0164", "ti-0172", "ti-0173", "ti-0174", "ti-0180", "ti-0199", "ti-0229")},
        **{k: "New Markets Tax Credit transaction (federal)." for k in ("ti-0168", "ti-0169", "ti-0170", "ti-0175")},
        **{k: "Harris County PILOT for a Foreign-Trade Zone site." for k in ("ti-0241", "ti-0242", "ti-0243", "ti-0244", "ti-0245", "ti-0246", "ti-0247", "ti-0250")},
        **{k: "Closed session (Gov't Code 551.087); no agreement yet." for k in ("ti-0203", "ti-0204", "ti-0205", "ti-0206", "ti-0207", "ti-0215", "ti-0234", "ti-0235")},
        **{k: "Texas Enterprise Zone nomination (Governor's office program)." for k in ("ti-0209", "ti-0211", "ti-0213", "ti-0226")},
        **{k: "Economic development corporation (Local Gov't Code Ch. 501-505) incentive." for k in ("ti-0228", "ti-0231", "ti-0232", "ti-0233")},
    },
    "recipient_not_recorded": {
        "ti-0194": "The pilot left this row's recipient blank; not searched by name.",
    },
}

NOT_TX = {
    "SC": ("no_public_state_registry", "South Carolina publishes no register of FILOT fee agreements; the county record already names the companies."),
    "NC": ("not_found", "NC Commerce's 2026 Rural Infrastructure Authority grants in Gaston County (Apr 16: DePalo Foods, 30 jobs, $8,352,276; Jun 18: Textum OPCO, 34 jobs, $23,074,802) match no Gaston project's stated jobs or investment."),
}


def check(cond, msg):
    if not cond:
        sys.exit(f"check failed: {msg}")


ev = {r["row_id"]: r for r in csv.DictReader(open(os.path.join(HERE, "evidence.csv")))}
deals = list(csv.DictReader(open(os.path.join(HERE, "deal_terms.csv"))))
tx_lookup = {k: (outcome, why) for outcome, d in TX_NOT.items() for k, why in d.items()}
nc_text = html_text("nc-ria-2026-04-16.html") + " " + html_text("nc-ria-2026-06-18.html")
check("30 jobs and $8,352,276" in nc_text and "34 jobs, with an investment of $23,074,802" in nc_text, "NC releases")

COLS = ["row_id", "state", "government", "date", "recipient", "outcome", "registry", "state_record_id",
        "state_record_url", "state_entity", "state_record_date", "state_amount", "state_quote", "basis",
        "registry_as_of", "source_snapshot_id"]
out = []
for d in deals:
    rid, st = d["row_id"], d["state"]
    rec = {"row_id": rid, "state": st, "government": d["government"], "date": d["date"],
           "recipient": d["recipient"] or ev[rid]["recipient"]}
    for c in COLS[5:]:
        rec[c] = ""
    if rid in M:
        outcome, reg, ids, gov, name, basis = M[rid]
        ents, dates, amts, urls = [], [], [], []
        for i in ids:
            if reg in ("380", "381"):
                r = C380.get(i)
                check(r is not None, f"{rid}: 380 record {i} missing")
                check(r["Local Government Name"].lower() == gov.lower(), f"{rid}: {i} is {r['Local Government Name']}")
                check(name in (r["Entity Name"] + " " + r["ent_assumed_nm"]).lower(), f"{rid}: {i} entity {r['Entity Name']}")
                ents.append(r["Entity Name"].strip()); dates.append(r["Effective Date"])
                amts.append(r["totl_agmt_am"]); urls.append(U380 + i)
                rec["source_snapshot_id"] = snap("ch380.csv")
            else:
                r = C312.get(i)
                check(r is not None, f"{rid}: 312 record {i} missing")
                check(gov.lower() in r["Lead Taxing Unit Name"].lower(), f"{rid}: {i} is {r['Lead Taxing Unit Name']}")
                check(name in r["Property Owner Name"].lower(), f"{rid}: {i} owner {r['Property Owner Name']}")
                ents.append(r["Property Owner Name"].strip()); dates.append(r["Executed/Signed Date of Agreement"])
                amts.append(r["Total Value of Incentives"]); urls.append(U312 + i)
                rec["source_snapshot_id"] = snap("ch312-abatement-detail.csv")
        rec.update(outcome=outcome, registry=f"Texas Comptroller Ch. {reg}" if reg != "381" else "Texas Comptroller Ch. 380/381",
                   state_record_id=";".join(ids), state_record_url=" ".join(urls), state_entity="; ".join(dict.fromkeys(ents)),
                   state_record_date=";".join(dates), state_amount=";".join(a for a in amts if a), basis=basis,
                   registry_as_of=TX_AS_OF)
        if reg == "380" or reg == "381":
            rec["registry"] = "Texas Comptroller Ch. 380/381"
    elif rid in QUOTES:
        reg, rec_id, url, fname, page, quote, ent, basis = QUOTES[rid]
        check(quote in pdf_page_text(fname, page), f"{rid}: quote not on {fname} p.{page}")
        if reg == "JETI":
            check(JETI[rec_id]["applicant"] == ent and JETI[rec_id]["school_district"] == "McKinney ISD", f"{rid}: JETI {rec_id}")
            reg_name = "Texas Comptroller JETI (Gov't Code Ch. 403)"
        else:
            reg_name = "Iowa Economic Development Authority Board (via Iowa Legislative Services Agency)"
        rec.update(outcome="matched_same_project", registry=reg_name, state_record_id=rec_id, state_record_url=url,
                   state_entity=ent, state_quote=f"{quote} (p. {page})", basis=basis, source_snapshot_id=snap(fname),
                   registry_as_of=TX_AS_OF if reg == "JETI" else "")
    elif st == "TX":
        check(rid in tx_lookup, f"{rid}: Texas row without a decision")
        outcome, why = tx_lookup[rid]
        rec.update(outcome=outcome, basis=why, registry_as_of=TX_AS_OF,
                   registry="Texas Comptroller Ch. 380/381 and Ch. 312" if outcome in ("not_found", "too_recent", "not_due", "recipient_not_recorded") else "")
        if outcome in ("not_found", "too_recent", "not_due", "recipient_not_recorded"):
            rec["source_snapshot_id"] = snap("ch380.csv") + ";" + snap("ch312-abatement-detail.csv")
    elif st == "NC" and d["government"] == "COUNTY OF GASTON":
        outcome, why = NOT_TX["NC"]
        rec.update(outcome=outcome, registry="NC Rural Infrastructure Authority grants (2026 releases)", basis=why,
                   source_snapshot_id=snap("nc-ria-2026-04-16.html") + ";" + snap("nc-ria-2026-06-18.html"))
    elif st == "SC":
        outcome, why = NOT_TX["SC"]
        rec.update(outcome=outcome, basis=why)
    else:
        rec.update(outcome="not_searched", basis="No bulk state registry searched for this state in this pass.")
    out.append(rec)

# every Texas decision names a real row
check(set(M) | set(QUOTES) | set(tx_lookup) <= {d["row_id"] for d in deals}, "decision for an unknown row")
with open(os.path.join(HERE, "state_matches.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=COLS)
    w.writeheader()
    w.writerows(out)
from collections import Counter
print(Counter(r["outcome"] for r in out))
print(Counter((r["state"], r["outcome"]) for r in out if r["state"] in ("TX", "IA", "SC", "NC")))
